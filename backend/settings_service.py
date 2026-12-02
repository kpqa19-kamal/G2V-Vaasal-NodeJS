"""Vaasal — central application settings (Super Admin).

One row per section in `app_settings`: plain fields in `data`, credentials in one Fernet-encrypted blob.
Credentials are write-only: the API only ever says whether a secret is set (and shows its last 4 characters).
Every change is written to `settings_history` (secrets as "changed" only) and to the audit log.
The rest of the app reads settings through `get()` / `secret()` / `enabled()` so a saved value really changes behaviour:
  payment  -> which payment methods checkout offers, gateway test, webhook signature
  whatsapp / sms / email -> notifier.py (order + OTP messages), webhook verification
  maps     -> geocoding of unknown PIN codes, default / maximum store search radius
  general  -> public config (name, logo, currency, maintenance mode)
  tax      -> subscription GST rates / place of supply / invoice numbering
  delivery -> default delivery charges, delivery on/off, partner rules, status notifications
"""
import base64
import hashlib
import json
import os
import re
import smtplib
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

from cryptography.fernet import Fernet, InvalidToken
from sqlalchemy.orm import Session

import models
import services
from auth import SECRET

STATUS_CHOICES = ["confirmed", "packing", "out", "delivered", "cancelled"]
CURRENCIES = {"INR": "₹", "USD": "$", "EUR": "€", "GBP": "£", "AED": "AED "}

F = lambda name, label, type="text", default="", **kw: dict(name=name, label=label, type=type, default=default, **kw)
SECTIONS: Dict[str, dict] = {
    "payment": {
        "title": "Payment Gateway", "icon": "💳", "toggle": "Enable payment gateway (card & UPI payments)", "testable": True,
        "help": "Card and UPI checkout use the gateway below. Cash on Delivery and store QR payments do not need a gateway. The built-in test gateway moves no real money.",
        "fields": [
            F("gateway", "Payment gateway", "select", "test", choices=["test", "razorpay", "stripe", "payu", "custom"], help="'test' is the built-in sandbox gateway"),
            F("merchant_id", "Merchant ID", "text", "", max=80),
            F("mode", "Mode", "select", "test", choices=["test", "live"]),
            F("webhook_url", "Webhook URL", "url", "", help="Give this URL to the gateway: /api/webhooks/payment (signed with the webhook secret)"),
            F("success_url", "Payment success URL", "url", ""), F("failure_url", "Payment failure URL", "url", ""),
            F("allow_cod", "Offer Cash on Delivery", "bool", True), F("allow_upi", "Offer UPI", "bool", True),
            F("allow_card", "Offer Card payments", "bool", True), F("allow_qr", "Offer 'Scan QR code' (store UPI)", "bool", True),
        ],
        "secrets": [F("api_key", "API key"), F("secret_key", "Secret key"), F("webhook_secret", "Webhook signing secret")],
    },
    "whatsapp": {
        "title": "WhatsApp Business", "icon": "💬", "toggle": "Enable WhatsApp notifications", "testable": True,
        "help": "Messages go through the WhatsApp Cloud API. Placeholders: {order_no} {customer} {store} {status} {total} {payment}.",
        "fields": [
            F("business_account_id", "WhatsApp Business Account ID", "text", "", max=60), F("phone_number_id", "Phone Number ID", "text", "", max=60),
            F("display_number", "WhatsApp sender number", "text", "8886598822", max=15, help="The business number registered on the WhatsApp Cloud API (its Phone Number ID goes below)."),
            F("sender_name", "Message heading", "text", "Vaasal order", max=40, help="Shown in bold at the top of every WhatsApp message."),
            F("send_otp", "Send login / reset OTP codes by WhatsApp", "bool", True),
            F("otp_template", "Approved template name for OTP (optional)", "text", "", max=60, help="Business-initiated messages need a Meta-approved template. Its body gets the code as {{1}}. Blank = plain text (only delivered inside a 24h chat window)."),
            F("merchant_template", "Approved template name for merchant new-order alert (optional)", "text", "", max=60, help="Body variables: {{1}} order no, {{2}} customer, {{3}} total, {{4}} store. Blank = plain text."),
            F("template_language", "Template language code", "text", "en", max=10),
            F("api_version", "Graph API version", "text", "v19.0", max=10), F("webhook_url", "Webhook URL", "url", "", help="Callback URL for Meta: /api/webhooks/whatsapp"),
            F("notify_customers", "Notify customers", "bool", True), F("notify_merchants", "Notify merchants", "bool", True),
            F("tpl_order_confirmation", "Template: order confirmation", "textarea", "Hi {customer}, your order {order_no} with {store} is placed. Total {total}.", max=500),
            F("tpl_otp", "Template: OTP", "textarea", "{code} is your Vaasal verification code. Valid for {minutes} minutes. Do not share it.", max=300),
            F("tpl_order_status", "Template: order status update", "textarea", "Order {order_no}: {status}.", max=500),
            F("tpl_payment_confirmation", "Template: payment confirmation", "textarea", "Payment for order {order_no} is {payment}. Thank you!", max=500),
            F("tpl_delivery_update", "Template: delivery update", "textarea", "Delivery update for {order_no}: {status}.", max=500),
            F("tpl_order_cancelled", "Template: order cancellation", "textarea", "Order {order_no} has been cancelled.", max=500),
            F("tpl_merchant_new_order", "Template: merchant new order", "textarea", "New order {order_no} from {customer} at {store}. Total {total}.", max=500),
        ],
        "secrets": [F("access_token", "Access token"), F("verify_token", "Webhook verification token"), F("app_secret", "App secret (webhook signature)")],
    },
    "sms": {
        "title": "SMS", "icon": "📱", "toggle": "Enable SMS", "testable": True,
        "help": "The provider endpoint receives a JSON POST: {\"to\", \"sender\", \"message\"} with the API key as a Bearer token (MSG91 style presets are sent as their own format).",
        "fields": [
            F("provider", "SMS provider", "select", "generic", choices=["generic", "msg91", "textlocal"]), F("endpoint", "API endpoint", "url", ""),
            F("sender_id", "Sender ID", "text", "VAASAL", max=11),
            F("otp_expiry_minutes", "OTP validity (minutes)", "number", 5, min=1, max=15), F("otp_length", "OTP length", "number", 6, min=6, max=6, readonly=True, help="Fixed at 6 digits"),
            F("send_otp", "Send OTP codes by SMS", "bool", True), F("notify_customers", "Order SMS to customers", "bool", True),
            F("tpl_otp", "Template: OTP", "textarea", "{code} is your Vaasal verification code. Valid for {minutes} minutes.", max=300),
            F("tpl_order_confirmation", "Template: order confirmation", "textarea", "Vaasal: order {order_no} placed with {store}. Total {total}.", max=300),
            F("tpl_order_status", "Template: order status", "textarea", "Vaasal: order {order_no} is {status}.", max=300),
        ],
        "secrets": [F("api_key", "API key")],
    },
    "email": {
        "title": "Email (SMTP)", "icon": "✉️", "toggle": "Enable email notifications", "testable": True,
        "help": "Used for password-reset codes, order e-mails and test messages.",
        "fields": [
            F("smtp_host", "SMTP host", "text", "", max=120), F("smtp_port", "SMTP port", "number", 587, min=1, max=65535),
            F("username", "Email username", "text", "", max=120), F("sender_email", "Sender email", "email", ""), F("sender_name", "Sender name", "text", "Vaasal", max=60),
            F("security", "SSL / TLS", "select", "starttls", choices=["none", "starttls", "ssl"]),
            F("send_otp", "Send reset codes by email", "bool", True), F("notify_customers", "Order emails to customers", "bool", True),
        ],
        "secrets": [F("password", "Email password")],
    },
    "maps": {
        "title": "Google Maps / Location", "icon": "📍", "toggle": "Enable Google Maps integration", "testable": True,
        "help": "The key stays on the server. Geocoding fills in unknown PIN codes (area, city, state, coordinates) during address checks.",
        "fields": [
            F("geocoding_enabled", "Geocoding API (look up unknown PIN codes)", "bool", True), F("places_enabled", "Places API", "bool", False),
            F("country_restriction", "Restrict lookups to country code", "text", "in", max=2),
            F("default_search_radius_km", "Default store search radius (km)", "number", 10, min=1, max=50),
            F("max_search_radius_km", "Maximum store search radius (km)", "number", 50, min=1, max=100),
        ],
        "secrets": [F("api_key", "Google Maps API key")],
    },
    "general": {
        "title": "Application", "icon": "⚙️", "toggle": None, "testable": False, "help": "Name, branding, locale and maintenance mode.",
        "fields": [
            F("app_name", "Application name", "text", "Vaasal", max=60), F("logo_url", "Application logo", "image", ""), F("favicon_url", "Favicon", "image", ""),
            F("contact_number", "Contact number", "text", "", max=30), F("support_email", "Support email", "email", ""), F("company_address", "Company address", "textarea", "", max=300),
            F("default_country", "Default country", "text", "India", max=60), F("default_currency", "Default currency", "select", "INR", choices=list(CURRENCIES)),
            F("timezone", "Time zone", "select", "Asia/Kolkata", choices=["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "UTC"]),
            F("date_format", "Date format", "select", "DD/MM/YYYY", choices=["DD/MM/YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]),
            F("app_version", "Application version", "text", "2.0.0", max=20),
            F("maintenance_mode", "Maintenance mode (only admins can use the app)", "bool", False), F("maintenance_message", "Maintenance message", "textarea", "We are updating Vaasal. Please check back shortly.", max=300),
        ],
        "secrets": [],
    },
    "tax": {
        "title": "Tax & Subscription", "icon": "🧾", "toggle": None, "testable": False, "custom": True,
        "help": "GST applies to subscription payments only. Same state as the platform: CGST + SGST. Another state: IGST (the combined rate). Plans, prices and validity are managed under Subscription Plans.",
        "fields": [
            F("cgst_rate", "CGST rate (%)", "number", 9, min=0, max=25, step="0.01"), F("sgst_rate", "SGST rate (%)", "number", 9, min=0, max=25, step="0.01"),
            F("igst_rate", "IGST rate (%)", "number", 18, readonly=True, help="CGST + SGST"),
            F("supplier_state", "Platform state (place of supply)", "text", "Tamil Nadu", max=40), F("supplier_gstin", "Platform GSTIN", "text", "", max=15),
            F("invoice_prefix", "Tax invoice number prefix", "text", "VSI", max=10), F("invoice_footer", "Tax invoice footer note", "textarea", "", max=300),
        ],
        "secrets": [],
    },
    "delivery": {
        "title": "Delivery", "icon": "🛵", "toggle": None, "testable": False,
        "help": "Defaults for new merchants and platform-wide delivery rules.",
        "fields": [
            F("delivery_enabled", "Home delivery available (off = store pickup only)", "bool", True),
            F("default_delivery_fee", "Default delivery charge (₹)", "number", 29, min=0, max=1000), F("default_free_above", "Free delivery above (₹)", "number", 499, min=0, max=100000),
            F("require_online_partner", "Only online delivery partners can be assigned", "bool", False),
            F("allow_unlisted_pin", "Accept PIN codes missing from the PIN directory when a merchant serves them", "bool", True),
            F("notify_statuses", "Notify customers (WhatsApp / SMS / email) when an order becomes", "multi", STATUS_CHOICES, choices=STATUS_CHOICES),
        ],
        "secrets": [],
    },
}
SECTION_ORDER = ["payment", "whatsapp", "sms", "email", "maps", "general", "tax", "delivery"]
DEFAULT_ENABLED = {"payment": True}

# -------------------------------------------------------------- encryption
def _fernet() -> Fernet:
    seed = os.environ.get("VAASAL_SETTINGS_KEY") or SECRET.decode()
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(("vaasal-settings|" + seed).encode()).digest()))


def encrypt(d: Dict[str, str]) -> str:
    return _fernet().encrypt(json.dumps(d).encode()).decode() if d else ""


def decrypt(blob: str) -> Dict[str, str]:
    if not blob:
        return {}
    try:
        return json.loads(_fernet().decrypt(blob.encode()).decode())
    except (InvalidToken, ValueError):
        return {}


# ---------------------------------------------------------------- cache + readers
_cache: Dict[str, Any] = {}


def invalidate(section: Optional[str] = None):
    _cache.pop(section, None) if section else _cache.clear()


def _defaults(section: str) -> dict:
    return {f["name"]: f["default"] for f in SECTIONS[section]["fields"]}


def load(db: Session, section: str) -> dict:
    """{'data': merged fields, 'enabled': bool, 'secrets': {name: value}} - server-side use only."""
    hit = _cache.get(section)
    if hit and hit[0] > time.time():
        return hit[1]
    row = db.query(models.AppSetting).get(section)
    data = _defaults(section)
    if row and row.data:
        data.update(row.data)
    val = {"data": data, "enabled": bool(row.enabled) if row else DEFAULT_ENABLED.get(section, False),
           "secrets": decrypt(row.secrets) if row and row.secrets else {}}
    _cache[section] = (time.time() + 15, val)
    return val


def get(db: Session, section: str) -> dict:
    return load(db, section)["data"]


def enabled(db: Session, section: str) -> bool:
    return load(db, section)["enabled"]


def secret(db: Session, section: str, name: str) -> str:
    return load(db, section)["secrets"].get(name, "")


def currency_symbol(db: Session) -> str:
    return CURRENCIES.get(get(db, "general")["default_currency"], "₹")


def public_config(db: Session) -> dict:
    g, d, m = get(db, "general"), get(db, "delivery"), get(db, "maps")
    return {"app_name": g["app_name"], "logo_url": g["logo_url"], "favicon_url": g["favicon_url"], "contact_number": g["contact_number"],
            "support_email": g["support_email"], "company_address": g["company_address"], "country": g["default_country"],
            "currency": g["default_currency"], "currency_symbol": currency_symbol(db), "timezone": g["timezone"],
            "date_format": g["date_format"], "version": g["app_version"], "maintenance": bool(g["maintenance_mode"]),
            "maintenance_message": g["maintenance_message"], "delivery_enabled": bool(d["delivery_enabled"]),
            "payment_enabled": enabled(db, "payment"), "maps_enabled": enabled(db, "maps") and bool(secret(db, "maps", "api_key")),
            "default_radius_km": m["default_search_radius_km"], "max_radius_km": m["max_search_radius_km"]}


# ---------------------------------------------------------------- validation
def _clean_value(f: dict, v):
    t = f["type"]
    if f.get("readonly"):
        return f["default"]
    if t == "bool":
        return bool(v)
    if t == "number":
        try:
            n = float(v)
        except (TypeError, ValueError):
            raise ValueError("%s must be a number" % f["label"])
        if "min" in f and n < f["min"] or "max" in f and n > f["max"]:
            raise ValueError("%s must be between %s and %s" % (f["label"], f.get("min"), f.get("max")))
        return int(n) if n == int(n) and f.get("step") is None else round(n, 2)
    if t == "select":
        if v not in f["choices"]:
            raise ValueError("%s: choose one of %s" % (f["label"], ", ".join(f["choices"])))
        return v
    if t == "multi":
        vals = list(v or [])
        if any(x not in f["choices"] for x in vals):
            raise ValueError("%s: invalid selection" % f["label"])
        return vals
    v = re.sub(r"[ \t]+", " ", str(v or "")).strip() if t != "textarea" else str(v or "").strip()
    if len(v) > f.get("max", 300):
        raise ValueError("%s is too long (max %d)" % (f["label"], f.get("max", 300)))
    if t == "url" and v and not re.match(r"^https?://[^\s]+$", v):
        raise ValueError("%s must be a full URL starting with http:// or https://" % f["label"])
    if t == "email" and v and not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", v):
        raise ValueError("%s must be a valid email address" % f["label"])
    if t == "image" and v and not v.startswith("/uploads/"):
        raise ValueError("%s: upload the image with the uploader" % f["label"])
    return v


def mask(value: str) -> str:
    return ("•" * 8 + value[-4:]) if len(value) > 4 else "•" * 8


# ---------------------------------------------------------------- connection tests
def _http(method: str, url: str, headers: dict = None, body: bytes = None, timeout: int = 8):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read(20000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read(20000).decode("utf-8", "replace")


def test_connection(db: Session, section: str, to: str = "") -> dict:
    """Real call to the provider using the SAVED credentials. Returns {ok, message}."""
    st = load(db, section)
    d, sec = st["data"], st["secrets"]
    try:
        if section == "email":
            if not d["smtp_host"]:
                return {"ok": False, "message": "Enter the SMTP host first and save."}
            srv = _smtp_connect(d, sec)
            try:
                if to:
                    msg = _email_message(d, to, "Vaasal test email", "This is a test email from your Vaasal settings page.")
                    srv.send_message(msg)
                    return {"ok": True, "message": "Connected, signed in and sent a test email to %s." % to}
            finally:
                try: srv.quit()
                except Exception: pass
            return {"ok": True, "message": "Connected to %s:%s%s." % (d["smtp_host"], d["smtp_port"], " and signed in" if d["username"] else "")}
        if section == "maps":
            key = sec.get("api_key", "")
            if not key:
                return {"ok": False, "message": "Save a Google Maps API key first."}
            code, txt = _http("GET", "https://maps.googleapis.com/maps/api/geocode/json?" + urllib.parse.urlencode({"address": "Chennai", "key": key}))
            j = json.loads(txt)
            ok = j.get("status") == "OK"
            return {"ok": ok, "message": "Google Geocoding API responded OK." if ok else "Google replied %s: %s" % (j.get("status"), j.get("error_message", "check the key and enabled APIs"))}
        if section == "whatsapp":
            tok, pid = sec.get("access_token", ""), d["phone_number_id"]
            if not tok or not pid:
                return {"ok": False, "message": "Save the access token and Phone Number ID first."}
            code, txt = _http("GET", "https://graph.facebook.com/%s/%s?fields=display_phone_number,verified_name" % (d["api_version"], pid), {"Authorization": "Bearer " + tok})
            j = json.loads(txt)
            if code == 200:
                msg = "Connected to WhatsApp number %s (%s)." % (j.get("display_phone_number", "?"), j.get("verified_name", ""))
                if to:
                    ok, detail = send_whatsapp(db, to, "Test message from Vaasal settings.")
                    msg += " Test message %s." % ("sent" if ok else "not sent: " + detail)
                return {"ok": True, "message": msg}
            return {"ok": False, "message": "WhatsApp API: %s" % ((j.get("error") or {}).get("message") or "HTTP %d" % code)}
        if section == "sms":
            if not d["endpoint"]:
                return {"ok": False, "message": "Save the SMS API endpoint first."}
            if to:
                ok, detail = send_sms(db, to, "Test message from Vaasal settings.")
                return {"ok": ok, "message": "Test SMS sent." if ok else "SMS failed: " + detail}
            code, _ = _http("GET", d["endpoint"])
            return {"ok": code < 500, "message": "Endpoint reachable (HTTP %d). Enter a mobile number to send a real test SMS." % code if code < 500 else "Endpoint returned HTTP %d." % code}
        if section == "payment":
            gw, key, sk = d["gateway"], sec.get("api_key", ""), sec.get("secret_key", "")
            if gw == "test":
                return {"ok": True, "message": "Built-in test gateway is active (no real money moves)."}
            if not key or not sk:
                return {"ok": False, "message": "Save the API key and secret key first."}
            if gw == "razorpay":
                auth = base64.b64encode(("%s:%s" % (key, sk)).encode()).decode()
                code, txt = _http("GET", "https://api.razorpay.com/v1/payments?count=1", {"Authorization": "Basic " + auth})
                return {"ok": code == 200, "message": "Razorpay accepted the credentials." if code == 200 else "Razorpay rejected the credentials (HTTP %d)." % code}
            if gw == "stripe":
                code, txt = _http("GET", "https://api.stripe.com/v1/balance", {"Authorization": "Bearer " + sk})
                return {"ok": code == 200, "message": "Stripe accepted the secret key." if code == 200 else "Stripe rejected the key (HTTP %d)." % code}
            return {"ok": False, "message": "Connection test isn't available for the '%s' gateway; credentials are stored for your integration." % gw}
    except Exception as e:  # network / parsing problems are reported, never raised
        return {"ok": False, "message": "Connection failed: %s" % (str(e) or e.__class__.__name__)}
    return {"ok": False, "message": "This section has no connection test."}


# ---------------------------------------------------------------- senders (used by notifier.py)
def _smtp_connect(d: dict, sec: dict):
    host, port, mode = d["smtp_host"], int(d["smtp_port"]), d["security"]
    if mode == "ssl":
        srv = smtplib.SMTP_SSL(host, port, timeout=10, context=ssl.create_default_context())
    else:
        srv = smtplib.SMTP(host, port, timeout=10)
        srv.ehlo()
        if mode == "starttls":
            srv.starttls(context=ssl.create_default_context())
            srv.ehlo()
    if d["username"]:
        srv.login(d["username"], sec.get("password", ""))
    return srv


def _email_message(d: dict, to: str, subject: str, body: str):
    from email.message import EmailMessage
    m = EmailMessage()
    m["From"] = "%s <%s>" % (d["sender_name"] or "Vaasal", d["sender_email"] or d["username"])
    m["To"], m["Subject"] = to, subject
    m.set_content(body)
    return m


def send_email(db: Session, to: str, subject: str, body: str):
    d, sec = get(db, "email"), load(db, "email")["secrets"]
    if not d["smtp_host"]:
        return False, "SMTP host not configured"
    srv = _smtp_connect(d, sec)
    try:
        srv.send_message(_email_message(d, to, subject, body))
    finally:
        try: srv.quit()
        except Exception: pass
    return True, ""


def send_sms(db: Session, to: str, text: str):
    d, key = get(db, "sms"), secret(db, "sms", "api_key")
    if not d["endpoint"]:
        return False, "SMS endpoint not configured"
    to10 = models.normalize_phone(to)
    if d["provider"] == "msg91":
        body = json.dumps({"sender": d["sender_id"], "route": "4", "country": "91", "sms": [{"message": text, "to": [to10]}]}).encode()
        hdr = {"Content-Type": "application/json", "authkey": key}
    elif d["provider"] == "textlocal":
        body = urllib.parse.urlencode({"apikey": key, "numbers": "91" + to10, "message": text, "sender": d["sender_id"]}).encode()
        hdr = {"Content-Type": "application/x-www-form-urlencoded"}
    else:
        body = json.dumps({"to": "+91" + to10, "sender": d["sender_id"], "message": text}).encode()
        hdr = {"Content-Type": "application/json", "Authorization": "Bearer " + key}
    code, txt = _http("POST", d["endpoint"], hdr, body)
    return (code < 300, "" if code < 300 else "HTTP %d %s" % (code, txt[:120]))


def send_whatsapp(db: Session, to: str, text: str, template: str = "", params: list = None, heading: bool = True):
    """Send through the WhatsApp Cloud API. With `template` (a Meta-approved name) the message is a template
    message (works for business-initiated chats); otherwise plain text under the configured heading."""
    d, tok = get(db, "whatsapp"), secret(db, "whatsapp", "access_token")
    if not (d["phone_number_id"] and tok):
        return False, "WhatsApp credentials not configured"
    to_id = "91" + models.normalize_phone(to)
    if template:
        msg = {"messaging_product": "whatsapp", "to": to_id, "type": "template", "template": {
            "name": template, "language": {"code": d.get("template_language") or "en"},
            "components": [{"type": "body", "parameters": [{"type": "text", "text": str(p)} for p in (params or [])]}]}}
    else:
        head = (d.get("sender_name") or "").strip()
        msg = {"messaging_product": "whatsapp", "to": to_id, "type": "text",
               "text": {"body": ("*%s*\n%s" % (head, text)) if head and heading else text}}
    code, txt = _http("POST", "https://graph.facebook.com/%s/%s/messages" % (d["api_version"], d["phone_number_id"]),
                      {"Authorization": "Bearer " + tok, "Content-Type": "application/json"}, json.dumps(msg).encode())
    return (code < 300, "" if code < 300 else "HTTP %d %s" % (code, txt[:160]))
