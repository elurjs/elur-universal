package elursdui

import (
	"fmt"
	"net/http"
	"strings"
)

const A2UIBasicCatalogV1 = "https://a2ui.org/specification/v1_0/basic_catalog.json"

// BuildA2AAgentCard genera una A2A Agent Card estándar (/.well-known/agent.json)
// declarando soporte para A2UI v1.0 y Elur SDUI v2 (ADR-0238 §E1).
func BuildA2AAgentCard(name, baseURL string) map[string]any {
	base := strings.TrimRight(baseURL, "/")
	if name == "" {
		name = "elur-sdui-go-agent"
	}
	return map[string]any{
		"name":        name,
		"description": "Agente nativo Elur Universal (Go SDK) con UI verificada criptográficamente (SDUI v2 / A2UI v1.0)",
		"url":         base,
		"version":     "1.0.0",
		"capabilities": map[string]any{
			"streaming":              true,
			"pushNotifications":      true,
			"stateTransitionHistory": true,
			"extensions": []map[string]any{
				{"uri": "urn:elur:ui:a2ui:1.0", "description": "A2UI v1.0 firmado + hash-chain"},
				{"uri": "urn:elur:ui:sdui:2.0", "description": "Elur SDUI Envelope v2 + RFC 8785 JCS"},
			},
		},
		"ui": map[string]any{
			"extensions":   []string{"a2ui/1.0", "elur-sdui/2.0"},
			"catalogs":     []string{A2UIBasicCatalogV1},
			"mcpEndpoint":  base + "/mcp",
			"aguiEndpoint": base + "/interop/ag-ui",
		},
	}
}

// TranslateAGUIEvent convierte un evento AG-UI (RUN_STARTED, TEXT_MESSAGE_*,
// TOOL_CALL_*, STATE_SNAPSHOT, STATE_DELTA, CUSTOM, RUN_FINISHED, RUN_ERROR)
// en mensajes A2UI v1.0 listos para publicar firmados (ADR-0238 §E1).
func TranslateAGUIEvent(surfaceID string, ev map[string]any, initialized bool) ([]any, bool) {
	out := []any{}
	if !initialized {
		initialized = true
		out = append(out,
			map[string]any{
				"version": "1.0",
				"createSurface": map[string]any{
					"surfaceId": surfaceID,
					"catalogId": A2UIBasicCatalogV1,
				},
			},
			map[string]any{
				"version": "1.0",
				"updateComponents": map[string]any{
					"surfaceId": surfaceID,
					"components": []map[string]any{
						{"id": "root", "component": "Column", "children": []string{"agui_status", "agui_body", "agui_tool"}},
						{"id": "agui_status", "component": "Text", "text": map[string]any{"path": "/status"}, "variant": "caption"},
						{"id": "agui_body", "component": "Text", "text": map[string]any{"path": "/latestMessage"}},
						{"id": "agui_tool", "component": "Text", "text": map[string]any{"path": "/activeTool"}, "variant": "caption"},
					},
				},
			},
		)
	}
	evType, _ := ev["type"].(string)
	switch evType {
	case "RUN_STARTED":
		out = append(out, map[string]any{
			"version":         "1.0",
			"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/status", "value": "running"},
		})
	case "TEXT_MESSAGE_CONTENT":
		delta, _ := ev["delta"].(string)
		out = append(out, map[string]any{
			"version":         "1.0",
			"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/latestMessage", "value": delta},
		})
	case "TOOL_CALL_START":
		toolName, _ := ev["toolCallName"].(string)
		out = append(out, map[string]any{
			"version":         "1.0",
			"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/activeTool", "value": fmt.Sprintf("Tool: %s", toolName)},
		})
	case "TOOL_CALL_END":
		out = append(out, map[string]any{
			"version":         "1.0",
			"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/activeTool", "value": ""},
		})
	case "STATE_SNAPSHOT":
		out = append(out, map[string]any{
			"version":         "1.0",
			"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/state", "value": ev["snapshot"]},
		})
	case "STATE_DELTA":
		if list, ok := ev["delta"].([]any); ok {
			for _, item := range list {
				op, ok := item.(map[string]any)
				if !ok {
					continue
				}
				p, _ := op["path"].(string)
				if !strings.HasPrefix(p, "/") {
					p = "/" + p
				}
				val := op["value"]
				if op["op"] == "remove" {
					val = nil
				}
				out = append(out, map[string]any{
					"version":         "1.0",
					"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/state" + p, "value": val},
				})
			}
		}
	case "RUN_FINISHED":
		out = append(out, map[string]any{
			"version":         "1.0",
			"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/status", "value": "done"},
		})
	case "RUN_ERROR":
		msg, _ := ev["message"].(string)
		out = append(out, map[string]any{
			"version":         "1.0",
			"updateDataModel": map[string]any{"surfaceId": surfaceID, "path": "/status", "value": "error: " + msg},
		})
	}
	return out, initialized
}

func (g *Gateway) handleAgentCard(w http.ResponseWriter, r *http.Request) {
	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	baseURL := fmt.Sprintf("%s://%s", scheme, r.Host)
	g.writeJSON(w, r, http.StatusOK, BuildA2AAgentCard(g.cfg.AppID, baseURL))
}

func (g *Gateway) handleAGUI(w http.ResponseWriter, r *http.Request) {
	if g.cfg.DataPlaneOnly {
		g.writeJSON(w, r, http.StatusForbidden, map[string]any{"ok": false, "error": "control plane disabled"})
		return
	}
	raw, tooBig, err := g.readLimitedBody(r, g.cfg.MaxBodyBytes)
	if tooBig {
		g.writeJSON(w, r, http.StatusRequestEntityTooLarge, map[string]any{"ok": false})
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
	body, ok := val.(map[string]any)
	if err != nil || !ok {
		g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": "invalid JSON"})
		return
	}
	sid, _ := body["surfaceId"].(string)
	if sid == "" {
		sid = "agui"
	}
	g.mu.RLock()
	inited := len(g.a2uiHistory[sid]) > 0
	g.mu.RUnlock()

	var events []map[string]any
	if list, ok := body["events"].([]any); ok {
		for _, item := range list {
			if m, ok := item.(map[string]any); ok {
				events = append(events, m)
			}
		}
	} else if ev, ok := body["event"].(map[string]any); ok {
		events = append(events, ev)
	}

	msgs := []any{}
	appendMode := inited
	for _, ev := range events {
		part, nowInit := TranslateAGUIEvent(sid, ev, inited)
		inited = nowInit
		msgs = append(msgs, part...)
	}
	tp := PropagateTraceparent(r.Header.Get("traceparent"))
	w.Header().Set("traceparent", tp)

	var rev int64
	var fh string
	if len(msgs) > 0 {
		rev, fh, err = g.PublishA2UI(r.Context(), sid, msgs, appendMode)
		if err != nil {
			g.metrics.RecordReject("sdui.interop.agui")
			g.writeJSON(w, r, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		if appendMode {
			g.metrics.RecordPatchO1()
		} else {
			g.metrics.RecordRemount()
		}
	}
	g.writeJSON(w, r, http.StatusOK, map[string]any{
		"ok":            true,
		"surfaceId":     sid,
		"messagesCount": len(msgs),
		"rev":           rev,
		"frameHash":     fh,
		"traceparent":   tp,
	})
}
