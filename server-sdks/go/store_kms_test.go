package elursdui

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
)

func TestFileStorePersistenceAndKMSSigners(t *testing.T) {
	ctx := context.Background()
	dir := t.TempDir()
	path := filepath.Join(dir, "sdui-state.json")

	fs1 := NewFileStore(path)
	if err := fs1.Set(ctx, "doc:home", `{"sdui":2}`); err != nil {
		t.Fatalf("FileStore.Set: %v", err)
	}
	fs2 := NewFileStore(path)
	val, ok, err := fs2.Get(ctx, "doc:home")
	if err != nil || !ok || val != `{"sdui":2}` {
		t.Fatalf("FileStore reload failed: val=%q ok=%v err=%v", val, ok, err)
	}
	if err := fs2.Delete(ctx, "doc:home"); err != nil {
		t.Fatalf("FileStore.Delete: %v", err)
	}
	if _, ok, _ := fs2.Get(ctx, "doc:home"); ok {
		t.Fatalf("expected deleted key to be absent")
	}

	// KMSSignerFunc + VaultTransitSigner
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatalf("GenerateKey: %v", err)
	}
	pubX := base64.RawURLEncoding.EncodeToString(pub)

	kmsSigner := NewKMSSigner("aws-go-1", pubX, func(payload []byte) ([]byte, error) {
		return ed25519.Sign(priv, payload), nil
	})
	sig, err := kmsSigner.Sign("elur.sdui.envelope.v2\x00{\"sdui\":2}")
	if err != nil {
		t.Fatalf("KMSSigner.Sign: %v", err)
	}
	if !VerifyEd25519("elur.sdui.envelope.v2\x00{\"sdui\":2}", sig) {
		t.Fatalf("KMSSigner signature failed verification")
	}

	vaultSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Vault-Token") != "vtok" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		var req struct {
			Input string `json:"input"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		msg, _ := base64.StdEncoding.DecodeString(req.Input)
		s := ed25519.Sign(priv, msg)
		_ = json.NewEncoder(w).Encode(map[string]any{
			"data": map[string]string{
				"signature": "vault:v1:" + base64.StdEncoding.EncodeToString(s),
			},
		})
	}))
	defer vaultSrv.Close()

	vs := &VaultTransitSigner{
		Endpoint: vaultSrv.URL,
		Token:    "vtok",
		KeyName:  "elur-key",
		Kid:      "vault-go-1",
		PubKey:   pubX,
	}
	vSig, err := vs.Sign("elur.sdui.envelope.v2\x00{\"sdui\":2}")
	if err != nil {
		t.Fatalf("VaultTransitSigner.Sign: %v", err)
	}
	if !VerifyEd25519("elur.sdui.envelope.v2\x00{\"sdui\":2}", vSig) {
		t.Fatalf("VaultTransitSigner signature failed verification")
	}
}
