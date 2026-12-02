"""RBAC, master catalogue and GST checks. Run with the server up:

    cd backend && .venv/bin/python tests/rbac_test.py

Creates throw-away accounts and removes them again at the end.
"""
import json
import sys
import time
import urllib.error
import urllib.request

BASE = "http://127.0.0.1:8000"
RUN = str(int(time.time()))[-6:]
FAILS = []
PW = "secret123"


def call(method, path, body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
    if data is not None:
        req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw and r.headers.get("content-type", "").startswith("application/json") else raw)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except Exception:
            return e.code, raw


def check(name, ok, info=""):
    print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else "   -> %s" % (info,)))
    if not ok:
        FAILS.append(name)


def login(email, role=None, pw="vaasal123"):
    body = {"email": email, "password": pw}
    if role:
        body["role"] = role
    s, r = call("POST", "/api/auth/login", body)
    return s, r


def tok(email, role=None, pw="vaasal123"):
    s, r = login(email, role, pw)
    assert s == 200, (email, s, r)
    return r["token"]


def main():
    # ---------------------------------------------------------------- login categories
    s, r = login("divya@vaasal.app", "customer")
    check("customer logs in under Customer", s == 200 and r["role"] == "customer", r)
    s, r = login("karthik@annam.store", "merchant")
    check("merchant logs in under Merchant", s == 200 and r["role"] == "merchant" and "products.write" in r["permissions"], r)
    s, r = login("mani@vaasal.app", "rider")
    check("delivery partner logs in under Delivery Partner", s == 200 and r["role"] == "rider", r)
    s, r = login("admin@vaasal.app", "admin")
    check("super admin logs in under Admin", s == 200 and r["role"] == "superadmin", r)
    s, r = login("catalog@vaasal.app", "admin")
    check("limited admin logs in under Admin", s == 200 and r["role"] == "admin", r)
    s, r = login("staff@annam.store", "merchant")
    check("staff logs in under Merchant category", s == 200 and r["role"] == "staff" and r["merchant_id"] == "m1", r)
    s, r = login("divya@vaasal.app", "admin")
    check("customer cannot use the Admin category", s == 403, (s, r))
    s, r = login("karthik@annam.store", "customer")
    check("merchant cannot use the Customer category", s == 403, (s, r))
    s, r = login("admin@vaasal.app", "merchant")
    check("admin cannot use the Merchant category", s == 403, (s, r))
    s, r = login("admin@vaasal.app", "bogus")
    check("unknown category rejected", s == 422, (s, r))

    SA = tok("admin@vaasal.app", "admin")
    CAT_ADMIN = tok("catalog@vaasal.app", "admin")
    MER = tok("karthik@annam.store", "merchant")
    STAFF = tok("staff@annam.store", "merchant")
    CUST = tok("divya@vaasal.app", "customer")
    RIDER = tok("mani@vaasal.app", "rider")

    # ---------------------------------------------------------------- registration rules
    email = "cust%s@test.vaasal" % RUN
    s, r = call("POST", "/api/auth/signup", {"email": email, "password": PW, "name": "New Customer", "role": "customer",
                                             "phone": "9876543210", "address": "12 Test Street", "pincode": "600017"})
    check("customer can self-register", s == 200 and r["role"] == "customer", (s, r))
    s, r = call("GET", "/api/terms/current")
    tv = r.get("version", "") if s == 200 else ""
    s, r = call("POST", "/api/auth/signup", {"email": "mer%s@test.vaasal" % RUN, "password": PW, "name": "New Merchant", "role": "merchant",
                                             "phone": "9876543211", "address": "1 Mart Road", "pincode": "600020",
                                             "store_name": "Test Mart %s" % RUN, "accept_terms": True, "terms_version": tv})
    check("merchant can self-register", s == 200 and r["role"] == "merchant" and r["merchant_id"], (s, r))
    NEWMER = r.get("token")
    NEWMID = r.get("merchant_id")
    for role in ("rider", "staff", "admin", "superadmin"):
        s, r = call("POST", "/api/auth/signup", {"email": "x%s%s@test.vaasal" % (role, RUN), "password": PW, "name": "Evil", "role": role,
                                                 "phone": "9876543212", "pincode": "600017"})
        check("public signup cannot create %s" % role, s == 403, (s, r))

    # ---------------------------------------------------------------- staff registration
    st = {"name": "Test Staff", "email": "staff%s@test.vaasal" % RUN, "phone": "9876543213", "password": "staffpass1"}
    for who, t in (("customer", CUST), ("rider", RIDER), ("staff", STAFF)):
        s, r = call("POST", "/api/merchants/me/staff", st, token=t)
        check("%s cannot register staff" % who, s == 403, (s, r))
    s, r = call("POST", "/api/merchants/me/staff", st, token=MER)
    check("merchant registers staff linked to the store", s == 200 and r["merchant_id"] == "m1" and r["role"] == "staff", (s, r))
    STAFF_ID = r.get("id")
    s, r = call("POST", "/api/merchants/me/staff", dict(st, password="short"), token=MER)
    check("staff password validated", s in (409, 422), (s, r))
    NEWSTAFF = tok(st["email"], "merchant", "staffpass1")

    # ---------------------------------------------------------------- staff restrictions (backend)
    s, orders = call("GET", "/api/orders", token=NEWSTAFF)
    check("staff can view the merchant's orders", s == 200 and all(o["merchant_id"] == "m1" for o in orders) and len(orders) > 0, (s, str(orders)[:120]))
    s, mo = call("GET", "/api/orders", token=MER)
    check("staff sees exactly the merchant's orders", s == 200 and {o["id"] for o in orders} == {o["id"] for o in mo})
    oid = orders[0]["id"]
    s, r = call("GET", "/api/orders/" + oid, token=NEWSTAFF)
    check("staff can open an order", s == 200)
    s, r = call("GET", "/api/orders/" + oid + "/invoice", token=NEWSTAFF)
    check("staff can view bills", s == 200, (s, r))
    s, other_orders = call("GET", "/api/orders", token=SA)
    foreign = next((o for o in other_orders if o["merchant_id"] != "m1"), None)
    if foreign:
        s, r = call("GET", "/api/orders/" + foreign["id"], token=NEWSTAFF)
        check("staff cannot open another merchant's order", s == 404, (s, r))
        s, r = call("GET", "/api/orders?merchant_id=" + foreign["merchant_id"], token=NEWSTAFF)
        check("staff cannot widen scope with merchant_id", s == 200 and all(o["merchant_id"] == "m1" for o in r))
    s, products = call("GET", "/api/products?merchant_id=m1")
    pid = products[0]["id"]
    pbody = {k: products[0][k] for k in ("name", "ta", "category", "price", "unit", "stock", "tax_pct")}
    s, r = call("POST", "/api/products", dict(pbody, name="Staff Made Item"), token=NEWSTAFF)
    check("staff cannot add products", s == 403, (s, r))
    s, r = call("PUT", "/api/products/" + pid, dict(pbody, price=pbody["price"] + 1), token=NEWSTAFF)
    check("staff cannot edit products / pricing / stock", s == 403, (s, r))
    s, r = call("DELETE", "/api/products/" + pid, token=NEWSTAFF)
    check("staff cannot delete products", s == 403, (s, r))
    s, r = call("POST", "/api/master/import", {"items": [{"master_id": 1, "price": 10, "stock": 1}]}, token=NEWSTAFF)
    check("staff cannot import products", s == 403, (s, r))
    s, r = call("GET", "/api/master/products", token=NEWSTAFF)
    check("staff cannot browse the master catalogue", s == 403, (s, r))
    s, r = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly"}, token=NEWSTAFF)
    check("staff cannot initiate subscription payments", s == 403, (s, r))
    s, r = call("POST", "/api/subscription/x/pay", {"method": "upi", "upi_id": "a@b"}, token=NEWSTAFF)
    check("staff cannot pay", s == 403, (s, r))
    s, r = call("POST", "/api/orders/%s/payment" % oid, {"payment_status": "paid"}, token=NEWSTAFF)
    check("staff cannot mark payments", s == 403, (s, r))
    s, r = call("POST", "/api/orders/%s/status" % oid, {"status": "cancelled", "reason": "x"}, token=NEWSTAFF)
    check("staff cannot change order status", s == 403, (s, r))
    s, r = call("POST", "/api/orders/%s/assign" % oid, {"rider_id": "r1"}, token=NEWSTAFF)
    check("staff cannot assign riders", s == 403, (s, r))
    s, r = call("PUT", "/api/merchants/me/profile", {"phone": "9876543210"}, token=NEWSTAFF)
    check("staff cannot edit store settings", s == 403, (s, r))
    s, r = call("GET", "/api/merchants/me/staff", token=NEWSTAFF)
    check("staff cannot list staff", s == 403, (s, r))
    s, r = call("POST", "/api/riders", {"name": "Hacker", "phone": "9876543299", "pincode": "600017", "login_email": "h%s@test.vaasal" % RUN, "password": "secret123"}, token=NEWSTAFF)
    check("staff cannot register delivery partners", s == 403, (s, r))
    for path in ("/api/superadmin/admins", "/api/superadmin/stats", "/api/admin/customers", "/api/superadmin/audit"):
        s, r = call("GET", path, token=NEWSTAFF)
        check("staff blocked from " + path, s == 403, (s, r))
    s, r = call("GET", "/api/riders", token=NEWSTAFF)
    check("staff can see delivery tracking data (riders, store-scoped)", s == 200)
    s, r = call("GET", "/api/subscription/history", token=NEWSTAFF)
    check("staff can view payment records of own store only", s == 200 and all(p["merchant_id"] == "m1" for p in r))

    # ---------------------------------------------------------------- merchant isolation
    s, r = call("PUT", "/api/merchants/me/staff/%d" % STAFF_ID, dict(st, name="Renamed"), token=NEWMER)
    check("another merchant cannot edit this staff", s in (403, 404), (s, r))
    s, r = call("DELETE", "/api/merchants/me/staff/%d" % STAFF_ID, token=NEWMER)
    check("another merchant cannot delete this staff", s in (403, 404), (s, r))
    s, r = call("PUT", "/api/products/" + pid, dict(pbody), token=NEWMER)
    check("merchant cannot edit another store's product", s == 403, (s, r))
    s, r = call("GET", "/api/orders/" + oid, token=NEWMER)
    check("merchant cannot open another store's order", s == 404, (s, r))

    # ---------------------------------------------------------------- delivery partners
    rb = {"name": "Test Rider", "phone": "9876543214", "pincode": "600017", "service_pincodes": ["600017"],
          "login_email": "rider%s@test.vaasal" % RUN, "password": "riderpass1", "vehicle": "Bike"}
    s, r = call("POST", "/api/riders", rb, token=CUST)
    check("customer cannot register delivery partners", s == 403, (s, r))
    s, r = call("POST", "/api/riders", rb, token=MER)
    check("merchant registers a delivery partner", s == 200 and r["created_by_merchant_id"] == "m1", (s, r))
    NEWRIDER_ID = r.get("id")
    s, r = call("POST", "/api/riders", dict(rb, login_email="r2%s@test.vaasal" % RUN), token=CAT_ADMIN)
    check("limited admin cannot register delivery partners", s == 403, (s, r))
    s, r = call("POST", "/api/riders", dict(rb, login_email="r3%s@test.vaasal" % RUN), token=SA)
    check("super admin must name the merchant for a partner", s == 422, (s, r))
    RT = tok(rb["login_email"], "rider", "riderpass1")
    s, r = call("GET", "/api/orders", token=RT)
    check("partner only sees own/open jobs of its merchant", s == 200 and all(o["merchant_id"] == "m1" for o in r), (s, str(r)[:100]))
    s, r = call("POST", "/api/orders/%s/status" % oid, {"status": "delivered"}, token=RT)
    check("partner cannot update an unassigned order", s in (403, 404, 409), (s, r))

    # ---------------------------------------------------------------- super admin / admin management
    s, r = call("GET", "/api/superadmin/admins", token=CAT_ADMIN)
    check("admin cannot list admins", s == 403, (s, r))
    s, r = call("POST", "/api/superadmin/admins", {"name": "Evil", "email": "ev%s@test.vaasal" % RUN, "password": "password1", "permissions": ["catalog.manage"]}, token=CAT_ADMIN)
    check("admin cannot create admins", s == 403, (s, r))
    s, r = call("POST", "/api/superadmin/admins", {"name": "Evil", "email": "ev%s@test.vaasal" % RUN, "password": "password1", "permissions": ["catalog.manage"]}, token=MER)
    check("merchant cannot create admins", s == 403, (s, r))
    s, r = call("POST", "/api/superadmin/admins", {"name": "Adm", "email": "adm%s@test.vaasal" % RUN, "password": "password1",
                                                    "permissions": ["audit.view"]}, token=SA)
    check("super-admin-only permission cannot be granted to admin", s == 422, (s, r))
    s, r = call("POST", "/api/superadmin/admins", {"name": "Adm", "email": "adm%s@test.vaasal" % RUN, "password": "password1",
                                                    "permissions": ["catalog.view", "merchants.view"]}, token=SA)
    check("super admin creates an admin with permissions", s == 200 and r["role"] == "admin" and r["permissions"] == ["catalog.view", "merchants.view"], (s, r))
    ADM_ID = r.get("id")
    ADM = tok("adm%s@test.vaasal" % RUN, "admin", "password1")
    s, r = call("GET", "/api/master/products", token=ADM)
    check("admin with catalog.view can browse master", s == 200)
    s, r = call("POST", "/api/master/products", {"name": "Blocked", "category_id": 1, "unit": "1 kg"}, token=ADM)
    check("admin without catalog.manage cannot add master products", s == 403, (s, r))
    s, r = call("GET", "/api/merchants", token=ADM)
    check("admin with merchants.view reads merchants", s == 200)
    s, r = call("GET", "/api/admin/customers", token=ADM)
    check("admin without customers.view blocked", s == 403, (s, r))
    s, r = call("POST", "/api/plans", {"name": "X"}, token=ADM)
    check("admin cannot manage plans", s in (403, 422) and s == 403, (s, r))
    s, r = call("DELETE", "/api/merchants/m6", token=ADM)
    check("admin cannot delete merchants", s == 403, (s, r))
    s, r = call("PUT", "/api/superadmin/admins/%d" % ADM_ID, {"name": "Adm", "email": "adm%s@test.vaasal" % RUN,
                                                              "permissions": ["catalog.view", "catalog.manage", "categories.manage"]}, token=SA)
    check("super admin grants permissions", s == 200 and "catalog.manage" in r["permissions"], (s, r))
    s, r = call("POST", "/api/master/products", {"name": "Admin Item %s" % RUN, "category_id": 1, "unit": "1 kg"}, token=ADM)
    check("granted permission takes effect immediately", s == 200, (s, r))
    s, r = call("PUT", "/api/superadmin/admins/%d" % ADM_ID, {"name": "Adm", "email": "adm%s@test.vaasal" % RUN, "permissions": ["catalog.view"]}, token=SA)
    s, r = call("POST", "/api/master/products", {"name": "Admin Item2 %s" % RUN, "category_id": 1, "unit": "1 kg"}, token=ADM)
    check("revoked permission takes effect immediately", s == 403, (s, r))

    # account status
    s, r = call("POST", "/api/superadmin/users/%d/status" % ADM_ID, {"status": "suspended", "reason": "test"}, token=SA)
    check("super admin suspends an account", s == 200 and r["status"] == "suspended", (s, r))
    s, r = call("GET", "/api/master/products", token=ADM)
    check("suspended admin's existing token stops working", s == 401, (s, r))
    s, r = login("adm%s@test.vaasal" % RUN, "admin", "password1")
    check("suspended account cannot sign in", s == 403, (s, r))
    s, r = call("POST", "/api/superadmin/users/%d/status" % ADM_ID, {"status": "active"}, token=CAT_ADMIN)
    check("admin cannot change account status", s == 403, (s, r))
    sa_id = call("GET", "/api/auth/me", token=SA)
    s, r = call("GET", "/api/superadmin/users?role=superadmin", token=SA)
    sid = r["items"][0]["id"]
    s, r = call("POST", "/api/superadmin/users/%d/status" % sid, {"status": "suspended"}, token=SA)
    check("super admin cannot be suspended", s == 403, (s, r))

    # roles
    s, r = call("GET", "/api/superadmin/roles", token=SA)
    check("super admin lists role permissions", s == 200 and any(x["role"] == "staff" for x in r))
    s, r = call("PUT", "/api/superadmin/roles/staff", {"permissions": ["orders.view", "products.write"]}, token=SA)
    check("staff can never be given product write", s == 422, (s, r))
    s, r = call("GET", "/api/superadmin/roles", token=CAT_ADMIN)
    check("admin cannot manage roles", s == 403)
    s, r = call("GET", "/api/superadmin/audit", token=SA)
    check("audit log records admin actions", s == 200 and any(i["action"] == "admin.create" for i in r["items"]), (s, str(r)[:150]))
    s, r = call("GET", "/api/superadmin/stats", token=SA)
    check("super admin dashboard stats", s == 200 and "subscriptions" in r and "orders" in r, (s, r))
    s, r = call("GET", "/api/superadmin/transactions?kind=subscription", token=SA)
    check("super admin views all transactions", s == 200 and "items" in r, (s, r))
    s, r = call("GET", "/api/superadmin/transactions?kind=subscription", token=CAT_ADMIN)
    check("admin without transactions.view blocked", s == 403)
    s, r = call("POST", "/api/superadmin/staff", dict(st, email="sas%s@test.vaasal" % RUN, merchant_id="m2"), token=SA)
    check("super admin creates staff for any merchant", s == 200 and r["merchant_id"] == "m2", (s, r))
    SS_ID = r.get("id")
    s, r = call("PUT", "/api/superadmin/staff/%d" % SS_ID, dict(st, email="sas%s@test.vaasal" % RUN, name="Edited", merchant_id="m2"), token=SA)
    check("super admin edits staff", s == 200 and r["name"] == "Edited")
    s, r = call("DELETE", "/api/superadmin/staff/%d" % SS_ID, token=SA)
    check("super admin deletes staff", s == 200)

    # ---------------------------------------------------------------- master catalogue CRUD + import
    s, cats = call("GET", "/api/categories")
    cid = cats[0]["id"]
    sub = cats[0]["subcategories"][0]["id"]
    mp = {"name": "Test Basmati %s" % RUN, "brand": "TestBrand", "description": "Long grain", "category_id": cid, "subcategory_id": sub,
          "unit": "5 kg", "tax_pct": 5, "sku": "T-%s-1" % RUN, "suggested_price": 450}
    s, r = call("POST", "/api/master/products", mp, token=SA)
    check("super admin adds a master product", s == 200 and r["sku"] == "T-%s-1" % RUN and r["ta"], (s, r))
    M1 = r.get("id")
    s, r = call("POST", "/api/master/products", mp, token=SA)
    check("duplicate SKU rejected", s == 409, (s, r))
    s, r = call("POST", "/api/master/products", dict(mp, sku="", name="Bad"), token=MER)
    check("merchant cannot add master products", s == 403, (s, r))
    s, r = call("POST", "/api/master/products", dict(mp, sku="T-%s-2" % RUN, name="Test Toor %s" % RUN, tax_pct=99), token=SA)
    check("tax validated", s == 422, (s, r))
    s, r = call("POST", "/api/master/products", dict(mp, sku="T-%s-2" % RUN, name="Test Toor %s" % RUN, brand="OtherBrand"), token=SA)
    M2 = r.get("id")
    s, r = call("POST", "/api/master/products", dict(mp, sku="T-%s-3" % RUN, name="Test Urad %s" % RUN), token=CAT_ADMIN)
    M3 = r.get("id")
    check("limited admin with catalog.manage adds master product", s == 200, (s, r))
    s, r = call("GET", "/api/master/products?q=Test+Basmati+%s&category_id=%d" % (RUN, cid), token=MER)
    check("merchant searches master catalogue", s == 200 and r["total"] == 1 and r["items"][0]["id"] == M1, (s, r))
    s, r = call("GET", "/api/master/products?brand=OtherBrand&q=%s" % RUN, token=MER)
    check("filter by brand", s == 200 and r["total"] == 1)
    s, r = call("GET", "/api/master/products?subcategory_id=%d&q=%s&page_size=2" % (sub, RUN), token=MER)
    check("filter by subcategory + pagination", s == 200 and r["total"] == 3 and len(r["items"]) == 2 and r["pages"] == 2, (s, r))
    s, r = call("PUT", "/api/master/products/%d" % M1, dict(mp, name="Hacked"), token=MER)
    check("merchant cannot edit master records", s == 403, (s, r))
    s, r = call("DELETE", "/api/master/products/%d" % M1, token=MER)
    check("merchant cannot delete master records", s == 403, (s, r))
    s, r = call("POST", "/api/master/import", {"items": [{"master_id": M1, "price": 0, "stock": 5}]}, token=MER)
    check("import validates selling price", s == 422, (s, r))
    s, r = call("POST", "/api/master/import", {"items": [{"master_id": M1, "price": 480, "stock": 12}]}, token=MER)
    check("single import", s == 200 and len(r["imported"]) == 1, (s, r))
    imp_pid = r["imported"][0]["product_id"] if r.get("imported") else None
    s, r = call("POST", "/api/master/import", {"items": [{"master_id": M1, "price": 480, "stock": 12}]}, token=MER)
    check("duplicate import prevented", s == 200 and not r["imported"] and r["skipped"][0]["reason"] == "Already imported", (s, r))
    s, r = call("POST", "/api/master/import", {"items": [{"master_id": M1, "price": 1, "stock": 1}, {"master_id": M2, "price": 150, "stock": 3},
                                                         {"master_id": M3, "price": 90, "stock": 0}, {"master_id": 999999, "price": 9, "stock": 1}]}, token=MER)
    check("bulk import imports new, skips duplicates / unknown", s == 200 and len(r["imported"]) == 2 and len(r["skipped"]) == 2, (s, r))
    s, prods = call("GET", "/api/products?merchant_id=m1")
    ip = next(p for p in prods if p["id"] == imp_pid)
    check("imported product carries master details and its own price/stock",
          ip["price"] == 480 and ip["stock"] == 12 and ip["unit"] == "5 kg" and ip["brand"] == "TestBrand" and ip["tax_pct"] == 5 and ip["master_id"] == M1, ip)
    body = {k: ip[k] for k in ("name", "ta", "category", "price", "unit", "stock", "tax_pct")}
    s, r = call("PUT", "/api/products/" + imp_pid, dict(body, price=500, stock=20, name="Renamed Locally", tax_pct=0), token=MER)
    check("merchant edits price/stock of imported product", s == 200 and r["price"] == 500 and r["stock"] == 20, (s, r))
    check("master-owned fields stay locked on imported product", r.get("name") == ip["name"] and r.get("tax_pct") == 5, r)
    s, r = call("GET", "/api/master/products/%d" % M1, token=SA)
    check("master record unchanged by merchant edits", r["name"] == mp["name"] and r["suggested_price"] == 450 and r["tax_pct"] == 5, r)
    s, r = call("POST", "/api/master/import", {"items": [{"master_id": M3, "price": 90, "stock": 1}]}, token=NEWMER)
    check("another merchant can import the same master product", s == 200 and len(r["imported"]) == 1, (s, r))
    s, r = call("POST", "/api/products", dict(body, name="Manual Item %s" % RUN, unit="1 pc", price=33, stock=4, ta="சோதனை"), token=MER)
    check("Option B: merchant adds an individual product", s == 200 and r["master_id"] is None, (s, r))
    manual_pid = r.get("id")
    s, r = call("POST", "/api/products", dict(body, name="Manual Item %s" % RUN, unit="1 pc", price=0, ta="சோதனை"), token=MER)
    check("mandatory fields validated", s == 422, (s, r))
    s, r = call("DELETE", "/api/master/products/%d" % M1, token=SA)
    check("super admin deletes a master product", s == 200 and r["detached_store_products"] == 1, (s, r))
    s, prods = call("GET", "/api/products?merchant_id=m1")
    check("merchant's imported copy survives master deletion", any(p["id"] == imp_pid and p["master_id"] is None for p in prods))

    # ---------------------------------------------------------------- delivery flow on the test store
    s, r = call("POST", "/api/auth/signup", {"email": "buyer%s@test.vaasal" % RUN, "password": PW, "name": "Buyer", "role": "customer",
                                             "phone": "9876543215", "address": "9 Buyer Street", "pincode": "600020"})
    BUYER = r.get("token")
    s, np_ = call("GET", "/api/products?merchant_id=%s" % NEWMID)
    check("test store has an imported product to sell", s == 200 and len(np_) >= 1, (s, np_))
    if np_:
        line = {"id": np_[0]["id"], "qty": 1, "unit": np_[0]["unit"]}
        s, o1 = call("POST", "/api/orders", {"customer": "Buyer", "phone": "9876543215", "address": "9 Buyer Street", "area": "Adyar",
                                             "pincode": "600020", "payment_method": "cod", "lines": [line]}, token=BUYER)
        check("customer places an order with the test store", s == 200 and o1["merchant_id"] == NEWMID, (s, o1))
        if s == 200:
            nrb = dict(rb, pincode="600020", service_pincodes=["600020"], login_email="rider2%s@test.vaasal" % RUN)
            s, nr = call("POST", "/api/riders", nrb, token=NEWMER)
            check("test store registers its delivery partner", s == 200 and nr["created_by_merchant_id"] == NEWMID, (s, nr))
            RT2 = tok(nrb["login_email"], "rider", "riderpass1")
            s, r = call("POST", "/api/orders/%s/status" % o1["id"], {"status": "confirmed"}, token=NEWMER)
            check("merchant confirms the order", s == 200 and r["status"] == "confirmed", (s, r))
            s, r = call("POST", "/api/orders/%s/assign" % o1["id"], {"rider_id": nr["id"]}, token=NEWMER)
            check("merchant assigns the order to its partner", s == 200 and r["assigned_to"] == nr["id"], (s, r))
            s, r = call("POST", "/api/orders/%s/assign" % o1["id"], {"rider_id": NEWRIDER_ID}, token=NEWMER)
            check("cannot assign another store's partner", s in (403, 404), (s, r))
            s, r = call("GET", "/api/orders/" + o1["id"], token=RT)
            check("other store's partner cannot open the order", s == 404, (s, r))
            s, r = call("GET", "/api/orders/" + o1["id"], token=RT2)
            check("assigned partner can open the order", s == 200, (s, r))
            s, r = call("POST", "/api/orders/%s/status" % o1["id"], {"status": "out"}, token=RT2)
            check("partner marks out for delivery", s == 200 and r["status"] == "out", (s, r))
            s, r = call("POST", "/api/orders/%s/status" % o1["id"], {"status": "delivered"}, token=RT2)
            check("partner marks delivered", s == 200 and r["status"] == "delivered", (s, r))
            s, r = call("GET", "/api/orders", token=RT2)
            check("partner keeps delivery history", s == 200 and any(o["id"] == o1["id"] for o in r))
            s, r = call("POST", "/api/orders/%s/status" % o1["id"], {"status": "cancelled"}, token=RT2)
            check("partner cannot cancel", s in (403, 409), (s, r))

    # cleanup merchant test products
    for pid_ in (imp_pid, manual_pid):
        call("DELETE", "/api/products/" + pid_, token=MER)
    for p in call("GET", "/api/products?merchant_id=m1")[1]:
        if RUN in p["name"]:
            call("DELETE", "/api/products/" + p["id"], token=MER)

    # categories CRUD
    s, r = call("POST", "/api/master/categories", {"name": "Test Cat %s" % RUN, "emoji": "🧪"}, token=SA)
    check("super admin adds a category", s == 200, (s, r))
    C2 = r.get("id")
    s, r = call("POST", "/api/master/categories/%d/subcategories" % C2, {"name": "Test Sub"}, token=SA)
    check("add subcategory", s == 200, (s, r))
    s, r = call("POST", "/api/master/categories", {"name": "Nope"}, token=MER)
    check("merchant cannot add categories", s == 403)
    s, r = call("DELETE", "/api/master/categories/%d" % C2, token=SA)
    check("delete empty category", s == 200, (s, r))
    s, r = call("DELETE", "/api/master/categories/%d" % cid, token=SA)
    check("category in use cannot be deleted", s == 409, (s, r))

    # ---------------------------------------------------------------- GST on subscriptions only
    s, g = call("GET", "/api/admin/settings/gst", token=SA)
    check("GST settings readable by super admin", s == 200 and g["supplier_state"] and abs(g["cgst_pct"] + g["sgst_pct"] - g["gst_pct"]) < 0.02, (s, g))
    s, r = call("GET", "/api/admin/settings/gst", token=CAT_ADMIN)
    check("GST settings hidden from limited admin", s == 403)
    # numbers at 18 % (preview endpoint: does not touch the saved plans)
    s, pv = call("POST", "/api/admin/plans/preview", {"monthly_base": 499, "discount_pct": 10, "gst_pct": 18}, token=SA)
    mo = pv["monthly"]
    check("monthly 18%: 499 + CGST 45 + SGST 45 = 589 (round-off values)",
          mo["base_amount"] == 499 and mo["cgst_amount"] == 45 and mo["sgst_amount"] == 45 and mo["gst_amount"] == 90 and mo["final_amount"] == 589
          and mo["cgst_pct"] == 9 and mo["sgst_pct"] == 9 and mo["tax_type"] == "intra", mo)
    q3 = pv["quarterly"]
    check("3 months 18%: whole-rupee amounts, payable = base + CGST + SGST",
          all(float(q3[k]).is_integer() for k in ("discount_amount", "base_amount", "cgst_amount", "sgst_amount", "final_amount"))
          and q3["final_amount"] == q3["base_amount"] + q3["cgst_amount"] + q3["sgst_amount"] == 1589, q3)
    s, pvi = call("POST", "/api/admin/plans/preview", {"monthly_base": 499, "discount_pct": 10, "gst_pct": 18, "tax_type": "inter"}, token=SA)
    mi = pvi["monthly"]
    check("inter-state 18%: IGST 90, no CGST/SGST, payable 589",
          mi["tax_type"] == "inter" and mi["igst_amount"] == 90 and mi["cgst_amount"] == 0 and mi["sgst_amount"] == 0 and mi["final_amount"] == 589, mi)
    # real checkout with the configured rates
    s, plans = call("GET", "/api/plans", token=NEWMER)
    plan1 = next(p for p in plans if p["id"] == "p1")
    rate = plan1["gst_pct"]
    pm = plan1["pricing"]["monthly"]
    exp_c = int(round(499 * rate / 2 / 100 + 1e-9))
    check("plans API returns CGST/SGST split for the merchant", pm["tax_type"] == "intra" and pm["cgst_amount"] == pm["sgst_amount"] == exp_c
          and pm["final_amount"] == 499 + 2 * exp_c, pm)
    s, pay = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly", "accept_terms": True, "terms_version": tv}, token=NEWMER)
    check("checkout stores the CGST/SGST breakup", s == 200 and pay["cgst_amount"] == exp_c and pay["sgst_amount"] == exp_c and pay["igst_amount"] == 0
          and pay["tax_type"] == "intra" and pay["final_amount"] == 499 + 2 * exp_c and pay["supplier_state"] == "Tamil Nadu", (s, pay))
    s, r = call("POST", "/api/subscription/%s/pay" % pay["id"], {"method": "upi", "upi_id": "test@okbank"}, token=NEWMER)
    check("payment completes and invoice number issued", s == 200 and r["status"] == "paid" and r["invoice_no"], (s, r))
    s, inv = call("GET", "/api/subscription/%s/invoice" % pay["id"], token=NEWMER)
    check("invoice carries the tax breakup", s == 200 and inv["cgst_amount"] == exp_c and inv["sgst_amount"] == exp_c and inv["tax_type"] == "intra", (s, inv))
    s, r = call("GET", "/api/subscription/%s/invoice.pdf" % pay["id"], token=NEWMER)
    check("invoice PDF renders", s == 200 and r[:4] == b"%PDF", (s, str(r)[:80]))
    s, hist = call("GET", "/api/subscription/history", token=NEWMER)
    check("payment history includes the breakup", s == 200 and hist[0]["cgst_amount"] == exp_c)
    s, me_ = call("PUT", "/api/merchants/me/profile", {"state": "Karnataka"}, token=NEWMER)
    check("merchant sets the state (place of supply)", s == 200 and me_["state"] == "Karnataka", (s, me_))
    s, plans = call("GET", "/api/plans", token=NEWMER)
    p1i = next(p for p in plans if p["id"] == "p1")["pricing"]["monthly"]
    exp_i = int(round(499 * rate / 100 + 1e-9))
    check("inter-state merchant sees IGST only", p1i["tax_type"] == "inter" and p1i["igst_amount"] == exp_i and p1i["cgst_amount"] == 0 and p1i["sgst_amount"] == 0
          and p1i["final_amount"] == 499 + exp_i, p1i)
    s, pay2 = call("POST", "/api/subscription/checkout", {"plan_id": "p1", "billing_cycle": "monthly"}, token=NEWMER)
    check("IGST stored on the payment", s == 200 and pay2["igst_amount"] == exp_i and pay2["cgst_amount"] == 0 and pay2["sgst_amount"] == 0
          and pay2["tax_type"] == "inter" and pay2["place_of_supply"] == "Karnataka", (s, pay2))
    s, o = call("GET", "/api/orders/" + oid, token=MER)
    check("customer order has no subscription GST split", "cgst_amount" not in o and o["total"] == o["subtotal"] - o["discount"] + o["tax"] + o["delivery"], o)
    s, prods = call("GET", "/api/products?merchant_id=m1")
    check("product prices carry no CGST/SGST fields", all("cgst_amount" not in p for p in prods))

    # ---------------------------------------------------------------- merchant + staff suspension
    s, r = call("POST", "/api/superadmin/users/%d/status" % STAFF_ID, {"status": "suspended", "reason": "left"}, token=SA)
    s, r = login(st["email"], "merchant", "staffpass1")
    check("suspended staff cannot sign in", s == 403, (s, r))
    s, r = call("GET", "/api/orders", token=NEWSTAFF)
    check("suspended staff's token is revoked", s == 401, (s, r))

    # ---------------------------------------------------------------- cleanup
    call("DELETE", "/api/merchants/me/staff/%d" % STAFF_ID, token=MER)
    call("DELETE", "/api/riders/%s" % NEWRIDER_ID, token=MER)
    call("DELETE", "/api/superadmin/admins/%d" % ADM_ID, token=SA)
    for m_ in (M2, M3):
        call("DELETE", "/api/master/products/%d" % m_, token=SA)
    s, lst = call("GET", "/api/master/products?q=%s&include_inactive=true&page_size=100" % RUN, token=SA)
    for it in (lst.get("items", []) if s == 200 else []):
        call("DELETE", "/api/master/products/%d" % it["id"], token=SA)
    import subprocess, os
    here = os.path.dirname(os.path.abspath(__file__))
    subprocess.run([sys.executable, os.path.join(here, "cleanup_test_data.py")], check=False, capture_output=True)

    print()
    if FAILS:
        print("%d FAILED:" % len(FAILS))
        for f in FAILS:
            print("  - " + f)
        sys.exit(1)
    print("All RBAC checks passed.")


if __name__ == "__main__":
    main()
