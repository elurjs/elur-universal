package elursdui

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const (
	SDUIVersion       = 2
	A2UIWireVersion   = 2
	GatewayVersion    = 1
	IRVersion         = 10
	DomainEnvelopeV2  = "elur.sdui.envelope.v2\x00"
	DomainA2UIFrameV2 = "elur.a2ui.frame.v2\x00"
	DomainActionV1    = "elur.action.v1\x00"
	DomainKeysetV1    = "elur.keyset.v1\x00"
	DomainDelegation  = "elur.delegation.v1\x00"
	DomainEpochReset  = "elur.epoch.reset.v1\x00"
)

type SduiSig struct {
	Alg   string `json:"alg"`
	Key   string `json:"key"`
	Kid   string `json:"kid,omitempty"`
	Sig   string `json:"sig"`
	Chain []any  `json:"chain,omitempty"`
}

// Signer decouples signing from on-disk PEM files (KMS/HSM/Vault/local).
type Signer interface {
	KID() string
	PublicKey() string
	Sign(payload string) (SduiSig, error)
}

type Ed25519Signer struct {
	kid  string
	priv ed25519.PrivateKey
	pubX string
}

func NewEd25519Signer(kid string, priv ed25519.PrivateKey) *Ed25519Signer {
	pub := priv.Public().(ed25519.PublicKey)
	return &Ed25519Signer{
		kid:  kid,
		priv: priv,
		pubX: base64.RawURLEncoding.EncodeToString(pub),
	}
}

func GenerateEd25519Signer(kid string) (*Ed25519Signer, error) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return NewEd25519Signer(kid, priv), nil
}

func NewEd25519SignerFromPEM(kid string, pemBytes []byte) (*Ed25519Signer, error) {
	block, _ := pem.Decode(pemBytes)
	if block == nil {
		return nil, errors.New("invalid PEM block")
	}
	key, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return nil, err
	}
	priv, ok := key.(ed25519.PrivateKey)
	if !ok {
		return nil, errors.New("PEM key is not Ed25519")
	}
	return NewEd25519Signer(kid, priv), nil
}

func (s *Ed25519Signer) KID() string       { return s.kid }
func (s *Ed25519Signer) PublicKey() string { return s.pubX }
func (s *Ed25519Signer) Sign(payload string) (SduiSig, error) {
	raw := ed25519.Sign(s.priv, []byte(payload))
	return SduiSig{
		Alg: "ed25519",
		Kid: s.kid,
		Key: s.pubX,
		Sig: base64.RawURLEncoding.EncodeToString(raw),
	}, nil
}

func SHA256Base64URL(s string) string {
	sum := sha256.Sum256([]byte(s))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func VerifyEd25519(payload string, sig SduiSig) bool {
	if sig.Alg != "ed25519" || sig.Key == "" || sig.Sig == "" {
		return false
	}
	pub, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(sig.Key, "="))
	if err != nil || len(pub) != ed25519.PublicKeySize {
		return false
	}
	rawSig, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(sig.Sig, "="))
	if err != nil || len(rawSig) != ed25519.SignatureSize {
		return false
	}
	return ed25519.Verify(ed25519.PublicKey(pub), []byte(payload), rawSig)
}

func toInt(v any) (int64, bool) {
	switch x := v.(type) {
	case json.Number:
		n, err := x.Int64()
		if err == nil {
			return n, true
		}
		f, err := x.Float64()
		if err == nil && math.Floor(f) == f {
			return int64(f), true
		}
		return 0, false
	case float64:
		if math.IsNaN(x) || math.IsInf(x, 0) || math.Floor(x) != x {
			return 0, false
		}
		return int64(x), true
	case int:
		return int64(x), true
	case int64:
		return x, true
	default:
		return 0, false
	}
}

func extractSig(m map[string]any, field string) (SduiSig, bool) {
	raw, ok := m[field]
	if !ok || raw == nil {
		return SduiSig{}, false
	}
	sm, ok := raw.(map[string]any)
	if !ok {
		return SduiSig{}, false
	}
	var s SduiSig
	if v, ok := sm["alg"].(string); ok {
		s.Alg = v
	}
	if v, ok := sm["key"].(string); ok {
		s.Key = v
	}
	if v, ok := sm["kid"].(string); ok {
		s.Kid = v
	}
	if v, ok := sm["sig"].(string); ok {
		s.Sig = v
	}
	if v, ok := sm["chain"].([]any); ok {
		s.Chain = v
	}
	return s, true
}

func omitField(m map[string]any, omit string) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		if k != omit {
			out[k] = v
		}
	}
	return out
}

// SigPayload computes the canonical signed payload for an SDUI envelope.
func SigPayload(env map[string]any) (string, error) {
	canon, err := JCSStringify(omitField(env, "sig"))
	if err != nil {
		return "", err
	}
	ver, ok := toInt(env["sdui"])
	if !ok {
		ver = 1
	}
	if ver >= 2 {
		return DomainEnvelopeV2 + canon, nil
	}
	return canon, nil
}

// EnvelopeHash returns the SHA-256 base64url digest of SigPayload(env).
func EnvelopeHash(env map[string]any) (string, error) {
	p, err := SigPayload(env)
	if err != nil {
		return "", err
	}
	return SHA256Base64URL(p), nil
}

// A2UISigPayload computes the canonical signed payload for a SignedA2uiFrame.
func A2UISigPayload(frame map[string]any) (string, error) {
	ver, ok := toInt(frame["a2ui"])
	if !ok {
		ver = 1
	}
	appendFlag, _ := frame["append"].(bool)
	obj := map[string]any{
		"a2ui":      ver,
		"surfaceId": frame["surfaceId"],
		"append":    appendFlag,
		"messages":  frame["messages"],
	}
	if v, exists := frame["seq"]; exists && v != nil {
		obj["seq"] = v
	}
	if v, exists := frame["notAfter"]; exists && v != nil {
		obj["notAfter"] = v
	}
	if ver >= 2 {
		for _, k := range []string{"aud", "tenant", "sessionId", "notBefore", "snapshotHash"} {
			if v, exists := frame[k]; exists && v != nil {
				obj[k] = v
			}
		}
		if v, exists := frame["prevHash"]; exists {
			obj["prevHash"] = v
		}
	}
	canon, err := JCSStringify(obj)
	if err != nil {
		return "", err
	}
	if ver >= 2 {
		return DomainA2UIFrameV2 + canon, nil
	}
	return canon, nil
}

// A2UIFrameHash returns the SHA-256 base64url digest of A2UISigPayload(frame).
func A2UIFrameHash(frame map[string]any) (string, error) {
	p, err := A2UISigPayload(frame)
	if err != nil {
		return "", err
	}
	return SHA256Base64URL(p), nil
}

func KeysetSigPayload(ks map[string]any) (string, error) {
	canon, err := JCSStringify(omitField(ks, "sigs"))
	if err != nil {
		return "", err
	}
	return DomainKeysetV1 + canon, nil
}

func DelegationSigPayload(tok map[string]any) (string, error) {
	canon, err := JCSStringify(omitField(tok, "sig"))
	if err != nil {
		return "", err
	}
	return DomainDelegation + canon, nil
}

func EpochResetSigPayload(reset map[string]any) (string, error) {
	canon, err := JCSStringify(omitField(reset, "sig"))
	if err != nil {
		return "", err
	}
	return DomainEpochReset + canon, nil
}

func ActionSigPayload(act map[string]any) (string, error) {
	canon, err := JCSStringify(omitField(act, "clientSig"))
	if err != nil {
		return "", err
	}
	return DomainActionV1 + canon, nil
}

func VerifyEnvelope(env map[string]any, expectedPub string) error {
	sig, ok := extractSig(env, "sig")
	if !ok {
		return errors.New("sdui.sig.absent")
	}
	if expectedPub != "" && sig.Key != expectedPub {
		return errors.New("sdui.sig.untrusted")
	}
	payload, err := SigPayload(env)
	if err != nil {
		return err
	}
	if !VerifyEd25519(payload, sig) {
		return errors.New("sdui.sig.invalid")
	}
	return nil
}

func VerifyA2UIFrame(frame map[string]any, expectedPub string) error {
	sig, ok := extractSig(frame, "sig")
	if !ok {
		return errors.New("sdui.sig.absent")
	}
	if expectedPub != "" && sig.Key != expectedPub {
		return errors.New("sdui.sig.untrusted")
	}
	payload, err := A2UISigPayload(frame)
	if err != nil {
		return err
	}
	if !VerifyEd25519(payload, sig) {
		return errors.New("sdui.sig.invalid")
	}
	return nil
}

func VerifySignedKeyset(ks map[string]any, rootKeys []string, expectedAud string, lastVer int64, nowMs int64) error {
	ver, ok := toInt(ks["keysetVersion"])
	if !ok || ver < 1 {
		return errors.New("sdui.keyset.shape")
	}
	if lastVer > 0 && ver <= lastVer {
		return errors.New("sdui.keyset.rollback")
	}
	if expectedAud != "" {
		if a, _ := ks["aud"].(string); a != expectedAud {
			return errors.New("sdui.ctx.aud")
		}
	}
	if exp, ok := toInt(ks["expiresAt"]); ok && nowMs > exp {
		return errors.New("sdui.keyset.expired")
	}
	sigsRaw, ok := ks["sigs"].([]any)
	if !ok || len(sigsRaw) == 0 {
		return errors.New("sdui.keyset.threshold")
	}
	if len(rootKeys) == 0 {
		return errors.New("sdui.keyset.threshold")
	}
	payload, err := KeysetSigPayload(ks)
	if err != nil {
		return err
	}
	rootSet := map[string]bool{}
	for _, rk := range rootKeys {
		rootSet[rk] = true
	}
	for _, sr := range sigsRaw {
		sm, ok := sr.(map[string]any)
		if !ok {
			continue
		}
		sig, _ := extractSig(map[string]any{"s": sm}, "s")
		if !rootSet[sig.Key] {
			continue
		}
		if VerifyEd25519(payload, sig) {
			return nil
		}
	}
	return errors.New("sdui.keyset.threshold")
}

func VerifySignedEpochReset(reset map[string]any, rootKeys []string, expectedAud string, curEpochSeq int64, nowMs int64) error {
	if t, _ := reset["type"].(string); t != "epoch-reset" {
		return errors.New("sdui.epoch.shape")
	}
	epSeq, ok := toInt(reset["epochSeq"])
	if !ok || epSeq < 1 {
		return errors.New("sdui.epoch.shape")
	}
	if epSeq <= curEpochSeq {
		return errors.New("sdui.epoch.rollback")
	}
	if expectedAud != "" {
		if a, _ := reset["aud"].(string); a != expectedAud {
			return errors.New("sdui.ctx.aud")
		}
	}
	if nA, ok := toInt(reset["notAfter"]); ok && nowMs > nA {
		return errors.New("sdui.env.expired")
	}
	sig, ok := extractSig(reset, "sig")
	if !ok {
		return errors.New("sdui.sig.absent")
	}
	if len(rootKeys) == 0 {
		return errors.New("sdui.sig.untrusted")
	}
	matched := false
	for _, rk := range rootKeys {
		if rk == sig.Key {
			matched = true
			break
		}
	}
	if !matched {
		return errors.New("sdui.sig.untrusted")
	}
	payload, err := EpochResetSigPayload(reset)
	if err != nil {
		return err
	}
	if !VerifyEd25519(payload, sig) {
		return errors.New("sdui.sig.invalid")
	}
	return nil
}

func VerifySignedAction(act map[string]any, sessionPub string, knownHashes map[string]bool, lastSeq int64, seenNonces map[string]bool, nowMs int64) error {
	sig, ok := extractSig(act, "clientSig")
	if !ok {
		return errors.New("sdui.action.sig.absent")
	}
	if sessionPub == "" || sig.Key != sessionPub {
		return errors.New("sdui.sig.untrusted")
	}
	ts, ok := toInt(act["ts"])
	if !ok || math.Abs(float64(nowMs-ts)) > 5*60*1000 {
		return errors.New("sdui.action.expired")
	}
	aseq, ok := toInt(act["actionSeq"])
	if !ok || aseq < 1 || (lastSeq > 0 && aseq <= lastSeq) {
		return errors.New("sdui.action.replay")
	}
	nonce, _ := act["nonce"].(string)
	if len(nonce) < 8 || (seenNonces != nil && seenNonces[nonce]) {
		return errors.New("sdui.action.replay")
	}
	fh, _ := act["frameHash"].(string)
	if len(knownHashes) > 0 && !knownHashes[fh] {
		return errors.New("sdui.action.wysiwys")
	}
	payload, err := ActionSigPayload(act)
	if err != nil {
		return err
	}
	if !VerifyEd25519(payload, sig) {
		return errors.New("sdui.action.sig.invalid")
	}
	return nil
}

// IsolateUntrustedActionData separates verified context from untrusted free-text
// paths listed in untrustedInputPaths (ADR-0228 §S6).
func IsolateUntrustedActionData(act map[string]any) map[string]any {
	payload, _ := act["payload"].(map[string]any)
	pathsRaw, _ := act["untrustedInputPaths"].([]any)
	untrusted := map[string]any{}
	sysPayload := cloneMap(payload)
	for _, pr := range pathsRaw {
		ptr, ok := pr.(string)
		if !ok || ptr == "" {
			continue
		}
		if val, found := readAndDeletePtr(sysPayload, ptr); found {
			untrusted[ptr] = val
		}
	}
	return map[string]any{
		"verifiedContext": map[string]any{
			"sessionId":     act["sessionId"],
			"surfaceId":     act["surfaceId"],
			"frameHash":     act["frameHash"],
			"actionSeq":     act["actionSeq"],
			"ts":            act["ts"],
			"kind":          act["kind"],
			"platform":      act["platform"],
			"systemPayload": sysPayload,
		},
		"untrustedUserData": untrusted,
	}
}

func cloneMap(src map[string]any) map[string]any {
	if src == nil {
		return map[string]any{}
	}
	b, _ := json.Marshal(src)
	var dst map[string]any
	_ = json.Unmarshal(b, &dst)
	if dst == nil {
		return map[string]any{}
	}
	return dst
}

func readAndDeletePtr(m map[string]any, ptr string) (any, bool) {
	clean := strings.TrimPrefix(ptr, "/")
	if clean == "" {
		return nil, false
	}
	parts := strings.Split(clean, "/")
	cur := m
	for i := 0; i < len(parts)-1; i++ {
		tok := strings.ReplaceAll(strings.ReplaceAll(parts[i], "~1", "/"), "~0", "~")
		next, ok := cur[tok].(map[string]any)
		if !ok {
			return nil, false
		}
		cur = next
	}
	leaf := strings.ReplaceAll(strings.ReplaceAll(parts[len(parts)-1], "~1", "/"), "~0", "~")
	val, ok := cur[leaf]
	if ok {
		delete(cur, leaf)
	}
	return val, ok
}

// ComputeContentDigest returns RFC 9530 sha-256 content-digest header value.
func ComputeContentDigest(body string) string {
	return fmt.Sprintf("sha-256=:%s:", SHA256Base64URL(body))
}

var compRe = regexp.MustCompile(`"([^"]+)"`)

// VerifyRFC9421 verifies an Ed25519 RFC 9421 signed HTTP request.
func VerifyRFC9421(method, path, authority, body string, headers map[string]string, trusted map[string]string, nowSec int64) (string, error) {
	lower := map[string]string{}
	for k, v := range headers {
		lower[strings.ToLower(k)] = strings.TrimSpace(v)
	}
	sigInput := lower["signature-input"]
	sigHdr := lower["signature"]
	if sigInput == "" || sigHdr == "" {
		return "", errors.New("missing Signature-Input / Signature")
	}
	eq := strings.IndexByte(sigInput, '=')
	if eq <= 0 {
		return "", errors.New("malformed Signature-Input")
	}
	label := strings.TrimSpace(sigInput[:eq])
	rest := strings.TrimSpace(sigInput[eq+1:])
	closeIdx := strings.IndexByte(rest, ')')
	if !strings.HasPrefix(rest, "(") || closeIdx < 0 {
		return "", errors.New("malformed Signature-Input list")
	}
	inner := rest[1:closeIdx]
	rawParams := rest[closeIdx+1:]
	matches := compRe.FindAllStringSubmatch(inner, -1)
	comps := make([]string, 0, len(matches))
	hasMethod, hasPath, hasDigest := false, false, false
	for _, m := range matches {
		comps = append(comps, m[1])
		switch m[1] {
		case "@method":
			hasMethod = true
		case "@path":
			hasPath = true
		case "content-digest":
			hasDigest = true
		}
	}
	if !hasMethod || !hasPath || !hasDigest {
		return "", errors.New("missing required RFC 9421 components")
	}
	if lower["content-digest"] != ComputeContentDigest(body) {
		return "", errors.New("content-digest mismatch")
	}
	var keyid, alg string
	var created, expires int64
	for _, p := range strings.Split(rawParams, ";")[1:] {
		peq := strings.IndexByte(p, '=')
		if peq <= 0 {
			continue
		}
		k := strings.TrimSpace(p[:peq])
		v := strings.Trim(strings.TrimSpace(p[peq+1:]), `"`)
		switch k {
		case "keyid":
			keyid = v
		case "alg":
			alg = v
		case "created":
			created, _ = strconv.ParseInt(v, 10, 64)
		case "expires":
			expires, _ = strconv.ParseInt(v, 10, 64)
		}
	}
	if keyid == "" || (alg != "" && alg != "ed25519") {
		return "", errors.New("invalid keyid or alg")
	}
	if nowSec == 0 {
		nowSec = time.Now().Unix()
	}
	if created <= 0 {
		return "", errors.New("RFC 9421 missing required created parameter")
	}
	if math.Abs(float64(nowSec-created)) > 300 {
		return "", errors.New("RFC 9421 created outside window")
	}
	if expires > 0 && nowSec > expires {
		return "", errors.New("RFC 9421 signature expired")
	}
	pub, ok := trusted[keyid]
	if !ok {
		return "", errors.New("untrusted RFC 9421 keyid")
	}
	prefix := label + "=:"
	idx := strings.Index(sigHdr, prefix)
	if idx < 0 {
		return "", errors.New("signature label missing")
	}
	tail := sigHdr[idx+len(prefix):]
	end := strings.IndexByte(tail, ':')
	if end < 0 {
		return "", errors.New("signature byte-sequence delimiter missing")
	}
	sigB64 := tail[:end]

	var lines []string
	var quoted []string
	for _, c := range comps {
		quoted = append(quoted, `"`+c+`"`)
		val := ""
		switch c {
		case "@method":
			val = strings.ToUpper(method)
		case "@path":
			val = path
		case "@authority":
			val = authority
			if val == "" {
				val = lower["host"]
			}
		default:
			val = lower[strings.ToLower(c)]
		}
		lines = append(lines, fmt.Sprintf(`"%s": %s`, c, val))
	}
	lines = append(lines, fmt.Sprintf(`"@signature-params": (%s)%s`, strings.Join(quoted, " "), rawParams))
	base := strings.Join(lines, "\n")
	if !VerifyEd25519(base, SduiSig{Alg: "ed25519", Kid: keyid, Key: pub, Sig: sigB64}) {
		return "", errors.New("invalid RFC 9421 Ed25519 signature")
	}
	return keyid, nil
}
