package elursdui

import (
	"bytes"
	"crypto/ed25519"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestInteropA2A_AGUI_AndTelemetry(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	signer := NewEd25519Signer("go-f4", priv)
	gw := NewGateway(Config{
		AppID:      "com.elur.go.f4",
		Signer:     signer,
		PublicKey:  signer.PublicKey(),
		RequireSig: true,
		AuthToken:  "go-secret",
	})
	ts := httptest.NewServer(gw.Handler())
	defer ts.Close()

	// 1. A2A Agent Card (/.well-known/agent.json)
	resp, err := http.Get(ts.URL + "/.well-known/agent.json")
	if err != nil {
		t.Fatalf("GET agent.json: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("agent.json status=%d", resp.StatusCode)
	}
	var card map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&card); err != nil {
		t.Fatalf("decode agent.json: %v", err)
	}
	ui, _ := card["ui"].(map[string]any)
	if ui == nil {
		t.Fatalf("missing ui block in agent card")
	}

	// 2. AG-UI -> A2UI v1.0 con propagación W3C traceparent
	inTP := "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
	payload := map[string]any{
		"surfaceId": "copilot",
		"events": []map[string]any{
			{"type": "RUN_STARTED"},
			{"type": "TEXT_MESSAGE_CONTENT", "delta": "Hola desde Go AG-UI"},
			{"type": "RUN_FINISHED"},
		},
	}
	raw, _ := json.Marshal(payload)
	req, _ := http.NewRequest(http.MethodPost, ts.URL+"/interop/ag-ui", bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer go-secret")
	req.Header.Set("traceparent", inTP)

	agResp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("POST /interop/ag-ui: %v", err)
	}
	defer agResp.Body.Close()
	if agResp.StatusCode != http.StatusOK {
		t.Fatalf("ag-ui status=%d", agResp.StatusCode)
	}
	gotTP := agResp.Header.Get("traceparent")
	if !strings.Contains(gotTP, "4bf92f3577b34da6a3ce929d0e0e4736") {
		t.Fatalf("traceparent did not propagate traceId: %q", gotTP)
	}

	// 3. Metrics endpoint
	mResp, err := http.Get(ts.URL + "/metrics")
	if err != nil {
		t.Fatalf("GET /metrics: %v", err)
	}
	defer mResp.Body.Close()
	var mBody map[string]any
	if err := json.NewDecoder(mResp.Body).Decode(&mBody); err != nil {
		t.Fatalf("decode metrics: %v", err)
	}
	metrics, _ := mBody["metrics"].(map[string]any)
	if metrics == nil || metrics["publishCount"] == float64(0) {
		t.Fatalf("expected publishCount >= 1, got %v", mBody)
	}
}
