"""Vaasal — product search and browsing API (customers) + a merchant's own product listing.

* GET /api/products/search    paginated, filtered, sorted search (SQL, never the whole catalogue)
* GET /api/products/suggest   autocomplete: product names, brands, categories
* GET /api/products/trending  popular products from recent orders
* GET /api/products/{id}      product details with seller
* GET /api/merchants/me/products   the merchant's own products (paginated, filters, sort)
* GET /thumbs/{w}/{file}      resized, cached thumbnails for product images
Customer-facing endpoints only return products of stores that can take orders and never expose
merchant-private fields (purchase price, merchant SKU).
"""
import os
import re
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.responses import FileResponse
from sqlalchemy import func, or_, case
from sqlalchemy.orm import Session

import models
from database import get_db
from deps import require_role, my_merchant

router = APIRouter()
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
HIDDEN_STORE_STATUS = ("expired", "cancelled", "pending", "inactive")       # stores that cannot take orders
SORTS = ("relevance", "newest", "price_asc", "price_desc", "name")

# --- tiny in-process TTL cache (suggestions / trending); products change rarely within seconds ---
_cache = {}


def cached(key, ttl, fn):
    hit = _cache.get(key)
    now = time.time()
    if hit and hit[0] > now:
        return hit[1]
    if len(_cache) > 500:
        _cache.clear()
    val = fn()
    _cache[key] = (now + ttl, val)
    return val


def _ids(merchant_id: str, merchant_ids: str):
    out = [x for x in re.split(r"[,\s]+", (merchant_ids or "")) if x]
    if merchant_id:
        out.append(merchant_id)
    return sorted(set(out))[:60]


def _scope(db: Session, merchant_id: str, merchant_ids: str, pincode: str):
    """Requested stores, narrowed to the stores that really deliver to `pincode` when one is given."""
    ids = _ids(merchant_id, merchant_ids)
    pin = (pincode or "").strip()
    if pin:
        import serviceability, geo
        if geo.valid_pincode(pin):
            served = set(serviceability.serving_ids(db, pin))
            ids = [i for i in ids if i in served] if ids else sorted(served)
            if not ids:
                ids = ["-none-"]                # nothing serves this PIN: return nothing rather than everything
    return ids


def _like(term: str) -> str:
    return "%" + term.replace("%", "").replace("_", "\\_") + "%"


def _text_filter(query, q: str):
    for t in [t for t in (q or "").lower().split() if t][:6]:
        like = _like(t)
        query = query.filter(or_(
            func.lower(models.Product.name).like(like, escape="\\"), models.Product.ta.like(like, escape="\\"),
            func.lower(models.Product.brand).like(like, escape="\\"), func.lower(models.Product.category).like(like, escape="\\"),
            func.lower(models.Product.subcategory).like(like, escape="\\"), func.lower(models.Product.keywords).like(like, escape="\\"),
            func.lower(models.Product.sku).like(like, escape="\\"), func.lower(models.Product.description).like(like, escape="\\")))
    return query


def _base(db: Session, ids):
    q = db.query(models.Product).join(models.Merchant, models.Merchant.id == models.Product.merchant_id)
    q = q.filter(models.Merchant.status.notin_(HIDDEN_STORE_STATUS))
    if ids:
        q = q.filter(models.Product.merchant_id.in_(ids))
    return q


def _out(p: models.Product, m: Optional[models.Merchant], private: bool = False) -> dict:
    d = {"id": p.id, "name": p.name, "ta": p.ta or "", "category": p.category, "subcategory": p.subcategory or "",
         "brand": p.brand or "", "description": p.description or "", "price": p.price, "was": p.was, "unit": p.unit or "",
         "emoji": p.emoji or "🛒", "image_url": p.image_url or "", "stock": p.stock or 0, "tags": p.tags or [],
         "sizes": p.sizes or [], "keywords": p.keywords or "", "tax_pct": p.tax_pct or 0.0, "merchant_id": p.merchant_id,
         "merchant_name": m.name if m else "", "merchant_area": (m.area or "") if m else "", "sku": p.sku or "",
         "master_id": p.master_id, "created_at": p.created_at or "",
         "discount_pct": int(round((p.was - p.price) * 100 / p.was)) if p.was and p.was > p.price else 0}
    if private:
        d["purchase_price"] = p.purchase_price
        d["merchant_sku"] = p.merchant_sku or ""
    return d


def _meta(total: int, page: int, size: int) -> dict:
    size = max(1, min(size, 60))
    pages = max(1, -(-total // size))
    return {"total": total, "page": max(1, min(page, pages)), "page_size": size, "pages": pages}


@router.get("/api/products/search")
def search_products(q: str = "", category: str = "", subcategory: str = "", brand: str = "",
                    min_price: Optional[int] = None, max_price: Optional[int] = None, availability: str = "",
                    sort: str = "relevance", merchant_id: str = "", merchant_ids: str = "", pincode: str = "",
                    page: int = 1, page_size: int = 24, facets: bool = False, db: Session = Depends(get_db)):
    ids = _scope(db, merchant_id, merchant_ids, pincode)
    q = (q or "").strip()[:80]
    if sort not in SORTS:
        raise HTTPException(status_code=422, detail="Unknown sort order")
    base = _text_filter(_base(db, ids), q)            # scope + text (used for facets as well)
    query = base
    if category and category != "all":
        query = query.filter(models.Product.category == category)
    if subcategory:
        query = query.filter(models.Product.subcategory == subcategory)
    if brand:
        query = query.filter(func.lower(models.Product.brand) == brand.lower())
    if min_price is not None:
        query = query.filter(models.Product.list_price >= min_price)
    if max_price is not None:
        query = query.filter(models.Product.list_price <= max_price)
    if availability == "in_stock":
        query = query.filter(models.Product.stock > 0)
    elif availability == "out_of_stock":
        query = query.filter(models.Product.stock <= 0)
    total = query.count()
    meta = _meta(total, page, page_size)
    if sort == "price_asc":
        order = [models.Product.list_price.asc(), models.Product.name]
    elif sort == "price_desc":
        order = [models.Product.list_price.desc(), models.Product.name]
    elif sort == "newest":
        order = [models.Product.created_at.desc(), models.Product.id.desc()]
    elif sort == "name":
        order = [models.Product.name]
    else:                                                  # relevance: in-stock first, then name match quality
        order = [case((models.Product.stock > 0, 0), else_=1)]
        if q:
            ql = q.lower().replace("%", "")
            order.append(case((func.lower(models.Product.name).like(ql + "%"), 0),
                              (func.lower(models.Product.name).like("%" + ql + "%"), 1),
                              (func.lower(models.Product.brand).like("%" + ql + "%"), 2), else_=3))
        order.append(models.Product.name)
    rows = query.order_by(*order).offset((meta["page"] - 1) * meta["page_size"]).limit(meta["page_size"]).all()
    mer = {m.id: m for m in db.query(models.Merchant).filter(models.Merchant.id.in_({p.merchant_id for p in rows})).all()} if rows else {}
    out = {"items": [_out(p, mer.get(p.merchant_id)) for p in rows], **meta}
    if facets:
        brands = (base.filter(models.Product.brand != "").with_entities(models.Product.brand, func.count(models.Product.id))
                  .group_by(models.Product.brand).order_by(func.count(models.Product.id).desc(), models.Product.brand).limit(40).all())
        cats = base.with_entities(models.Product.category, func.count(models.Product.id)).group_by(models.Product.category).all()
        lo, hi = base.with_entities(func.min(models.Product.list_price), func.max(models.Product.list_price)).one()
        out["facets"] = {"brands": [{"name": b, "count": c} for b, c in brands],
                         "categories": [{"code": c, "count": n} for c, n in cats if c],
                         "price": {"min": lo or 0, "max": hi or 0}}
    return out


@router.get("/api/products/suggest")
def suggest(q: str = "", merchant_id: str = "", merchant_ids: str = "", pincode: str = "", db: Session = Depends(get_db)):
    """Autocomplete while typing: matching product names, brands and categories."""
    q = (q or "").strip().lower()[:60]
    if not q:
        return {"suggestions": []}
    ids = _scope(db, merchant_id, merchant_ids, pincode)

    def run():
        like_start, like_any = q.replace("%", "") + "%", "%" + q.replace("%", "") + "%"
        base = _base(db, ids)
        names = (base.filter(or_(func.lower(models.Product.name).like(like_any), models.Product.ta.like(like_any),
                                 func.lower(models.Product.keywords).like(like_any)))
                 .with_entities(models.Product.name, func.min(models.Product.image_url), func.min(models.Product.id))
                 .group_by(models.Product.name)
                 .order_by(case((func.lower(models.Product.name).like(like_start), 0), else_=1), models.Product.name).limit(6).all())
        brands = [b for (b,) in base.filter(models.Product.brand != "", func.lower(models.Product.brand).like(like_any))
                  .with_entities(models.Product.brand).distinct().limit(3).all()]
        cats = []
        for c in db.query(models.Category).filter(models.Category.active == True,  # noqa: E712
                                                    or_(func.lower(models.Category.name).like(like_any), models.Category.ta.like(like_any))).limit(3):
            cats.append({"type": "category", "text": c.name, "code": c.code})
        out = [{"type": "product", "text": n, "image": img or "", "id": pid} for n, img, pid in names]
        out += [{"type": "brand", "text": b} for b in brands]
        return out + cats
    return {"suggestions": cached(("suggest", tuple(ids), q), 30, run)}


@router.get("/api/products/trending")
def trending(merchant_id: str = "", merchant_ids: str = "", pincode: str = "", limit: int = 8, db: Session = Depends(get_db)):
    """Popular products: most units ordered in the latest 300 orders; falls back to newest in-stock items."""
    ids = _scope(db, merchant_id, merchant_ids, pincode)
    limit = max(1, min(limit, 20))

    def run():
        oq = db.query(models.Order).filter(models.Order.status != "cancelled")
        if ids:
            oq = oq.filter(models.Order.merchant_id.in_(ids))
        score = {}
        for o in oq.order_by(models.Order.placed_at.desc()).limit(300).all():
            for l in (o.lines or []):
                if l.get("id"):
                    score[l["id"]] = score.get(l["id"], 0) + int(l.get("qty", 1) or 1)
        top = [pid for pid, _ in sorted(score.items(), key=lambda x: -x[1])][:60]
        picked = []
        if top:
            rows = {p.id: p for p in _base(db, ids).filter(models.Product.id.in_(top), models.Product.stock > 0).all()}
            picked = [rows[i] for i in top if i in rows][:limit]
        if len(picked) < limit:
            have = {p.id for p in picked}
            extra = _base(db, ids).filter(models.Product.stock > 0).order_by(models.Product.created_at.desc(), models.Product.id.desc()).limit(limit * 2).all()
            picked += [p for p in extra if p.id not in have][:limit - len(picked)]
        mer = {m.id: m for m in db.query(models.Merchant).filter(models.Merchant.id.in_({p.merchant_id for p in picked})).all()} if picked else {}
        return [_out(p, mer.get(p.merchant_id)) for p in picked]
    return {"items": cached(("trending", tuple(ids), limit), 60, run)}


@router.get("/api/products/{product_id}")
def product_details(product_id: str, db: Session = Depends(get_db)):
    p = db.query(models.Product).get(product_id)
    m = db.query(models.Merchant).get(p.merchant_id) if p else None
    if not p or not m:
        raise HTTPException(status_code=404, detail="Product not found")
    d = _out(p, m)
    d["merchant_status"] = m.status
    d["accepting_orders"] = bool(m.accepting_orders) and m.status not in HIDDEN_STORE_STATUS
    d["category_name"] = (db.query(models.Category.name).filter(models.Category.code == p.category).scalar()) or p.category
    return d


# ------------------------------------------------------------ merchant's own products
@router.get("/api/merchants/me/products")
def my_products(q: str = "", category: str = "", brand: str = "", stock: str = "all", source: str = "all",
                sort: str = "newest", page: int = 1, page_size: int = 24, facets: bool = False,
                db: Session = Depends(get_db), user: models.User = Depends(require_role("merchant"))):
    m = my_merchant(db, user)
    base = _text_filter(db.query(models.Product).filter(models.Product.merchant_id == m.id), q)
    query = base
    if category and category != "all":
        query = query.filter(models.Product.category == category)
    if brand:
        query = query.filter(func.lower(models.Product.brand) == brand.lower())
    if stock == "out":
        query = query.filter(models.Product.stock <= 0)
    elif stock == "low":
        query = query.filter(models.Product.stock > 0, models.Product.stock <= 10)
    elif stock == "in":
        query = query.filter(models.Product.stock > 0)
    if source == "master":
        query = query.filter(models.Product.master_id.isnot(None))
    elif source == "manual":
        query = query.filter(models.Product.master_id.is_(None))
    order = {"newest": [models.Product.created_at.desc(), models.Product.id.desc()], "name": [models.Product.name],
             "price_asc": [models.Product.list_price.asc()], "price_desc": [models.Product.list_price.desc()],
             "stock": [models.Product.stock.asc(), models.Product.name]}.get(sort, [models.Product.name])
    total = query.count()
    meta = _meta(total, page, page_size)
    rows = query.order_by(*order).offset((meta["page"] - 1) * meta["page_size"]).limit(meta["page_size"]).all()
    out = {"items": [_out(p, m, private=True) for p in rows], **meta,
           "counts": {"all": db.query(models.Product).filter(models.Product.merchant_id == m.id).count()}}
    if facets:
        brands = [b for (b,) in db.query(models.Product.brand).filter(models.Product.merchant_id == m.id, models.Product.brand != "").distinct().order_by(models.Product.brand).all()]
        out["facets"] = {"brands": brands}
    return out


# ------------------------------------------------------------------ thumbnails
THUMB_WIDTHS = (120, 240, 480)


@router.get("/thumbs/{width}/{name}", include_in_schema=False)
def thumbnail(width: int, name: str):
    """Resized copy of /uploads/products/<name>, generated once and cached on disk."""
    if width not in THUMB_WIDTHS or not re.match(r"^[A-Za-z0-9._-]+\.(jpg|jpeg|png|webp)$", name):
        raise HTTPException(status_code=404, detail="Not found")
    src = os.path.join(UPLOAD_DIR, "products", name)
    if not os.path.isfile(src):
        raise HTTPException(status_code=404, detail="Not found")
    dst_dir = os.path.join(UPLOAD_DIR, ".thumbs", str(width))
    dst = os.path.join(dst_dir, os.path.splitext(name)[0] + ".jpg")
    if not os.path.isfile(dst) or os.path.getmtime(dst) < os.path.getmtime(src):
        from PIL import Image
        os.makedirs(dst_dir, exist_ok=True)
        with Image.open(src) as im:
            im = im.convert("RGB")
            im.thumbnail((width, width))
            im.save(dst, "JPEG", quality=80, optimize=True)
    return FileResponse(dst, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=604800"})
