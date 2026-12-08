"""Crypto v2 primitives (Ed25519, domain separation, PoP/WYSIWYS, RFC 9421)."""

from __future__ import annotations

import base64
import copy
import hashlib
import math
import re
import time
from dataclasses import dataclass
from typing import Any, Mapping, Protocol

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)

from .jcs import jcs_dumps

SDUI_VERSION = 2
A2UI_WIRE_VERSION = 2
GATEWAY_VERSION = 1
IR_VERSION = 10

DOMAIN_ENVELOPE_V2 = "elur.sdui.envelope.v2\x00"
DOMAIN_A2UI_FRAME_V2 = "elur.a2ui.frame.v2\x00"
DOMAIN_ACTION_V1 = "elur.action.v1\x00"
DOMAIN_KEYSET_V1 = "elur.keyset.v1\x00"
DOMAIN_DELEGATION = "elur.delegation.v1\x00"
DOMAIN_EPOCH_RESET = "elur.epoch.reset.v1\x00"


def _b64u_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64u_decode(s: str) -> bytes:
    pad = "=" * ((4 - len(s) % 4) % 4)
    return base64.urlsafe_b64decode(s + pad)


def sha256_base64url(text: str) -> str:
    return _b64u_encode(hashlib.sha256(text.encode("utf-8")).digest())


@dataclass(frozen=True)
class SduiSig:
    alg: str
    key: str
    sig: str
    kid: str = ""

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"alg": self.alg, "key": self.key, "sig": self.sig}
        if self.kid:
            out["kid"] = self.kid
        return out


class Signer(Protocol):
    @property
    def kid(self) -> str: ...

    @property
    def public_key(self) -> str: ...

    def sign(self, payload: str) -> SduiSig: ...


class Ed25519Signer:
    """Ed25519 signer backed by cryptography (in-memory or PKCS#8 PEM)."""

    def __init__(self, kid: str, priv: Ed25519PrivateKey) -> None:
        self._kid = kid
        self._priv = priv
        raw_pub = priv.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        self._pub_x = _b64u_encode(raw_pub)

    @classmethod
    def generate(cls, kid: str = "app") -> "Ed25519Signer":
        return cls(kid, Ed25519PrivateKey.generate())

    @classmethod
    def from_pem(cls, pem_data: bytes | str, kid: str = "app") -> "Ed25519Signer":
        raw = pem_data.encode("utf-8") if isinstance(pem_data, str) else pem_data
        key = serialization.load_pem_private_key(raw, password=None)
        if not isinstance(key, Ed25519PrivateKey):
            raise ValueError("PEM private key is not Ed25519")
        return cls(kid, key)

    @property
    def kid(self) -> str:
        return self._kid

    @property
    def public_key(self) -> str:
        return self._pub_x

    def sign(self, payload: str) -> SduiSig:
        raw_sig = self._priv.sign(payload.encode("utf-8"))
        return SduiSig(
            alg="ed25519",
            kid=self._kid,
            key=self._pub_x,
            sig=_b64u_encode(raw_sig),
        )


def parse_public_key_b64u(raw_or_pem: str) -> str:
    """Normalize either a base64url Ed25519 raw public key or a PEM SPKI public key."""
    text = raw_or_pem.strip()
    if not text:
        return ""
    if "BEGIN PUBLIC KEY" in text:
        pub = serialization.load_pem_public_key(text.encode("utf-8"))
        if not isinstance(pub, Ed25519PublicKey):
            raise ValueError("PEM public key is not Ed25519")
        raw = pub.public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        return _b64u_encode(raw)
    return text.rstrip("=")


def verify_ed25519(payload: str, sig: SduiSig) -> bool:
    if sig.alg != "ed25519" or not sig.key or not sig.sig:
        return False
    try:
        pub_bytes = _b64u_decode(sig.key)
        sig_bytes = _b64u_decode(sig.sig)
        if len(pub_bytes) != 32 or len(sig_bytes) != 64:
            return False
        pub = Ed25519PublicKey.from_public_bytes(pub_bytes)
        pub.verify(sig_bytes, payload.encode("utf-8"))
        return True
    except (ValueError, InvalidSignature):
        return False


def _to_int(v: Any) -> int | None:
    if isinstance(v, bool):
        return None
    if isinstance(v, int):
        return v
    if isinstance(v, float) and math.isfinite(v) and v.is_integer():
        return int(v)
    return None


def _extract_sig(obj: Mapping[str, Any], field: str) -> SduiSig | None:
    raw = obj.get(field)
    if not isinstance(raw, Mapping):
        return None
    alg = raw.get("alg")
    key = raw.get("key")
    sig = raw.get("sig")
    kid = raw.get("kid", "")
    if not isinstance(alg, str) or not isinstance(key, str) or not isinstance(sig, str):
        return None
    return SduiSig(alg=alg, key=key, sig=sig, kid=kid if isinstance(kid, str) else "")


def _omit_field(obj: Mapping[str, Any], omit: str) -> dict[str, Any]:
    return {k: v for k, v in obj.items() if k != omit}


def sig_payload(env: Mapping[str, Any]) -> str:
    canon = jcs_dumps(_omit_field(env, "sig"))
    ver = _to_int(env.get("sdui"))
    if ver is None:
        ver = 1
    return (DOMAIN_ENVELOPE_V2 + canon) if ver >= 2 else canon


def envelope_hash(env: Mapping[str, Any]) -> str:
    return sha256_base64url(sig_payload(env))


def a2ui_sig_payload(frame: Mapping[str, Any]) -> str:
    ver = _to_int(frame.get("a2ui"))
    if ver is None:
        ver = 1
    obj: dict[str, Any] = {
        "a2ui": ver,
        "surfaceId": frame.get("surfaceId"),
        "append": bool(frame.get("append", False)),
        "messages": frame.get("messages"),
    }
    if frame.get("seq") is not None:
        obj["seq"] = frame["seq"]
    if frame.get("notAfter") is not None:
        obj["notAfter"] = frame["notAfter"]
    if ver >= 2:
        for k in ("aud", "tenant", "sessionId", "notBefore", "snapshotHash"):
            if frame.get(k) is not None:
                obj[k] = frame[k]
        if "prevHash" in frame:
            obj["prevHash"] = frame["prevHash"]
    canon = jcs_dumps(obj)
    return (DOMAIN_A2UI_FRAME_V2 + canon) if ver >= 2 else canon


def a2ui_frame_hash(frame: Mapping[str, Any]) -> str:
    return sha256_base64url(a2ui_sig_payload(frame))


def keyset_sig_payload(ks: Mapping[str, Any]) -> str:
    return DOMAIN_KEYSET_V1 + jcs_dumps(_omit_field(ks, "sigs"))


def epoch_reset_sig_payload(reset: Mapping[str, Any]) -> str:
    return DOMAIN_EPOCH_RESET + jcs_dumps(_omit_field(reset, "sig"))


def action_sig_payload(act: Mapping[str, Any]) -> str:
    return DOMAIN_ACTION_V1 + jcs_dumps(_omit_field(act, "clientSig"))


def verify_envelope(env: Mapping[str, Any], expected_pub: str = "") -> str | None:
    sig = _extract_sig(env, "sig")
    if sig is None:
        return "sdui.sig.absent"
    if expected_pub and sig.key != expected_pub:
        return "sdui.sig.untrusted"
    if not verify_ed25519(sig_payload(env), sig):
        return "sdui.sig.invalid"
    return None


def verify_a2ui_frame(frame: Mapping[str, Any], expected_pub: str = "") -> str | None:
    sig = _extract_sig(frame, "sig")
    if sig is None:
        return "sdui.sig.absent"
    if expected_pub and sig.key != expected_pub:
        return "sdui.sig.untrusted"
    if not verify_ed25519(a2ui_sig_payload(frame), sig):
        return "sdui.sig.invalid"
    return None


def verify_signed_keyset(
    ks: Mapping[str, Any],
    root_keys: list[str],
    expected_aud: str = "",
    last_ver: int = 0,
    now_ms: int | None = None,
) -> str | None:
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    ver = _to_int(ks.get("keysetVersion"))
    if ver is None or ver < 1:
        return "sdui.keyset.shape"
    if last_ver > 0 and ver <= last_ver:
        return "sdui.keyset.rollback"
    if expected_aud and ks.get("aud") != expected_aud:
        return "sdui.ctx.aud"
    exp = _to_int(ks.get("expiresAt"))
    if exp is not None and now > exp:
        return "sdui.keyset.expired"
    sigs_raw = ks.get("sigs")
    if not isinstance(sigs_raw, list) or len(sigs_raw) == 0:
        return "sdui.keyset.threshold"
    if not root_keys:
        return "sdui.keyset.threshold"
    payload = keyset_sig_payload(ks)
    root_set = set(root_keys)
    for sr in sigs_raw:
        if not isinstance(sr, Mapping):
            continue
        sig = _extract_sig({"s": sr}, "s")
        if sig is None:
            continue
        if sig.key not in root_set:
            continue
        if verify_ed25519(payload, sig):
            return None
    return "sdui.keyset.threshold"


def verify_signed_epoch_reset(
    reset: Mapping[str, Any],
    root_keys: list[str],
    expected_aud: str = "",
    cur_epoch_seq: int = 0,
    now_ms: int | None = None,
) -> str | None:
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    if reset.get("type") != "epoch-reset":
        return "sdui.epoch.shape"
    ep_seq = _to_int(reset.get("epochSeq"))
    if ep_seq is None or ep_seq < 1:
        return "sdui.epoch.shape"
    if ep_seq <= cur_epoch_seq:
        return "sdui.epoch.rollback"
    if expected_aud and reset.get("aud") != expected_aud:
        return "sdui.ctx.aud"
    not_after = _to_int(reset.get("notAfter"))
    if not_after is not None and now > not_after:
        return "sdui.env.expired"
    sig = _extract_sig(reset, "sig")
    if sig is None:
        return "sdui.sig.absent"
    if not root_keys or sig.key not in root_keys:
        return "sdui.sig.untrusted"
    if not verify_ed25519(epoch_reset_sig_payload(reset), sig):
        return "sdui.sig.invalid"
    return None


def verify_signed_action(
    act: Mapping[str, Any],
    session_pub: str,
    known_hashes: set[str],
    last_seq: int,
    seen_nonces: set[str],
    now_ms: int | None = None,
) -> str | None:
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    sig = _extract_sig(act, "clientSig")
    if sig is None:
        return "sdui.action.sig.absent"
    if not session_pub or sig.key != session_pub:
        return "sdui.sig.untrusted"
    ts = _to_int(act.get("ts"))
    if ts is None or abs(now - ts) > 5 * 60 * 1000:
        return "sdui.action.expired"
    aseq = _to_int(act.get("actionSeq"))
    if aseq is None or aseq < 1 or (last_seq > 0 and aseq <= last_seq):
        return "sdui.action.replay"
    nonce = act.get("nonce")
    if not isinstance(nonce, str) or len(nonce) < 8 or nonce in seen_nonces:
        return "sdui.action.replay"
    fh = act.get("frameHash")
    if known_hashes and (not isinstance(fh, str) or fh not in known_hashes):
        return "sdui.action.wysiwys"
    if not verify_ed25519(action_sig_payload(act), sig):
        return "sdui.action.sig.invalid"
    return None


def _read_and_delete_ptr(obj: dict[str, Any], ptr: str) -> tuple[Any, bool]:
    clean = ptr.lstrip("/")
    if not clean:
        return None, False
    parts = [p.replace("~1", "/").replace("~0", "~") for p in clean.split("/")]
    cur: Any = obj
    for tok in parts[:-1]:
        if not isinstance(cur, dict) or tok not in cur:
            return None, False
        cur = cur[tok]
    leaf = parts[-1]
    if isinstance(cur, dict) and leaf in cur:
        return cur.pop(leaf), True
    return None, False


def isolate_untrusted_action_data(act: Mapping[str, Any]) -> dict[str, Any]:
    """Separate verified action context from untrusted free-text paths (ADR-0228 §S6)."""
    raw_payload = act.get("payload")
    sys_payload = copy.deepcopy(raw_payload) if isinstance(raw_payload, dict) else {}
    untrusted: dict[str, Any] = {}
    paths = act.get("untrustedInputPaths")
    if isinstance(paths, list):
        for ptr in paths:
            if isinstance(ptr, str) and ptr:
                val, found = _read_and_delete_ptr(sys_payload, ptr)
                if found:
                    untrusted[ptr] = val
    return {
        "verifiedContext": {
            "sessionId": act.get("sessionId"),
            "surfaceId": act.get("surfaceId"),
            "frameHash": act.get("frameHash"),
            "actionSeq": act.get("actionSeq"),
            "ts": act.get("ts"),
            "kind": act.get("kind"),
            "platform": act.get("platform"),
            "systemPayload": sys_payload,
        },
        "untrustedUserData": untrusted,
    }


def compute_content_digest(body: str) -> str:
    return f"sha-256=:{sha256_base64url(body)}:"


_COMP_RE = re.compile(r'"([^"]+)"')


def verify_rfc9421(
    method: str,
    path: str,
    authority: str,
    body: str,
    headers: Mapping[str, str],
    trusted: Mapping[str, str],
    now_sec: int | None = None,
) -> tuple[str | None, str | None]:
    """Verify an Ed25519 RFC 9421 signed HTTP request. Returns (keyid, error)."""
    lower = {k.lower(): v.strip() for k, v in headers.items()}
    sig_input = lower.get("signature-input", "")
    sig_hdr = lower.get("signature", "")
    if not sig_input or not sig_hdr:
        return None, "missing Signature-Input / Signature"
    eq = sig_input.find("=")
    if eq <= 0:
        return None, "malformed Signature-Input"
    label = sig_input[:eq].strip()
    rest = sig_input[eq + 1 :].strip()
    close_idx = rest.find(")")
    if not rest.startswith("(") or close_idx < 0:
        return None, "malformed Signature-Input list"
    inner = rest[1:close_idx]
    raw_params = rest[close_idx + 1 :]
    comps = _COMP_RE.findall(inner)
    comp_set = set(comps)
    if not {"@method", "@path", "content-digest"}.issubset(comp_set):
        return None, "missing required RFC 9421 components"
    if lower.get("content-digest") != compute_content_digest(body):
        return None, "content-digest mismatch"

    keyid = ""
    alg = ""
    created = 0
    expires = 0
    for part in raw_params.split(";")[1:]:
        if "=" not in part:
            continue
        k, v = part.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"')
        if k == "keyid":
            keyid = v
        elif k == "alg":
            alg = v
        elif k == "created":
            created = int(v) if v.isdigit() else 0
        elif k == "expires":
            expires = int(v) if v.isdigit() else 0

    if not keyid or (alg and alg != "ed25519"):
        return None, "invalid keyid or alg"
    now = now_sec if now_sec is not None else int(time.time())
    if created <= 0:
        return None, "RFC 9421 missing required created parameter"
    if abs(now - created) > 300:
        return None, "RFC 9421 created outside window"
    if expires > 0 and now > expires:
        return None, "RFC 9421 signature expired"
    pub = trusted.get(keyid)
    if not pub:
        return None, "untrusted RFC 9421 keyid"

    prefix = f"{label}=:"
    idx = sig_hdr.find(prefix)
    if idx < 0:
        return None, "signature label missing"
    tail = sig_hdr[idx + len(prefix) :]
    end = tail.find(":")
    if end < 0:
        return None, "signature byte-sequence delimiter missing"
    sig_b64 = tail[:end]

    lines: list[str] = []
    quoted: list[str] = []
    for c in comps:
        quoted.append(f'"{c}"')
        if c == "@method":
            val = method.upper()
        elif c == "@path":
            val = path
        elif c == "@authority":
            val = authority or lower.get("host", "")
        else:
            val = lower.get(c.lower(), "")
        lines.append(f'"{c}": {val}')
    lines.append(f'"@signature-params": ({" ".join(quoted)}){raw_params}')
    base = "\n".join(lines)
    if not verify_ed25519(base, SduiSig(alg="ed25519", kid=keyid, key=pub, sig=sig_b64)):
        return None, "invalid RFC 9421 Ed25519 signature"
    return keyid, None
