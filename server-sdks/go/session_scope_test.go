package elursdui

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestMultiUserSessionIsolation(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatalf("keygen: %v", err)
	}
	signer := NewEd25519Signer("app", priv)
	var seenUsers []string
	gw := NewGateway(Config{
		AppID:           "com.elur.gomulti",
		Signer:          signer,
		RequireSig:      true,
		RequireUserAuth: true,
		AuthenticateUser: func(r *http.Request) (*UserPrincipal, error) {
			switch r.Header.Get("Authorization") {
			case "Bearer juan":
				return &UserPrincipal{UserID: "juan", TenantID: "t1"}, nil
			case "Bearer maria":
				return &UserPrincipal{UserID: "maria", TenantID: "t1"}, nil
			default:
				return nil, nil
			}
		},
	})
	gw.OnAction("a2ui.action", func(_ context.Context, entry map[string]any) error {
		if u, ok := entry["user"].(*UserPrincipal); ok && u != nil {
			seenUsers = append(seenUsers, u.TenantID+":"+u.UserID)
		}
		return nil
	})

	// Unauthenticated Data Plane -> 401
	rec := httptest.NewRecorder()
	gw.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/poll", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauth /poll, got %d", rec.Code)
	}

	ctx := context.Background()
	_, _, err = gw.PublishA2UIScoped(ctx, "home", []any{
		map[string]any{"version": "1.0", "createSurface": map[string]any{"surfaceId": "home", "dataModel": map[string]any{"owner": "Juan"}}},
	}, false, &SessionScope{TenantID: "t1", UserID: "juan"})
	if err != nil {
		t.Fatalf("publish juan: %v", err)
	}
	_, _, err = gw.PublishA2UIScoped(ctx, "home", []any{
		map[string]any{"version": "1.0", "createSurface": map[string]any{"surfaceId": "home", "dataModel": map[string]any{"owner": "Maria"}}},
	}, false, &SessionScope{TenantID: "t1", UserID: "maria"})
	if err != nil {
		t.Fatalf("publish maria: %v", err)
	}

	// Poll Juan
	recJ := httptest.NewRecorder()
	reqJ := httptest.NewRequest(http.MethodGet, "/poll?surfaceId=home", nil)
	reqJ.Header.Set("Authorization", "Bearer juan")
	gw.Handler().ServeHTTP(recJ, reqJ)
	if recJ.Code != http.StatusOK || !strings.Contains(recJ.Body.String(), "Juan") || strings.Contains(recJ.Body.String(), "Maria") {
		t.Fatalf("isolated poll juan failed (%d): %s", recJ.Code, recJ.Body.String())
	}

	// Poll Maria
	recM := httptest.NewRecorder()
	reqM := httptest.NewRequest(http.MethodGet, "/poll?surfaceId=home", nil)
	reqM.Header.Set("Authorization", "Bearer maria")
	gw.Handler().ServeHTTP(recM, reqM)
	if recM.Code != http.StatusOK || !strings.Contains(recM.Body.String(), "Maria") || strings.Contains(recM.Body.String(), "Juan") {
		t.Fatalf("isolated poll maria failed (%d): %s", recM.Code, recM.Body.String())
	}

	// Action delivers authenticated user
	body, _ := json.Marshal(map[string]any{"kind": "a2ui.action", "payload": map[string]any{"name": "save"}})
	recA := httptest.NewRecorder()
	reqA := httptest.NewRequest(http.MethodPost, "/action", bytes.NewReader(body))
	reqA.Header.Set("Authorization", "Bearer maria")
	gw.Handler().ServeHTTP(recA, reqA)
	if recA.Code != http.StatusOK || len(seenUsers) != 1 || seenUsers[0] != "t1:maria" {
		t.Fatalf("action user failed (%d): seen=%v", recA.Code, seenUsers)
	}

	// SEC-02: Maria cannot access Juan's private surface via raw u: scope key
	recIdor := httptest.NewRecorder()
	reqIdor := httptest.NewRequest(http.MethodGet, "/poll?surfaceId=u:t1:juan:home", nil)
	reqIdor.Header.Set("Authorization", "Bearer maria")
	gw.Handler().ServeHTTP(recIdor, reqIdor)
	if recIdor.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on IDOR surfaceId, got %d (%s)", recIdor.Code, recIdor.Body.String())
	}

	// SEC-06: POST /session rejects overwriting existing sessionId with different key
	sBody1, _ := json.Marshal(map[string]any{"sessionId": "sess-9999", "devicePubKey": strings.Repeat("a", 43)})
	recS1 := httptest.NewRecorder()
	reqS1 := httptest.NewRequest(http.MethodPost, "/session", bytes.NewReader(sBody1))
	reqS1.Header.Set("Authorization", "Bearer juan")
	gw.Handler().ServeHTTP(recS1, reqS1)
	if recS1.Code != http.StatusOK {
		t.Fatalf("expected 200 on initial session, got %d", recS1.Code)
	}
	sBody2, _ := json.Marshal(map[string]any{"sessionId": "sess-9999", "devicePubKey": strings.Repeat("b", 43)})
	recS2 := httptest.NewRecorder()
	reqS2 := httptest.NewRequest(http.MethodPost, "/session", bytes.NewReader(sBody2))
	reqS2.Header.Set("Authorization", "Bearer maria")
	gw.Handler().ServeHTTP(recS2, reqS2)
	if recS2.Code != http.StatusConflict {
		t.Fatalf("expected 409 on session overwrite, got %d", recS2.Code)
	}
}
