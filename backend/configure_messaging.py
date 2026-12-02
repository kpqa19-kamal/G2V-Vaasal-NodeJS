"""Applies the WhatsApp settings from `messaging.env` (project folder) to the Settings page storage.

Run automatically by "Start Vaasal.command". It does nothing when the file is missing or has no credentials,
so OTP login keeps working in demo mode (code shown on screen) until real WhatsApp credentials exist.
Secrets are stored encrypted, exactly as if they were saved on Super Admin -> Settings -> WhatsApp.
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ENV = os.path.join(os.path.dirname(HERE), "messaging.env")


def read_env(path):
    out = {}
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    return out


def main():
    cfg = read_env(ENV)
    pid, tok = cfg.get("WHATSAPP_PHONE_NUMBER_ID", ""), cfg.get("WHATSAPP_ACCESS_TOKEN", "")
    if not (pid and tok):
        print("[messaging] messaging.env has no WhatsApp credentials -> WhatsApp stays off (OTP uses demo mode).")
        return
    sys.path.insert(0, HERE)
    import models
    import settings_service as ss
    from database import SessionLocal
    db = SessionLocal()
    try:
        row = db.query(models.AppSetting).get("whatsapp") or models.AppSetting(section="whatsapp")
        data = ss._defaults("whatsapp")
        data.update(row.data or {})
        data.update({
            "display_number": cfg.get("WHATSAPP_NUMBER", "8886598822"), "phone_number_id": pid,
            "business_account_id": cfg.get("WHATSAPP_BUSINESS_ACCOUNT_ID", data.get("business_account_id", "")),
            "sender_name": "Vaasal order", "send_otp": True, "notify_merchants": True,
            "otp_template": cfg.get("WHATSAPP_OTP_TEMPLATE", data.get("otp_template", "")),
            "merchant_template": cfg.get("WHATSAPP_ORDER_TEMPLATE", data.get("merchant_template", "")),
            "template_language": cfg.get("WHATSAPP_TEMPLATE_LANGUAGE", data.get("template_language", "en")),
        })
        data["tpl_merchant_new_order"] = "New order {order_no} from {customer} at {store}. Total {total}."
        secrets = ss.decrypt(row.secrets) if row.secrets else {}
        secrets["access_token"] = tok
        if cfg.get("WHATSAPP_VERIFY_TOKEN"):
            secrets["verify_token"] = cfg["WHATSAPP_VERIFY_TOKEN"]
        row.data, row.secrets, row.enabled = data, ss.encrypt(secrets), True
        row.updated_by, row.updated_at = "messaging.env", __import__("services").now_str()
        db.merge(row)
        db.commit()
        ss.invalidate("whatsapp")
        print("[messaging] WhatsApp enabled for %s (OTP + merchant order alerts, heading 'Vaasal order')." % data["display_number"])
    finally:
        db.close()


if __name__ == "__main__":
    main()
