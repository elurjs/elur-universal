"""Strict RFC 8785 JSON Canonicalization Scheme (JCS) serializer."""

from __future__ import annotations

import math
from typing import Any


def _utf16_key(s: str) -> bytes:
    """RFC 8785 §3.2.3: sort object keys by UTF-16BE code units."""
    return s.encode("utf-16-be")


def _escape_jcs_string(s: str) -> str:
    out = ['"']
    for ch in s:
        code = ord(ch)
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\b":
            out.append("\\b")
        elif ch == "\t":
            out.append("\\t")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\f":
            out.append("\\f")
        elif ch == "\r":
            out.append("\\r")
        elif code < 0x20:
            out.append(f"\\u{code:04x}")
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _format_jcs_number(val: int | float) -> str:
    if isinstance(val, int) and not isinstance(val, bool):
        f = float(val)
        if abs(val) < 2**53:
            return str(val)
        return _format_jcs_float(f)
    return _format_jcs_float(float(val))


def _format_jcs_float(f: float) -> str:
    if math.isnan(f) or math.isinf(f):
        raise ValueError("JCS: non-finite number")
    if f == 0.0:
        return "0"
    neg = f < 0
    if neg:
        f = -f
    prefix = "-" if neg else ""
    # ECMAScript Number::toString rules (RFC 8785 §3.2.2.3)
    if f >= 1e21 or f < 1e-6:
        s = repr(f)
        if "e" not in s and "E" not in s:
            s = f"{f:.17e}"
        s = s.lower()
        mant, exp = s.split("e", 1)
        if "." in mant:
            mant = mant.rstrip("0").rstrip(".")
        sign = exp[0] if exp[0] in "+-" else "+"
        digits = exp[1:] if exp[0] in "+-" else exp
        digits = digits.lstrip("0") or "0"
        return f"{prefix}{mant}e{sign}{digits}"
    if f.is_integer():
        return f"{prefix}{int(f)}"
    s = repr(f).lower()
    if "e" in s:
        # Format small/large values in [1e-6, 1e21) without scientific notation.
        mant, exp = s.split("e", 1)
        e = int(exp)
        digits = mant.replace(".", "")
        dot_pos = (mant.index(".") if "." in mant else len(mant)) + e
        if dot_pos <= 0:
            res = "0." + ("0" * (-dot_pos)) + digits
        elif dot_pos >= len(digits):
            res = digits + ("0" * (dot_pos - len(digits)))
        else:
            res = digits[:dot_pos] + "." + digits[dot_pos:]
        if "." in res:
            res = res.rstrip("0").rstrip(".")
        return f"{prefix}{res}"
    return f"{prefix}{s}"


def jcs_dumps(value: Any) -> str:
    """Serialize a JSON-compatible Python value per RFC 8785 (JCS)."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return _format_jcs_number(value)
    if isinstance(value, str):
        return _escape_jcs_string(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(jcs_dumps(item) for item in value) + "]"
    if isinstance(value, dict):
        items = []
        for k in sorted(value.keys(), key=_utf16_key):
            if not isinstance(k, str):
                raise TypeError(f"JCS object keys must be str, got {type(k).__name__}")
            items.append(f"{_escape_jcs_string(k)}:{jcs_dumps(value[k])}")
        return "{" + ",".join(items) + "}"
    raise TypeError(f"Unsupported JCS type: {type(value).__name__}")
