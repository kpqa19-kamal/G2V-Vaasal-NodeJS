"""Vaasal — outbound messages (WhatsApp / SMS / e-mail) driven by the Settings page.

`services.notify(...)` writes the in-app notification and then calls `fanout(...)` here. Each channel is used
only when the Super Admin enabled it (and, for audiences, allowed it). Sending happens in a background thread
so a slow provider can never slow down or fail an order. Every attempt is stored in `notification_log`.
"""
import re
import threading
from typing import Optional

import models
import services
import settings_service as ss
from database import SessionLocal

TEMPLATE_KEY = {  # event -> template field suffix
    "order_confirmation": "order_confirmation", "order_status": "order_status", "payment_confirmation": "payment_confirmation",
    "delivery_update": "delivery_update", "order_cancelled": "order_cancelled", "merchant_new_order": "merchant_new_order",
}


def render(tpl: str, ctx: dict) -> str:
    return re.sub(r"\{(\w+)\}", lambda m: str(ctx.get(m.group(1), m.group(0))), tpl or "")


def _log(db, channel, event, to, status, detail=""):
    db.add(models.NotificationLog(channel=channel, event=event, recipient=to, status=status, detail=(detail or "")[:300], created_at=services.now_str()))
    db.commit()


def channels_for_otp(db, kind: str) -> list:
    """Channels that will carry an OTP to a mobile number (kind='phone') or an e-mail address (kind='email')."""
    if kind == "phone":
        ch = []
        if ss.enabled(db, "whatsapp") and ss.get(db, "whatsapp")["send_otp"]:
            ch.append("whatsapp")
        if ss.enabled(db, "sms") and ss.get(db, "sms")["send_otp"]:
            ch.append("sms")
        return ch
    if kind == "email" and ss.enabled(db, "email") and ss.get(db, "email")["send_otp"]:
        return ["email"]
    return []


def otp_ttl_seconds(db) -> int:
    return int(ss.get(db, "sms")["otp_expiry_minutes"]) * 60


def send_otp(kind: str, value: str, code: str, minutes: int):
    """Fire-and-forget OTP delivery (call only when channels_for_otp() was non-empty)."""
    def run():
        db = SessionLocal()
        try:
            if kind == "phone":
                for ch in channels_for_otp(db, "phone"):
                    if ch == "whatsapp":
                        w = ss.get(db, "whatsapp")
                        ok, d = ss.send_whatsapp(db, value, render(w["tpl_otp"], {"code": code, "minutes": minutes}),
                                                 template=w["otp_template"], params=[code])
                    else:
                        ok, d = ss.send_sms(db, value, render(ss.get(db, "sms")["tpl_otp"], {"code": code, "minutes": minutes}))
                    _log(db, ch, "otp", value, "sent" if ok else "failed", d)
            else:
                ok, d = ss.send_email(db, value, "Your Vaasal verification code", "Your Vaasal verification code is %s. It is valid for %d minutes." % (code, minutes))
                _log(db, "email", "otp", value, "sent" if ok else "failed", d)
        except Exception as e:
            try: _log(db, "sms" if kind == "phone" else "email", "otp", value, "failed", str(e))
            except Exception: pass
        finally:
            db.close()
    threading.Thread(target=run, daemon=True).start()


def fanout(db, user: Optional[models.User], event: str, title: str, body: str, ctx: Optional[dict] = None):
    """Called after an in-app notification was created. Decides channels from the settings and queues sending."""
    if not user or event == "general" or event not in TEMPLATE_KEY:
        return
    audience = "customer" if user.role == "customer" else "merchant" if user.role in ("merchant", "staff") else None
    if not audience:
        return
    ctx = dict(ctx or {})
    sc = ctx.get("status_code")
    if audience == "customer" and event in ("order_status", "delivery_update", "order_cancelled") and sc:
        if sc not in ss.get(db, "delivery")["notify_statuses"]:
            return
    jobs = []
    key = TEMPLATE_KEY[event]
    if ss.enabled(db, "whatsapp") and user.phone and ss.get(db, "whatsapp")["notify_" + audience + "s"]:
        w = ss.get(db, "whatsapp")
        tname, tparams = "", None
        if event == "merchant_new_order" and w.get("merchant_template"):
            tname = w["merchant_template"]
            tparams = [ctx.get("order_no", ""), ctx.get("customer", ""), ctx.get("total", ""), ctx.get("store", "")]
        jobs.append(("whatsapp", user.phone, render(w.get("tpl_" + key) or body, ctx), tname, tparams))
    if audience == "customer" and ss.enabled(db, "sms") and user.phone and ss.get(db, "sms")["notify_customers"]:
        tpl = ss.get(db, "sms").get("tpl_" + ("order_confirmation" if event == "order_confirmation" else "order_status"), "")
        jobs.append(("sms", user.phone, render(tpl or body, ctx), "", None))
    if audience == "customer" and ss.enabled(db, "email") and user.email and ss.get(db, "email")["notify_customers"]:
        jobs.append(("email", user.email, body, "", None))
    if not jobs:
        return

    def run():
        s = SessionLocal()
        try:
            for channel, to, text, tname, tparams in jobs:
                try:
                    if channel == "whatsapp": ok, d = ss.send_whatsapp(s, to, text, template=tname, params=tparams)
                    elif channel == "sms": ok, d = ss.send_sms(s, to, text)
                    else: ok, d = ss.send_email(s, to, title, text)
                except Exception as e:
                    ok, d = False, str(e)
                _log(s, channel, event, to, "sent" if ok else "failed", d)
        finally:
            s.close()
    threading.Thread(target=run, daemon=True).start()


def notify_account(user: models.User, subject: str, text: str, event: str = "account"):
    """Account messages (password changed, account created...) over SMS / email when those channels are enabled."""
    phone, email = user.phone, user.email

    def run():
        s = SessionLocal()
        try:
            if phone and ss.enabled(s, "sms"):
                ok, d = ss.send_sms(s, phone, text); _log(s, "sms", event, phone, "sent" if ok else "failed", d)
            if email and ss.enabled(s, "email"):
                ok, d = ss.send_email(s, email, subject, text); _log(s, "email", event, email, "sent" if ok else "failed", d)
        except Exception as e:
            try: _log(s, "sms", event, phone or email or "", "failed", str(e))
            except Exception: pass
        finally:
            s.close()
    threading.Thread(target=run, daemon=True).start()
