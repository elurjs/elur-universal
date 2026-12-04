package elursdui

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
)

var traceparentRe = regexp.MustCompile(`^[0-9a-f]{2}-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$`)

// PropagateTraceparent genera un span hijo W3C Trace Context preservando el
// trace-id entrante si la cabecera es válida (ADR-0238 §E2).
func PropagateTraceparent(incoming string) string {
	traceID := ""
	flags := "01"
	if m := traceparentRe.FindStringSubmatch(strings.TrimSpace(strings.ToLower(incoming))); m != nil {
		if m[1] != "00000000000000000000000000000000" && m[2] != "0000000000000000" {
			traceID = m[1]
			flags = m[3]
		}
	}
	if traceID == "" {
		var b [16]byte
		_, _ = rand.Read(b[:])
		traceID = hex.EncodeToString(b[:])
	}
	var span [8]byte
	_, _ = rand.Read(span[:])
	return "00-" + traceID + "-" + hex.EncodeToString(span[:]) + "-" + flags
}

// GatewayMetrics mantiene contadores thread-safe compatibles con OpenTelemetry.
type GatewayMetrics struct {
	publishCount atomic.Int64
	patchO1Count atomic.Int64
	remountCount atomic.Int64
	rejectMu     sync.Mutex
	rejects      map[string]int64
}

func newGatewayMetrics() *GatewayMetrics {
	return &GatewayMetrics{rejects: map[string]int64{}}
}

func (m *GatewayMetrics) RecordPublish() { m.publishCount.Add(1) }
func (m *GatewayMetrics) RecordPatchO1() { m.publishCount.Add(1); m.patchO1Count.Add(1) }
func (m *GatewayMetrics) RecordRemount() { m.publishCount.Add(1); m.remountCount.Add(1) }

func (m *GatewayMetrics) RecordReject(rule string) {
	m.rejectMu.Lock()
	m.rejects[rule]++
	m.rejectMu.Unlock()
}

func (m *GatewayMetrics) Snapshot(activeClients int) map[string]any {
	m.rejectMu.Lock()
	rejCopy := make(map[string]int64, len(m.rejects))
	for k, v := range m.rejects {
		rejCopy[k] = v
	}
	m.rejectMu.Unlock()
	return map[string]any{
		"publishCount":  m.publishCount.Load(),
		"patchO1Count":  m.patchO1Count.Load(),
		"remountCount":  m.remountCount.Load(),
		"activeClients": activeClients,
		"rejectsByRule": rejCopy,
	}
}

func (g *Gateway) handleMetrics(w http.ResponseWriter, r *http.Request) {
	g.sseMu.Lock()
	n := len(g.sseClients)
	g.sseMu.Unlock()
	g.writeJSON(w, r, http.StatusOK, map[string]any{
		"ok":      true,
		"metrics": g.metrics.Snapshot(n),
	})
}
