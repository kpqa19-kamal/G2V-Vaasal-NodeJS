"""Product search / browsing API checks. Run with the server up:  cd backend && .venv/bin/python tests/catalog_test.py"""
import json, sys, urllib.error, urllib.request
BASE = "http://127.0.0.1:8000"
FAILS = []
def call(m, p, body=None, tok=None, raw=False):
    req = urllib.request.Request(BASE + p, data=json.dumps(body).encode() if body is not None else None, method=m)
    if body is not None: req.add_header("Content-Type", "application/json")
    if tok: req.add_header("Authorization", "Bearer " + tok)
    try:
        with urllib.request.urlopen(req) as r:
            d = r.read(); return r.status, (d if raw else json.loads(d))
    except urllib.error.HTTPError as e:
        d = e.read()
        try: return e.code, json.loads(d)
        except Exception: return e.code, d
def check(n, c, i=""):
    print(("PASS  " if c else "FAIL  ") + n + ("" if c else "   -> %s" % (i,)))
    if not c: FAILS.append(n)
def tok(e, r): return call("POST", "/api/auth/login", {"email": e, "password": "vaasal123", "role": r})[1]["token"]

s, r = call("GET", "/api/products/search?page_size=10")
check("search is paginated server-side", s == 200 and len(r["items"]) == 10 and r["total"] > 10 and r["pages"] > 1, r.get("total"))
p2 = call("GET", "/api/products/search?page_size=10&page=2")[1]
check("page 2 differs from page 1", not {i["id"] for i in r["items"]} & {i["id"] for i in p2["items"]})
s, r = call("GET", "/api/products/search?q=basmati&facets=1")
check("text search + facets", r["total"] > 0 and all("basmati" in (i["name"] + i["keywords"] + i["brand"] + i["category"]).lower() for i in r["items"]) and r["facets"]["categories"])
s, a = call("GET", "/api/products/search?sort=price_asc&page_size=30"); pr = [i["sizes"][0]["price"] if i["sizes"] else i["price"] for i in a["items"]]
check("price low-to-high uses the displayed price", pr == sorted(pr), pr)
s, d = call("GET", "/api/products/search?sort=price_desc&page_size=30"); pr = [i["sizes"][0]["price"] if i["sizes"] else i["price"] for i in d["items"]]
check("price high-to-low", pr == sorted(pr, reverse=True))
check("newest sort accepted", call("GET", "/api/products/search?sort=newest")[0] == 200)
check("unknown sort rejected", call("GET", "/api/products/search?sort=bogus")[0] == 422)
s, r = call("GET", "/api/products/search?category=spices&page_size=50")
check("category filter", r["total"] > 0 and all(i["category"] == "spices" for i in r["items"]))
s, r = call("GET", "/api/products/search?availability=in_stock&page_size=50")
check("availability filter", all(i["stock"] > 0 for i in r["items"]))
s, r = call("GET", "/api/products/search?min_price=100&max_price=200&page_size=50")
check("price range filter", all(100 <= (i["sizes"][0]["price"] if i["sizes"] else i["price"]) <= 200 for i in r["items"]) and r["total"] > 0)
s, r = call("GET", "/api/products/search?q=%25%27%3B--")
check("odd characters are safe", s == 200)
s, r = call("GET", "/api/products/suggest?q=bas")
check("autocomplete suggestions", s == 200 and any(x["type"] == "product" for x in r["suggestions"]))
check("blank suggestion query is empty", call("GET", "/api/products/suggest?q=")[1]["suggestions"] == [])
s, r = call("GET", "/api/products/trending?limit=5")
check("trending products", s == 200 and 0 < len(r["items"]) <= 5)
pid = a["items"][0]["id"]
s, r = call("GET", "/api/products/" + pid)
check("product details with seller", s == 200 and r["merchant_name"] and "purchase_price" not in r and "merchant_sku" not in r)
check("unknown product is 404", call("GET", "/api/products/nope")[0] == 404)
s, r = call("GET", "/thumbs/240/rice-ponni.jpg", raw=True)
check("thumbnail served", s == 200 and r[:2] == b"\xff\xd8" and len(r) < 30000, len(r))
check("thumbnail rejects bad names/sizes", call("GET", "/thumbs/240/..%2Fx.jpg")[0] == 404 and call("GET", "/thumbs/77/rice-ponni.jpg")[0] == 404)
m, st, cu = tok("karthik@annam.store", "merchant"), tok("staff@annam.store", "merchant"), tok("divya@vaasal.app", "customer")
s, r = call("GET", "/api/merchants/me/products?page_size=5&facets=1", tok=m)
check("merchant's own products (paginated, private fields)", s == 200 and all(i["merchant_id"] == "m1" and "purchase_price" in i for i in r["items"]), r.get("total"))
check("staff cannot use merchant product listing", call("GET", "/api/merchants/me/products", tok=st)[0] == 403)
check("customer cannot use merchant product listing", call("GET", "/api/merchants/me/products", tok=cu)[0] == 403)
s, r = call("GET", "/api/orders?date_from=2000-01-01&date_to=2000-01-02", tok=m)
check("orders date filter (empty range)", s == 200 and r == [])
s, all_ = call("GET", "/api/orders", tok=m)
s, r = call("GET", "/api/orders?date_from=2000-01-01&date_to=2999-12-31", tok=m)
check("orders date filter (wide range) equals unfiltered", len(r) == len(all_))
day = all_[0]["placed_at"][:10]
s, r = call("GET", "/api/orders?date_from=%s&date_to=%s" % (day, day), tok=m)
check("orders for one day", r and all(o["placed_at"][:10] == day for o in r))
check("bad date rejected", call("GET", "/api/orders?date_from=yesterday", tok=m)[0] == 422)
s, r = call("GET", "/api/orders?date_from=%s" % day, tok=cu)
check("customers are date-filtered within their own orders", s == 200 and all(o["customer_email"] == "divya@vaasal.app" for o in r))
print()
if FAILS: print("%d FAILED" % len(FAILS)); sys.exit(1)
print("All catalogue/search checks passed.")
