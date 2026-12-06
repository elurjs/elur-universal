"""SDUI_GATEWAY_VERSION 1 server runtime for Python (stdlib HTTP + ASGI adapter)."""

from __future__ import annotations

import copy
import hmac
import json
import os
import queue
import re
import secrets
import threading
import time
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Mapping
from urllib.parse import parse_qs, urlparse

from .crypto import (
    A2UI_WIRE_VERSION,
    GATEWAY_VERSION,
    IR_VERSION,
    SDUI_VERSION,
    Signer,
    a2ui_frame_hash,
    a2ui_sig_payload,
    envelope_hash,
    isolate_untrusted_action_data,
    parse_public_key_b64u,
    sig_payload,
    verify_a2ui_frame,
    verify_envelope,
    verify_rfc9421,
    verify_signed_action,
    verify_signed_epoch_reset,
    verify_signed_keyset,
)

_DOC_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")
_ACTION_KIND_RE = re.compile(r"^[A-Za-z0-9_.:-]{1,64}$")

ActionHandler = Callable[[dict[str, Any]], None]


def _random_epoch() -> str:
    return f"{int(time.time() * 1000):x}-{secrets.token_hex(6)}"


@dataclass
class GatewayConfig:
    app_id: str = ""
    public_key: str = ""
    root_public_key: str = ""
    require_sig: bool = False
    signer: Signer | None = None
    auth_token: str = ""
    publish_publishers: dict[str, str] = field(default_factory=dict)
    data_plane_only: bool = False
    require_action_pop: bool = False
    cors_origins: list[str] = field(default_factory=list)
    allow_any_cors: bool = True
    max_body_bytes: int = 1024 * 1024


class Gateway:
    """In-memory, thread-safe SDUI/A2UI v2 Gateway implementing SDUI_GATEWAY_VERSION 1."""

    def __init__(self, cfg: GatewayConfig | None = None) -> None:
        self.cfg = cfg or GatewayConfig()
        if self.cfg.max_body_bytes < 4096:
            self.cfg.max_body_bytes = 1024 * 1024
        self._public_key = parse_public_key_b64u(self.cfg.public_key)
        if not self._public_key and self.cfg.signer is not None:
            self._public_key = self.cfg.signer.public_key
        self._root_public_key = (
            parse_public_key_b64u(self.cfg.root_public_key) or self._public_key
        )
        self._publishers: dict[str, str] = {
            k: parse_public_key_b64u(v) for k, v in self.cfg.publish_publishers.items()
        }
        if self.cfg.signer is not None and self.cfg.signer.kid not in self._publishers:
            self._publishers[self.cfg.signer.kid] = self.cfg.signer.public_key
        elif self._public_key and "app" not in self._publishers:
            self._publishers["app"] = self._public_key

        self._lock = threading.RLock()
        self._epoch = _random_epoch()
        self._epoch_seq = 0
        self._rev = 0
        self._seq_floor = 1
        self._docs: dict[str, dict[str, Any]] = {}
        self._a2ui_frames: dict[str, list[tuple[int, dict[str, Any]]]] = {}
        self._a2ui_last_hash: dict[str, str] = {}
        self._live_item: dict[str, Any] | None = None
        self._actions: list[dict[str, Any]] = []
        self._keyset: dict[str, Any] | None = None
        self._keyset_version = 0
        self._sessions: dict[str, str] = {}
        self._session_seq: dict[str, int] = {}
        self._seen_nonces: set[str] = set()
        self._known_hashes: set[str] = set()
        self._handlers: dict[str, list[ActionHandler]] = {}

        self._sse_lock = threading.Lock()
        self._sse_clients: set[queue.Queue[bytes]] = set()

    def on_action(self, kind: str, fn: ActionHandler) -> None:
        with self._lock:
            self._handlers.setdefault(kind, []).append(fn)

    def publish_a2ui(
        self, surface_id: str, messages: list[Any], append: bool = False
    ) -> tuple[int, str]:
        with self._lock:
            seq = self._seq_floor
            prev_hash = self._a2ui_last_hash.get(surface_id) if append else None
        frame: dict[str, Any] = {
            "a2ui": A2UI_WIRE_VERSION,
            "surfaceId": surface_id,
            "append": append,
            "messages": messages,
            "seq": seq,
            "prevHash": prev_hash,
        }
        if self.cfg.app_id:
            frame["aud"] = self.cfg.app_id
        if self.cfg.signer is not None:
            frame["sig"] = self.cfg.signer.sign(a2ui_sig_payload(frame)).to_dict()
        status, body = self._accept_a2ui(frame)
        if status != 200:
            raise RuntimeError(f"publish_a2ui failed ({status}): {body}")
        return int(body["rev"]), str(body["frameHash"])

    def publish_data_patch(
        self, surface_id: str, patches: Mapping[str, Any]
    ) -> tuple[int, str]:
        msgs = []
        for k, v in patches.items():
            path = k if k.startswith("/") else f"/{k}"
            msgs.append(
                {
                    "version": "1.0",
                    "updateDataModel": {
                        "surfaceId": surface_id,
                        "path": path,
                        "value": v,
                    },
                }
            )
        return self.publish_a2ui(surface_id, msgs, append=True)

    def publish_envelope(self, doc_id: str, env: Mapping[str, Any]) -> tuple[int, str]:
        with self._lock:
            seq = self._seq_floor
        cp = copy.deepcopy(dict(env))
        cp.setdefault("sdui", SDUI_VERSION)
        cp.setdefault("docId", doc_id)
        if self.cfg.app_id:
            cp.setdefault("aud", self.cfg.app_id)
        cp.setdefault("seq", seq)
        cp.setdefault("etag", f"{doc_id}@{cp['seq']}")
        if self.cfg.signer is not None and "sig" not in cp:
            cp["sig"] = self.cfg.signer.sign(sig_payload(cp)).to_dict()
        status, body = self._accept_sdui(doc_id, cp)
        if status != 200:
            raise RuntimeError(f"publish_envelope failed ({status}): {body}")
        return int(body["rev"]), str(body["frameHash"])

    def _broadcast(self, payload: dict[str, Any], rev: int) -> None:
        raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        msg = f"id: {rev}\ndata: ".encode("utf-8") + raw + b"\n\n"
        with self._sse_lock:
            dead: list[queue.Queue[bytes]] = []
            for q in self._sse_clients:
                try:
                    q.put_nowait(msg)
                except queue.Full:
                    dead.append(q)
            for q in dead:
                self._sse_clients.discard(q)

    def _cors_headers(self, req_headers: Mapping[str, str]) -> dict[str, str]:
        origin = req_headers.get("origin", "")
        allow_origin = "*"
        if not self.cfg.allow_any_cors and self.cfg.cors_origins:
            allow_origin = origin if origin in self.cfg.cors_origins else self.cfg.cors_origins[0]
        elif origin:
            allow_origin = origin
        return {
            "Access-Control-Allow-Origin": allow_origin,
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": (
                "Content-Type, Authorization, Signature, Signature-Input, Content-Digest, Last-Event-ID"
            ),
        }

    def _check_control_auth(
        self, method: str, path: str, body_text: str, headers: Mapping[str, str]
    ) -> tuple[bool, str]:
        if self.cfg.data_plane_only:
            return False, "control plane disabled (data_plane_only)"
        needs_auth = bool(self.cfg.auth_token or self.cfg.publish_publishers)
        if not needs_auth:
            return True, ""
        auth = headers.get("authorization", "")
        if self.cfg.auth_token and auth.startswith("Bearer "):
            tok = auth[len("Bearer ") :].strip()
            if hmac.compare_digest(tok, self.cfg.auth_token):
                return True, ""
        if headers.get("signature-input") and headers.get("signature") and self._publishers:
            kid, err = verify_rfc9421(
                method, path, headers.get("host", ""), body_text, headers, self._publishers
            )
            if err is None and kid:
                return True, ""
        return False, "unauthorized control plane request"

    def _accept_sdui(self, doc_id: str, env: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if not _DOC_ID_RE.match(doc_id):
            return 400, {"ok": False, "error": "invalid doc id"}
        sdui_ver = env.get("sdui")
        if sdui_ver not in (1, 2):
            return 400, {"ok": False, "error": "unsupported sdui version"}
        doc_obj = env.get("doc")
        if not isinstance(doc_obj, dict) or not isinstance(doc_obj.get("root"), dict):
            return 400, {"ok": False, "error": "missing doc.root"}
        if env.get("docId") is not None and env.get("docId") != doc_id:
            return 400, {"ok": False, "error": "sdui.ctx.docId mismatch"}
        if self.cfg.app_id and env.get("aud") is not None and env.get("aud") != self.cfg.app_id:
            return 400, {"ok": False, "error": "sdui.ctx.aud mismatch"}
        if self.cfg.require_sig or "sig" in env:
            err = verify_envelope(env, self._public_key)
            if err:
                return 400, {"ok": False, "error": err}

        seq = env.get("seq")
        with self._lock:
            if isinstance(seq, int) and not isinstance(seq, bool):
                if seq < self._seq_floor:
                    return 409, {
                        "ok": False,
                        "error": "sdui.replay.rollback",
                        "seqFloor": self._seq_floor,
                    }
                self._seq_floor = seq + 1
            fh = envelope_hash(env)
            self._rev += 1
            rev = self._rev
            self._docs[doc_id] = copy.deepcopy(env)
            self._known_hashes.add(fh)
            self._live_item = {"kind": "sdui", "doc": doc_id, "envelope": copy.deepcopy(env)}
        self._broadcast({"kind": "sdui", "rev": rev, "doc": doc_id, "frameHash": fh}, rev)
        return 200, {"ok": True, "rev": rev, "frameHash": fh, "seqFloor": self._seq_floor}

    def _accept_a2ui(self, frame: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        surface_id = frame.get("surfaceId")
        if not isinstance(surface_id, str) or not _DOC_ID_RE.match(surface_id):
            return 400, {"ok": False, "error": "invalid surfaceId"}
        if frame.get("a2ui") not in (1, 2):
            return 400, {"ok": False, "error": "unsupported a2ui wire version"}
        if not isinstance(frame.get("messages"), list):
            return 400, {"ok": False, "error": "messages must be array"}
        if self.cfg.app_id and frame.get("aud") is not None and frame.get("aud") != self.cfg.app_id:
            return 400, {"ok": False, "error": "sdui.ctx.aud mismatch"}
        if self.cfg.require_sig or "sig" in frame:
            err = verify_a2ui_frame(frame, self._public_key)
            if err:
                return 400, {"ok": False, "error": err}

        seq = frame.get("seq")
        append_flag = bool(frame.get("append", False))
        with self._lock:
            if isinstance(seq, int) and not isinstance(seq, bool):
                if seq < self._seq_floor:
                    return 409, {
                        "ok": False,
                        "error": "sdui.replay.rollback",
                        "seqFloor": self._seq_floor,
                    }
            if append_flag and surface_id in self._a2ui_last_hash:
                if frame.get("prevHash") != self._a2ui_last_hash[surface_id]:
                    return 409, {
                        "ok": False,
                        "error": "sdui.a2ui.prevHash_mismatch",
                        "expectedPrevHash": self._a2ui_last_hash[surface_id],
                    }
            if isinstance(seq, int) and not isinstance(seq, bool):
                self._seq_floor = seq + 1
            fh = a2ui_frame_hash(frame)
            self._rev += 1
            rev = self._rev
            stored = copy.deepcopy(frame)
            if not append_flag:
                self._a2ui_frames[surface_id] = [(rev, stored)]
            else:
                self._a2ui_frames.setdefault(surface_id, []).append((rev, stored))
            self._a2ui_last_hash[surface_id] = fh
            self._known_hashes.add(fh)
            self._live_item = {"kind": "a2ui", "surfaceId": surface_id, "frame": stored}
        self._broadcast(
            {"kind": "a2ui", "rev": rev, "surfaceId": surface_id, "frameHash": fh, "frame": stored},
            rev,
        )
        return 200, {"ok": True, "rev": rev, "frameHash": fh, "seqFloor": self._seq_floor}

    def handle_request(
        self,
        method: str,
        raw_path: str,
        headers: Mapping[str, str],
        body_bytes: bytes,
    ) -> tuple[int, dict[str, str], bytes]:
        """Pure HTTP dispatcher usable by stdlib HTTPServer, ASGI (FastAPI/Starlette), or tests."""
        lower_hdrs = {k.lower(): v for k, v in headers.items()}
        resp_hdrs = self._cors_headers(lower_hdrs)
        parsed = urlparse(raw_path)
        path = parsed.path or "/"
        qs = parse_qs(parsed.query)

        def json_resp(status: int, obj: Any) -> tuple[int, dict[str, str], bytes]:
            hdrs = {**resp_hdrs, "Content-Type": "application/json; charset=utf-8"}
            return status, hdrs, json.dumps(obj, separators=(",", ":")).encode("utf-8")

        if method == "OPTIONS":
            return 204, resp_hdrs, b""

        if len(body_bytes) > self.cfg.max_body_bytes:
            return json_resp(413, {"ok": False, "error": "payload too large"})

        body_text = body_bytes.decode("utf-8", errors="replace") if body_bytes else ""

        if method == "GET" and path in ("/", "/healthz"):
            with self._lock:
                return json_resp(
                    200,
                    {
                        "ok": True,
                        "spec": f"SDUI_GATEWAY_VERSION {GATEWAY_VERSION}",
                        "sdk": "elur-sdui-server-python",
                        "rev": self._rev,
                        "epoch": self._epoch,
                        "seqFloor": self._seq_floor,
                        "docs": sorted(self._docs.keys()),
                    },
                )

        if method == "GET" and path == "/keyset.json":
            with self._lock:
                if self._keyset is None:
                    return json_resp(404, {"ok": False, "error": "no keyset"})
                return json_resp(200, self._keyset)

        if method == "GET" and path == "/poll":
            since_raw = (qs.get("since") or ["0"])[0]
            since = int(since_raw) if since_raw.isdigit() else 0
            with self._lock:
                if since >= self._rev:
                    return json_resp(
                        200, {"changed": False, "rev": self._rev, "epoch": self._epoch}
                    )
                delta_frames: list[dict[str, Any]] = []
                for entries in self._a2ui_frames.values():
                    for frev, frm in entries:
                        if frev > since:
                            delta_frames.append(frm)
                if delta_frames:
                    is_append = all(bool(f.get("append", False)) for f in delta_frames)
                    return json_resp(
                        200,
                        {
                            "changed": True,
                            "rev": self._rev,
                            "epoch": self._epoch,
                            "append": is_append,
                            "frames": delta_frames,
                        },
                    )
                return json_resp(
                    200,
                    {
                        "changed": True,
                        "rev": self._rev,
                        "epoch": self._epoch,
                        "append": False,
                        "item": self._live_item,
                    },
                )

        if method == "GET" and path == "/actions":
            ok, err = self._check_control_auth(method, path, body_text, lower_hdrs)
            if not ok:
                return json_resp(401, {"ok": False, "error": err})
            with self._lock:
                return json_resp(200, {"ok": True, "actions": list(self._actions)})

        if method == "POST" and path == "/serve":
            try:
                req = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"ok": False, "error": "invalid json"})
            doc_id = str(req.get("doc") or "home")
            profile = req.get("profile") or {}
            if isinstance(profile, dict):
                ir = profile.get("ir")
                if isinstance(ir, int) and ir > IR_VERSION:
                    return json_resp(
                        409, {"ok": False, "error": f"unsupported future ir={ir}"}
                    )
            with self._lock:
                env = self._docs.get(doc_id)
                rev = self._rev
            if env is None:
                return json_resp(404, {"ok": False, "error": f"doc '{doc_id}' not found"})
            req_etag = req.get("etag")
            if isinstance(req_etag, str) and req_etag and req_etag == env.get("etag"):
                return 304, resp_hdrs, b""
            return json_resp(200, {"mode": "live", "rev": rev, "envelope": env})

        if method == "POST" and path == "/publish":
            ok, err = self._check_control_auth(method, path, body_text, lower_hdrs)
            if not ok:
                return json_resp(401, {"ok": False, "error": err})
            try:
                req = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"ok": False, "error": "invalid json"})
            if not isinstance(req, dict):
                return json_resp(400, {"ok": False, "error": "body must be object"})
            kind = req.get("kind")
            if kind == "sdui":
                doc_id = str(req.get("doc") or "home")
                env = req.get("envelope")
                if not isinstance(env, dict):
                    return json_resp(400, {"ok": False, "error": "missing envelope"})
                st, out = self._accept_sdui(doc_id, env)
                return json_resp(st, out)
            if kind == "a2ui":
                frame = {k: v for k, v in req.items() if k != "kind"}
                st, out = self._accept_a2ui(frame)
                return json_resp(st, out)
            return json_resp(400, {"ok": False, "error": "unknown publish kind"})

        if method == "POST" and path == "/session":
            try:
                req = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"ok": False, "error": "invalid json"})
            sid = req.get("sessionId")
            pub = req.get("devicePubKey")
            if not isinstance(sid, str) or not sid or not isinstance(pub, str) or not pub:
                return json_resp(400, {"ok": False, "error": "missing sessionId or devicePubKey"})
            with self._lock:
                self._sessions[sid] = parse_public_key_b64u(pub)
            return json_resp(200, {"ok": True, "sessionId": sid})

        if method == "POST" and path == "/action":
            try:
                act = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"ok": False, "error": "invalid json"})
            if not isinstance(act, dict):
                return json_resp(400, {"ok": False, "error": "invalid action"})
            kind = act.get("kind")
            if not isinstance(kind, str) or not _ACTION_KIND_RE.match(kind):
                return json_resp(400, {"ok": False, "error": "invalid action kind"})

            pop_verified = False
            if "clientSig" in act or self.cfg.require_action_pop:
                sid = act.get("sessionId")
                if not isinstance(sid, str) or not sid:
                    return json_resp(400, {"ok": False, "error": "missing sessionId"})
                with self._lock:
                    sess_pub = self._sessions.get(sid, "")
                    last_seq = self._session_seq.get(sid, 0)
                    err = verify_signed_action(
                        act, sess_pub, self._known_hashes, last_seq, self._seen_nonces
                    )
                    if err:
                        st = 409 if err == "sdui.action.replay" else 400
                        return json_resp(st, {"ok": False, "error": err})
                    self._session_seq[sid] = int(act["actionSeq"])
                    self._seen_nonces.add(str(act["nonce"]))
                    pop_verified = True

            isolated = isolate_untrusted_action_data(act)
            entry = {
                "kind": kind,
                "ts": act.get("ts") or int(time.time() * 1000),
                "popVerified": pop_verified,
                "action": act,
                "isolated": isolated,
            }
            with self._lock:
                self._actions.append(entry)
                handlers = list(self._handlers.get(kind, [])) + list(self._handlers.get("*", []))
            for fn in handlers:
                fn(entry)
            return json_resp(200, {"ok": True, "popVerified": pop_verified, "isolated": isolated})

        if method == "POST" and path == "/admin/keyset":
            ok, err = self._check_control_auth(method, path, body_text, lower_hdrs)
            if not ok:
                return json_resp(401, {"ok": False, "error": err})
            try:
                ks = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"ok": False, "error": "invalid json"})
            root_keys = [self._root_public_key] if self._root_public_key else []
            with self._lock:
                verr = verify_signed_keyset(ks, root_keys, self.cfg.app_id, self._keyset_version)
                if verr:
                    return json_resp(400, {"ok": False, "error": verr})
                self._keyset = ks
                self._keyset_version = int(ks["keysetVersion"])
            return json_resp(200, {"ok": True, "keysetVersion": self._keyset_version})

        if method == "POST" and path == "/admin/epoch-reset":
            ok, err = self._check_control_auth(method, path, body_text, lower_hdrs)
            if not ok:
                return json_resp(401, {"ok": False, "error": err})
            try:
                er = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"ok": False, "error": "invalid json"})
            root_keys = [self._root_public_key] if self._root_public_key else []
            with self._lock:
                verr = verify_signed_epoch_reset(er, root_keys, self.cfg.app_id, self._epoch_seq)
                if verr:
                    return json_resp(400, {"ok": False, "error": verr})
                self._epoch_seq = int(er["epochSeq"])
                self._seq_floor = int(er.get("newSeqFloor", 1))
                self._epoch = _random_epoch()
            return json_resp(
                200, {"ok": True, "epoch": self._epoch, "seqFloor": self._seq_floor}
            )

        if method == "POST" and path == "/mcp":
            ok, err = self._check_control_auth(method, path, body_text, lower_hdrs)
            if not ok:
                return json_resp(401, {"ok": False, "error": err})
            try:
                rpc = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "Parse error"}})
            rpc_id = rpc.get("id")
            rpc_method = rpc.get("method")
            params = rpc.get("params") or {}
            if rpc_method == "initialize":
                return json_resp(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "result": {
                            "protocolVersion": "2025-03-26",
                            "serverInfo": {"name": "elur-sdui-server-python", "version": "0.4.4"},
                            "capabilities": {"tools": {}, "resources": {}, "prompts": {}},
                        },
                    },
                )
            if rpc_method == "tools/list":
                return json_resp(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "result": {
                            "tools": [
                                {"name": "sdui_publish_a2ui", "description": "Publish A2UI v2 frame", "inputSchema": {"type": "object"}},
                                {"name": "sdui_patch_data", "description": "Patch A2UI dataModel O(1)", "inputSchema": {"type": "object"}},
                                {"name": "sdui_get_actions", "description": "List isolated user actions", "inputSchema": {"type": "object"}},
                            ]
                        },
                    },
                )
            if rpc_method == "tools/call":
                tname = params.get("name")
                targs = params.get("arguments") or {}
                if tname == "sdui_publish_a2ui":
                    rev, fh = self.publish_a2ui(
                        str(targs.get("surfaceId", "main")),
                        list(targs.get("messages", [])),
                        bool(targs.get("append", False)),
                    )
                    res = {"ok": True, "rev": rev, "frameHash": fh}
                elif tname == "sdui_patch_data":
                    rev, fh = self.publish_data_patch(
                        str(targs.get("surfaceId", "main")),
                        dict(targs.get("patches", {})),
                    )
                    res = {"ok": True, "rev": rev, "frameHash": fh}
                elif tname == "sdui_get_actions":
                    with self._lock:
                        res = {"actions": list(self._actions)}
                else:
                    return json_resp(
                        200,
                        {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": -32601, "message": f"unknown tool {tname}"}},
                    )
                return json_resp(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "result": {"content": [{"type": "text", "text": json.dumps(res)}]},
                    },
                )
            if rpc_method == "resources/list":
                with self._lock:
                    docs = sorted(self._docs.keys())
                return json_resp(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "result": {
                            "resources": [
                                {"uri": f"elur://doc/{d}", "name": d, "mimeType": "application/json"}
                                for d in docs
                            ]
                        },
                    },
                )
            if rpc_method == "prompts/list":
                return json_resp(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "result": {
                            "prompts": [
                                {"name": "design_screen", "description": "Design a responsive and accessible A2UI v1.0 surface"},
                                {"name": "build_form", "description": "Build an A2UI v1.0 form with @checks and @path bindings"},
                                {"name": "patch_data", "description": "Emit an O(1) updateDataModel patch without remount"},
                            ]
                        },
                    },
                )
            if rpc_method == "prompts/get":
                pname = str(params.get("name", ""))
                if pname == "build_form":
                    ptext = "Use A2UI v1.0 with @path bindings on inputs and validate with @checks."
                elif pname == "patch_data":
                    ptext = "Emit updateDataModel with append:true and chained prevHash for O(1) updates."
                else:
                    ptext = "Generate a flat A2UI v1.0 surface with camelCase style keys and >=44px touch targets."
                return json_resp(
                    200,
                    {
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "result": {
                            "messages": [
                                {"role": "user", "content": {"type": "text", "text": ptext}}
                            ]
                        },
                    },
                )
            return json_resp(
                200,
                {"jsonrpc": "2.0", "id": rpc_id, "error": {"code": -32601, "message": "Method not found"}},
            )

        if method == "GET" and path == "/.well-known/agent.json":
            host_hdr = lower_hdrs.get("host", "127.0.0.1:8471")
            origin = f"http://{host_hdr}"
            return json_resp(
                200,
                {
                    "name": self.cfg.app_id or "elur-sdui-server-python",
                    "description": "Elur Universal SDUI/A2UI Gateway (Python SDK)",
                    "version": "0.4.4",
                    "url": origin,
                    "capabilities": {
                        "streaming": True,
                        "mcp": True,
                        "a2ui": "1.0",
                        "agui": True,
                    },
                    "endpoints": {
                        "serve": f"{origin}/serve",
                        "stream": f"{origin}/stream",
                        "mcp": f"{origin}/mcp",
                        "agui": f"{origin}/interop/ag-ui",
                    },
                },
            )

        if method == "POST" and path == "/interop/ag-ui":
            ok, err = self._check_control_auth(method, path, body_text, lower_hdrs)
            if not ok:
                return json_resp(401, {"ok": False, "error": err})
            try:
                payload = json.loads(body_text or "{}")
            except json.JSONDecodeError:
                return json_resp(400, {"ok": False, "error": "invalid json"})
            sid = str(payload.get("surfaceId") or "agui")
            ev_list = payload.get("events")
            if not isinstance(ev_list, list):
                ev_list = [payload["event"]] if isinstance(payload.get("event"), dict) else []
            patches: dict[str, Any] = {}
            for ev in ev_list:
                if not isinstance(ev, dict):
                    continue
                etype = str(ev.get("type", ""))
                if etype == "TEXT_MESSAGE_CONTENT":
                    mid = str(ev.get("messageId") or "msg")
                    patches[f"agui.{mid}"] = str(ev.get("delta") or "")
                elif etype == "STATE_SNAPSHOT" and isinstance(ev.get("snapshot"), dict):
                    patches.update(ev["snapshot"])
            published = None
            if patches:
                rev, fh = self.publish_data_patch(sid, patches)
                published = {"rev": rev, "frameHash": fh}
            return json_resp(200, {"ok": True, "surfaceId": sid, "events": len(ev_list), "published": published})

        return json_resp(404, {"ok": False, "error": "not found"})

    def create_http_server(self, host: str = "127.0.0.1", port: int = 8471) -> ThreadingHTTPServer:
        gateway = self

        class _Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, format: str, *args: Any) -> None:
                if os.environ.get("ELUR_SDUI_DEBUG"):
                    super().log_message(format, *args)

            def _read_body(self) -> bytes:
                cl = self.headers.get("Content-Length")
                if cl is None:
                    return b""
                n = int(cl)
                if n > gateway.cfg.max_body_bytes:
                    # Actually drain the incoming request body (up to 8 MB cap) before
                    # writing 413 so HTTP/1.1 clients (Node/Bun fetch) read 413 cleanly
                    # instead of receiving TCP RST (ECONNRESET / fetch failed).
                    remaining = min(n, 8 * 1024 * 1024)
                    while remaining > 0:
                        chunk = self.rfile.read(min(remaining, 65536))
                        if not chunk:
                            break
                        remaining -= len(chunk)
                    return b"x" * (gateway.cfg.max_body_bytes + 1)
                return self.rfile.read(n) if n > 0 else b""

            def _dispatch(self, method: str) -> None:
                parsed = urlparse(self.path)
                if method == "GET" and parsed.path == "/stream":
                    self._handle_sse()
                    return
                body = self._read_body()
                hdrs = {k: v for k, v in self.headers.items()}
                status, resp_hdrs, resp_body = gateway.handle_request(
                    method, self.path, hdrs, body
                )
                self.send_response(status)
                for k, v in resp_hdrs.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", str(len(resp_body)))
                self.send_header("Connection", "close")
                self.end_headers()
                if resp_body:
                    self.wfile.write(resp_body)

            def _handle_sse(self) -> None:
                hdrs = {k.lower(): v for k, v in self.headers.items()}
                cors = gateway._cors_headers(hdrs)
                self.send_response(200)
                for k, v in cors.items():
                    self.send_header(k, v)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "keep-alive")
                self.end_headers()

                q: queue.Queue[bytes] = queue.Queue(maxsize=64)
                with gateway._sse_lock:
                    gateway._sse_clients.add(q)
                try:
                    with gateway._lock:
                        hello = {
                            "kind": "hello",
                            "rev": gateway._rev,
                            "epoch": gateway._epoch,
                            "item": gateway._live_item,
                        }
                        rev = gateway._rev
                    init_frame = (
                        f"id: {rev}\ndata: ".encode("utf-8")
                        + json.dumps(hello, separators=(",", ":")).encode("utf-8")
                        + b"\n\n"
                    )
                    self.wfile.write(init_frame)
                    self.wfile.flush()
                    while True:
                        try:
                            chunk = q.get(timeout=15.0)
                            self.wfile.write(chunk)
                            self.wfile.flush()
                        except queue.Empty:
                            self.wfile.write(b": keepalive\n\n")
                            self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    pass
                finally:
                    with gateway._sse_lock:
                        gateway._sse_clients.discard(q)

            def do_GET(self) -> None:
                self._dispatch("GET")

            def do_POST(self) -> None:
                self._dispatch("POST")

            def do_OPTIONS(self) -> None:
                self._dispatch("OPTIONS")

        return ThreadingHTTPServer((host, port), _Handler)

    def create_asgi_app(self) -> Any:
        """Return an ASGI 3.0 callable compatible with FastAPI / Starlette / Uvicorn."""
        gateway = self

        async def app(scope: dict[str, Any], receive: Any, send: Any) -> None:
            if scope["type"] != "http":
                return
            method = scope["method"].upper()
            path = scope.get("path", "/")
            qs = scope.get("query_string", b"").decode("ascii", errors="ignore")
            raw_path = f"{path}?{qs}" if qs else path
            headers = {
                k.decode("latin-1").lower(): v.decode("latin-1")
                for k, v in scope.get("headers", [])
            }
            chunks: list[bytes] = []
            total = 0
            while True:
                msg = await receive()
                part = msg.get("body", b"")
                total += len(part)
                if total <= gateway.cfg.max_body_bytes + 1:
                    chunks.append(part)
                if not msg.get("more_body", False):
                    break
            body = b"".join(chunks)
            status, resp_hdrs, resp_body = gateway.handle_request(method, raw_path, headers, body)
            await send(
                {
                    "type": "http.response.start",
                    "status": status,
                    "headers": [
                        (k.lower().encode("latin-1"), v.encode("latin-1"))
                        for k, v in resp_hdrs.items()
                    ],
                }
            )
            await send({"type": "http.response.body", "body": resp_body})

        return app
