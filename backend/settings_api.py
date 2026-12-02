"""Vaasal — Settings API (Super Admin only) + public config + inbound webhooks.

GET  /api/superadmin/settings                    all sections: schema, values, secret status (never secret values)
PUT  /api/superadmin/settings/{section}          save fields / replace or clear credentials / enable-disable
POST /api/superadmin/settings/{section}/test     real connection test with the SAVED credentials
GET  /api/superadmin/settings/{section}/history  configuration change history
GET  /api/superadmin/notification-log            recent WhatsApp / SMS / email attempts
GET  /api/config/public                          non-secret config for the front-end
GET|POST /api/webhooks/whatsapp, POST /api/webhooks/payment   signed / verified callbacks
"""
import hashlib
import hmac
import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy.orm import Session

import models
import rbac
import services
import settings_service as ss
from database import get_db
from deps import require_perm

router = APIRouter()
PERM = "settings.manage"


def _ip(request: Request) -> str:
    return request.client.host if request.client else ""


# ------------------------------------------------------------------ tax (stored in the existing GST tables)
def _tax_values(db: Session) -> dict:
    import billing, pricing
    paid = db.query(models.Plan).filter(models.Plan.monthly_base > 0).first()
    total = float(paid.gst_pct if paid and paid.gst_pct is not None else pricing.DEFAULT_GST)
    ctx = pricing.tax_context(db)
    cg = round(total * ctx["cgst_share"] / 100, 2)
    return {"cgst_rate": cg, "sgst_rate": round(total - cg, 2), "igst_rate": round(total, 2), "supplier_state": ctx["supplier_state"],
            "supplier_gstin": ctx["supplier_gstin"], "invoice_prefix": billing.get_setting(db, "invoice_prefix", "VSI"),
            "invoice_footer": billing.get_setting(db, "invoice_footer", "")}


def _tax_save(db: Session, data: dict, user: models.User):
    import billing, pricing
    cg, sg = float(data["cgst_rate"]), float(data["sgst_rate"])
    total = round(cg + sg, 2)
    if total > 50:
        raise ValueError("CGST + SGST cannot exceed 50 %")
    share = round(cg * 100 / total, 4) if total else 50.0
    billing.set_setting(db, "gst_supplier_state", data["supplier_state"], user)
    billing.set_setting(db, "gst_supplier_gstin", (data["supplier_gstin"] or "").upper(), user)
    billing.set_setting(db, "gst_cgst_share", str(share), user)
    billing.set_setting(db, "invoice_prefix", (data["invoice_prefix"] or "VSI").upper(), user)
    billing.set_setting(db, "invoice_footer", data["invoice_footer"], user)
    cur = _tax_values(db)["igst_rate"]
    if abs(cur - total) > 0.001:
        billing.set_gst_for_all(billing.GstIn(gst_pct=total, note="GST rate set to %s%% (Settings)" % total), db=db, user=user)


# ------------------------------------------------------------------ views
def _section_out(db: Session, key: str) -> dict:
    spec = ss.SECTIONS[key]
    st = ss.load(db, key)
    values = _tax_values(db) if key == "tax" else dict(st["data"])
    row = db.query(models.AppSetting).get(key)
    out = {"key": key, "title": spec["title"], "icon": spec["icon"], "help": spec.get("help", ""), "toggle": spec.get("toggle"),
           "testable": spec["testable"], "fields": spec["fields"], "values": values, "enabled": st["enabled"],
           "secrets": [{"name": f["name"], "label": f["label"], "set": bool(st["secrets"].get(f["name"])),
                        "hint": ss.mask(st["secrets"][f["name"]]) if st["secrets"].get(f["name"]) else ""} for f in spec["secrets"]],
           "updated_at": row.updated_at if row else "", "updated_by": row.updated_by if row else ""}
    if key == "tax":
        plans = db.query(models.Plan).order_by(models.Plan.sort_order).all()
        out["plans"] = [{"name": p.name, "monthly_base": p.monthly_base, "duration_days": p.duration_days, "gst_pct": p.gst_pct} for p in plans]
    if key == "payment":
        out["methods"] = [{"code": m.code, "label": m.label, "enabled": bool(m.enabled)} for m in db.query(models.PaymentMethod).order_by(models.PaymentMethod.sort_order)]
    return out


@router.get("/api/superadmin/settings")
def all_settings(db: Session = Depends(get_db), user: models.User = Depends(require_perm(PERM))):
    return {"sections": [_section_out(db, k) for k in ss.SECTION_ORDER]}


class SettingsIn(BaseModel):
    data: Dict[str, Any] = {}
    secrets: Dict[str, Optional[str]] = {}       # name -> new value (blank / missing = keep the stored one)
    clear_secrets: List[str] = []
    enabled: Optional[bool] = None


@router.put("/api/superadmin/settings/{section}")
def save_settings(section: str, body: SettingsIn, request: Request, db: Session = Depends(get_db),
                  user: models.User = Depends(require_perm(PERM))):
    if section not in ss.SECTIONS:
        raise HTTPException(status_code=404, detail="Unknown settings section")
    spec = ss.SECTIONS[section]
    fields = {f["name"]: f for f in spec["fields"]}
    unknown = [k for k in list(body.data) + list(body.secrets) + body.clear_secrets if k not in fields and k not in {s["name"] for s in spec["secrets"]}]
    if unknown:
        raise HTTPException(status_code=422, detail="Unknown setting: " + ", ".join(sorted(set(unknown))))
    row = db.query(models.AppSetting).get(section)
    cur = ss.load(db, section)
    cur_data = _tax_values(db) if section == "tax" else dict(cur["data"])
    new_data, errors = dict(cur_data), {}
    for name, val in body.data.items():
        try:
            new_data[name] = ss._clean_value(fields[name], val)
        except ValueError as e:
            errors[name] = str(e)
    if errors:
        raise HTTPException(status_code=422, detail=next(iter(errors.values())))
    if section == "tax":
        new_data["igst_rate"] = round(float(new_data["cgst_rate"]) + float(new_data["sgst_rate"]), 2)
    if section == "maps" and new_data["max_search_radius_km"] < new_data["default_search_radius_km"]:
        raise HTTPException(status_code=422, detail="Maximum search radius cannot be below the default radius")
    secrets = dict(cur["secrets"])
    names = {s["name"] for s in spec["secrets"]}
    changed_secrets = []
    for name, val in body.secrets.items():
        if val and val.strip():
            if len(val) > 400:
                raise HTTPException(status_code=422, detail="Credential is too long")
            secrets[name] = val.strip(); changed_secrets.append((name, "changed"))
    for name in body.clear_secrets:
        if name in names and secrets.pop(name, None) is not None:
            changed_secrets.append((name, "cleared"))
    enabled = cur["enabled"] if body.enabled is None else bool(body.enabled)
    if enabled and section == "email" and not (new_data["smtp_host"] and new_data["sender_email"]):
        raise HTTPException(status_code=422, detail="Enter the SMTP host and sender email before enabling email")
    if enabled and section == "whatsapp" and not (new_data["phone_number_id"] and secrets.get("access_token")):
        raise HTTPException(status_code=422, detail="Enter the Phone Number ID and access token before enabling WhatsApp")
    if enabled and section == "sms" and not new_data["endpoint"]:
        raise HTTPException(status_code=422, detail="Enter the SMS API endpoint before enabling SMS")
    if enabled and section == "maps" and not secrets.get("api_key"):
        raise HTTPException(status_code=422, detail="Save a Google Maps API key before enabling Maps")
    if section == "payment" and enabled and new_data["gateway"] not in ("test",) and not (secrets.get("api_key") and secrets.get("secret_key")):
        raise HTTPException(status_code=422, detail="Enter the API key and secret key for the %s gateway" % new_data["gateway"])
    if section == "payment" and new_data["mode"] == "live" and new_data["gateway"] == "test":
        raise HTTPException(status_code=422, detail="The built-in test gateway can't run in Live mode. Choose a real gateway first.")

    # --- history (secrets: only the fact that they changed) ---
    who, now = user.email, services.now_str()
    def hist(field, old, new, secret=False):
        db.add(models.SettingsHistory(section=section, field=field, old_value="" if secret else str(old)[:200], new_value=new if secret else str(new)[:200],
                                      is_secret=secret, changed_by=who, changed_at=now, ip=_ip(request)))
    for k, v in new_data.items():
        if cur_data.get(k) != v:
            hist(k, cur_data.get(k, ""), v)
    for name, what in changed_secrets:
        hist(name, "", what, True)
    if enabled != cur["enabled"]:
        hist("enabled", cur["enabled"], enabled)

    if section == "tax":
        try:
            _tax_save(db, new_data, user)
        except ValueError as e:
            raise HTTPException(status_code=422, detail=str(e))
    else:
        if not row:
            row = models.AppSetting(section=section)
            db.add(row)
        row.data, row.secrets, row.enabled = new_data, ss.encrypt(secrets), enabled
        row.updated_at, row.updated_by = now, who
    if section == "payment":                      # the Settings page controls which methods checkout offers
        for code, flag in (("cod", "allow_cod"), ("upi", "allow_upi"), ("card", "allow_card"), ("qr", "allow_qr")):
            pm = db.query(models.PaymentMethod).get(code)
            if pm:
                pm.enabled = bool(new_data[flag])
    if section == "general" and new_data["default_currency"] != cur_data.get("default_currency"):
        pass
    rbac.audit(db, user, "settings." + section, "settings", section,
               {"fields": [k for k in new_data if cur_data.get(k) != new_data[k]], "secrets": [n for n, _ in changed_secrets], "enabled": enabled}, _ip(request))
    db.commit()
    ss.invalidate()
    return _section_out(db, section)


class TestIn(BaseModel):
    to: str = ""


@router.post("/api/superadmin/settings/{section}/test")
def test_settings(section: str, body: TestIn, request: Request, db: Session = Depends(get_db), user: models.User = Depends(require_perm(PERM))):
    if section not in ss.SECTIONS or not ss.SECTIONS[section]["testable"]:
        raise HTTPException(status_code=404, detail="This section has no connection test")
    to = body.to.strip()
    if to and section in ("sms", "whatsapp") and len(models.normalize_phone(to)) != 10:
        raise HTTPException(status_code=422, detail="Enter a 10-digit mobile number for the test message")
    if to and section == "email" and "@" not in to:
        raise HTTPException(status_code=422, detail="Enter a valid email address for the test message")
    res = ss.test_connection(db, section, to)
    rbac.audit(db, user, "settings.test", "settings", section, {"ok": res["ok"], "message": res["message"][:160]}, _ip(request))
    db.commit()
    return res


@router.get("/api/superadmin/settings/{section}/history")
def settings_history(section: str, limit: int = 100, db: Session = Depends(get_db), user: models.User = Depends(require_perm(PERM))):
    if section not in ss.SECTIONS:
        raise HTTPException(status_code=404, detail="Unknown settings section")
    rows = db.query(models.SettingsHistory).filter(models.SettingsHistory.section == section).order_by(models.SettingsHistory.id.desc()).limit(min(limit, 300)).all()
    return [{"id": r.id, "field": r.field, "old": r.old_value, "new": r.new_value, "secret": bool(r.is_secret), "by": r.changed_by, "at": r.changed_at, "ip": r.ip} for r in rows]


@router.get("/api/superadmin/notification-log")
def notification_log(limit: int = 50, db: Session = Depends(get_db), user: models.User = Depends(require_perm(PERM))):
    rows = db.query(models.NotificationLog).order_by(models.NotificationLog.id.desc()).limit(min(limit, 200)).all()
    return [{"id": r.id, "channel": r.channel, "event": r.event, "to": r.recipient, "status": r.status, "detail": r.detail, "at": r.created_at} for r in rows]


# ------------------------------------------------------------------ public config
@router.get("/api/config/public")
def public_config(db: Session = Depends(get_db)):
    return ss.public_config(db)


# ------------------------------------------------------------------ webhooks
@router.get("/api/webhooks/whatsapp")
def whatsapp_verify(request: Request, db: Session = Depends(get_db)):
    """Meta's one-time callback verification: echo hub.challenge when the verify token matches."""
    q = request.query_params
    token = ss.secret(db, "whatsapp", "verify_token")
    if q.get("hub.mode") == "subscribe" and token and hmac.compare_digest(q.get("hub.verify_token", ""), token):
        return Response(content=q.get("hub.challenge", ""), media_type="text/plain")
    raise HTTPException(status_code=403, detail="Verification failed")


@router.post("/api/webhooks/whatsapp")
async def whatsapp_event(request: Request, db: Session = Depends(get_db)):
    raw = await request.body()
    secret = ss.secret(db, "whatsapp", "app_secret")
    sig = request.headers.get("X-Hub-Signature-256", "")
    if not (secret and sig and hmac.compare_digest(sig.replace("sha256=", ""), hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest())):
        raise HTTPException(status_code=403, detail="Invalid signature")
    db.add(models.NotificationLog(channel="whatsapp", event="inbound", recipient="", status="received", detail=raw[:250].decode("utf-8", "replace"), created_at=services.now_str()))
    db.commit()
    return {"ok": True}


@router.post("/api/webhooks/payment")
async def payment_webhook(request: Request, db: Session = Depends(get_db)):
    """Gateway callback. Body: {"order_no": "...", "status": "paid|failed", "reference": "..."}.
    Must carry X-Signature = hex HMAC-SHA256(body, webhook secret). Idempotent; never trusts an unsigned call."""
    raw = await request.body()
    secret = ss.secret(db, "payment", "webhook_secret")
    sig = request.headers.get("X-Signature", "")
    if not secret or not sig or not hmac.compare_digest(sig, hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()):
        raise HTTPException(status_code=403, detail="Invalid signature")
    try:
        j = json.loads(raw)
        order_no, status, ref = str(j["order_no"]), str(j["status"]), str(j.get("reference", ""))[:60]
    except (ValueError, KeyError):
        raise HTTPException(status_code=422, detail="Malformed payload")
    if status not in ("paid", "failed"):
        raise HTTPException(status_code=422, detail="status must be paid or failed")
    o = db.query(models.Order).filter(models.Order.order_no == order_no).first()
    if not o or o.payment_method not in ("card", "upi"):
        raise HTTPException(status_code=404, detail="Order not found")
    if o.payment_status != status and not (o.payment_status == "paid" and status == "failed"):
        o.payment_status, o.payment_ref = status, ref or o.payment_ref
        services.notify_customer(db, o, "Payment " + ("received" if status == "paid" else "failed"),
                                 "Payment for order %s is %s." % (o.order_no, status), event="payment_confirmation" if status == "paid" else "general")
        rbac.audit(db, None, "payment.webhook", "order", o.id, {"status": status, "reference": ref})
        db.commit()
    return {"ok": True}
