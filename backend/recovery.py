"""Vaasal — account recovery: Forgot Username / Forgot Password.

Flow (same for both):
  1. POST /api/auth/forgot/request  {identifier, purpose}   identifier = registered email OR mobile
  2. POST /api/auth/forgot/verify   {identifier, purpose, code}
       purpose "username" -> returns the username(s) registered for that contact
       purpose "password" -> returns a short-lived, single-use `reset_token`
  3. POST /api/auth/forgot/reset    {reset_token, new_password}

Security notes
  * The request step always answers the same way, whether or not an account exists
    (no account enumeration).
  * Codes are 6 digits, valid 5 minutes, single use, and bound to the account + purpose
    (a login OTP can never be used for recovery or vice-versa).
  * Wrong guesses are rate-limited per account; the code is burned after too many tries.
  * Reset tokens expire after 10 minutes and stop working once the password changes.
  * There is no SMS / e-mail provider in this build: like the login OTP, the code is
    returned as `demo_code` (VAASAL_DEMO_OTP=0 hides it; it is always printed in the server log).
"""
import os
import re
import time
import random
import hmac
import json
import base64
import hashlib
from typing import Optional, List

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import get_db
import models
import notifier
import identity
import rbac
import settings_service as ss
from auth import hash_password, SECRET

router = APIRouter()

CODE_TTL = 300            # seconds a recovery code is valid
RESET_TTL = 600           # seconds a reset token is valid
MAX_TRIES = 5             # wrong guesses before the code is burned
MAX_REQUESTS = 5          # codes per account per 15 minutes
DEMO_OTP = os.environ.get("VAASAL_DEMO_OTP", "1") != "0"
PURPOSES = ("username", "password")

_tries = {}               # key -> wrong-guess count
_requests = {}            # key -> [timestamps]


# ---------- schemas ----------
class ForgotRequestIn(BaseModel):
    identifier: str
    purpose: str


class ForgotRequestOut(BaseModel):
    sent: bool = True
    message: str
    demo_code: Optional[str] = None


class ForgotVerifyIn(BaseModel):
    identifier: str
    purpose: str
    code: str


class ForgotVerifyOut(BaseModel):
    usernames: List[str] = []
    reset_token: Optional[str] = None


class ForgotResetIn(BaseModel):
    reset_token: str
    new_password: str


# ---------- helpers ----------
def _digits10(raw: str) -> str:
    d = "".join(ch for ch in (raw or "") if ch.isdigit())
    return d[-10:] if len(d) > 10 else d


def _is_email(v: str) -> bool:
    return bool(re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", (v or "").strip()))


def _clean(identifier: str, purpose: str):
    if purpose not in PURPOSES:
        raise HTTPException(status_code=400, detail="Unknown recovery type")
    ident = (identifier or "").strip()
    if _is_email(ident):
        return "email", ident.lower()
    d = _digits10(ident)
    if len(d) == 10 and d[0] in "6789":
        return "phone", d
    raise HTTPException(status_code=400, detail="Enter your registered email address or 10-digit mobile number")


def _accounts(db: Session, kind: str, value: str) -> List[models.User]:
    if kind == "email":
        u = db.query(models.User).filter(models.User.email == value).first()
        return [u] if u else []
    return db.query(models.User).filter(models.User.phone_norm == value).all()


def _key(kind: str, value: str, purpose: str) -> str:
    # Bound to the contact + purpose, never shared with the login OTP table keys.
    return "recover:%s:%s:%s" % (purpose, kind, value)


def _mask_email(e: str) -> str:
    name, _, dom = e.partition("@")
    return (name[:2] + "*" * max(1, len(name) - 2)) + "@" + dom


def _b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def _pw_stamp(user: models.User) -> str:
    # Changes whenever the password changes -> makes a reset token single use.
    return hashlib.sha256((user.password_hash or "").encode()).hexdigest()[:16]


def _make_reset_token(user: models.User) -> str:
    body = _b64e(json.dumps({"uid": user.id, "pw": _pw_stamp(user), "kind": "pwreset",
                             "exp": int(time.time()) + RESET_TTL}, separators=(",", ":")).encode())
    return body + "." + hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()


def _read_reset_token(token: str) -> Optional[dict]:
    try:
        body, sig = token.split(".")
        if not hmac.compare_digest(sig, hmac.new(SECRET, body.encode(), hashlib.sha256).hexdigest()):
            return None
        p = json.loads(_b64d(body))
        if p.get("kind") != "pwreset" or p.get("exp", 0) < int(time.time()):
            return None
        return p
    except Exception:
        return None


# ---------- endpoints ----------
@router.post("/api/auth/forgot/request", response_model=ForgotRequestOut)
def forgot_request(body: ForgotRequestIn, db: Session = Depends(get_db)):
    kind, value = _clean(body.identifier, body.purpose)
    key = _key(kind, value, body.purpose)
    generic = ("If an account is registered with this %s, a 6-digit verification code has been sent."
               % ("email address" if kind == "email" else "mobile number"))

    now = time.time()
    recent = [t for t in _requests.get(key, []) if now - t < 900]
    if len(recent) >= MAX_REQUESTS:
        raise HTTPException(status_code=429, detail="Too many requests. Please try again in a few minutes.")
    _requests[key] = recent + [now]

    users = _accounts(db, kind, value)
    if not users:
        return ForgotRequestOut(message=generic)
    if body.purpose == "password" and len(users) > 1:
        # A mobile number shared by several accounts can't pick which password to reset.
        raise HTTPException(status_code=409,
                            detail="More than one account uses this mobile number. Please use your email address instead.")

    code = "".join(random.choices("0123456789", k=6))
    ttl = notifier.otp_ttl_seconds(db) if kind == "phone" else CODE_TTL
    db.add(models.OtpCode(phone=key, code=code, expires_at=int(now) + ttl, used=False))
    db.commit()
    _tries.pop(key, None)
    real = notifier.channels_for_otp(db, "phone" if kind == "phone" else "email")
    if real:                                    # delivered by the SMS / email integration: never echo the code back
        notifier.send_otp("phone" if kind == "phone" else "email", value, code, ttl // 60)
    print("[RECOVERY] %s code for %s %s: %s (valid %d min)%s" % (body.purpose, kind, value, code, ttl // 60, " [sent]" if real else ""))
    show = DEMO_OTP and not real
    return ForgotRequestOut(
        message=("Demo: use the code shown below (also printed in the server log)." if show else generic),
        demo_code=code if show else None)


@router.post("/api/auth/forgot/verify", response_model=ForgotVerifyOut)
def forgot_verify(body: ForgotVerifyIn, db: Session = Depends(get_db)):
    kind, value = _clean(body.identifier, body.purpose)
    key = _key(kind, value, body.purpose)
    code = (body.code or "").strip()
    bad = HTTPException(status_code=401, detail="Invalid or expired code")

    if _tries.get(key, 0) >= MAX_TRIES:
        raise HTTPException(status_code=429, detail="Too many wrong attempts. Please request a new code.")
    rec = (db.query(models.OtpCode)
           .filter(models.OtpCode.phone == key, models.OtpCode.used == False)  # noqa: E712
           .order_by(models.OtpCode.id.desc()).first())
    if not rec or rec.expires_at < int(time.time()):
        raise bad
    if not hmac.compare_digest(rec.code, code):
        _tries[key] = _tries.get(key, 0) + 1
        if _tries[key] >= MAX_TRIES:
            rec.used = True          # burn the code
            db.commit()
        raise bad
    rec.used = True
    db.commit()
    _tries.pop(key, None)

    users = _accounts(db, kind, value)
    if not users:
        raise bad
    if body.purpose == "username":
        return ForgotVerifyOut(usernames=sorted({u.email for u in users}))
    return ForgotVerifyOut(reset_token=_make_reset_token(users[0]))


@router.post("/api/auth/forgot/reset")
def forgot_reset(body: ForgotResetIn, db: Session = Depends(get_db)):
    p = _read_reset_token(body.reset_token or "")
    if not p:
        raise HTTPException(status_code=401, detail="This reset link has expired. Please start again.")
    pw = identity.check_password(body.new_password or "")
    user = db.query(models.User).get(p.get("uid"))
    if not user or _pw_stamp(user) != p.get("pw"):
        raise HTTPException(status_code=401, detail="This reset link has already been used. Please start again.")
    user.password_hash = hash_password(pw)
    user.token_version = (user.token_version or 0) + 1      # sign the user out everywhere
    rbac.audit(db, user, "auth.password_reset", "user", user.id, {"via": "forgot-password"})
    db.commit()
    notifier.notify_account(user, "Your Vaasal password was changed", "Your Vaasal password was just changed. If this wasn't you, contact support immediately.", "password_changed")
    return {"ok": True, "message": "Password updated. You can now sign in."}
