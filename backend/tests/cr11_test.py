"""CR-11 API tests: preferred customers, staff Manage Orders, customer order permission, unsubscription,
dashboard figures, commission, subscription points (allocation / deduction / zero balance / renewal),
monthly reports, retention & archived orders, scheduled-job rules, RBAC boundaries.

Runs against the live server and creates its own store, staff, customers and a test Super Admin
(all @test.vaasal). Afterwards run tests/cleanup_test_data.py.
    cd backend && .venv/bin/python tests/cr11_test.py
"""
import json
import os
import sqlite3
import sys
import time
import urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))
BASE = os.environ.get("VAASAL_URL", "http://127.0.0.1:8000")
DB = os.path.join(HERE, "..", "vaasal.db")
RUN = str(int(time.time()))[-6:]
PW = "Secret123"
results = {"pass": 0, "fail": 0}


def call(m, p, body=None, tok=None, raw=False):
    req = urllib.request.Request(BASE + p, data=json.dumps(body).encode() if body is not None else None, method=m)
    if body is not None:
        req.add_header("Content-Type", "application/json")
    if tok:
        req.add_header("Authorization", "Bearer " + tok)
    try:
        with urllib.request.urlopen(req) as r:
            data = r.read()
            if raw:
                return r.status, data, r.headers.get("Content-Type", "")
            return r.status, json.loads(data or b"null")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {}


def check(name, cond, info=""):
    results["pass" if cond else "fail"] += 1
    print(("PASS  " if cond else "FAIL  ") + name + ("" if cond else "  -> %s" % (info,)))


def login(ident, role, pw=PW):
    s, r = call("POST", "/api/auth/login", {"identifier": ident, "password": pw, "role": role})
    assert s == 200, (ident, role, s, r)
    return r["token"], r


n = [0]


def ph():
    n[0] += 1
    return "9%s%03d" % (RUN, n[0])


def sql(q, args=()):
    con = sqlite3.connect(DB, timeout=30)
    try:
        cur = con.execute(q, args)
        con.commit()
        return cur.fetchall()
    finally:
        con.close()


SA0, _ = login("admin@vaasal.app", "admin", "vaasal123")


def mk_user(role, name, **kw):
    body = dict(role=role, name=name, email="%s%s@test.vaasal" % (name.lower().replace(" ", ""), RUN), phone=ph(),
                password=PW, confirm_password=PW, **kw)
    if role == "customer":
        body.setdefault("pincode", "632002")
        body.setdefault("address", "12 Test Street, Velapadi")
    s, r = call("POST", "/api/superadmin/users", body, SA0)
    assert s == 200, (role, s, r)
    return r


# ------------------------------------------------------------ setup
SAU = mk_user("superadmin", "QA SA")
SA, _ = login(SAU["email"], "admin")
LIMU = mk_user("admin", "QA Limited", permissions=["orders.view"])
LIM, _ = login(LIMU["email"], "admin")

s, terms = call("GET", "/api/terms/current")
memail = "qacr11merchant%s@test.vaasal" % RUN
s, r = call("POST", "/api/auth/signup", {"email": memail, "password": PW, "name": "QA Owner", "role": "merchant", "phone": ph(),
                                         "address": "1 QA Bazaar Road, Velapadi", "pincode": "632002", "store_name": "QA CR11 Store " + RUN,
                                         "accept_terms": True, "terms_version": terms["version"]})
assert s == 200, (s, r)
MT, MID = r["token"], r["merchant_id"]
s, ck = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly"}, MT)
s, paid = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi", "upi_id": "owner@okbank"}, MT)
check("setup: test store subscribes to Starter", s == 200 and paid["status"] == "paid", paid)
s, prod = call("POST", "/api/products", {"name": "QA Rice", "ta": "அரிசி", "category": "staples", "price": 200, "unit": "1 kg", "stock": 500}, MT)
assert s == 200, (s, prod)
PID = prod["id"]

CA = mk_user("customer", "QA Pref")          # will be preferred
CB = mk_user("customer", "QA Regular")       # regular
CAT, CAme = login(CA["email"], "customer")
CBT, _ = login(CB["email"], "customer")


def address(tok, name):
    s, a = call("POST", "/api/addresses", {"label": "Home", "name": name, "phone": ph(), "line1": "7 QA Lane, Velapadi",
                                           "pincode": "632002", "area": "Velapadi", "city": "Vellore", "state": "Tamil Nadu"}, tok)
    assert s == 200, (s, a)
    return a["id"]


AA, AB = address(CAT, "QA Pref"), address(CBT, "QA Regular")
k = [0]


def order(tok, addr, qty=1, coupon=""):
    k[0] += 1
    return call("POST", "/api/orders", {"lines": [{"id": PID, "qty": qty, "unit": "1 kg"}], "payment_method": "cod",
                                        "address_id": addr, "coupon": coupon, "idempotency_key": "qa%s-%d" % (RUN, k[0])}, tok)


def status(oid, st, tok=MT, reason=""):
    return call("POST", "/api/orders/%s/status" % oid, {"status": st, "reason": reason}, tok)


FLOW = ["placed", "confirmed", "packing", "out", "delivered"]


def deliver(oid, tok=MT):
    cur = call("GET", "/api/orders/" + oid, tok=MT)[1]["status"]
    s, r = 200, {"status": cur}
    for st in FLOW[FLOW.index(cur if cur in FLOW else "placed") + 1:]:
        s, r = status(oid, st, tok)
        if s != 200:
            return s, r
    return s, r


def points():
    return call("GET", "/api/merchants/me/points", tok=MT)[1]["summary"]


# ============================================================ 4. customer order permission
print("\n-- Customer order placement permission")
check("customer profile carries the Place Order permission", "orders.place" in CAme["permissions"], CAme["permissions"])
s, o = order(CBT, AB)
check("every registered customer can place an order", s == 200 and o["status"] == "placed", o)
s, r = call("POST", "/api/orders", {"lines": [{"id": PID, "qty": 1}], "payment_method": "cod", "address_id": AB}, MT)
check("a merchant can't place customer orders", s == 403, (s, r))
SUS = mk_user("customer", "QA Suspended")
ST_, _ = login(SUS["email"], "customer")
call("PUT", "/api/superadmin/users/%d" % SUS["id"], {"status": "suspended"}, SA)
s, r = call("POST", "/api/orders", {"lines": [{"id": PID, "qty": 1}], "payment_method": "cod", "address_id": AB}, ST_)
check("a suspended customer can't place orders", s in (401, 403), (s, r))
s, r = call("POST", "/api/orders", {"lines": [{"id": PID, "qty": 1}], "payment_method": "cod", "address_id": AA}, CBT)
check("a customer can't order to someone else's address", s == 404, (s, r))

# ============================================================ 1. preferred customers
print("\n-- Preferred customers")
s, r = call("PUT", "/api/merchants/me/preferred/settings", {"discount_pct": 60}, MT)
check("discount above 50% is rejected", s == 422, (s, r))
s, r = call("PUT", "/api/merchants/me/preferred/settings", {"discount_pct": 15}, MT)
check("merchant sets the Preferred Customer discount (15%)", s == 200 and r["discount_pct"] == 15, r)
s, r = call("POST", "/api/merchants/me/preferred", {"identifier": CA["phone"]}, MT)
check("merchant marks a customer as Preferred by mobile number", s == 200 and r["customer_id"] == CA["id"], r)
s, r = call("POST", "/api/merchants/me/preferred", {"customer_id": CA["id"]}, MT)
check("the same customer can't be added twice", s == 409, (s, r))
s, r = call("POST", "/api/merchants/me/preferred", {"identifier": memail}, MT)
check("only customer accounts can be Preferred", s == 404, (s, r))
s, lst = call("GET", "/api/merchants/me/preferred", tok=MT)
check("preferred list shows the customer and the %", s == 200 and lst["discount_pct"] == 15 and [c["customer_id"] for c in lst["customers"]] == [CA["id"]], lst)
s, off = call("GET", "/api/offers?merchant_id=" + MID, tok=CAT)
check("offers: preferred customer sees 15% off", s == 200 and off["preferred"] and off["preferred_pct"] == 15 and off["message"], off)
s, off = call("GET", "/api/offers?merchant_id=" + MID, tok=CBT)
check("offers: regular customer gets only the standard offers", s == 200 and not off["preferred"] and off["standard"], off)
other = [r[0] for r in sql("select id from merchants where id != ? limit 1", (MID,))]
if other:
    s, off = call("GET", "/api/offers?merchant_id=" + other[0], tok=CAT)
    check("preferred status is per merchant (not preferred at another store)", s == 200 and not off["preferred"], off)
s, oa = order(CAT, AA)
check("preferred order: 15% discount applied by the server", s == 200 and oa["preferred_discount"] == 30 and oa["preferred_pct"] == 15 and oa["total"] == 200 - 30 + oa["delivery"] + oa["convenience_fee"] + oa["tax"], oa)
s, ob = order(CBT, AB)
check("regular order: no preferred discount", s == 200 and ob["preferred_discount"] == 0 and ob["total"] == 200 + ob["delivery"] + ob["convenience_fee"] + ob["tax"], ob)
s, oc = order(CAT, AA, coupon="SAVE10")
check("preferred + standard coupon both apply (10% + 15% of items)", s == 200 and oc["discount"] == 20 and oc["preferred_discount"] == 30, oc)

# ============================================================ 3. staff permissions
print("\n-- Staff Manage Orders permission")
s, s1 = call("POST", "/api/merchants/me/staff", {"name": "QA Staff One", "email": "qastaff1%s@test.vaasal" % RUN, "phone": ph(), "password": PW}, MT)
s2s, s2 = call("POST", "/api/merchants/me/staff", {"name": "QA Staff Two", "email": "qastaff2%s@test.vaasal" % RUN, "phone": ph(), "password": PW,
                                                  "permissions": ["orders.view"]}, MT)
check("merchant registers staff (one with explicit permissions)", s == 200 and s2s == 200 and s2["permissions"] == ["orders.view"], (s1, s2))
S1, S1me = login(s1["email"], "merchant")
S2, _ = login(s2["email"], "merchant")
check("default staff can view orders but not manage them", "orders.view" in S1me["permissions"] and "orders.manage" not in S1me["permissions"], S1me["permissions"])
s, r = status(ob["id"], "confirmed", S1)
check("staff WITHOUT Manage Orders can't change an order", s == 403, (s, r))
s, lst = call("GET", "/api/orders", tok=S1)
check("staff can list their store's orders", s == 200 and {o["merchant_id"] for o in lst} == {MID}, s)
s, r = call("PUT", "/api/merchants/me/staff/%d" % s1["id"], {"name": s1["name"], "email": s1["email"], "phone": s1["phone"],
                                                            "status": "active", "permissions": ["orders.view", "orders.manage", "products.write"]}, MT)
check("merchant can't give staff store-owner rights (products.write)", s == 422, (s, r))
s, r = call("PUT", "/api/merchants/me/staff/%d" % s1["id"], {"name": s1["name"], "email": s1["email"], "phone": s1["phone"],
                                                            "status": "active", "permissions": ["orders.manage"]}, MT)
check("merchant grants Manage Orders (View is added automatically)", s == 200 and set(r["permissions"]) == {"orders.view", "orders.manage"}, r)
S1, S1me = login(s1["email"], "merchant")
s, r = status(ob["id"], "confirmed", S1)
check("staff WITH Manage Orders confirms an order", s == 200 and r["status"] == "confirmed", (s, r))
s, r = status(ob["id"], "packing", S1)
check("...and processes it", s == 200 and r["status"] == "packing", (s, r))
s, r = status(ob["id"], "cancelled", S1, "test")
check("staff can't cancel orders (merchant only)", s == 403, (s, r))
s, r = call("POST", "/api/orders/%s/payment" % ob["id"], {"payment_status": "paid", "payment_ref": "x"}, S1)
check("staff can't mark payments", s == 403, (s, r))
s, r = call("POST", "/api/orders/%s/assign-staff" % ob["id"], {"staff_id": s2["id"]}, S1)
check("staff can't assign orders to staff", s == 403, (s, r))
foreign = [r[0] for r in sql("select id from orders where merchant_id != ? and status in ('placed','pending') limit 1", (MID,))]
if foreign:
    s, r = status(foreign[0], "confirmed", S1)
    check("staff can't touch another merchant's orders", s in (403, 404), (s, r))
s, r = call("PUT", "/api/merchants/me/staff/%d" % s2["id"], {"name": s2["name"], "email": s2["email"], "phone": s2["phone"],
                                                            "status": "active", "permissions": []}, MT)
S2, S2me = login(s2["email"], "merchant")
s, r = call("GET", "/api/orders", tok=S2)
check("staff with no order permissions can't open order management", s == 403 and "orders.view" not in S2me["permissions"], (s, r))
s, r = call("GET", "/api/orders/" + ob["id"], tok=S2)
check("...nor a single order", s in (403, 404), (s, r))

# ============================================================ 8. commission
print("\n-- Commission")
s, ov = call("GET", "/api/superadmin/commission", tok=SA)
rates = {p["name"]: p["commission_pct"] for p in ov["plans"]}
check("default commission: Trial 2.00 / Starter 1.00 / Growth 0.75 / Enterprise 0.50",
      rates.get("Trial") == 2.0 and rates.get("Starter") == 1.0 and rates.get("Growth") == 0.75 and rates.get("Enterprise") == 0.5, rates)
s, r = call("GET", "/api/superadmin/commission", tok=MT)
check("merchant can't read platform commission settings", s == 403, s)
s, r = call("GET", "/api/superadmin/commission", tok=LIM)
check("an Admin without commission rights can't either", s == 403, s)
p0 = points()
check("subscription points allocated = Starter value excl. GST (499)", p0["subscription_points"] == 499 and p0["pending_points"] == 499, p0)
s, r = deliver(ob["id"], S1)
check("staff with Manage Orders completes the order", s == 200 and r["status"] == "delivered", (s, r))
s, cm = call("GET", "/api/orders/%s/commission" % ob["id"], tok=MT)
check("commission 1% of 200 = 2.00 charged on completion", s == 200 and cm["pct"] == 1.0 and cm["charged"] == 2.0 and cm["status"] == "charged", cm)
p1 = points()
check("2 points deducted from the balance", p1["pending_points"] == 497 and p1["order_points"] == 2, p1)
s, r = call("GET", "/api/orders/%s/commission" % ob["id"], tok=CBT)
check("customers can't see commission", s == 403, (s, r))
s, r = call("GET", "/api/orders/%s/commission" % ob["id"], tok=S1)
check("staff can't see commission", s == 403, (s, r))
s, r = status(ob["id"], "delivered")
check("delivering again is a no-op (no duplicate deduction)", points()["pending_points"] == 497, points())
cnt = sql("select count(*) from commission_transactions where order_id=?", (ob["id"],))[0][0]
check("exactly one commission transaction for the order", cnt == 1, cnt)
s, oa_done = deliver(oa["id"])
s, cm = call("GET", "/api/orders/%s/commission" % oa["id"], tok=MT)
check("commission is on the eligible amount after the preferred discount (1% of 170 = 1.70)", cm["eligible_amount"] == 170 and cm["charged"] == 1.7, cm)
check("balance 497 - 1.70 = 495.30", points()["pending_points"] == 495.3, points())
s, r = call("PUT", "/api/admin/orders/%s/status" % oa["id"], {"status": "cancelled", "reason": "QA-CR11 refund test", "notify": False}, SA)
s, cm = call("GET", "/api/orders/%s/commission" % oa["id"], tok=MT)
check("cancelling a completed order reverses its commission", s == 200 and cm["charged"] == 0 and cm["status"] == "reversed", cm)
check("reversed points are given back (497.00)", points()["pending_points"] == 497, points())
s, r = call("PUT", "/api/admin/orders/%s/status" % oa["id"], {"status": "delivered", "reason": "QA-CR11 reinstated", "notify": False}, SA)
s, cm = call("GET", "/api/orders/%s/commission" % oa["id"], tok=MT)
check("re-completing charges it once more (charge / reversal / charge)", cm["charged"] == 1.7 and len(cm["transactions"]) == 3, cm)
# prospective rate change
s, od = order(CBT, AB)                                   # placed at Starter 1%
s, r = call("PUT", "/api/superadmin/commission/plans/p1", {"commission_pct": 2.5, "note": "QA"}, SA)
check("Super Admin changes the Starter rate", s == 200 and r["commission_pct"] == 2.5, r)
s, r = call("PUT", "/api/superadmin/commission/plans/p1", {"commission_pct": 75}, SA)
check("rates above 50% are rejected", s == 422, (s, r))
s, oe = order(CBT, AB)                                   # placed at 2.5%
deliver(od["id"]); deliver(oe["id"])
c_od = call("GET", "/api/orders/%s/commission" % od["id"], tok=MT)[1]
c_oe = call("GET", "/api/orders/%s/commission" % oe["id"], tok=MT)[1]
check("rate change is prospective: earlier order keeps 1%, new order uses 2.5%", c_od["pct"] == 1.0 and c_oe["pct"] == 2.5 and c_oe["charged"] == 5.0, (c_od, c_oe))
call("PUT", "/api/superadmin/commission/plans/p1", {"commission_pct": 1.0, "note": "QA restore"}, SA)
s, r = call("PUT", "/api/superadmin/commission/merchants/" + MID, {"commission_pct": 0.25}, SA)
check("Super Admin overrides one merchant's rate", s == 200 and r["effective_pct"] == 0.25 and r["source"] == "override", r)
s, of = order(CBT, AB)
check("override applies to that merchant's new orders", s == 200 and sql("select commission_pct from orders where id=?", (of["id"],))[0][0] == 0.25)
s, r = call("PUT", "/api/superadmin/commission/merchants/" + MID, {"commission_pct": None}, SA)
check("override can be cleared (back to the plan rate)", s == 200 and r["effective_pct"] == 1.0 and r["source"] == "plan", r)
s, tx = call("GET", "/api/superadmin/commission/transactions?merchant_id=" + MID, tok=SA)
check("commission transaction records are kept for audit", s == 200 and len(tx) >= 5 and {t["kind"] for t in tx} == {"charge", "reversal"}, len(tx))
r = sql("select count(*) from commission_rate_changes where ref_id in ('p1', ?)", (MID,))[0][0]
check("rate changes are recorded in the history", r >= 4, r)

# ============================================================ 9. points: shortfall, zero balance, renewal
print("\n-- Subscription points")
bal = points()["pending_points"]
s, r = call("POST", "/api/superadmin/points/%s/adjust" % MID, {"points": -(bal + 10), "reason": "QA overdraw"}, SA)
check("an adjustment can't make the balance negative", s == 422, (s, r))
s, og = order(CBT, AB)                                    # placed while points remain
s, r = call("POST", "/api/superadmin/points/%s/adjust" % MID, {"points": -(bal - 0.5), "reason": "QA-CR11 leave 0.50"}, SA)
check("Super Admin adjusts the balance (audited, reason required)", s == 200 and r["kind"] == "adjustment", r)
check("balance is now 0.50", points()["pending_points"] == 0.5, points())
deliver(og["id"])
pz = points()
check("commission larger than the balance: 0.50 taken, 1.50 kept as outstanding, never negative",
      pz["pending_points"] == 0 and pz["outstanding_commission"] == 1.5 and pz["blocked"], pz)
m_bal = sql("select balance_paise, shortfall_paise from merchant_points where merchant_id=?", (MID,))[0]
check("stored balance is exactly 0 paise", m_bal == (0, 150), m_bal)
s, r = order(CBT, AB)
check("zero balance: customers can't place new orders", s == 409, (s, r))
s, r = call("POST", "/api/products", {"name": "QA Dal", "ta": "பருப்பு", "category": "staples", "price": 90, "unit": "1 kg", "stock": 5}, MT)
check("zero balance: product changes are locked until renewal", s == 402, (s, r))
s, st = call("GET", "/api/stores/nearby?pincode=632002", tok=CBT)
mine = [x for x in st.get("stores", st if isinstance(st, list) else []) if x["id"] == MID]
check("zero balance: the store shows as unavailable", mine and not mine[0]["available"], mine)
notes = sql("select count(*) from notifications n join users u on u.id=n.user_id where u.email=? and n.title='Points balance is zero'", (memail,))[0][0]
check("merchant is notified once about the zero balance", notes == 1, notes)
s, r = status(od["id"], "delivered")
check("existing orders can still be completed at zero balance", s == 200, (s, r))
s, ck = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly"}, MT)
s, r = call("POST", "/api/subscription/%s/pay" % ck["id"], {"method": "upi", "upi_id": "owner@okbank"}, MT)
pr = points()
check("renewal adds 499 points and recovers the 1.50 outstanding (497.50)", s == 200 and pr["pending_points"] == 497.5 and pr["outstanding_commission"] == 0 and not pr["blocked"], pr)
s, r = order(CBT, AB)
check("after renewal orders are accepted again", s == 200, (s, r))
s, led = call("GET", "/api/merchants/me/points", tok=MT)
kinds = [e["kind"] for e in led["entries"]]
check("merchant ledger shows allocations, deductions, reversal and recovery",
      {"subscription_credit", "commission_debit", "commission_reversal", "shortfall_recovery", "adjustment"} <= set(kinds), kinds)
check("merchant sees no platform-wide figures", set(led["summary"]) >= {"pending_points", "order_points", "subscription_points"} and "commission_earned" not in led["summary"], led["summary"])
alloc = sql("select count(*) from point_ledger where merchant_id=? and kind='subscription_credit'", (MID,))[0][0]
check("one allocation per paid subscription (2)", alloc == 2, alloc)
s, r = call("GET", "/api/merchants/me/points", tok=S1)
check("staff can't see points", s == 403, s)
try:
    sql("update point_ledger set points_paise = 1 where merchant_id = ?", (MID,))
    check("ledger rows can't be edited", False)
except sqlite3.DatabaseError as e:
    check("ledger rows can't be edited (database trigger)", "append-only" in str(e), e)
try:
    sql("delete from point_ledger where merchant_id = ?", (MID,))
    check("ledger rows can't be deleted", False)
except sqlite3.DatabaseError as e:
    check("ledger rows can't be deleted (database trigger)", "append-only" in str(e), e)

# ============================================================ 2. dashboard figures
print("\n-- Dashboard figures")
s, dm = call("GET", "/api/merchants/me/dashboard", tok=MT)
check("merchant dashboard figures (orders, products, staff, preferred, points)",
      s == 200 and dm["orders"]["total"] >= 7 and dm["products"] == 1 and dm["staff"] == 2 and dm["preferred"]["count"] == 1 and "points" in dm, dm)
s, ds = call("GET", "/api/merchants/me/dashboard", tok=S1)
check("staff dashboard only shows what they may use", s == 200 and "orders" in ds and "points" not in ds and "preferred" not in ds, ds)
s, cs = call("GET", "/api/superadmin/cr-stats", tok=SA)
check("Super Admin drill-down figures", s == 200 and {"merchants_inactive", "orders_pending", "commission_earned", "unsubscribe_pending"} <= set(cs), cs)

# ============================================================ 10. monthly reports
print("\n-- Monthly reports")
month = datetime.now().strftime("%Y-%m")
s, rep = call("GET", "/api/reports/monthly?month=" + month, tok=MT)
check("merchant live report: own sales, completed / cancelled, commission, net",
      s == 200 and rep["scope"] == "merchant" and rep["merchant"]["id"] == MID and rep["orders_completed"] >= 4 and rep["commission"] > 0
      and rep["net_sales"] == round(rep["gross_sales"] - rep["commission"], 2), rep)
if other:
    s, r = call("GET", "/api/reports/monthly?month=%s&merchant_id=%s" % (month, other[0]), tok=MT)
    check("a merchant can't read another merchant's report", s == 404, (s, r))
s, r = call("GET", "/api/reports/monthly?month=" + month, tok=S1)
check("staff without Reports permission can't see reports", s == 403, (s, r))
s, pr_ = call("GET", "/api/reports/monthly?month=" + month, tok=SA)
check("Super Admin consolidated report with merchant-wise rows", s == 200 and pr_["scope"] == "platform" and any(m["merchant_id"] == MID for m in pr_["merchants"]), pr_.get("scope"))
s, r = call("GET", "/api/reports/monthly?month=2026-13", tok=SA)
check("invalid month rejected", s == 422, s)
# backdate two closed test orders to January 2025 for the generated-report and retention checks
OLD_DONE, OLD_CANC = ob["id"], oc["id"]
status(OLD_CANC, "cancelled", MT, "QA-CR11")
sql("update orders set placed_at='2025-01-15 10:00' where id in (?, ?)", (OLD_DONE, OLD_CANC))
s, g = call("POST", "/api/superadmin/reports/generate", {"month": "2025-01"}, SA)
check("Super Admin generates January 2025 (platform + one per merchant)", s == 200 and g["created"] >= 2, g)
s, g2 = call("POST", "/api/superadmin/reports/generate", {"month": "2025-01"}, SA)
check("generating the same month again creates nothing (no duplicates)", s == 200 and g2["created"] == 0, g2)
s, g3 = call("POST", "/api/superadmin/reports/generate", {"month": "2025-01", "force": True}, SA)
check("explicit regeneration replaces the snapshot (new version)", s == 200 and g3["regenerated"] >= 1, g3)
s, r = call("POST", "/api/superadmin/reports/generate", {"month": "2099-01"}, SA)
check("future months can't be generated", s == 422, s)
s, r = call("POST", "/api/superadmin/reports/generate", {"month": "2025-01"}, MT)
check("merchants can't trigger report generation", s == 403, s)
s, gl = call("GET", "/api/reports/generated", tok=MT)
mine = [x for x in gl if x["month"] == "2025-01"]
check("merchant sees its own generated report only", s == 200 and mine and all(x["scope"] == "merchant" and x["merchant_id"] == MID for x in gl), gl[:3])
rid = mine[0]["id"]
s, full = call("GET", "/api/reports/generated/%d" % rid, tok=MT)
check("generated report: 1 completed + 1 cancelled order in Jan 2025, version 2",
      s == 200 and full["data"]["orders_completed"] == 1 and full["data"]["orders_cancelled"] == 1 and full["version"] == 2 and full["timezone"] == "Asia/Kolkata", full.get("data"))
s, body, ctype = call("GET", "/api/reports/generated/%d/download?format=csv" % rid, tok=MT, raw=True)
check("download as CSV", s == 200 and "text/csv" in ctype and b"Completed orders" in body, (s, ctype))
s, body, ctype = call("GET", "/api/reports/generated/%d/download?format=pdf" % rid, tok=MT, raw=True)
check("download as PDF", s == 200 and ctype == "application/pdf" and body[:4] == b"%PDF", (s, ctype))
plat = [x for x in call("GET", "/api/reports/generated?scope=platform", tok=SA)[1] if x["month"] == "2025-01"]
s, r = call("GET", "/api/reports/generated/%d" % plat[0]["id"], tok=MT)
check("merchants can't open the platform report", s == 404, s)
import reports as R
check("month-end time = 23:59 IST on the last calendar day (Feb 2028 is a leap month)",
      R.generation_time("2028-02").strftime("%Y-%m-%d %H:%M %z") == "2028-02-29 23:59 +0530" and R.generation_time("2026-12").day == 31)
check("not due at 23:58 on the last day, due from 23:59",
      "2026-11" not in R.due_months(datetime(2026, 11, 30, 23, 58, tzinfo=R.TZ)) and "2026-11" in R.due_months(datetime(2026, 11, 30, 23, 59, tzinfo=R.TZ)))
check("catch-up: a missed month is still due later", "2026-10" in R.due_months(datetime(2026, 11, 5, 9, 0, tzinfo=R.TZ)))
import scheduler as SCH
from database import SessionLocal
_db = SessionLocal()
try:
    key = "test:cr11:%s" % RUN
    a, b = SCH._claim(_db, "test", key), SCH._claim(_db, "test", key)
    check("a scheduled job instance can only be claimed once", a and not b, (a, b))
finally:
    _db.close()
    sql("delete from job_runs where run_key like 'test:cr11:%'")

# ============================================================ 11. retention
print("\n-- Retention & archived orders")
s, rt0 = call("GET", "/api/superadmin/retention", tok=SA)
check("retention defaults: archive after 12 months, permanent deletion off", s == 200 and rt0["settings"]["archive_after_months"] == 12 and not rt0["settings"]["delete_enabled"], rt0.get("settings"))
s, r = call("GET", "/api/superadmin/retention", tok=LIM)
check("only the Super Admin manages retention", s == 403, s)
s, r = call("PUT", "/api/superadmin/retention", {"archive_after_months": 6, "delete_enabled": True, "delete_after_months": 12}, SA)
check("enabling permanent deletion needs the typed confirmation", s == 422 and "DELETE" in r["detail"], r)
s, r = call("PUT", "/api/superadmin/retention", {"archive_after_months": 6, "delete_enabled": True, "delete_after_months": 4, "confirm_text": "DELETE"}, SA)
check("deletion must come after archival", s == 422, r)
s, r = call("PUT", "/api/superadmin/retention", {"archive_after_months": 6}, SA)
real_old = sql("select count(*) from orders where placed_at < '2026-06-01' and id not in (?, ?)", (OLD_DONE, OLD_CANC))[0][0]
s, run = call("POST", "/api/superadmin/retention/run", {}, SA)
check("retention run archives the closed January 2025 orders", s == 200 and run["archived_count"] == 2 + real_old, run)
s, act = call("GET", "/api/orders", tok=MT)
s, arc = call("GET", "/api/orders?archived=true", tok=MT)
check("archived orders leave the active list and appear under Archived Orders",
      OLD_DONE not in {o["id"] for o in act} and {OLD_DONE, OLD_CANC} <= {o["id"] for o in arc}, (len(act), len(arc)))
s, rep = call("GET", "/api/reports/monthly?month=2025-01", tok=MT)
check("archived orders still count in reports", rep["orders_completed"] == 1 and rep["orders_cancelled"] == 1, rep)
s, r = call("PUT", "/api/superadmin/retention", {"delete_enabled": True, "delete_after_months": 12, "confirm_text": "DELETE"}, SA)
check("permanent deletion enabled with confirmation", s == 200 and r["delete_enabled"], r)
s, run = call("POST", "/api/superadmin/retention/run", {}, SA)
row = sql("select purged, lines, address, customer, total, subtotal from orders where id=?", (OLD_DONE,))[0]
check("deletion removes the order details but keeps the amounts", s == 200 and run["purged_count"] >= 2 and row[0] == 1 and row[1] == "[]" and row[2] == "" and row[4] > 0, (run, row))
kept = sql("select count(*) from commission_transactions where order_id=?", (OLD_DONE,))[0][0]
check("commission / financial records are not deleted", kept == 1, kept)
aud = sql("select count(*) from audit_logs where action in ('orders.archive','orders.purge') and created_at >= ?", (datetime.now().strftime("%Y-%m-%d"),))[0][0]
check("archival and deletion are written to the audit log", aud >= 2, aud)
call("PUT", "/api/superadmin/retention", {"archive_enabled": True, "archive_after_months": 12, "delete_enabled": False, "delete_after_months": 36}, SA)
s, rt = call("GET", "/api/superadmin/retention", tok=SA)
check("retention settings restored to the defaults", rt["settings"]["archive_after_months"] == 12 and not rt["settings"]["delete_enabled"], rt["settings"])

# ============================================================ 5. unsubscribe
print("\n-- Merchant unsubscription")
s, r = call("POST", "/api/merchants/me/unsubscribe", {"reason": "QA", "confirm": False}, MT)
check("unsubscribe needs an explicit confirmation", s == 422, (s, r))
s, r = call("POST", "/api/merchants/me/unsubscribe", {"reason": "QA", "confirm": True}, S1)
check("staff can't unsubscribe the store", s == 403, (s, r))
s, u = call("POST", "/api/merchants/me/unsubscribe", {"reason": "QA-CR11 closing the shop", "confirm": True}, MT)
check("merchant submits the unsubscribe request", s == 200 and u["status"] == "submitted" and u["merchant_status"] == "inactive", u)
s, r = call("POST", "/api/merchants/me/unsubscribe", {"reason": "again", "confirm": True}, MT)
check("a second request is refused", s == 409, (s, r))
sa_note = sql("select count(*) from notifications n join users u on u.id=n.user_id where u.email=? and n.title='Merchant unsubscribe request'", (SAU["email"],))[0][0]
check("the Super Admin is notified", sa_note == 1, sa_note)
s, r = order(CBT, AB)
check("inactive store: no new orders", s == 409, (s, r))
s, r = call("POST", "/api/products", {"name": "QA Oil", "ta": "எண்ணெய்", "category": "staples", "price": 90, "unit": "1 L", "stock": 5}, MT)
check("inactive store: product changes blocked", s == 403, (s, r))
s, r = call("POST", "/api/merchants/me/staff", {"name": "QA Staff Three", "email": "qastaff3%s@test.vaasal" % RUN, "phone": ph(), "password": PW}, MT)
check("inactive store: can't add staff", s == 403, (s, r))
s, r = call("POST", "/api/subscription/checkout", {"plan_id": "p1"}, MT)
check("inactive store: can't buy a plan (reactivation is by the Super Admin)", s == 403, (s, r))
s1_, h = call("GET", "/api/orders", tok=MT)
s2_, hr = call("GET", "/api/reports/monthly?month=" + month, tok=MT)
s3_, sh = call("GET", "/api/subscription/history", tok=MT)
check("history is preserved: orders, reports and subscription records still open", s1_ == 200 and len(h) >= 6 and s2_ == 200 and s3_ == 200 and len(sh) >= 2, (s1_, s2_, s3_))
s, lst = call("GET", "/api/superadmin/unsubscribe-requests?status=submitted", tok=SA)
check("Super Admin sees the request and its status", s == 200 and any(x["merchant_id"] == MID and x["status"] == "submitted" for x in lst), lst[:2])
s, r = call("GET", "/api/superadmin/unsubscribe-requests", tok=LIM)
check("an Admin without merchant rights can't see requests", s == 403, s)
aud = sql("select count(*) from audit_logs where action='merchant.unsubscribe' and entity_id=?", (MID,))[0][0]
check("the request is in the audit trail", aud == 1, aud)
s, r = call("POST", "/api/superadmin/unsubscribe-requests/%d/reactivate" % u["id"], {"note": "QA"}, LIM)
check("only the Super Admin can reactivate", s == 403, s)
s, r = call("POST", "/api/superadmin/unsubscribe-requests/%d/reactivate" % u["id"], {"note": "QA"}, SA)
check("Super Admin reactivates the store (back to active)", s == 200 and r["status"] == "reactivated" and r["merchant_status"] == "active", r)
s, r = order(CBT, AB)
check("reactivated store takes orders again", s == 200, (s, r))

# ============================================================ RBAC on the new admin endpoints
print("\n-- RBAC")
for path in ("/api/superadmin/jobs", "/api/superadmin/retention", "/api/superadmin/commission"):
    s1x = call("GET", path, tok=LIM)[0]
    s2x = call("GET", path, tok=MT)[0]
    s3x = call("GET", path, tok=CAT)[0]
    check("%s: Admin / merchant / customer get 403" % path, s1x == 403 and s2x == 403 and s3x == 403, (s1x, s2x, s3x))
s, j = call("GET", "/api/superadmin/jobs", tok=SA)
check("Super Admin sees the job schedule (monthly / daily / hourly)", s == 200 and [x["job"] for x in j["schedule"]] == ["monthly_reports", "retention", "subscriptions"] and j["timezone"] == "Asia/Kolkata", j.get("schedule"))
s, r = call("GET", "/api/merchants/me/preferred", tok=S1)
check("staff can't manage preferred customers", s == 403, s)

print("\n%d passed, %d failed" % (results["pass"], results["fail"]))
sys.exit(1 if results["fail"] else 0)
