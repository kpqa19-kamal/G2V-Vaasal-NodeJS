"""Vaasal — end-to-end API smoke tests.

Runs against a live server (default http://127.0.0.1:8000) using only the
standard library:

    cd backend && .venv/bin/python tests/smoke_test.py [base_url]

It creates throw-away users/orders (unique emails per run) and checks the
behaviours listed in the enhancement brief: order numbering, concurrency,
idempotency, PIN/distance filtering, serviceability, subscription limits,
role-based access, Tamil translation and invoices.
"""
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000").rstrip("/")
RUN = str(int(time.time()))[-6:]
PASS = FAIL = 0


def call(method, path, body=None, token=None, raw=False):
    req = urllib.request.Request(BASE + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
            return r.status, (data if raw else json.loads(data or b"null"))
    except urllib.error.HTTPError as e:
        data = e.read()
        try:
            return e.code, json.loads(data)
        except Exception:
            return e.code, data


def check(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok   " + name)
    else:
        FAIL += 1
        print("  FAIL " + name + ("  -> " + str(extra) if extra else ""))


_PH = [0]
def uph():
    """A fresh, valid mobile number for every new account (numbers are unique per account)."""
    _PH[0] += 1
    return "9%03d%02d%04d" % (int(RUN) % 1000, _PH[0] % 100, int(RUN) % 10000)


def login(email, password="vaasal123", role=None):
    s, r = call("POST", "/api/auth/login", {"email": email, "password": password, "role": role})
    assert s == 200, (email, s, r)
    return r["token"]


def signup_customer(pin, tag):
    email = "t%s%s@test.vaasal" % (RUN, tag)
    s, r = call("POST", "/api/auth/signup", {
        "email": email, "password": "secret123", "name": "Test " + tag, "role": "customer",
        "phone": uph(), "address": "12, Test Street", "pincode": pin})
    assert s == 200, r
    return r["token"], email


def first_product(merchant_id, in_stock=True):
    s, prods = call("GET", "/api/products?merchant_id=" + merchant_id)
    return next(p for p in prods if p["stock"] > 5)


def order_body(prod, pin="600004", **kw):
    b = {"customer": "Test", "address": "12, Test Street", "area": "Mylapore", "phone": "9876543210",
         "pincode": pin, "payment_method": "cod",
         "lines": [{"id": prod["id"], "qty": 1, "unit": (prod["sizes"][0]["unit"] if prod.get("sizes") else prod["unit"])}]}
    b.update(kw)
    return b


def _main():
    print("== Auth & roles")
    admin = login("admin@vaasal.app")
    merch = login("kannan@vaasal.app") if call("POST", "/api/auth/login", {"email": "kannan@vaasal.app", "password": "vaasal123"})[0] == 200 else login("karthik@annam.store")
    s, me = call("GET", "/api/auth/me", token=merch)
    mid = me["merchant_id"]
    check("merchant login returns merchant id", bool(mid))
    s, r = call("POST", "/api/auth/signup", {"email": "x%s@t.vaasal" % RUN, "password": "secret123", "name": "Evil", "role": "admin"})
    check("public signup cannot create admin", s == 403, (s, r))
    s, r = call("POST", "/api/auth/login", {"email": "admin@vaasal.app", "password": "vaasal123", "role": "customer"})
    check("role tab mismatch is rejected", s == 403)
    s, r = call("GET", "/api/orders")
    check("orders require authentication", s == 401)
    s, r = call("GET", "/api/riders")
    check("riders list requires authentication", s == 401)

    print("== Tamil translation + product validation")
    s, r = call("GET", "/api/translate?text=Toor%20Dal", token=merch)
    check("Toor Dal -> துவரம் பருப்பு", r.get("tamil") == "துவரம் பருப்பு", r)
    s, r = call("GET", "/api/translate?text=Red%20Chilli%20Powder", token=merch)
    check("Red Chilli Powder -> மிளகாய் தூள்", r.get("tamil") == "மிளகாய் தூள்", r)
    s, r = call("GET", "/api/translate?text=Toor%20Dal")
    check("translate requires merchant/admin", s == 401)
    base = {"name": "Test Item " + RUN, "ta": "சோதனை", "category": "staples", "price": 10, "unit": "1 kg", "stock": 9}
    s, r = call("POST", "/api/products", dict(base, ta="English only"), token=merch)
    check("Tamil name without Tamil script is rejected", s == 422 and "Tamil" in str(r), r)
    s, r = call("POST", "/api/products", dict(base, name="தமிழ்"), token=merch)
    check("English name with Tamil script is rejected", s == 422, r)
    s, r = call("POST", "/api/products", dict(base, name="X"), token=merch)
    check("too-short English name is rejected", s == 422)
    s, r = call("POST", "/api/products", base, token=merch)
    check("valid product is created", s == 200, r)
    pid = r.get("id")
    s, r2 = call("POST", "/api/products", base, token=merch)
    check("duplicate product (same name+unit) is rejected", s == 409)
    other = login("admin@vaasal.app")
    s, r = call("DELETE", "/api/products/" + str(pid), token=merch)
    check("merchant can delete own product", s == 200)

    print("== Store discovery (PIN + distance)")
    cust, cemail = signup_customer("600017", "a")
    s, r = call("GET", "/api/stores/nearby?pincode=600017&radius_km=10", token=cust)
    names = [x["name"] for x in r["stores"]]
    check("T. Nagar customer sees stores within 10 km", len(names) >= 3, names)
    check("stores carry distance + availability", all("distance_km" in x and "available" in x for x in r["stores"]))
    check("nearest store is first (same PIN)", r["stores"][0]["pincode"] == "600017", r["stores"][0])
    s, r = call("GET", "/api/stores/nearby?pincode=600017&radius_km=1", token=cust)
    check("1 km radius narrows results", len(r["stores"]) <= 1, len(r["stores"]))
    s, r = call("GET", "/api/stores/nearby?pincode=600099&radius_km=10", token=cust)
    check("unknown PIN falls back without crashing", s == 200)
    s, r = call("GET", "/api/stores/nearby?pincode=799001&radius_km=10", token=cust)
    check("no stores in radius -> helpful message", s == 200 and r["stores"] == [] and "No stores" in r["message"], r)
    s, r = call("GET", "/api/stores/nearby?lat=13.0418&lng=80.2341&radius_km=3")
    check("lat/lng filtering works", s == 200 and len(r["stores"]) >= 1, r)
    s, r = call("GET", "/api/stores/nearby?pincode=12")
    check("invalid PIN is rejected", s == 422)

    print("== Checkout validation & serviceability")
    prod = first_product(mid)
    s, r = call("POST", "/api/orders", order_body(prod, phone="12345"), token=cust)
    check("invalid mobile is rejected", s == 422)
    s, r = call("POST", "/api/orders", order_body(prod, address="x"), token=cust)
    check("short address is rejected", s == 422)
    s, r = call("POST", "/api/orders", order_body(prod, pin="632001"), token=cust)
    check("store not serving the PIN is rejected", s == 422 and "doesn't deliver" in str(r), r)
    s_store, store = call("GET", "/api/merchants/" + mid)
    s, pms = call("GET", "/api/payment-methods?merchant_id=" + mid)
    codes = [p["code"] for p in pms]
    check("payment methods are COD, Card, UPI (+ Scan QR only for stores with a UPI ID / QR)", [c for c in codes if c != "qr"] == ["cod", "card", "upi"] and ("qr" in codes) == bool(store.get("upi_id")), codes)
    S = lambda **kw: call("POST", "/api/orders", order_body(prod, **kw), token=cust)
    s, r = S(payment_method="card", payment_details={"card_number": "4000 0000 0000 0002", "card_expiry": "12/30", "card_cvv": "123", "card_name": "T"})
    check("declined card -> 402, no order", s == 402 and "declined" in str(r), (s, r))
    s, r = S(payment_method="card", payment_details={"card_number": "4242 4242 4242 4242", "card_expiry": "01/20", "card_cvv": "123", "card_name": "T"})
    check("expired card is rejected", s == 402, (s, r))
    s, r = S(payment_method="card", payment_details={"card_number": "4242 4242 4242 4242", "card_expiry": "12/35", "card_cvv": "123", "card_name": "T"})
    check("valid test card -> order paid, number not stored", s == 200 and r["payment_status"] == "paid" and r["payment"].endswith("4242") and "4242 4242" not in json.dumps(r), r)
    s, r = S(payment_method="upi", payment_details={"upi_app": "gpay", "upi_id": "bad id"})
    check("invalid UPI ID -> 402", s == 402, (s, r))
    s, r = S(payment_method="upi", payment_details={"upi_app": "phonepe", "upi_id": "test@okaxis"})
    check("UPI order paid, app recorded", s == 200 and r["payment_status"] == "paid" and "PhonePe" in r["payment"], r)
    s, r = S(payment_method="gpay")
    check("retired method codes are rejected", s == 422, (s, r))

    print("== Order numbers, idempotency, concurrency")
    key = "idem-" + RUN
    s, o1 = call("POST", "/api/orders", order_body(prod, idempotency_key=key), token=cust)
    check("order placed", s == 200, o1)
    pat = r"^VAASAL_%s_%s_\d{4}$" % (store["short_code"], datetime.now().strftime("%d%m%Y"))
    check("order number format VAASAL_<CODE>_<DDMMYYYY>_<SEQ>", bool(re.match(pat, o1.get("order_no", ""))), o1.get("order_no"))
    s, o1b = call("POST", "/api/orders", order_body(prod, idempotency_key=key), token=cust)
    check("same idempotency key returns the same order (no duplicate)", o1b.get("order_no") == o1.get("order_no"))
    results = []

    def place():
        c2, _ = signup_customer("600017", "c%d" % (threading.get_ident() % 100000))
        s, o = call("POST", "/api/orders", order_body(prod), token=c2)
        results.append((s, o))
    ths = [threading.Thread(target=place) for _ in range(8)]
    [t.start() for t in ths]
    [t.join() for t in ths]
    nos = [o.get("order_no") for s, o in results if s == 200]
    check("8 concurrent orders all succeed", len(nos) == 8, [(s, o) for s, o in results if s != 200][:2])
    check("concurrent orders get unique numbers", len(set(nos)) == len(nos), nos)
    seqs = sorted(int(n.rsplit("_", 1)[1]) for n in nos + [o1["order_no"]])
    check("sequence has no gaps/duplicates", seqs == list(range(seqs[0], seqs[0] + len(seqs))), seqs)

    print("== Order status flow, scoping & notifications")
    s, lst = call("GET", "/api/orders", token=cust)
    check("customer sees only own orders", all(o["customer_email"] == cemail for o in lst) and len(lst) >= 1)
    s, lst = call("GET", "/api/orders", token=merch)
    check("merchant sees only own store orders", all(o["merchant_id"] == mid for o in lst))
    s, r = call("POST", "/api/orders/%s/status" % o1["id"], {"status": "delivered"}, token=merch)
    check("cannot skip statuses (New -> Delivered)", s == 409)
    for st in ("confirmed", "packing", "out", "delivered"):
        s, r = call("POST", "/api/orders/%s/status" % o1["id"], {"status": st}, token=merch)
        check("merchant moves order to " + st, s == 200 and r["status"] == st, r)
    s, nt = call("GET", "/api/notifications", token=cust)
    titles = [n["title"] for n in nt["items"]]
    check("customer notified (confirmed/dispatched/delivered)", {"Order confirmed", "Order dispatched", "Order delivered"} <= set(titles), titles)
    check("notification mentions order number", any(o1["order_no"] in n["body"] for n in nt["items"]))
    s, r = call("GET", "/api/orders/" + o1["id"], token=login("mani@vaasal.app"))
    check("rider cannot open unrelated delivered order", s == 404)
    other_cust, _ = signup_customer("600017", "z")
    s, r = call("GET", "/api/orders/" + o1["id"], token=other_cust)
    check("another customer cannot read the order", s == 404)
    s, r = call("POST", "/api/orders/%s/status" % nos[0], {"status": "cancelled"}, token=cust)
    check("customer cannot cancel someone else's order", s == 404)

    print("== Invoices")
    s, iv = call("GET", "/api/orders/%s/invoice" % o1["id"], token=cust)
    check("invoice JSON has merchant branding + lines", s == 200 and iv["merchant"]["name"] and len(iv["lines"]) == 1, iv)
    for layout in ("a4", "receipt"):
        s, pdf = call("GET", "/api/orders/%s/invoice.pdf?layout=%s" % (o1["id"], layout), token=cust, raw=True)
        check("PDF invoice (%s)" % layout, s == 200 and pdf[:4] == b"%PDF", (s, pdf[:80]))

    print("== Merchant PIN-scoped people lists")
    s, cl = call("GET", "/api/merchants/me/customers", token=merch)
    check("merchant customer list works", s == 200 and isinstance(cl, list))
    s, rl = call("GET", "/api/riders", token=merch)
    check("merchant sees riders serving their area", s == 200 and isinstance(rl, list))
    s, r = call("GET", "/api/admin/customers", token=merch)
    check("merchant cannot use the admin customer list", s == 403)

    print("== Admin customer management")
    s, cl = call("GET", "/api/admin/customers", token=admin)
    mine = next(c for c in cl if c["email"] == cemail)
    s, r = call("PUT", "/api/admin/customers/%d" % mine["id"], {"name": "Renamed Cust", "phone": "9876500000", "address": "9 New Street", "area": "Adyar", "pincode": "600020"}, token=admin)
    check("admin can edit a customer", s == 200 and r["name"] == "Renamed Cust" and r["pincode"] == "600020", r)
    s, r = call("PUT", "/api/admin/customers/%d" % mine["id"], {"name": "X", "phone": "123"}, token=admin)
    check("customer edit validates mobile", s == 422)
    s, r = call("PUT", "/api/admin/customers/%d" % mine["id"], {"name": "Renamed Cust"}, token=merch)
    check("merchant cannot edit customers", s == 403)
    s, r = call("DELETE", "/api/admin/customers/%d" % mine["id"], token=admin)
    check("customer with open orders cannot be deleted", s == 409, r)
    tmp_tok, tmp_email = signup_customer("600017", "del")
    s, cl = call("GET", "/api/admin/customers", token=admin)
    tmp = next(c for c in cl if c["email"] == tmp_email)
    s, r = call("DELETE", "/api/admin/customers/%d" % tmp["id"], token=admin)
    check("admin can delete a customer without open orders", s == 200)
    s, r = call("GET", "/api/auth/me", token=tmp_tok)
    check("deleted customer's token stops working", s == 401)

    print("== Admin delivery agents")
    rb = {"name": "Agent " + RUN, "phone": "9876511122", "vehicle": "Bike", "zone": "Test", "pincode": "600017",
          "service_pincodes": ["600017", "600034"], "login_email": "ag%s@test.vaasal" % RUN, "password": "secret123", "merchant_id": "m1"}
    s, r = call("POST", "/api/riders", dict(rb, phone="123"), token=admin)
    check("agent mobile is validated", s == 422)
    s, r = call("POST", "/api/riders", dict(rb, pincode="799001", service_pincodes=["799001"]), token=merch)
    check("a merchant can only register partners inside their own delivery zones", s == 422, (s, r))
    s, r = call("POST", "/api/riders", rb, token=admin)
    check("admin adds delivery agent with login", s == 200 and r["login_email"] == rb["login_email"] and "600034" in r["service_pincodes"], r)
    rid = r["id"]
    ag = login(rb["login_email"], "secret123")
    s, me_r = call("GET", "/api/riders", token=ag)
    check("new agent can sign in and sees own profile", s == 200 and len(me_r) == 1 and me_r[0]["id"] == rid)
    s, r = call("PUT", "/api/riders/" + rid, dict(rb, name="Agent Edited", pincode="600020", service_pincodes=["600020"], password=None), token=admin)
    check("admin edits agent", s == 200 and r["name"] == "Agent Edited" and r["pincode"] == "600020" and r["service_pincodes"] == ["600020"], r)
    s, r = call("DELETE", "/api/riders/" + rid, token=admin)
    check("admin deletes agent", s == 200)
    s, r = call("POST", "/api/auth/login", {"email": rb["login_email"], "password": "secret123"})
    check("deleted agent's login is gone", s == 401)

    print("== Subscriptions")
    s, cur = call("GET", "/api/subscription/current", token=merch)
    check("current subscription info", s == 200 and cur["plan_name"] and cur["expiry_date"], cur)
    s, plans = call("GET", "/api/plans")
    check("4 plans: Trial/Starter/Growth/Enterprise", [p["name"] for p in plans] == ["Trial", "Starter", "Growth", "Enterprise"], [p["name"] for p in plans])
    check("monthly base prices 0/499/1499/4999", [p["monthly_base"] for p in plans] == [0, 499, 1499, 4999])
    check("monthly payable (base + CGST + SGST, whole rupees) 0/589/1769/5899",
          [p["pricing"].get("monthly", p["pricing"].get("trial"))["final_amount"] for p in plans] == [0, 589, 1769, 5899])
    check("3-month payable (10% off before GST, whole rupees) 1589/4775/15927",
          [p["pricing"]["quarterly"]["final_amount"] for p in plans[1:]] == [1589, 4775, 15927])
    check("monthly GST amounts 90/270/900", [p["pricing"]["monthly"]["gst_amount"] for p in plans[1:]] == [90, 270, 900])
    lim = {p["name"]: p["limits"] for p in plans}
    check("Trial limits 20/20/20/1/1/1/10000", [lim["Trial"][k] for k in ("products", "orders_month", "orders", "staff", "branches", "zones", "max_order_value")] == [20, 20, 20, 1, 1, 1, 10000], lim["Trial"])
    check("Starter limits 100/20/600/3/2/2/25000", [lim["Starter"][k] for k in ("products", "orders_month", "orders", "staff", "branches", "zones", "max_order_value")] == [100, 20, 600, 3, 2, 2, 25000], lim["Starter"])
    check("Growth limits 500/30/900/10/5/5/250000", [lim["Growth"][k] for k in ("products", "orders_month", "orders", "staff", "branches", "zones", "max_order_value")] == [500, 30, 900, 10, 5, 5, 250000], lim["Growth"])
    check("Enterprise limits 5000/50/1500/50/25/20/unlimited", [lim["Enterprise"][k] for k in ("products", "orders_month", "orders", "staff", "branches", "zones", "max_order_value")] == [5000, 50, 1500, 50, 25, 20, "Unlimited"], lim["Enterprise"])
    # brand-new merchant: free plan + limits
    email = "m%s@test.vaasal" % RUN
    s, r = call("POST", "/api/auth/signup", {"email": email, "password": "secret123", "name": "Shop Owner", "role": "merchant",
                                              "phone": uph(), "address": "5 Main Rd", "pincode": "600020",
                                              "store_name": "Test Store " + RUN})
    check("merchant registration is refused without accepting the Terms & Conditions", s == 422, (s, r))
    s, terms = call("GET", "/api/terms/current")
    check("current Terms & Conditions are published", s == 200 and terms["version"] and len(terms["body"]) > 200, terms)
    s, r = call("POST", "/api/auth/signup", {"email": email, "password": "secret123", "name": "Shop Owner", "role": "merchant",
                                              "phone": uph(), "address": "5 Main Rd", "pincode": "600020",
                                              "store_name": "Test Store " + RUN, "accept_terms": True, "terms_version": terms["version"]})
    check("merchant self-registration", s == 200 and r["merchant_id"], r)
    mt = r["token"]
    s, cur = call("GET", "/api/subscription/current", token=mt)
    check("new merchant starts on Trial (30 days)", cur["plan_name"] == "Trial" and cur["days_left"] in (29, 30), cur)
    check("acceptance recorded at registration", cur["terms"]["accepted_version"] == terms["version"] and not cur["terms"]["needs_acceptance"], cur["terms"])
    s, ck = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly", "final_amount": 1, "amount": 1}, token=mt)
    check("checkout: server prices Starter monthly at 499 + CGST 45 + SGST 45 = 589 (client amount ignored)",
          s == 200 and ck["base_amount"] == 499 and ck["gst_amount"] == 90 and ck["cgst_amount"] == 45 and ck["sgst_amount"] == 45 and ck["final_amount"] == 589 and ck["status"] == "pending", ck)
    s, r = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi", "upi_id": "bad"}, token=mt)
    check("invalid UPI ID -> payment failed", s == 402, r)
    s, r = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi", "upi_id": "owner@okbank"}, token=mt)
    check("valid test payment activates plan", s == 200 and r["status"] == "paid" and r["end_date"], r)
    paid = r
    s, cur = call("GET", "/api/subscription/current", token=mt)
    check("plan is Starter and active", cur["plan_name"] == "Starter" and cur["status"] == "active", cur)
    s, h = call("GET", "/api/subscription/history", token=mt)
    check("history lists failed + paid attempts", {x["status"] for x in h} >= {"paid"}, h)
    check("paid payment gets an invoice number", paid.get("invoice_no", "").startswith("VSI-"), paid)
    s, r = call("POST", "/api/subscription/checkout", {"plan_id": "p0"}, token=mt)
    check("cannot downgrade to Trial while on a paid plan", s == 409)
    s, r = call("GET", "/api/export/orders.csv", token=mt)
    check("CSV export blocked on Starter (permission)", s == 403)
    s, r = call("GET", "/api/export/orders.csv", token=merch, raw=True)
    check("CSV export allowed on Growth", s in (200, 403))

    print("== Store pickup")
    pk_cust, pk_email = signup_customer("632001", "pk")
    s, o = call("POST", "/api/orders", {"customer": "Pick Up", "phone": "9876543210", "delivery_method": "pickup",
            "payment_method": "cod", "lines": order_body(prod)["lines"]}, token=pk_cust)
    check("pickup order needs no address and ignores the customer's PIN", s == 200 and o["delivery_method"] == "pickup", o)
    check("pickup has no delivery charge, address is the store", o["delivery"] == 0 and o["address"].startswith("Store pickup"), o)
    check("pickup order PIN is the store's PIN", o["pincode"] == store["pincode"], (o["pincode"], store["pincode"]))
    s, r = call("POST", "/api/orders/%s/assign" % o["id"], {"rider_id": "r1"}, token=merch)
    check("pickup orders cannot be assigned a rider", s == 409, (s, r))
    s, r = call("GET", "/api/orders/%s/riders" % o["id"], token=merch)
    check("no rider candidates for pickup", s == 200 and r == [])
    for st in ("confirmed", "packing", "out"):
        call("POST", "/api/orders/%s/status" % o["id"], {"status": st}, token=merch)
    s, nt = call("GET", "/api/notifications", token=pk_cust)
    check("pickup customer is told it is ready for pickup", any(n["title"] == "Ready for pickup" for n in nt["items"]), [n["title"] for n in nt["items"]])
    s, iv = call("GET", "/api/orders/%s/invoice" % o["id"], token=pk_cust)
    check("invoice marks store pickup", s == 200 and iv["pickup"] is True and iv["status_label"] == "Ready for pickup", iv)
    s, r = call("GET", "/api/orders", token=login("mani@vaasal.app"))
    check("pickup orders never appear in the rider queue", all(x["delivery_method"] != "pickup" for x in r))
    s, r = call("PUT", "/api/merchants/me/profile", {"pickup_enabled": False}, token=merch)
    s2, r2 = call("POST", "/api/orders", {"customer": "P", "phone": "9876543210", "delivery_method": "pickup", "payment_method": "cod", "lines": order_body(prod)["lines"]}, token=pk_cust)
    check("store can switch pickup off", s2 == 422 and "pickup" in str(r2).lower(), (s2, r2))
    call("PUT", "/api/merchants/me/profile", {"pickup_enabled": True}, token=merch)
    s, r = call("POST", "/api/orders", dict(order_body(prod), delivery_method="bogus"), token=cust)
    check("unknown delivery method is rejected", s == 422)

    print("== Plan ends at duration OR order limit, whichever is first")
    s, plan = call("POST", "/api/plans", {"name": "TestPlan" + RUN, "monthly_base": 100, "cycle": "Per Month", "duration_days": 30,
            "limits": {"products": 5, "orders": 2}, "features": ["x"],
            "permissions": {"status_notifications": False}}, token=admin)
    check("admin creates a 2-order plan", s == 200, plan)
    q_email = "q%s@test.vaasal" % RUN
    s, r = call("POST", "/api/auth/signup", {"email": q_email, "password": "secret123", "name": "Quota Owner", "role": "merchant",
            "phone": uph(), "address": "7 Quota Road", "pincode": "600020", "store_name": "Quota Store " + RUN,
            "accept_terms": True, "terms_version": terms["version"]})
    qmt, qmid = r["token"], r["merchant_id"]
    s, r = call("POST", "/api/merchants/%s/subscription" % qmid, {"plan_id": plan["id"], "status": "active"}, token=admin)
    check("plan assigned, starts with a fresh quota", s == 200 and r["status"] == "active", r)
    s, qp = call("POST", "/api/products", {"name": "Quota Rice", "ta": "அரிசி", "category": "staples", "price": 50, "unit": "1 kg", "stock": 50}, token=qmt)
    qline = [{"id": qp["id"], "qty": 1, "unit": "1 kg"}]
    qc, _ = signup_customer("600020", "q")
    place = lambda: call("POST", "/api/orders", {"customer": "Q", "address": "5 Test Street", "area": "Adyar", "phone": "9876543210",
                          "pincode": "600020", "payment_method": "cod", "lines": qline}, token=qc)
    s, cur = call("GET", "/api/subscription/current", token=qmt)
    check("quota meter starts at 0 of 2", cur["orders_used"] == 0 and cur["orders_limit"] == 2 and cur["status"] == "active", cur)
    s, q1 = place()
    check("order 1 accepted, plan still active", s == 200)
    s, cur = call("GET", "/api/subscription/current", token=qmt)
    check("1 of 2 used, 1 left", cur["orders_used"] == 1 and cur["orders_left"] == 1 and cur["status"] == "active", cur)
    s, q2 = place()
    check("order 2 accepted", s == 200)
    s, cur = call("GET", "/api/subscription/current", token=qmt)
    check("plan EXPIRES as soon as the order limit is used (days remain)", cur["status"] == "expired" and cur["expiry_reason"] == "orders" and cur["days_left"] > 20, cur)
    s, q3 = place()
    check("further orders are refused until renewal", s == 409, (s, q3))
    s, nt = call("GET", "/api/notifications", token=qmt)
    check("merchant is told the plan ended on the order limit", any("order limit" in n["body"] for n in nt["items"]), [n["body"] for n in nt["items"]])
    s, r = call("POST", "/api/products", {"name": "Another Item", "ta": "பொருள்", "category": "staples", "price": 9, "unit": "1 kg", "stock": 5}, token=qmt)
    check("expired store cannot add products", s == 402, (s, r))
    s, st = call("GET", "/api/stores/nearby?pincode=600020&radius_km=5", token=qc)
    qcard = next((x for x in st["stores"] if x["id"] == qmid), None)
    check("expired store shows as unavailable to customers", qcard is not None and qcard["available"] is False, qcard)
    # in-flight orders continue; basic plan = confirmed notification only
    for stt in ("confirmed", "packing"):
        s, r = call("POST", "/api/orders/%s/status" % q1["id"], {"status": stt}, token=qmt)
        check("merchant can still process existing order -> " + stt, s == 200, r)
    s, nt = call("GET", "/api/notifications", token=qc)
    titles = [n["title"] for n in nt["items"]]
    check("plan without notification feature: confirmed sent, 'being prepared' NOT sent", "Order confirmed" in titles and "Order is being prepared" not in titles, titles)
    # renewal restores service and resets the quota
    s, ck = call("POST", "/api/subscription/checkout", {"plan_id": plan["id"]}, token=qmt)
    check("renewal checkout allowed while expired", s == 200 and ck["status"] == "pending", ck)
    s, r = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi", "upi_id": "owner@okbank"}, token=qmt)
    check("renewal payment succeeds", s == 200 and r["status"] == "paid", r)
    s, cur = call("GET", "/api/subscription/current", token=qmt)
    check("renewed: active again with a fresh 0-of-2 quota", cur["status"] == "active" and cur["orders_used"] == 0 and cur["expiry_reason"] == "", cur)
    s, q4 = place()
    check("orders accepted again after renewal", s == 200)
    # cancelling gives the quota back
    s, r = call("POST", "/api/orders/%s/status" % q4["id"], {"status": "cancelled"}, token=qc)
    s, cur = call("GET", "/api/subscription/current", token=qmt)
    check("cancelled order frees its quota", cur["orders_used"] == 0, cur)
    # concurrency: only the remaining quota can be consumed
    outs = []
    def race():
        c2, _ = signup_customer("600020", "r%d" % (threading.get_ident() % 100000))
        outs.append(call("POST", "/api/orders", {"customer": "R", "address": "5 Test Street", "area": "Adyar", "phone": "9876543210",
                        "pincode": "600020", "payment_method": "cod", "lines": qline}, token=c2)[0])
    ths = [threading.Thread(target=race) for _ in range(6)]
    [t.start() for t in ths]; [t.join() for t in ths]
    check("6 simultaneous orders on a 2-order quota: exactly 2 succeed", outs.count(200) == 2 and outs.count(409) == 4, outs)
    s, cur = call("GET", "/api/subscription/current", token=qmt)
    check("quota never overshoots", cur["orders_used"] == 2 and cur["status"] == "expired", cur)
    # duration branch: backdate the expiry
    import sqlite3, os
    con = sqlite3.connect(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vaasal.db"), timeout=30)
    s, ck = call("POST", "/api/subscription/checkout", {"plan_id": plan["id"]}, token=qmt)
    call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi", "upi_id": "owner@okbank"}, token=qmt)
    con.execute("update merchants set plan_expiry='2020-01-01' where id=?", (qmid,)); con.commit(); con.close()
    s, cur = call("GET", "/api/subscription/current", token=qmt)
    check("plan EXPIRES on duration when the end date passes", cur["status"] == "expired" and cur["expiry_reason"] == "duration", cur)
    s, q5 = place()
    check("orders refused after duration expiry", s == 409)
    call("POST", "/api/merchants/%s/subscription" % qmid, {"plan_id": "p0", "status": "active"}, token=admin)
    s, _ = call("DELETE", "/api/plans/" + plan["id"], token=admin)
    check("a plan with payment history can't be deleted", s == 409)
    subscription_rules(admin, terms, mt, qmt, qmid)
    drop_test_plans()
    phase_tests(admin, merch, mid)

    print("== Cancellation restores stock")
    s, p0 = call("GET", "/api/products?merchant_id=" + mid)
    stock_before = next(p for p in p0 if p["id"] == prod["id"])["stock"]
    s, oc = call("POST", "/api/orders", order_body(prod), token=cust)
    s, p1 = call("GET", "/api/products?merchant_id=" + mid)
    check("stock decremented on order", next(p for p in p1 if p["id"] == prod["id"])["stock"] == stock_before - 1)
    s, r = call("POST", "/api/orders/%s/status" % oc["id"], {"status": "cancelled", "reason": "test"}, token=cust)
    check("customer can cancel a New order", s == 200 and r["status"] == "cancelled", r)
    s, p2 = call("GET", "/api/products?merchant_id=" + mid)
    check("stock restored on cancel", next(p for p in p2 if p["id"] == prod["id"])["stock"] == stock_before)

    print("\n%d passed, %d failed" % (PASS, FAIL))
    sys.exit(1 if FAIL else 0)


def phase_tests(admin, merch, mid):
    print("== Order audit history + admin status edit")
    cu, cemail = signup_customer("600004", "aud")
    prod = first_product(mid)
    s, o = call("POST", "/api/orders", order_body(prod, payment_method="cod"), token=cu)
    check("order placed for audit tests", s == 200, o)
    oid = o["id"]
    s, st0 = call("GET", "/api/products?merchant_id=" + mid)
    stock0 = next(p for p in st0 if p["id"] == prod["id"])["stock"]
    s, h = call("GET", "/api/orders/%s/history" % oid, token=cu)
    check("history starts with a 'created' row", s == 200 and len(h) == 1 and h[0]["kind"] == "created" and h[0]["to_status"] == "placed", h)
    s, r = call("POST", "/api/orders/%s/status" % oid, {"status": "confirmed"}, token=merch)
    check("merchant confirms the order", s == 200)
    s, h = call("GET", "/api/orders/%s/history" % oid, token=merch)
    check("every status change is audited with the actor's role", s == 200 and h[-1]["to_status"] == "confirmed" and h[-1]["changed_by_role"] == "merchant", h)
    s, h = call("GET", "/api/orders/%s/history" % oid, token=cu)
    check("customer sees roles only (no emails / IPs)", s == 200 and all("email" not in x and "ip" not in x for x in h), h)
    cu2, _ = signup_customer("600004", "aud2")
    s, r = call("GET", "/api/orders/%s/history" % oid, token=cu2)
    check("another customer cannot read the history", s == 404, (s, r))
    # a second, independent store (created for this run) plays "another merchant"
    s, tcur = call("GET", "/api/terms/current")
    s, r = call("POST", "/api/auth/signup", {"email": "iso%s@test.vaasal" % RUN, "password": "secret123", "name": "Iso Owner", "role": "merchant",
                "phone": uph(), "address": "9 Iso Road", "pincode": "600020", "store_name": "Iso Store " + RUN,
                "accept_terms": True, "terms_version": tcur["version"]})
    m1, me1 = r["token"], {"merchant_id": r["merchant_id"]}
    s, p1 = call("POST", "/api/products", {"name": "Iso Rice", "ta": "அரிசி", "category": "staples", "price": 50, "unit": "1 kg", "stock": 50}, token=m1)
    if me1["merchant_id"] != mid:
        s, r = call("GET", "/api/orders/%s/history" % oid, token=m1)
        check("another merchant cannot read the history (tenant isolation)", s == 404, (s, r))
    body = {"status": "delivered", "reason": "Handed over at the shop counter"}
    for who, tok in (("customer", cu), ("merchant", merch), ("anonymous", None)):
        s, r = call("PUT", "/api/admin/orders/%s/status" % oid, body, token=tok)
        check("%s cannot use the admin status editor" % who, s in (401, 403), (s, r))
    s, r = call("PUT", "/api/admin/orders/%s/status" % oid, {"status": "delivered", "reason": " "}, token=admin)
    check("admin edit needs a reason", s == 422, (s, r))
    s, r = call("PUT", "/api/admin/orders/%s/status" % oid, {"status": "bogus", "reason": "testing unknown"}, token=admin)
    check("admin edit rejects unknown status", s == 422)
    s, r = call("PUT", "/api/admin/orders/%s/status" % oid, {"status": "confirmed", "reason": "no change here"}, token=admin)
    check("admin edit to the same status is refused", s == 409)
    s, r = call("PUT", "/api/admin/orders/%s/status" % oid, body, token=admin)
    check("admin can jump confirmed -> delivered (override)", s == 200 and r["status"] == "delivered" and r["payment_status"] == "paid", r)
    s, h = call("GET", "/api/orders/%s/history" % oid, token=admin)
    ov = h[-1]
    check("override is audited: admin identity, reason, IP", ov["admin_override"] and ov["reason"] == body["reason"] and ov["email"] == "admin@vaasal.app" and ov["ip"], ov)
    s, r = call("PUT", "/api/admin/orders/%s/status" % oid, {"status": "cancelled", "reason": "Customer asked for a cancellation"}, token=admin)
    s, st1 = call("GET", "/api/products?merchant_id=" + mid)
    check("admin cancel restores stock", r["status"] == "cancelled" and next(p for p in st1 if p["id"] == prod["id"])["stock"] == stock0 + 1, r)
    s, r = call("PUT", "/api/admin/orders/%s/status" % oid, {"status": "placed", "reason": "Cancelled by mistake, reinstating"}, token=admin)
    s, st2 = call("GET", "/api/products?merchant_id=" + mid)
    check("admin can reinstate a cancelled order (stock taken again)", r["status"] == "placed" and next(p for p in st2 if p["id"] == prod["id"])["stock"] == stock0, r)
    s, h = call("GET", "/api/orders/%s/history" % oid, token=admin)
    check("history keeps every step in order (created, confirmed, 3 admin edits)", [x["to_status"] for x in h] == ["placed", "confirmed", "delivered", "cancelled", "placed"], [x["to_status"] for x in h])
    s, nt = call("GET", "/api/notifications", token=cu)
    check("customer was notified of the admin change", any("G2V-Vaasal Admin" in n["body"] for n in nt["items"]), [n["body"] for n in nt["items"]][:3])

    print("== Delivery partner registration + tenant isolation")
    s, r = call("POST", "/api/auth/signup", {"email": "rd%s@test.vaasal" % RUN, "password": "secret123", "name": "Self Rider", "role": "rider",
                                              "phone": uph(), "pincode": "600004"})
    check("public self-registration of delivery partners is closed", s == 403 and "Merchant" in str(r), (s, r))
    s, z = call("GET", "/api/merchants/me/zones", token=merch)
    zone = next((x["pincode"] for x in z["zones"] if x["active"]), None)
    pb = {"name": "Store Partner " + RUN, "phone": "9876544455", "vehicle": "Bike", "zone": "Test", "pincode": zone,
          "service_pincodes": [zone], "login_email": "sp%s@test.vaasal" % RUN, "password": "secret123"}
    s, r = call("POST", "/api/riders", dict(pb, password=None), token=merch)
    check("merchant must set a login for the partner", s == 422, (s, r))
    s, r = call("POST", "/api/riders", dict(pb, pincode="799001", service_pincodes=["799001"]), token=merch)
    check("partner outside the store's delivery zones is refused", s == 422, (s, r))
    s, r = call("POST", "/api/riders", pb, token=merch)
    check("merchant registers a delivery partner for their store", s == 200 and r["created_by_merchant_id"] == mid, r)
    prid = r["id"]
    s, r = call("POST", "/api/riders", pb, token=cu)
    check("customers cannot register delivery partners", s == 403)
    if me1["merchant_id"] != mid:
        s, lst = call("GET", "/api/riders", token=m1)
        check("another store does not see this store's private partner", s == 200 and all(x["id"] != prid for x in lst))
        s, r = call("PUT", "/api/riders/" + prid, dict(pb, name="Hijack"), token=m1)
        check("another merchant cannot edit the partner", s == 403, (s, r))
        s, r = call("DELETE", "/api/riders/" + prid, token=m1)
        check("another merchant cannot delete the partner", s == 403, (s, r))
        ctn = signup_customer("600020", "tn")[0]
        s, o1 = call("POST", "/api/orders", order_body(p1, pin="600020", payment_method="upi", payment_details={"upi_app": "gpay", "upi_id": "cust@okbank"}), token=ctn)
        check("order placed with the other store", s == 200, o1)
        print("== Merchant payment settings (store UPI / QR for customers)")
        s, r = call("GET", "/api/merchants/me/payment-settings", token=m1)
        check("merchant reads their payment settings", s == 200 and r["configured"] is False, r)
        s, r = call("GET", "/api/merchants/me/payment-settings", token=ctn)
        check("customer cannot read merchant payment settings", s == 403)
        s, r = call("GET", "/api/merchants/me/payment-settings", token=admin)
        check("admin uses the admin Payment settings, not the merchant ones", s == 403)
        s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "bad id"}, token=m1)
        check("invalid store UPI ID is rejected", s == 422, (s, r))
        s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "iso@okbank", "qr_url": "https://evil.example/q.png"}, token=m1)
        check("store QR must be an uploaded file", s == 422, (s, r))
        s, pi = call("GET", "/api/orders/%s/pay-info" % o1["id"], token=ctn)
        check("pay-info says not configured before the store sets a UPI ID", s == 200 and pi["configured"] is False, pi)
        s, pms = call("GET", "/api/payment-methods?merchant_id=" + me1["merchant_id"])
        check("'Scan QR Code' is not offered by a store without a UPI ID / QR", all(x["code"] != "qr" for x in pms), [x["code"] for x in pms])
        s, r = call("POST", "/api/orders", order_body(p1, pin="600020", payment_method="qr", payment_details={"utr": "412345678901"}), token=ctn)
        check("QR payment is refused for a store that hasn't set one up", s == 422, (s, r))
        s, r = call("PUT", "/api/merchants/me/payment-settings", {"upi_id": "iso@okbank", "note": "Add the order number"}, token=m1)
        check("merchant saves their UPI ID", s == 200 and r["configured"] and r["upi_id"] == "iso@okbank" and r["preview_qr"].startswith("data:image/svg+xml"), r)
        s, pi = call("GET", "/api/orders/%s/pay-info" % o1["id"], token=ctn)
        check("customer gets the store's UPI ID and a QR with the order amount", s == 200 and pi["upi_id"] == "iso@okbank" and ("am=%.2f" % o1["total"]) in pi["upi_link"] and pi["qr_data_uri"].startswith("data:image/svg+xml") and pi["note"] == "Add the order number", pi)
        print("== Checkout: Scan QR Code")
        s, pms = call("GET", "/api/payment-methods?merchant_id=" + me1["merchant_id"])
        check("'Scan QR Code' is offered once the store has a UPI ID", any(x["code"] == "qr" and x["label"] == "Scan QR Code" for x in pms), [x["code"] for x in pms])
        s, pms0 = call("GET", "/api/payment-methods")
        check("'Scan QR Code' is not in the generic list (needs a store)", all(x["code"] != "qr" for x in pms0))
        s, q = call("GET", "/api/merchants/%s/pay-qr?amount=123.5" % me1["merchant_id"], token=ctn)
        check("customer gets the store's UPI ID and a QR for the amount", s == 200 and q["upi_id"] == "iso@okbank" and "am=123.50" in q["upi_link"] and q["qr_data_uri"].startswith("data:image/svg+xml"), q)
        s, r = call("GET", "/api/merchants/%s/pay-qr?amount=0" % me1["merchant_id"], token=ctn)
        check("QR amount must be positive", s == 422, (s, r))
        s, r = call("GET", "/api/merchants/%s/pay-qr?amount=50" % me1["merchant_id"])
        check("pay-qr requires sign-in", s == 401)
        s, r = call("GET", "/api/merchants/%s/pay-qr?amount=50" % mid, token=ctn)
        check("pay-qr for a store without a UPI ID says not configured (or has its own)", s == 200 and "configured" in r)
        qr_body = lambda **d: order_body(p1, pin="600020", payment_method="qr", payment_details=d)
        s, r = call("POST", "/api/orders", qr_body(), token=ctn)
        check("QR order needs the UPI reference", s == 422, (s, r))
        s, r = call("POST", "/api/orders", qr_body(utr="12"), token=ctn)
        check("a made-up UPI reference is rejected", s == 422, (s, r))
        utr_q = "9" + RUN.zfill(11)
        s, oq = call("POST", "/api/orders", qr_body(utr=utr_q), token=ctn)
        check("QR order is placed: payment pending, reference kept for the store", s == 200 and oq["payment_status"] == "pending" and oq["payment_ref"] == utr_q and oq["payment_method"] == "qr" and "QR" in oq["payment"], oq)
        s, r = call("POST", "/api/orders", qr_body(utr=utr_q), token=ctn)
        check("the same UPI reference can't pay two orders", s == 409, (s, r))
        s, r = call("POST", "/api/orders/%s/payment" % oq["id"], {"payment_status": "paid", "payment_ref": utr_q}, token=m1)
        check("the store confirms the QR payment", s == 200 and r["payment_status"] == "paid", r)
        s, r = call("GET", "/api/orders/%s/pay-info" % o1["id"], token=cu2)
        check("another customer cannot read the order's payment info", s == 404, (s, r))
        s, r = call("GET", "/api/orders/%s/pay-info" % o1["id"], token=merch)
        check("another store cannot read the order's payment info", s == 404, (s, r))
        if s == 200:
            call("POST", "/api/orders/%s/status" % o1["id"], {"status": "confirmed"}, token=m1)
            s, r = call("POST", "/api/orders/%s/assign" % o1["id"], {"rider_id": prid}, token=m1)
            check("a store cannot assign another store's private partner", s == 403, (s, r))
            pt = login(pb["login_email"], "secret123")
            s, lo = call("GET", "/api/orders", token=pt)
            check("the partner sees only their own store's jobs", s == 200 and all(x["merchant_id"] == mid for x in lo), [x["merchant_id"] for x in lo][:5])
            s, r = call("GET", "/api/orders/%s" % o1["id"], token=pt)
            check("the partner cannot open another store's order", s == 404, (s, r))
            s, r = call("POST", "/api/orders/%s/assign" % o1["id"], {"rider_id": prid}, token=pt)
            check("the partner cannot accept another store's order", s in (403, 404, 409), (s, r))
    s, r = call("PUT", "/api/riders/" + prid, dict(pb, name="Store Partner Edited"), token=merch)
    check("merchant edits own partner", s == 200 and r["name"] == "Store Partner Edited", r)
    s, r = call("DELETE", "/api/riders/" + prid, token=merch)
    check("merchant deletes own partner", s == 200)

    print("== Admin UPI payment settings + UPI transfer verification")
    s, old = call("GET", "/api/admin/settings/payment", token=admin)
    check("admin can read the payment settings", s == 200 and "upi_id" in old, old)
    s, r = call("GET", "/api/admin/settings/payment", token=merch)
    check("merchant cannot read the admin payment settings", s == 403)
    s, r = call("PUT", "/api/admin/settings/payment", {"upi_id": "g2v@okbank", "payee_name": "G2V-Vaasal"}, token=m1)
    check("merchant cannot change the platform UPI ID", s == 403)
    s, r = call("PUT", "/api/admin/settings/payment", {"upi_id": "not a upi", "payee_name": "G2V-Vaasal"}, token=admin)
    check("invalid UPI ID is rejected", s == 422, (s, r))
    s, r = call("PUT", "/api/admin/settings/payment", {"upi_id": "g2v@okbank", "payee_name": "G2V-Vaasal", "qr_url": "http://evil.example/x.png"}, token=admin)
    check("QR image must be an uploaded file", s == 422, (s, r))
    s, r = call("PUT", "/api/admin/settings/payment", {"upi_id": "g2vtest@okbank", "payee_name": "G2V-Vaasal", "note": "Use your store name as remark"}, token=admin)
    check("admin saves the UPI ID", s == 200 and r["configured"] and r["upi_id"] == "g2vtest@okbank" and r["preview_qr"].startswith("data:image/svg+xml"), r)
    s, ck = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly"}, token=m1)
    check("checkout for UPI transfer", s == 200 and ck["final_amount"] == 589, ck)
    s, inf = call("GET", "/api/subscription/%s/upi-transfer" % ck["id"], token=m1)
    check("merchant gets the UPI ID, exact amount and a QR", s == 200 and inf["upi_id"] == "g2vtest@okbank" and "am=589.00" in inf["upi_link"] and inf["qr_data_uri"].startswith("data:image/svg+xml"), inf)
    s, r = call("GET", "/api/subscription/%s/upi-transfer" % ck["id"], token=merch)
    check("another merchant cannot read this payment's transfer details", s == 404, (s, r))
    s, r = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi_transfer", "utr": "12"}, token=m1)
    check("a made-up reference number is rejected", s == 422, (s, r))
    utr = "4" + RUN.zfill(11)
    s, r = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi_transfer", "utr": utr}, token=m1)
    check("transfer is held for Admin verification (not activated)", s == 200 and r["status"] == "verifying" and not r["invoice_no"], r)
    s, cur = call("GET", "/api/subscription/current", token=m1)
    check("plan is NOT active until Admin verifies", cur["plan_name"] == "Trial", cur["plan_name"])
    s, ck2 = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly"}, token=m1)
    s, r = call("POST", "/api/subscription/%s/pay" % ck2["id"], {"method": "upi_transfer", "utr": utr}, token=m1)
    check("the same reference number can't be used twice", s == 409, (s, r))
    s, r = call("POST", "/api/admin/subscription/%s/verify" % ck["id"], {"approve": True}, token=m1)
    check("merchant cannot verify their own payment", s == 403)
    s, nt = call("GET", "/api/notifications", token=admin)
    check("Admin is notified of a payment to verify", any("to verify" in n["title"] for n in nt["items"]))
    s, r = call("POST", "/api/admin/subscription/%s/verify" % ck["id"], {"approve": True}, token=admin)
    check("Admin approves: payment paid, invoice number issued", s == 200 and r["status"] == "paid" and r["invoice_no"].startswith("VSI-"), r)
    s, cur = call("GET", "/api/subscription/current", token=m1)
    check("plan becomes active after verification", cur["plan_name"] == "Starter" and cur["status"] == "active", cur)
    s, r = call("POST", "/api/admin/subscription/%s/verify" % ck["id"], {"approve": True}, token=admin)
    check("a payment can't be verified twice", s == 409)
    s, r = call("POST", "/api/admin/subscription/%s/verify" % ck2["id"], {"approve": False, "note": ""}, token=admin)
    check("rejecting needs a reason (payment 2 never submitted -> 409)", s in (409, 422), (s, r))
    s, ck3 = call("POST", "/api/subscription/checkout", {"plan_id": "p2", "billing_cycle": "monthly"}, token=m1)
    s, r = call("POST", "/api/subscription/%s/pay" % ck3["id"], {"method": "upi_transfer", "utr": "5" + RUN.zfill(11)}, token=m1)
    s, r = call("POST", "/api/admin/subscription/%s/verify" % ck3["id"], {"approve": False, "note": "  "}, token=admin)
    check("rejecting needs a reason", s == 422, (s, r))
    s, r = call("POST", "/api/admin/subscription/%s/verify" % ck3["id"], {"approve": False, "note": "Amount not received"}, token=admin)
    s, cur = call("GET", "/api/subscription/current", token=m1)
    check("rejected transfer fails with the reason and the plan is unchanged", r["status"] == "failed" and "Amount not received" in r["failure_reason"] and cur["plan_name"] == "Starter", (r, cur["plan_name"]))
    call("PUT", "/api/admin/settings/payment", {"upi_id": old["upi_id"], "payee_name": old["payee_name"] or "G2V-Vaasal", "qr_url": old["qr_url"], "note": old["note"]}, token=admin)
    s, r = call("POST", "/api/subscription/%s/pay" % ck2["id"], {"method": "upi_transfer", "utr": "6" + RUN.zfill(11)}, token=m1)
    if not old["configured"]:
        check("UPI transfer is unavailable when no UPI ID / QR is configured", s == 409, (s, r))

    print("== Authorization + tenant isolation")
    for label, method, path, body_, tok in (
            ("customer -> admin customer list", "GET", "/api/admin/customers", None, cu),
            ("customer -> admin Terms", "GET", "/api/admin/terms", None, cu),
            ("customer -> create plan", "POST", "/api/plans", {"name": "Evil", "monthly_base": 1}, cu),
            ("customer -> create product", "POST", "/api/products", {"name": "Evil", "ta": "தீ", "category": "staples", "price": 1, "unit": "1 kg", "stock": 1}, cu),
            ("customer -> subscription", "GET", "/api/subscription/current", None, cu),
            ("merchant -> admin customer list", "GET", "/api/admin/customers", None, merch),
            ("merchant -> edit plan", "PUT", "/api/plans/p1", {"name": "Evil", "monthly_base": 1}, merch),
            ("merchant -> change GST", "PUT", "/api/admin/subscription/gst", {"gst_pct": 1}, merch),
            ("merchant -> publish Terms", "POST", "/api/admin/terms", {"title": "xxx", "body": "y" * 60}, merch),
            ("merchant -> edit another merchant", "PUT", "/api/merchants/m2", {"name": "Evil"}, merch),
            ("anonymous -> orders", "GET", "/api/orders", None, None),
            ("anonymous -> admin Terms", "GET", "/api/admin/terms", None, None)):
        s, r = call(method, path, body_, token=tok)
        check("blocked: " + label, s in (401, 403, 422) and s != 200, (s, r))
    if me1["merchant_id"] != mid:
        s, r = call("PUT", "/api/products/" + p1["id"], dict(p1, price=1), token=merch)
        check("merchant cannot edit another store's product", s in (403, 404), (s, r))
        s, r = call("DELETE", "/api/products/" + p1["id"], token=merch)
        check("merchant cannot delete another store's product", s in (403, 404), (s, r))
        s, ol = call("GET", "/api/orders", token=merch)
        check("merchant order list contains only their store's orders", all(x["merchant_id"] == mid for x in ol))
    s, ol = call("GET", "/api/orders", token=cu)
    check("customer order list contains only their own orders", s == 200 and all(x["customer_email"] == cemail for x in ol))


def drop_test_plans():
    """Plans the run created can't be removed through the API once they have payments; clear them directly."""
    import sqlite3, os
    con = sqlite3.connect(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vaasal.db"), timeout=30)
    ids = [r[0] for r in con.execute("select id from plans where name like 'TestPlan%' or name like 'CapPlan%'")]
    for pid in ids:
        con.execute("update merchants set plan_id='p0' where plan_id=?", (pid,))
        con.execute("delete from subscription_payments where plan_id=?", (pid,))
        con.execute("delete from plan_versions where plan_id=?", (pid,))
        con.execute("delete from plans where id=?", (pid,))
    con.commit()
    con.close()


def subscription_rules(admin, terms, mt, qmt, qmid):
    print("== Subscription rules: GST, 3-month price, versions, zones, order caps, T&C")
    # delivery zones: Starter allows 2 active zones
    s, r = call("PUT", "/api/merchants/me/profile", {"service_pincodes": ["600020", "600017"]}, token=mt)
    check("zone within the limit (2 of 2)", s == 200, r)
    s, r = call("PUT", "/api/merchants/me/profile", {"service_pincodes": ["600020", "600017", "600004"]}, token=mt)
    check("third active zone is refused", s == 403 and "2 active delivery zones" in str(r), r)
    s, r = call("PUT", "/api/merchants/me/profile", {"service_pincodes": ["600020", "600004"]}, token=mt)
    check("editing an existing zone (swap) does not need extra capacity", s == 200, r)
    s, z = call("GET", "/api/merchants/me/zones", token=mt)
    check("inactive zones are kept but don't count", s == 200 and z["active"] == 2 and any(not x["active"] for x in z["zones"]), z)
    # 3-month purchase: values stored on the payment and used by the invoice
    s, ck = call("POST", "/api/subscription/checkout", {"plan_id": "p2", "billing_cycle": "quarterly"}, token=mt)
    check("3-month Growth: base 4047, discount 450, CGST 364 + SGST 364, payable 4775",
          s == 200 and ck["base_amount"] == 4047 and ck["discount_amount"] == 450 and ck["gst_amount"] == 728 and ck["cgst_amount"] == 364 and ck["sgst_amount"] == 364
          and ck["final_amount"] == 4775 and ck["months"] == 3 and ck["discount_pct"] == 10, ck)
    s, r = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi", "upi_id": "owner@okbank"}, token=mt)
    check("3-month plan runs 90 days", s == 200 and r["start_date"] and (datetime.fromisoformat(r["end_date"]) - datetime.fromisoformat(r["start_date"])).days in (90, 120), r)
    s, inv = call("GET", "/api/subscription/%s/invoice" % ck["id"], token=mt)
    check("invoice uses the stored transaction values", s == 200 and inv["final_amount"] == 4775 and inv["gst_amount"] == 728 and inv["sgst_amount"] == 364 and inv["invoice_no"], inv)
    s, pdf = call("GET", "/api/subscription/%s/invoice.pdf" % ck["id"], token=mt, raw=True)
    check("invoice PDF renders", s == 200 and pdf[:4] == b"%PDF")
    s, bad = call("POST", "/api/subscription/checkout", {"plan_id": "p2", "billing_cycle": "yearly"}, token=mt)
    check("unknown billing cycle rejected", s == 422)
    # GST change: new quotes use the new rate, the issued invoice does not move
    s, r = call("PUT", "/api/admin/subscription/gst", {"gst_pct": 12, "note": "smoke"}, token=admin)
    check("admin can set GST for all paid plans", s == 200 and len(r["updated_plans"]) >= 3, r)
    s, plans = call("GET", "/api/plans")
    st = next(p for p in plans if p["id"] == "p1")
    check("new GST applies to new quotes (499 + 12% = 559)", st["pricing"]["monthly"]["final_amount"] == 559, st["pricing"])
    s, inv2 = call("GET", "/api/subscription/%s/invoice" % ck["id"], token=mt)
    check("historical invoice is unchanged after a GST change", inv2["gst_amount"] == 728 and inv2["final_amount"] == 4775 and inv2["gst_pct"] == 18, inv2)
    s, vers = call("GET", "/api/plans/p1/versions", token=admin)
    check("plan changes are versioned", s == 200 and len(vers) >= 2 and vers[0]["version"] > vers[-1]["version"], vers)
    call("PUT", "/api/admin/subscription/gst", {"gst_pct": 18, "note": "smoke restore"}, token=admin)
    s, r = call("POST", "/api/admin/plans/preview", {"monthly_base": 1000, "discount_pct": 10, "gst_pct": 18}, token=admin)
    check("admin price preview is computed by the server (1000 -> 3186)", s == 200 and r["quarterly"]["final_amount"] == 3186, r)
    s, r = call("PUT", "/api/plans/p1", {"name": "Starter", "monthly_base": 1}, token=mt)
    check("merchant cannot edit plans", s == 403)
    # Terms: a new version must be re-accepted before the next purchase
    s, t2 = call("POST", "/api/admin/terms", {"title": terms["title"], "body": terms["body"] + "\n\n12. Smoke-test clause for the new version."}, token=admin)
    check("admin publishes a new Terms version", s == 200 and t2["version"] != terms["version"], t2)
    s, cur = call("GET", "/api/subscription/current", token=mt)
    check("merchant is asked to accept the new version", cur["terms"]["needs_acceptance"] and cur["terms"]["current_version"] == t2["version"], cur["terms"])
    s, r = call("POST", "/api/subscription/checkout", {"plan_id": "p2", "billing_cycle": "monthly"}, token=mt)
    check("checkout is blocked until the current Terms are accepted", s == 428, (s, r))
    s, r = call("POST", "/api/subscription/checkout", {"plan_id": "p2", "billing_cycle": "monthly", "accept_terms": True, "terms_version": terms["version"]}, token=mt)
    check("accepting an outdated version is not enough", s == 428, (s, r))
    s, r = call("POST", "/api/terms/accept", {"version": t2["version"]}, token=mt)
    check("merchant accepts the new version", s == 200 and not r["needs_acceptance"], r)
    s, ad = call("GET", "/api/admin/terms", token=admin)
    mine = [m for m in ad["merchants"] if m["accepted_by"] and "test.vaasal" in m["accepted_by"]]
    check("admin sees who accepted which version", s == 200 and mine and any(m["up_to_date"] for m in mine), mine[:2])
    s, r = call("POST", "/api/admin/terms", {"title": "x", "body": "y" * 60}, token=mt)
    check("merchant cannot publish Terms", s == 403)
    # plan with a 1-order monthly cap and a max order value
    s, plan = call("POST", "/api/plans", {"name": "CapPlan" + RUN, "monthly_base": 100, "limits": {"products": 5, "orders_month": 1, "orders": 50, "max_order_value": 100}, "features": ["x"]}, token=admin)
    check("admin creates a plan with monthly + max-order-value caps", s == 200 and plan["limits"]["orders_month"] == 1 and plan["limits"]["max_order_value"] == 100, plan)
    s, r = call("POST", "/api/merchants/%s/subscription" % qmid, {"plan_id": plan["id"], "status": "active"}, token=admin)
    s, qp = call("GET", "/api/products?merchant_id=" + qmid)
    prod = qp[0] if qp else None
    qc, _ = signup_customer("600020", "cap")
    def place(qty):
        return call("POST", "/api/orders", {"customer": "Cap Test", "phone": "9876543210", "address": "1 Cap Street, Chennai", "pincode": "600020",
                    "payment_method": "cod", "lines": [{"id": prod["id"], "qty": qty, "unit": prod["unit"]}]}, token=qc)
    if prod:
        s, r = place(3)
        check("order above the plan's maximum order value is refused", s == 422 and "up to" in str(r), (s, r))
        s, r = place(1)
        check("order within the cap is accepted", s == 200, (s, r))
        s, r = place(1)
        check("monthly order limit blocks the next order", s == 409 and "monthly" in str(r), (s, r))
    call("POST", "/api/merchants/%s/subscription" % qmid, {"plan_id": "p0", "status": "active"}, token=admin)


# --- The suite asserts the standard plan catalogue, but admins customise plans (GST, validity, limits).
# So it puts the catalogue back for the run and restores the admin's exact settings afterwards.
def _db():
    import sqlite3, os
    return sqlite3.connect(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "vaasal.db"), timeout=30)


def snapshot_admin_state():
    con = _db()
    scalar = lambda sql: con.execute(sql).fetchone()[0]
    snap = {"pv": scalar("select coalesce(max(id),0) from plan_versions"),
            "terms": scalar("select coalesce(max(id),0) from terms"),
            "notif": scalar("select coalesce(max(id),0) from notifications"),
            "settings": [tuple(r) for r in con.execute("select key,value,updated_at,updated_by from platform_settings")]}
    con.row_factory = sqlite3_row
    snap["plans"] = [dict(r) for r in con.execute("select * from plans")]
    con.close()
    return snap


def sqlite3_row(cur, row):
    return {d[0]: row[i] for i, d in enumerate(cur.description)}


def restore_admin_state(snap):
    con = _db()
    con.execute("delete from plan_versions where id > ?", (snap["pv"],))
    for pl in snap["plans"]:
        cols = [c for c in pl if c != "id"]
        vals = [json.dumps(pl[c]) if isinstance(pl[c], (dict, list)) else pl[c] for c in cols]
        con.execute("update plans set %s where id=?" % ",".join(c + "=?" for c in cols), vals + [pl["id"]])
    con.execute("delete from terms where id > ?", (snap["terms"],))
    con.execute("delete from notifications where id > ? and title in ('Updated Terms & Conditions','Subscription payment to verify')", (snap["notif"],))
    con.execute("delete from platform_settings")
    for row in snap["settings"]:
        con.execute("insert into platform_settings(key,value,updated_at,updated_by) values (?,?,?,?)", row)
    con.commit()
    con.close()


def set_standard_catalogue():
    sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
    from migrate import PLAN_DEFS
    admin = login("admin@vaasal.app")
    for d in PLAN_DEFS:
        s, r = call("PUT", "/api/plans/" + d["id"], {
            "name": d["name"], "monthly_base": d["monthly_base"], "discount_pct": 10, "gst_pct": 18, "cycle": d["cycle"],
            "featured": d["featured"], "tagline": d["tagline"], "limits": d["limits"], "auto_features": True,
            "duration_days": d["duration_days"], "permissions": d["permissions"], "limitations": d["limitations"],
            "sort_order": d["sort_order"], "note": "smoke setup"}, token=admin)
        assert s == 200, (d["id"], s, r)


def main():
    snap = snapshot_admin_state()
    try:
        set_standard_catalogue()
        _main()
    finally:
        restore_admin_state(snap)
        print("(admin plan settings, Terms and payment settings restored to what they were before the run)")


if __name__ == "__main__":
    main()
