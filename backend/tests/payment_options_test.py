"""Store-level payment options: a merchant chooses which payment options its customers see and may use.
Run with the server up, then tests/cleanup_test_data.py."""
import json, sys, time, urllib.request
import os
BASE = os.environ.get("VAASAL_URL", "http://127.0.0.1:8000")
RUN = str(int(time.time()))[-6:]
PW = "Secret123"
res = {"p": 0, "f": 0}


def call(m, p, body=None, tok=None):
    req = urllib.request.Request(BASE + p, data=json.dumps(body).encode() if body is not None else None, method=m)
    if body is not None: req.add_header("Content-Type", "application/json")
    if tok: req.add_header("Authorization", "Bearer " + tok)
    try:
        with urllib.request.urlopen(req) as r: return r.status, json.loads(r.read() or b"null")
    except urllib.error.HTTPError as e:
        try: return e.code, json.loads(e.read())
        except Exception: return e.code, {}


def check(n, c, i=""):
    res["p" if c else "f"] += 1
    print(("PASS  " if c else "FAIL  ") + n + ("" if c else "  -> %s" % (i,)))


k = [0]
def ph():
    k[0] += 1; return "9%s%03d" % (RUN, k[0])


s, terms = call("GET", "/api/terms/current")
def store(name):
    s, r = call("POST", "/api/auth/signup", {"email": "%s%s@test.vaasal" % (name.lower(), RUN), "password": PW, "name": name + " Owner", "role": "merchant",
                                             "phone": ph(), "address": "1 Pay Street, Velapadi", "pincode": "632002", "store_name": "QA-CR11 %s %s" % (name, RUN),
                                             "accept_terms": True, "terms_version": terms["version"]})
    assert s == 200, r
    t = r["token"]
    s, p = call("POST", "/api/products", {"name": "Pay Rice", "ta": "அரிசி", "category": "staples", "price": 100, "unit": "1 kg", "stock": 50}, t)
    assert s == 200, p
    return t, r["merchant_id"], p["id"]


AT, AID, APID = store("PayA")
BT, BID, BPID = store("PayB")
s, cfg = call("GET", "/api/merchants/me/payment-settings", tok=AT)
codes = [m["code"] for m in cfg["methods"]]
check("merchant sees the platform's payment options with on/off state", s == 200 and "cod" in codes and all(m["enabled"] for m in cfg["methods"]) and not cfg["methods_custom"], cfg.get("methods"))
check("'Scan QR Code' is flagged until the store adds a UPI ID", any(m["code"] == "qr" and m["needs_upi"] for m in cfg["methods"]) or "qr" not in codes)
s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "", "note": "", "qr_url": "", "payment_methods": []}, AT)
check("at least one option must stay on", s == 422, (s, r))
s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "", "note": "", "qr_url": "", "payment_methods": ["cod", "bitcoin"]}, AT)
check("unknown options are rejected", s == 422, (s, r))
if "qr" in codes:
    s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "", "note": "", "qr_url": "", "payment_methods": ["cod", "qr"]}, AT)
    check("'Scan QR Code' needs the store's UPI ID", s == 422, (s, r))
s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "", "note": "", "qr_url": "", "payment_methods": ["cod"]}, AT)
check("store A offers Cash on Delivery only", s == 200 and r["offered"] == ["cod"] and r["methods_custom"], r.get("offered"))
s, la = call("GET", "/api/payment-methods?merchant_id=" + AID)
s2, lb = call("GET", "/api/payment-methods?merchant_id=" + BID)
check("store A's customers see only Cash on Delivery", [m["code"] for m in la] == ["cod"], la)
check("store B's customers still see all its options (choice is per store)", len(lb) >= 1 and {m["code"] for m in lb} >= {"cod"} and len(lb) >= len(la), [m["code"] for m in lb])
s, r = call("GET", "/api/payment-methods?merchant_id=nope")
check("unknown store -> 404", s == 404, s)

s, cu = call("POST", "/api/auth/signup", {"email": "paycust%s@test.vaasal" % RUN, "password": PW, "name": "Pay Customer", "role": "customer", "phone": ph(),
                                          "address": "7 Pay Lane, Velapadi", "pincode": "632002"})
CT = cu["token"]
s, a = call("POST", "/api/addresses", {"label": "Home", "name": "Pay Customer", "phone": ph(), "line1": "7 Pay Lane, Velapadi", "pincode": "632002",
                                       "area": "Velapadi", "city": "Vellore", "state": "Tamil Nadu"}, CT)
online = [m["code"] for m in lb if m["kind"] in ("card", "upi")]
if online:
    det = {"card_number": "4111111111111111", "card_expiry": "12/30", "card_cvv": "123"} if online[0] == "card" else {"upi_app": "gpay", "upi_id": "cust@okbank"}
    s, r = call("POST", "/api/orders", {"lines": [{"id": APID, "qty": 1}], "payment_method": online[0], "payment_details": det, "address_id": a["id"], "idempotency_key": "pa1" + RUN}, CT)
    check("server refuses an option store A switched off", s == 422 and "doesn't accept" in r.get("detail", ""), (s, r))
    s, r = call("POST", "/api/orders", {"lines": [{"id": BPID, "qty": 1}], "payment_method": online[0], "payment_details": det, "address_id": a["id"], "idempotency_key": "pb1" + RUN}, CT)
    check("the same option still works at store B", s == 200 and r["payment_method"] == online[0], (s, r))
s, r = call("POST", "/api/orders", {"lines": [{"id": APID, "qty": 1}], "payment_method": "cod", "address_id": a["id"], "idempotency_key": "pa2" + RUN}, CT)
check("Cash on Delivery works at store A", s == 200 and r["payment_method"] == "cod", (s, r))
s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "", "note": "", "qr_url": "", "payment_methods": ["cod"]}, CT)
check("customers can't change store payment options", s == 403, s)
s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "paya@okbank", "note": "", "qr_url": ""}, AT)
check("saving the UPI ID keeps the chosen options", s == 200 and r["offered"] == ["cod"], r.get("offered"))
print("\n%d passed, %d failed" % (res["p"], res["f"]))
sys.exit(1 if res["f"] else 0)
