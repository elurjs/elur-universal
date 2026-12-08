package elursdui

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Oracle evaluates layout_oracle (Taffy) layout programs (implemented by WASM/wazero or native binary).
type Oracle interface {
	Eval(ctx context.Context, program string) (string, error)
}

type SubprocessOracle struct {
	BinPath string
}

func (o *SubprocessOracle) Eval(ctx context.Context, program string) (string, error) {
	cmd := exec.CommandContext(ctx, o.BinPath)
	cmd.Stdin = strings.NewReader(program)
	var out bytes.Buffer
	cmd.Stdout = &out
	if err := cmd.Run(); err != nil {
		return "", err
	}
	return out.String(), nil
}

type StoredFrame struct {
	Rev   int64
	Frame map[string]any
}

type UserPrincipal struct {
	UserID   string         `json:"userId"`
	TenantID string         `json:"tenantId,omitempty"`
	Roles    []string       `json:"roles,omitempty"`
	Claims   map[string]any `json:"claims,omitempty"`
}

type SessionScope struct {
	UserID   string `json:"userId,omitempty"`
	TenantID string `json:"tenantId,omitempty"`
}

// FormatScopeKey returns an isolated storage key for (tenantId, userId, id).
func FormatScopeKey(scope *SessionScope, id string) string {
	if scope == nil || (scope.UserID == "" && scope.TenantID == "") {
		return id
	}
	t := strings.ReplaceAll(scope.TenantID, ":", "_")
	if t == "" {
		t = "_"
	}
	u := strings.ReplaceAll(scope.UserID, ":", "_")
	if u == "" {
		u = "_"
	}
	return fmt.Sprintf("u:%s:%s:%s", t, u, id)
}

func scopeMatches(target *SessionScope, sub *SessionScope) bool {
	if target == nil || (target.UserID == "" && target.TenantID == "") {
		return true
	}
	if sub == nil {
		return false
	}
	if target.TenantID != "" && sub.TenantID != target.TenantID {
		return false
	}
	if target.UserID != "" && sub.UserID != target.UserID {
		return false
	}
	return true
}

func principalToScope(u *UserPrincipal) *SessionScope {
	if u == nil {
		return nil
	}
	return &SessionScope{UserID: u.UserID, TenantID: u.TenantID}
}

type UserAuthenticator func(r *http.Request) (*UserPrincipal, error)

type ActionHandler func(ctx context.Context, entry map[string]any) error

type Config struct {
	AppID             string
	PublicKey         string
	RootPublicKey     string
	RequireSig        bool
	Signer            Signer
	AuthToken         string
	PublishPublishers map[string]string
	DataPlaneOnly     bool
	RequireActionPop  bool
	CORSOrigins       []string
	AllowAnyCORS      bool
	MaxBodyBytes      int64
	Oracle            Oracle
	AuthenticateUser  UserAuthenticator
	RequireUserAuth   bool
}

type sseClient struct {
	ch    chan []byte
	scope *SessionScope
}

type Gateway struct {
	cfg             Config
	epoch           string
	mu              sync.RWMutex
	rev             int64
	seqFloor        int64
	docs            map[string]map[string]any
	a2uiHistory     map[string][]any
	a2uiFrames      map[string][]StoredFrame
	a2uiLastHash    map[string]string
	liveItem        map[string]any
	scopedLiveItems map[string]map[string]any
	actions         []map[string]any
	keyset          map[string]any
	lastEpochReset  map[string]any
	sessions        map[string]string
	sessionSeq      map[string]int64
	seenNonces      map[string]bool
	seenNonceOrder  []string
	knownHashes     map[string]bool
	knownHashOrder  []string
	handlers        map[string][]ActionHandler

	sseMu      sync.Mutex
	sseClients map[*sseClient]struct{}
	metrics    *GatewayMetrics
}

var (
	docIDRe      = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
	actionKindRe = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,64}$`)
)

func randomEpoch() string {
	var b [6]byte
	_, _ = rand.Read(b[:])
	return fmt.Sprintf("%x-%s", time.Now().UnixMilli(), hex.EncodeToString(b[:]))
}

func NewGateway(cfg Config) *Gateway {
	if cfg.MaxBodyBytes < 4096 {
		cfg.MaxBodyBytes = 1024 * 1024
	}
	if cfg.PublicKey == "" && cfg.Signer != nil {
		cfg.PublicKey = cfg.Signer.PublicKey()
	}
	if cfg.RootPublicKey == "" {
		cfg.RootPublicKey = cfg.PublicKey
	}
	return &Gateway{
		cfg:             cfg,
		epoch:           randomEpoch(),
		seqFloor:        1,
		docs:            map[string]map[string]any{},
		a2uiHistory:     map[string][]any{},
		a2uiFrames:      map[string][]StoredFrame{},
		a2uiLastHash:    map[string]string{},
		scopedLiveItems: map[string]map[string]any{},
		sessions:        map[string]string{},
		sessionSeq:      map[string]int64{},
		seenNonces:      map[string]bool{},
		knownHashes:     map[string]bool{},
		handlers:        map[string][]ActionHandler{},
		sseClients:      map[*sseClient]struct{}{},
		metrics:         newGatewayMetrics(),
	}
}

func (g *Gateway) OnAction(kind string, fn ActionHandler) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.handlers[kind] = append(g.handlers[kind], fn)
}

func (g *Gateway) Handler() http.Handler {
	return http.HandlerFunc(g.serveHTTP)
}

func (g *Gateway) PublishDataPatch(ctx context.Context, surfaceID string, patches map[string]any) (int64, string, error) {
	return g.PublishDataPatchScoped(ctx, surfaceID, patches, nil)
}

func (g *Gateway) PublishDataPatchScoped(ctx context.Context, surfaceID string, patches map[string]any, scope *SessionScope) (int64, string, error) {
	msgs := make([]any, 0, len(patches))
	for k, v := range patches {
		p := k
		if !strings.HasPrefix(p, "/") {
			p = "/" + p
		}
		msgs = append(msgs, map[string]any{
			"version": "1.0",
			"updateDataModel": map[string]any{
				"surfaceId": surfaceID,
				"path":      p,
				"value":     v,
			},
		})
	}
	return g.PublishA2UIScoped(ctx, surfaceID, msgs, true, scope)
}

func (g *Gateway) PublishA2UI(ctx context.Context, surfaceID string, messages []any, appendMode bool) (int64, string, error) {
	return g.PublishA2UIScoped(ctx, surfaceID, messages, appendMode, nil)
}

func (g *Gateway) PublishA2UIScoped(_ context.Context, surfaceID string, messages []any, appendMode bool, scope *SessionScope) (int64, string, error) {
	storageSid := FormatScopeKey(scope, surfaceID)
	g.mu.Lock()
	seq := g.seqFloor
	var prevHash any = nil
	if appendMode {
		if h, ok := g.a2uiLastHash[storageSid]; ok {
			prevHash = h
		}
	}
	g.mu.Unlock()

	frame := map[string]any{
		"a2ui":      A2UIWireVersion,
		"surfaceId": surfaceID,
		"append":    appendMode,
		"messages":  messages,
		"seq":       seq,
		"prevHash":  prevHash,
	}
	if scope != nil {
		if scope.TenantID != "" {
			frame["tenant"] = scope.TenantID
		}
		if scope.UserID != "" {
			frame["sessionId"] = scope.UserID
		}
	}
	if g.cfg.AppID != "" {
		frame["aud"] = g.cfg.AppID
	}
	if g.cfg.Signer != nil {
		payload, err := A2UISigPayload(frame)
		if err != nil {
			return 0, "", err
		}
		sig, err := g.cfg.Signer.Sign(payload)
		if err != nil {
			return 0, "", err
		}
		frame["sig"] = map[string]any{
			"alg": sig.Alg,
			"kid": sig.Kid,
			"key": sig.Key,
			"sig": sig.Sig,
		}
	}
	status, body := g.acceptA2UIScoped(frame, scope)
	if status != http.StatusOK {
		return 0, "", fmt.Errorf("publish A2UI failed (%d): %v", status, body)
	}
	rev, _ := body["rev"].(int64)
	fh, _ := body["frameHash"].(string)
	return rev, fh, nil
}

func (g *Gateway) PublishEnvelope(ctx context.Context, docID string, env map[string]any) (int64, string, error) {
	return g.PublishEnvelopeScoped(ctx, docID, env, nil)
}

func (g *Gateway) PublishEnvelopeScoped(_ context.Context, docID string, env map[string]any, scope *SessionScope) (int64, string, error) {
	g.mu.Lock()
	seq := g.seqFloor
	g.mu.Unlock()

	cp := cloneMap(env)
	if _, ok := cp["sdui"]; !ok {
		cp["sdui"] = SDUIVersion
	}
	if _, ok := cp["docId"]; !ok {
		cp["docId"] = docID
	}
	if g.cfg.AppID != "" {
		if _, ok := cp["aud"]; !ok {
			cp["aud"] = g.cfg.AppID
		}
	}
	if scope != nil && scope.TenantID != "" {
		if _, ok := cp["tenant"]; !ok {
			cp["tenant"] = scope.TenantID
		}
	}
	if _, ok := cp["seq"]; !ok {
		cp["seq"] = seq
	}
	if _, ok := cp["etag"]; !ok {
		cp["etag"] = fmt.Sprintf("%s@%v", docID, cp["seq"])
	}
	if g.cfg.Signer != nil {
		if _, hasSig := cp["sig"]; !hasSig {
			payload, err := SigPayload(cp)
			if err != nil {
				return 0, "", err
			}
			sig, err := g.cfg.Signer.Sign(payload)
			if err != nil {
				return 0, "", err
			}
			cp["sig"] = map[string]any{
				"alg": sig.Alg,
				"kid": sig.Kid,
				"key": sig.Key,
				"sig": sig.Sig,
			}
		}
	}
	status, body := g.acceptSDUIScoped(docID, cp, scope)
	if status != http.StatusOK {
		return 0, "", fmt.Errorf("publish SDUI failed (%d): %v", status, body)
	}
	rev, _ := body["rev"].(int64)
	fh, _ := body["frameHash"].(string)
	return rev, fh, nil
}

func (g *Gateway) resolveUser(w http.ResponseWriter, r *http.Request) (*UserPrincipal, bool) {
	if g.cfg.AuthenticateUser == nil {
		if g.cfg.RequireUserAuth {
			g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": "user authentication required"})
			return nil, false
		}
		return nil, true
	}
	u, err := g.cfg.AuthenticateUser(r)
	if err != nil || (u == nil && g.cfg.RequireUserAuth) {
		g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": "user not authenticated"})
		return nil, false
	}
	return u, true
}

func (g *Gateway) broadcast(payload map[string]any, rev int64, targetScope ...*SessionScope) {
	var scope *SessionScope
	if len(targetScope) > 0 {
		scope = targetScope[0]
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return
	}
	msg := []byte(fmt.Sprintf("id: %d\ndata: %s\n\n", rev, raw))
	g.sseMu.Lock()
	defer g.sseMu.Unlock()
	for cl := range g.sseClients {
		if !scopeMatches(scope, cl.scope) {
			continue
		}
		select {
		case cl.ch <- msg:
		default:
			// Slow consumer backpressure: drop frame without blocking hub.
		}
	}
}

func (g *Gateway) setCORS(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", "content-type, if-none-match, authorization, signature, signature-input, content-digest, last-event-id")
	if g.cfg.AllowAnyCORS {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		return
	}
	origin := r.Header.Get("Origin")
	for _, o := range g.cfg.CORSOrigins {
		if o == origin && origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Vary", "Origin")
			return
		}
	}
}

func (g *Gateway) writeJSON(w http.ResponseWriter, r *http.Request, status int, v any) {
	g.setCORS(w, r)
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func (g *Gateway) readLimitedBody(r *http.Request, limit int64) ([]byte, bool, error) {
	data, err := io.ReadAll(io.LimitReader(r.Body, limit+1))
	if err != nil {
		return nil, false, err
	}
	if int64(len(data)) > limit {
		return nil, true, nil
	}
	return data, false, nil
}

func (g *Gateway) checkControlPlaneAuth(r *http.Request, body []byte) error {
	if g.cfg.AuthToken == "" && len(g.cfg.PublishPublishers) == 0 {
		return nil
	}
	auth := r.Header.Get("Authorization")
	if g.cfg.AuthToken != "" && strings.HasPrefix(auth, "Bearer ") {
		got := []byte(strings.TrimSpace(strings.TrimPrefix(auth, "Bearer ")))
		want := []byte(g.cfg.AuthToken)
		if len(got) == len(want) && subtle.ConstantTimeCompare(got, want) == 1 {
			return nil
		}
	}
	if len(g.cfg.PublishPublishers) > 0 && r.Header.Get("Signature-Input") != "" && r.Header.Get("Signature") != "" {
		hdrs := map[string]string{}
		for k, vals := range r.Header {
			if len(vals) > 0 {
				hdrs[k] = vals[0]
			}
		}
		if _, err := VerifyRFC9421(r.Method, r.URL.RequestURI(), r.Host, string(body), hdrs, g.cfg.PublishPublishers, time.Now().Unix()); err == nil {
			return nil
		} else {
			return err
		}
	}
	return errors.New("control plane authentication required")
}

func (g *Gateway) serveHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		g.setCORS(w, r)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	path := r.URL.Path
	switch {
	case r.Method == http.MethodGet && (path == "/" || path == "/health"):
		g.mu.RLock()
		rev, sf := g.rev, g.seqFloor
		g.mu.RUnlock()
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"ok":             true,
			"gatewayVersion": GatewayVersion,
			"rev":            rev,
			"seqFloor":       sf,
			"epoch":          g.epoch,
			"aud":            g.cfg.AppID,
			"dataPlaneOnly":  g.cfg.DataPlaneOnly,
		})
	case r.Method == http.MethodGet && path == "/keyset.json":
		g.mu.RLock()
		ks := g.keyset
		g.mu.RUnlock()
		if ks == nil {
			g.writeJSON(w, r, http.StatusNotFound, map[string]any{"ok": false, "error": "keyset not configured"})
			return
		}
		g.writeJSON(w, r, http.StatusOK, ks)
	case r.Method == http.MethodPost && path == "/session":
		g.handleSession(w, r)
	case r.Method == http.MethodPost && path == "/serve":
		g.handleServe(w, r)
	case r.Method == http.MethodGet && path == "/poll":
		g.handlePoll(w, r)
	case r.Method == http.MethodGet && path == "/stream":
		g.handleStream(w, r)
	case r.Method == http.MethodPost && path == "/action":
		g.handleAction(w, r)
	case r.Method == http.MethodGet && path == "/actions":
		g.handleActions(w, r)
	case r.Method == http.MethodPost && path == "/publish":
		g.handlePublish(w, r)
	case r.Method == http.MethodPost && path == "/admin/keyset":
		g.handleAdminKeyset(w, r)
	case r.Method == http.MethodPost && path == "/admin/epoch-reset":
		g.handleAdminEpochReset(w, r)
	case r.Method == http.MethodPost && path == "/mcp":
		g.handleMCP(w, r)
	case r.Method == http.MethodGet && path == "/.well-known/agent.json":
		g.handleAgentCard(w, r)
	case r.Method == http.MethodGet && path == "/metrics":
		g.handleMetrics(w, r)
	case r.Method == http.MethodPost && path == "/interop/ag-ui":
		g.handleAGUI(w, r)
	default:
		g.writeJSON(w, r, http.StatusNotFound, map[string]any{"ok": false, "error": "not found"})
	}
}

func (g *Gateway) handleSession(w http.ResponseWriter, r *http.Request) {
	if _, okAuth := g.resolveUser(w, r); !okAuth {
		return
	}
	raw, tooBig, err := g.readLimitedBody(r, 16*1024)
	if err != nil || tooBig {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	val, err := DecodeJSONGeneric(raw)
	m, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	sid, _ := m["sessionId"].(string)
	pub, _ := m["devicePubKey"].(string)
	if len(sid) < 4 || len(pub) < 32 {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	g.mu.Lock()
	if existing, exists := g.sessions[sid]; exists && existing != pub {
		g.mu.Unlock()
		g.writeJSON(w, r, http.StatusConflict, map[string]any{
			"ok":    false,
			"error": "sessionId already registered with a different devicePubKey",
		})
		return
	}
	g.sessions[sid] = pub
	g.mu.Unlock()
	g.writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "sessionId": sid})
}

func (g *Gateway) handleServe(w http.ResponseWriter, r *http.Request) {
	user, okAuth := g.resolveUser(w, r)
	if !okAuth {
		return
	}
	userScope := principalToScope(user)
	raw, tooBig, err := g.readLimitedBody(r, g.cfg.MaxBodyBytes)
	if tooBig {
		g.writeJSON(w, r, http.StatusRequestEntityTooLarge, map[string]any{"ok": false})
		return
	}
	if err != nil {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	val, err := DecodeJSONGeneric(raw)
	req0, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	var env map[string]any
	if e, ok := req0["envelope"].(map[string]any); ok {
		env = e
	} else if doc, ok := req0["doc"].(string); ok && docIDRe.MatchString(doc) {
		g.mu.RLock()
		if userScope != nil {
			env = g.docs[FormatScopeKey(userScope, doc)]
		}
		if env == nil {
			env = g.docs[doc]
		}
		g.mu.RUnlock()
	}
	if env == nil {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{
			"diagnostics": []map[string]any{{"rule": "sdui.gateway.doc", "severity": "error"}},
		})
		return
	}
	if etag, ok := env["etag"].(string); ok && etag != "" {
		if reqTag, _ := req0["etag"].(string); reqTag == etag {
			g.setCORS(w, r)
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	prof, ok := req0["profile"].(map[string]any)
	if !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{
			"diagnostics": []map[string]any{{"rule": "sdui.gateway.profile", "severity": "error"}},
		})
		return
	}
	irVer, _ := toInt(prof["ir"])
	if irVer > IRVersion {
		g.writeJSON(w, r, http.StatusConflict, map[string]any{
			"diagnostics": []map[string]any{{"rule": "sdui.gateway.version", "severity": "error"}},
			"error":       "incompatible future IR version",
		})
		return
	}
	if g.cfg.RequireSig {
		if err := VerifyEnvelope(env, g.cfg.PublicKey); err != nil {
			g.writeJSON(w, r, http.StatusBadRequest, map[string]any{
				"diagnostics": []map[string]any{{"rule": err.Error(), "severity": "error"}},
			})
			return
		}
	}
	sduiVer, _ := toInt(prof["sdui"])
	envVer, _ := toInt(env["sdui"])
	if (sduiVer == 1 || sduiVer == 2) && sduiVer >= envVer && irVer == IRVersion {
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"mode":        "live",
			"envelope":    env,
			"diagnostics": []any{},
		})
		return
	}
	g.writeJSON(w, r, http.StatusConflict, map[string]any{
		"diagnostics": []map[string]any{{"rule": "sdui.gateway.version", "severity": "error"}},
		"error":       "profile negotiation rejected",
	})
}

func (g *Gateway) handlePoll(w http.ResponseWriter, r *http.Request) {
	user, okAuth := g.resolveUser(w, r)
	if !okAuth {
		return
	}
	userScope := principalToScope(user)
	q := r.URL.Query()
	g.mu.RLock()
	defer g.mu.RUnlock()
	if sid := q.Get("surfaceId"); sid != "" {
		if !docIDRe.MatchString(sid) {
			g.writeJSON(w, r, http.StatusBadRequest, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": "sdui.gateway.surfaceId", "severity": "error"}},
			})
			return
		}
		resolvedKey := sid
		var hist []any
		var ok bool
		if userScope != nil {
			sk := FormatScopeKey(userScope, sid)
			if h, exists := g.a2uiHistory[sk]; exists {
				hist, ok, resolvedKey = h, true, sk
			}
		}
		if !ok {
			hist, ok = g.a2uiHistory[sid]
		}
		if ok {
			flist := g.a2uiFrames[resolvedKey]
			frames := make([]any, 0, len(flist))
			for _, f := range flist {
				frames = append(frames, f.Frame)
			}
			g.writeJSON(w, r, http.StatusOK, map[string]any{
				"rev":              g.rev,
				"epoch":            g.epoch,
				"changed":          true,
				"kind":             "a2ui",
				"surfaceId":        sid,
				"append":           false,
				"messages":         hist,
				"snapshotMessages": hist,
				"frames":           frames,
			})
			return
		}
	}
	since, _ := strconv.ParseInt(q.Get("since"), 10, 64)
	if since < 0 {
		since = 0
	}
	clientEpoch := q.Get("epoch")
	regressed := since > g.rev || (clientEpoch != "" && clientEpoch != g.epoch)
	var live map[string]any
	scopedUsed := false
	if userScope != nil {
		if sl := g.scopedLiveItems[FormatScopeKey(userScope, "*")]; sl != nil {
			live = sl
			scopedUsed = true
		}
	}
	if live == nil {
		live = g.liveItem
	}
	if (g.rev > since || regressed) && live != nil {
		out := cloneMap(live)
		out["rev"] = g.rev
		out["epoch"] = g.epoch
		out["reset"] = regressed
		out["changed"] = true
		if out["kind"] == "a2ui" {
			sid, _ := out["surfaceId"].(string)
			storageSid := sid
			if scopedUsed && userScope != nil {
				storageSid = FormatScopeKey(userScope, sid)
			}
			flist := g.a2uiFrames[storageSid]
			full := since == 0 || regressed || (len(flist) > 0 && since < flist[0].Rev)
			var picked []map[string]any
			for _, item := range flist {
				if full || item.Rev > since {
					picked = append(picked, item.Frame)
				}
			}
			framesOut := make([]any, 0, len(picked))
			merged := []any{}
			allAppend := !full && len(picked) > 0
			for _, f := range picked {
				framesOut = append(framesOut, f)
				if ap, _ := f["append"].(bool); !ap {
					allAppend = false
				}
				if ms, ok := f["messages"].([]any); ok {
					merged = append(merged, ms...)
				}
			}
			out["frames"] = framesOut
			out["append"] = allAppend
			if full {
				out["messages"] = g.a2uiHistory[storageSid]
			} else {
				out["messages"] = merged
			}
		}
		g.writeJSON(w, r, http.StatusOK, out)
		return
	}
	resp := map[string]any{
		"rev":     g.rev,
		"epoch":   g.epoch,
		"changed": false,
	}
	if regressed {
		resp["reset"] = true
	}
	g.writeJSON(w, r, http.StatusOK, resp)
}

func (g *Gateway) handleStream(w http.ResponseWriter, r *http.Request) {
	user, okAuth := g.resolveUser(w, r)
	if !okAuth {
		return
	}
	userScope := principalToScope(user)
	flusher, ok := w.(http.Flusher)
	if !ok {
		g.writeJSON(w, r, http.StatusInternalServerError, map[string]any{"ok": false})
		return
	}
	g.setCORS(w, r)
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.WriteHeader(http.StatusOK)

	g.mu.RLock()
	rev := g.rev
	initial := map[string]any{"rev": rev, "epoch": g.epoch, "changed": false}
	var live map[string]any
	if userScope != nil {
		live = g.scopedLiveItems[FormatScopeKey(userScope, "*")]
	}
	if live == nil {
		live = g.liveItem
	}
	if live != nil {
		initial = cloneMap(live)
		initial["rev"] = rev
		initial["epoch"] = g.epoch
		initial["changed"] = true
	}
	g.mu.RUnlock()

	raw, _ := json.Marshal(initial)
	_, _ = fmt.Fprintf(w, "id: %d\ndata: %s\n\n", rev, raw)
	flusher.Flush()

	cl := &sseClient{ch: make(chan []byte, 32), scope: userScope}
	g.sseMu.Lock()
	g.sseClients[cl] = struct{}{}
	g.sseMu.Unlock()
	defer func() {
		g.sseMu.Lock()
		delete(g.sseClients, cl)
		g.sseMu.Unlock()
	}()

	for {
		select {
		case <-r.Context().Done():
			return
		case msg := <-cl.ch:
			_, _ = w.Write(msg)
			flusher.Flush()
		}
	}
}

func (g *Gateway) handleAction(w http.ResponseWriter, r *http.Request) {
	user, okAuth := g.resolveUser(w, r)
	if !okAuth {
		return
	}
	raw, tooBig, err := g.readLimitedBody(r, 64*1024)
	if tooBig {
		g.writeJSON(w, r, http.StatusRequestEntityTooLarge, map[string]any{"ok": false})
		return
	}
	if err != nil {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	val, err := DecodeJSONGeneric(raw)
	act, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	kind, _ := act["kind"].(string)
	if !actionKindRe.MatchString(kind) {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{
			"ok":          false,
			"diagnostics": []map[string]any{{"rule": "sdui.gateway.action", "severity": "error"}},
		})
		return
	}
	popVerified := false
	var isolated map[string]any
	_, hasSig := act["clientSig"]
	if g.cfg.RequireActionPop || hasSig {
		sid, _ := act["sessionId"].(string)
		fh, _ := act["frameHash"].(string)
		nonce, _ := act["nonce"].(string)
		g.mu.RLock()
		regPub := g.sessions[sid]
		lastSeq := g.sessionSeq[sid]
		hasAnyKnown := len(g.knownHashes) > 0
		isKnownHash := g.knownHashes[fh]
		isSeenNonce := nonce != "" && g.seenNonces[nonce]
		g.mu.RUnlock()
		if regPub == "" {
			g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": "unknown session"})
			return
		}
		knownSnap := map[string]bool{}
		if hasAnyKnown {
			if isKnownHash {
				knownSnap[fh] = true
			} else {
				knownSnap["__none__"] = true
			}
		}
		nonceSnap := map[string]bool{}
		if isSeenNonce {
			nonceSnap[nonce] = true
		}
		if err := VerifySignedAction(act, regPub, knownSnap, lastSeq, nonceSnap, time.Now().UnixMilli()); err != nil {
			g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": err.Error(), "severity": "error"}},
			})
			return
		}
		g.mu.Lock()
		if nonce != "" && g.seenNonces[nonce] {
			g.mu.Unlock()
			g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": "sdui.action.replay", "severity": "error"}},
			})
			return
		}
		if aseq, ok := toInt(act["actionSeq"]); ok && sid != "" {
			if cur := g.sessionSeq[sid]; cur > 0 && aseq <= cur {
				g.mu.Unlock()
				g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{
					"ok":          false,
					"diagnostics": []map[string]any{{"rule": "sdui.action.replay", "severity": "error"}},
				})
				return
			}
			g.sessionSeq[sid] = aseq
		}
		if nonce != "" {
			g.seenNonces[nonce] = true
			g.seenNonceOrder = append(g.seenNonceOrder, nonce)
			for len(g.seenNonceOrder) > 4096 {
				old := g.seenNonceOrder[0]
				g.seenNonceOrder = g.seenNonceOrder[1:]
				delete(g.seenNonces, old)
			}
		}
		g.mu.Unlock()
		popVerified = true
		isolated = IsolateUntrustedActionData(act)
	}
	entry := map[string]any{
		"ts":          time.Now().UnixMilli(),
		"kind":        kind,
		"popVerified": popVerified,
	}
	if p, ok := act["platform"]; ok {
		entry["platform"] = p
	}
	if p, ok := act["payload"]; ok {
		entry["payload"] = p
	}
	if isolated != nil {
		entry["isolated"] = isolated
	}
	if user != nil {
		entry["user"] = user
	}
	g.mu.Lock()
	g.actions = append(g.actions, entry)
	if len(g.actions) > 100 {
		g.actions = g.actions[1:]
	}
	count := len(g.actions)
	hs := append([]ActionHandler{}, g.handlers[kind]...)
	hs = append(hs, g.handlers["*"]...)
	g.mu.Unlock()

	for _, fn := range hs {
		_ = fn(r.Context(), entry)
	}
	g.writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "popVerified": popVerified, "count": count})
}

func (g *Gateway) handleActions(w http.ResponseWriter, r *http.Request) {
	if g.cfg.DataPlaneOnly {
		g.writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false})
		return
	}
	if err := g.checkControlPlaneAuth(r, nil); err != nil {
		g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	clearFlag := r.URL.Query().Get("clear") == "1"
	g.mu.Lock()
	out := append([]map[string]any{}, g.actions...)
	if clearFlag {
		g.actions = nil
	}
	g.mu.Unlock()
	g.writeJSON(w, r, http.StatusOK, map[string]any{"actions": out})
}

func (g *Gateway) handleAdminKeyset(w http.ResponseWriter, r *http.Request) {
	if g.cfg.DataPlaneOnly {
		g.writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false})
		return
	}
	raw, tooBig, err := g.readLimitedBody(r, 256*1024)
	if err != nil || tooBig {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	if err := g.checkControlPlaneAuth(r, raw); err != nil {
		g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	val, err := DecodeJSONGeneric(raw)
	ks, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	g.mu.RLock()
	var lastVer int64
	if g.keyset != nil {
		lastVer, _ = toInt(g.keyset["keysetVersion"])
	}
	g.mu.RUnlock()
	if g.cfg.RootPublicKey == "" {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": "rootPublicKey not configured"})
		return
	}
	roots := []string{g.cfg.RootPublicKey}
	if err := VerifySignedKeyset(ks, roots, g.cfg.AppID, lastVer, time.Now().UnixMilli()); err != nil {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	g.mu.Lock()
	g.keyset = ks
	g.mu.Unlock()
	v, _ := toInt(ks["keysetVersion"])
	g.writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "keysetVersion": v})
}

func (g *Gateway) handleAdminEpochReset(w http.ResponseWriter, r *http.Request) {
	if g.cfg.DataPlaneOnly {
		g.writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false})
		return
	}
	raw, tooBig, err := g.readLimitedBody(r, 64*1024)
	if err != nil || tooBig {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	if err := g.checkControlPlaneAuth(r, raw); err != nil {
		g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	val, err := DecodeJSONGeneric(raw)
	reset, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	g.mu.RLock()
	var curEp int64
	if g.lastEpochReset != nil {
		curEp, _ = toInt(g.lastEpochReset["epochSeq"])
	}
	g.mu.RUnlock()
	if g.cfg.RootPublicKey == "" {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": "rootPublicKey not configured"})
		return
	}
	roots := []string{g.cfg.RootPublicKey}
	if err := VerifySignedEpochReset(reset, roots, g.cfg.AppID, curEp, time.Now().UnixMilli()); err != nil {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	epSeq, _ := toInt(reset["epochSeq"])
	newFloor, _ := toInt(reset["newSeqFloor"])
	g.mu.Lock()
	g.lastEpochReset = reset
	g.seqFloor = newFloor
	g.rev++
	rev := g.rev
	g.mu.Unlock()
	g.broadcast(map[string]any{
		"kind":       "epoch-reset",
		"epochReset": reset,
		"rev":        rev,
		"epoch":      g.epoch,
		"changed":    true,
	}, rev)
	g.writeJSON(w, r, http.StatusOK, map[string]any{"ok": true, "rev": rev, "epochSeq": epSeq, "seqFloor": newFloor})
}

func (g *Gateway) handlePublish(w http.ResponseWriter, r *http.Request) {
	if g.cfg.DataPlaneOnly {
		g.writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false})
		return
	}
	raw, tooBig, err := g.readLimitedBody(r, g.cfg.MaxBodyBytes)
	if tooBig {
		g.writeJSON(w, r, http.StatusRequestEntityTooLarge, map[string]any{
			"diagnostics": []map[string]any{{"rule": "sdui.gateway.body_too_large", "severity": "error"}},
		})
		return
	}
	if err != nil {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	if err := g.checkControlPlaneAuth(r, raw); err != nil {
		g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	val, err := DecodeJSONGeneric(raw)
	pub, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	var pubScope *SessionScope
	if sm, ok := pub["scope"].(map[string]any); ok {
		uid, _ := sm["userId"].(string)
		tid, _ := sm["tenantId"].(string)
		if uid != "" || tid != "" {
			pubScope = &SessionScope{UserID: uid, TenantID: tid}
		}
	} else {
		uid, _ := pub["targetUserId"].(string)
		tid, _ := pub["targetTenantId"].(string)
		if uid != "" || tid != "" {
			pubScope = &SessionScope{UserID: uid, TenantID: tid}
		}
	}
	kind, _ := pub["kind"].(string)
	if kind == "" {
		if _, hasMsgs := pub["messages"].([]any); hasMsgs {
			kind = "a2ui"
		} else {
			kind = "sdui"
		}
	}
	if kind == "a2ui" {
		status, body := g.acceptA2UIScoped(pub, pubScope)
		g.writeJSON(w, r, status, body)
		return
	}
	docName, _ := pub["doc"].(string)
	if !docIDRe.MatchString(docName) {
		docName = "home"
	}
	env, ok := pub["envelope"].(map[string]any)
	if !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	status, body := g.acceptSDUIScoped(docName, env, pubScope)
	g.writeJSON(w, r, status, body)
}

func (g *Gateway) acceptSDUI(docName string, env map[string]any) (int, map[string]any) {
	return g.acceptSDUIScoped(docName, env, nil)
}

func (g *Gateway) acceptSDUIScoped(docName string, env map[string]any, scope *SessionScope) (int, map[string]any) {
	ver, ok := toInt(env["sdui"])
	if !ok || (ver != 1 && ver != 2) {
		return http.StatusBadRequest, map[string]any{
			"ok":          false,
			"diagnostics": []map[string]any{{"rule": "sdui.version", "severity": "error"}},
		}
	}
	if g.cfg.AppID != "" {
		if a, _ := env["aud"].(string); a != g.cfg.AppID {
			return http.StatusBadRequest, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": "sdui.ctx.aud", "severity": "error"}},
			}
		}
	}
	if docID, ok := env["docId"].(string); ok && docID != docName {
		return http.StatusBadRequest, map[string]any{
			"ok":          false,
			"diagnostics": []map[string]any{{"rule": "sdui.ctx.doc", "severity": "error"}},
		}
	}
	if g.cfg.RequireSig {
		if err := VerifyEnvelope(env, g.cfg.PublicKey); err != nil {
			return http.StatusBadRequest, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": err.Error(), "severity": "error"}},
			}
		}
	}
	fHash, err := EnvelopeHash(env)
	if err != nil {
		return http.StatusBadRequest, map[string]any{"ok": false}
	}
	g.mu.Lock()
	if s, ok := toInt(env["seq"]); ok {
		if s < g.seqFloor {
			sf := g.seqFloor
			g.mu.Unlock()
			return http.StatusConflict, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": "sdui.env.rollback", "severity": "error", "expected": fmt.Sprintf(">= %d", sf)}},
			}
		}
		g.seqFloor = s + 1
	}
	storageKey := FormatScopeKey(scope, docName)
	g.docs[storageKey] = env
	g.knownHashes[fHash] = true
	g.rev++
	rev := g.rev
	item := map[string]any{
		"rev":       rev,
		"kind":      "sdui",
		"doc":       docName,
		"envelope":  env,
		"frameHash": fHash,
		"updatedAt": time.Now().UnixMilli(),
	}
	if scope != nil && (scope.UserID != "" || scope.TenantID != "") {
		g.scopedLiveItems[FormatScopeKey(scope, "*")] = item
	} else {
		g.liveItem = item
	}
	g.mu.Unlock()

	bcast := cloneMap(item)
	bcast["epoch"] = g.epoch
	bcast["changed"] = true
	g.broadcast(bcast, rev, scope)

	_, signed := env["sig"]
	return http.StatusOK, map[string]any{
		"ok":          true,
		"rev":         rev,
		"kind":        "sdui",
		"doc":         docName,
		"seq":         env["seq"],
		"frameHash":   fHash,
		"signed":      signed,
		"diagnostics": []any{},
	}
}

func (g *Gateway) acceptA2UI(pub map[string]any) (int, map[string]any) {
	return g.acceptA2UIScoped(pub, nil)
}

func (g *Gateway) acceptA2UIScoped(pub map[string]any, scope *SessionScope) (int, map[string]any) {
	msgs, ok := pub["messages"].([]any)
	if !ok || len(msgs) == 0 {
		return http.StatusBadRequest, map[string]any{
			"ok":          false,
			"diagnostics": []map[string]any{{"rule": "sdui.a2ui.messages", "severity": "error"}},
		}
	}
	sid, _ := pub["surfaceId"].(string)
	if sid == "" {
		sid = "agente"
	}
	appendMode, _ := pub["append"].(bool)
	ver, ok := toInt(pub["a2ui"])
	if !ok {
		ver = A2UIWireVersion
	}
	frame := map[string]any{
		"a2ui":      ver,
		"surfaceId": sid,
		"append":    appendMode,
		"messages":  msgs,
	}
	for _, k := range []string{"aud", "tenant", "sessionId", "seq", "notBefore", "notAfter", "prevHash", "snapshotHash", "sig"} {
		if v, exists := pub[k]; exists {
			frame[k] = v
		}
	}
	if g.cfg.AppID != "" {
		if a, _ := frame["aud"].(string); a != g.cfg.AppID {
			return http.StatusBadRequest, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": "sdui.ctx.aud", "severity": "error"}},
			}
		}
	}
	if g.cfg.RequireSig {
		if err := VerifyA2UIFrame(frame, g.cfg.PublicKey); err != nil {
			return http.StatusBadRequest, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": err.Error(), "severity": "error"}},
			}
		}
	}
	fHash, err := A2UIFrameHash(frame)
	if err != nil {
		return http.StatusBadRequest, map[string]any{"ok": false}
	}

	g.mu.Lock()
	if s, ok := toInt(frame["seq"]); ok {
		if s < g.seqFloor {
			g.mu.Unlock()
			return http.StatusConflict, map[string]any{
				"ok":          false,
				"diagnostics": []map[string]any{{"rule": "sdui.env.rollback", "severity": "error"}},
			}
		}
	}
	storageSid := FormatScopeKey(scope, sid)
	if ver >= 2 && appendMode {
		if ph, exists := frame["prevHash"]; exists {
			wantPrev := g.a2uiLastHash[storageSid]
			gotPrev, _ := ph.(string)
			if wantPrev != "" && gotPrev != wantPrev {
				g.mu.Unlock()
				return http.StatusConflict, map[string]any{
					"ok":          false,
					"diagnostics": []map[string]any{{"rule": "sdui.a2ui.chain_broken", "severity": "error"}},
				}
			}
		}
	}
	if s, ok := toInt(frame["seq"]); ok {
		g.seqFloor = s + 1
	}
	var snapshot []any
	if appendMode {
		snapshot = append(append([]any{}, g.a2uiHistory[storageSid]...), msgs...)
	} else {
		snapshot = append([]any{}, msgs...)
		g.a2uiFrames[storageSid] = nil
	}
	g.a2uiHistory[storageSid] = snapshot
	g.a2uiLastHash[storageSid] = fHash
	g.knownHashes[fHash] = true
	g.rev++
	rev := g.rev
	g.a2uiFrames[storageSid] = append(g.a2uiFrames[storageSid], StoredFrame{Rev: rev, Frame: frame})
	item := map[string]any{
		"rev":              rev,
		"kind":             "a2ui",
		"a2ui":             ver,
		"surfaceId":        sid,
		"append":           appendMode,
		"messages":         msgs,
		"snapshotMessages": snapshot,
		"seq":              frame["seq"],
		"frameHash":        fHash,
		"frame":            frame,
		"updatedAt":        time.Now().UnixMilli(),
	}
	if scope != nil && (scope.UserID != "" || scope.TenantID != "") {
		g.scopedLiveItems[FormatScopeKey(scope, "*")] = item
	} else {
		g.liveItem = item
	}
	g.mu.Unlock()

	bcast := cloneMap(item)
	bcast["epoch"] = g.epoch
	bcast["frames"] = []any{frame}
	bcast["changed"] = true
	g.broadcast(bcast, rev, scope)

	_, signed := frame["sig"]
	return http.StatusOK, map[string]any{
		"ok":          true,
		"rev":         rev,
		"seq":         frame["seq"],
		"frameHash":   fHash,
		"signed":      signed,
		"kind":        "a2ui",
		"surfaceId":   sid,
		"diagnostics": []any{},
	}
}

func (g *Gateway) handleMCP(w http.ResponseWriter, r *http.Request) {
	if g.cfg.DataPlaneOnly {
		g.writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false})
		return
	}
	raw, tooBig, err := g.readLimitedBody(r, g.cfg.MaxBodyBytes)
	if err != nil || tooBig {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}
	if err := g.checkControlPlaneAuth(r, raw); err != nil {
		g.writeJSON(w, r, http.StatusUnauthorized, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	val, err := DecodeJSONGeneric(raw)
	msg, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"jsonrpc": "2.0", "id": nil, "error": map[string]any{"code": -32700, "message": "Parse error"}})
		return
	}
	method, _ := msg["method"].(string)
	id := msg["id"]
	switch method {
	case "initialize":
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"result": map[string]any{
				"protocolVersion": "2025-03-26",
				"serverInfo":      map[string]any{"name": "elur-sdui-go", "version": strconv.Itoa(SDUIVersion)},
				"capabilities": map[string]any{
					"tools":     map[string]any{},
					"resources": map[string]any{},
					"prompts":   map[string]any{},
				},
			},
		})
	case "ping":
		g.writeJSON(w, r, http.StatusOK, map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{}})
	case "tools/list":
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"result": map[string]any{
				"tools": []map[string]any{
					{"name": "sdui_actions", "description": "List recent client actions"},
					{"name": "sdui_publish", "description": "Publish signed SDUI envelope"},
					{"name": "a2ui_publish", "description": "Publish signed A2UI frame"},
				},
			},
		})
	case "resources/list":
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"result": map[string]any{
				"resources": []map[string]any{
					{"uri": "elur://surfaces", "name": "surfaces", "mimeType": "application/json"},
					{"uri": "elur://actions/recent", "name": "actions", "mimeType": "application/json"},
				},
			},
		})
	case "prompts/list":
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"result": map[string]any{
				"prompts": []map[string]any{
					{"name": "design_screen", "description": "Design a responsive and accessible A2UI v1.0 surface"},
					{"name": "build_form", "description": "Build an A2UI v1.0 form with @checks and @path bindings"},
					{"name": "patch_data", "description": "Emit an O(1) updateDataModel patch without remount"},
				},
			},
		})
	case "prompts/get":
		params, _ := msg["params"].(map[string]any)
		pname, _ := params["name"].(string)
		text := "Generate a flat A2UI v1.0 surface with camelCase style keys and >=44px touch targets."
		if pname == "build_form" {
			text = "Use A2UI v1.0 with @path bindings on inputs and validate with @checks."
		} else if pname == "patch_data" {
			text = "Emit updateDataModel with append:true and chained prevHash for O(1) updates."
		}
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"result": map[string]any{
				"messages": []map[string]any{
					{"role": "user", "content": map[string]any{"type": "text", "text": text}},
				},
			},
		})
	default:
		g.writeJSON(w, r, http.StatusOK, map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"error":   map[string]any{"code": -32601, "message": "method not found: " + method},
		})
	}
}
