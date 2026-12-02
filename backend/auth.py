"""Vaasal — auth helpers.

Passwords hashed with PBKDF2-HMAC-SHA256 (stdlib, no extra deps).
Tokens are stateless and HMAC-signed: base64(payload).hex(signature).

NOTE: this is a compact, self-contained auth layer suitable for a demo /
small app. For production you'd use a vetted library (passlib, python-jose)
and a rotated secret from the environment.
"""
import os
import hmac
import json
import time
import base64
import hashlib
from typing import Optional, Dict, Any

# In production, load from an env var / secret manager.
SECRET = os.environ.get("VAASAL_SECRET", "vaasal-dev-secret-change-me").encode()
TOKEN_TTL = 60 * 60 * 24 * 7  # 7 days


# ---------- Password hashing ----------
def hash_password(password: str) -> str:
    salt = os.urandom(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), salt, 120_000)
    return f"pbkdf2_sha256$120000${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, iters, salt_hex, hash_hex = stored.split("$")
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac(
            "sha256", password.encode(), bytes.fromhex(salt_hex), int(iters)
        )
        return hmac.compare_digest(dk.hex(), hash_hex)
    except Exception:
        return False


# ---------- Tokens ----------
def _b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _b64d(s: str) -> bytes:
    pad = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + pad)


def create_token(payload: Dict[str, Any], ttl: Optional[int] = None) -> str:
    body = dict(payload)
    body["exp"] = int(time.time()) + (ttl or TOKEN_TTL)
    raw = json.dumps(body, separators=(",", ":")).encode()
    b = _b64e(raw)
    sig = hmac.new(SECRET, b.encode(), hashlib.sha256).hexdigest()
    return f"{b}.{sig}"


def decode_token(token: str) -> Optional[Dict[str, Any]]:
    try:
        b, sig = token.split(".")
        expected = hmac.new(SECRET, b.encode(), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expected):
            return None
        payload = json.loads(_b64d(b))
        if payload.get("exp", 0) < int(time.time()):
            return None
        return payload
    except Exception:
        return None
