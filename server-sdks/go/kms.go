package elursdui

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
)

// KMSSignerFunc adapta cualquier proveedor KMS/HSM (AWS KMS, GCP Cloud KMS,
// Azure Key Vault, PKCS#11) a la interfaz `Signer` sin exponer la llave privada.
type KMSSignerFunc struct {
	kid       string
	publicKey string
	signFn    func(payload []byte) ([]byte, error)
}

func NewKMSSigner(kid, publicKey string, signFn func(payload []byte) ([]byte, error)) *KMSSignerFunc {
	return &KMSSignerFunc{kid: kid, publicKey: publicKey, signFn: signFn}
}

func (k *KMSSignerFunc) KID() string       { return k.kid }
func (k *KMSSignerFunc) PublicKey() string { return k.publicKey }

func (k *KMSSignerFunc) Sign(payload string) (SduiSig, error) {
	if k.signFn == nil {
		return SduiSig{}, errors.New("KMS signFn is nil")
	}
	sigBytes, err := k.signFn([]byte(payload))
	if err != nil {
		return SduiSig{}, err
	}
	if len(sigBytes) != 64 {
		return SduiSig{}, fmt.Errorf("KMS returned invalid Ed25519 signature length: %d", len(sigBytes))
	}
	return SduiSig{
		Alg: "ed25519",
		Kid: k.kid,
		Key: k.publicKey,
		Sig: base64.RawURLEncoding.EncodeToString(sigBytes),
	}, nil
}

// VaultTransitSigner firma payloads Ed25519 contra HashiCorp Vault Transit
// (`/v1/<mount>/sign/<keyName>`) usando únicamente net/http estándar.
type VaultTransitSigner struct {
	Endpoint  string
	Token     string
	Mount     string
	KeyName   string
	Namespace string
	Kid       string
	PubKey    string
	Client    *http.Client
}

func (v *VaultTransitSigner) KID() string       { return v.Kid }
func (v *VaultTransitSigner) PublicKey() string { return v.PubKey }

func (v *VaultTransitSigner) Sign(payload string) (SduiSig, error) {
	mount := strings.Trim(v.Mount, "/")
	if mount == "" {
		mount = "transit"
	}
	url := strings.TrimRight(v.Endpoint, "/") + "/v1/" + mount + "/sign/" + v.KeyName
	body, _ := json.Marshal(map[string]string{
		"input": base64.StdEncoding.EncodeToString([]byte(payload)),
	})
	req, err := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return SduiSig{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Vault-Token", v.Token)
	if v.Namespace != "" {
		req.Header.Set("X-Vault-Namespace", v.Namespace)
	}
	client := v.Client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return SduiSig{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return SduiSig{}, fmt.Errorf("vault transit sign HTTP %d", resp.StatusCode)
	}
	var parsed struct {
		Data struct {
			Signature string `json:"signature"`
		} `json:"data"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&parsed); err != nil {
		return SduiSig{}, err
	}
	parts := strings.Split(parsed.Data.Signature, ":")
	rawB64 := parts[len(parts)-1]
	sigBytes, err := base64.StdEncoding.DecodeString(rawB64)
	if err != nil {
		return SduiSig{}, err
	}
	if len(sigBytes) != 64 {
		return SduiSig{}, fmt.Errorf("vault transit invalid Ed25519 length: %d", len(sigBytes))
	}
	return SduiSig{
		Alg: "ed25519",
		Kid: v.Kid,
		Key: v.PubKey,
		Sig: base64.RawURLEncoding.EncodeToString(sigBytes),
	}, nil
}
