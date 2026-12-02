"""Vaasal — administration API.

* Categories / subcategories and the Master Product Catalogue (Super Admin + authorised Admin)
* Merchant import from the master catalogue (single, multiple, bulk) into merchant-owned records
* Admin accounts, account status, role permissions, audit log, dashboard stats, transactions (Super Admin)
* Staff accounts (a merchant manages its own; Super Admin manages every merchant's)

Every endpoint checks its permission on the server (deps.require_perm / require_role).
"""
import re
import uuid
from datetime import datetime
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, field_validator
from sqlalchemy import func, or_
from sqlalchemy.orm import Session

import models
import rbac
import services
import translate as tr
from auth import hash_password
from database import get_db
from deps import require_perm, require_role, require_user, my_merchant

router = APIRouter()

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
ACCOUNT_STATUSES = ("active", "inactive", "suspended")


def _ip(request: Request) -> str:
    return request.client.host if request.client else ""


def _clean(s: Optional[str]) -> str:
    return re.sub(r"\s+", " ", (s or "").strip())


def _page(total: int, page: int, size: int) -> dict:
    size = max(1, min(size, 100))
    pages = max(1, -(-total // size))
    return {"total": total, "page": max(1, min(page, pages)), "page_size": size, "pages": pages}


def _slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")[:40]


def _phone(v: str) -> str:
    import schemas
    try:
        return schemas._phone_ok(v)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


def _check_password(pw: str, minimum: int = 8) -> str:
    if len(pw or "") < minimum:
        raise HTTPException(status_code=422, detail="Password must be at least %d characters" % minimum)
    return pw


# =====================================================================
# Categories & subcategories
# =====================================================================
def _sub_out(s: models.Subcategory) -> dict:
    return {"id": s.id, "category_id": s.category_id, "code": s.code, "name": s.name, "active": bool(s.active)}


def _cat_out(c: models.Category, with_subs: bool = True) -> dict:
    d = {"id": c.id, "code": c.code, "name": c.name, "ta": c.ta or "", "emoji": c.emoji or "🛒",
         "sort_order": c.sort_order or 0, "active": bool(c.active)}
    if with_subs:
        d["subcategories"] = [_sub_out(s) for s in sorted(c.subcategories, key=lambda x: x.name.lower())]
    return d


@router.get("/api/categories")
def list_categories(include_inactive: bool = False, db: Session = Depends(get_db)):
    """Public: categories with their subcategories (used by the shop, the product form and the catalogue)."""
    q = db.query(models.Category)
    if not include_inactive:
        q = q.filter(models.Category.active == True)  # noqa: E712
    return [_cat_out(c) for c in q.order_by(models.Category.sort_order, models.Category.name).all()]


class CategoryIn(BaseModel):
    name: str
    ta: str = ""
    emoji: str = "🛒"
    code: Optional[str] = None
    sort_order: int = 0
    active: bool = True

    @field_validator("name")
    @classmethod
    def _n(cls, v):
        v = _clean(v)
        if not (2 <= len(v) <= 40):
            raise ValueError("Category name must be 2 to 40 characters")
        return v

    @field_validator("code")
    @classmethod
    def _c(cls, v):
        v = _slug(v or "")
        return v or None


class SubcategoryIn(BaseModel):
    name: str
    code: Optional[str] = None
    active: bool = True

    @field_validator("name")
    @classmethod
    def _n(cls, v):
        v = _clean(v)
        if not (2 <= len(v) <= 40):
            raise ValueError("Subcategory name must be 2 to 40 characters")
        return v


@router.post("/api/master/categories")
def create_category(body: CategoryIn, request: Request, db: Session = Depends(get_db),
                    user: models.User = Depends(require_perm("categories.manage"))):
    code = body.code or _slug(body.name)
    if not code:
        raise HTTPException(status_code=422, detail="Enter a category name using letters or numbers")
    if db.query(models.Category).filter(models.Category.code == code).first():
        raise HTTPException(status_code=409, detail="A category with this name already exists")
    c = models.Category(code=code, name=body.name, ta=_clean(body.ta), emoji=(body.emoji or "🛒")[:8],
                        sort_order=body.sort_order, active=body.active)
    db.add(c)
    db.flush()
    rbac.audit(db, user, "category.create", "category", c.id, {"name": c.name}, _ip(request))
    db.commit()
    return _cat_out(c)


@router.put("/api/master/categories/{category_id}")
def update_category(category_id: int, body: CategoryIn, request: Request, db: Session = Depends(get_db),
                    user: models.User = Depends(require_perm("categories.manage"))):
    c = db.query(models.Category).get(category_id)
    if not c:
        raise HTTPException(status_code=404, detail="Category not found")
    c.name, c.ta, c.emoji = body.name, _clean(body.ta), (body.emoji or "🛒")[:8]
    c.sort_order, c.active = body.sort_order, body.active      # the code never changes: merchant products refer to it
    rbac.audit(db, user, "category.update", "category", c.id, {"name": c.name, "active": c.active}, _ip(request))
    db.commit()
    return _cat_out(c)


@router.delete("/api/master/categories/{category_id}")
def delete_category(category_id: int, request: Request, db: Session = Depends(get_db),
                    user: models.User = Depends(require_perm("categories.manage"))):
    c = db.query(models.Category).get(category_id)
    if not c:
        return {"ok": True}
    used_master = db.query(models.MasterProduct).filter(models.MasterProduct.category_id == c.id).count()
    used_store = db.query(models.Product).filter(models.Product.category == c.code).count()
    if used_master or used_store:
        raise HTTPException(status_code=409, detail="This category is used by %d master and %d store products. Deactivate it instead." % (
            used_master, used_store))
    rbac.audit(db, user, "category.delete", "category", c.id, {"name": c.name}, _ip(request))
    db.delete(c)
    db.commit()
    return {"ok": True}


@router.post("/api/master/categories/{category_id}/subcategories")
def create_subcategory(category_id: int, body: SubcategoryIn, request: Request, db: Session = Depends(get_db),
                       user: models.User = Depends(require_perm("categories.manage"))):
    c = db.query(models.Category).get(category_id)
    if not c:
        raise HTTPException(status_code=404, detail="Category not found")
    code = _slug(body.code or body.name)
    if not code:
        raise HTTPException(status_code=422, detail="Enter a subcategory name using letters or numbers")
    if db.query(models.Subcategory).filter_by(category_id=c.id, code=code).first():
        raise HTTPException(status_code=409, detail="This subcategory already exists in %s" % c.name)
    s = models.Subcategory(category_id=c.id, code=code, name=body.name, active=body.active)
    db.add(s)
    db.flush()
    rbac.audit(db, user, "subcategory.create", "subcategory", s.id, {"name": s.name, "category": c.name}, _ip(request))
    db.commit()
    return _sub_out(s)


@router.put("/api/master/subcategories/{sub_id}")
def update_subcategory(sub_id: int, body: SubcategoryIn, request: Request, db: Session = Depends(get_db),
                       user: models.User = Depends(require_perm("categories.manage"))):
    s = db.query(models.Subcategory).get(sub_id)
    if not s:
        raise HTTPException(status_code=404, detail="Subcategory not found")
    s.name, s.active = body.name, body.active
    rbac.audit(db, user, "subcategory.update", "subcategory", s.id, {"name": s.name}, _ip(request))
    db.commit()
    return _sub_out(s)


@router.delete("/api/master/subcategories/{sub_id}")
def delete_subcategory(sub_id: int, request: Request, db: Session = Depends(get_db),
                       user: models.User = Depends(require_perm("categories.manage"))):
    s = db.query(models.Subcategory).get(sub_id)
    if not s:
        return {"ok": True}
    if db.query(models.MasterProduct).filter(models.MasterProduct.subcategory_id == s.id).count():
        raise HTTPException(status_code=409, detail="Master products use this subcategory. Deactivate it instead.")
    rbac.audit(db, user, "subcategory.delete", "subcategory", s.id, {"name": s.name}, _ip(request))
    db.delete(s)
    db.commit()
    return {"ok": True}


# =====================================================================
# Master Product Catalogue
# =====================================================================
def _mp_out(mp: models.MasterProduct, imported: Optional[set] = None) -> dict:
    d = {"id": mp.id, "sku": mp.sku, "name": mp.name, "ta": mp.ta or "", "brand": mp.brand or "",
         "description": mp.description or "", "category_id": mp.category_id, "subcategory_id": mp.subcategory_id,
         "category": mp.category.code if mp.category else "", "category_name": mp.category.name if mp.category else "",
         "subcategory": mp.subcategory.name if mp.subcategory else "", "unit": mp.unit or "",
         "tax_pct": mp.tax_pct or 0.0, "image_url": mp.image_url or "", "emoji": mp.emoji or "🛒",
         "keywords": mp.keywords or "", "suggested_price": mp.suggested_price, "active": bool(mp.active),
         "updated_at": mp.updated_at or mp.created_at or ""}
    if imported is not None:
        d["imported"] = mp.id in imported
    return d


class MasterProductIn(BaseModel):
    name: str
    ta: str = ""
    sku: str = ""
    brand: str = ""
    description: str = ""
    category_id: int
    subcategory_id: Optional[int] = None
    unit: str
    tax_pct: float = 0.0
    image_url: str = ""
    emoji: str = "🛒"
    keywords: str = ""
    suggested_price: Optional[int] = None
    active: bool = True

    @field_validator("name")
    @classmethod
    def _n(cls, v):
        return tr.validate_english_name(v)

    @field_validator("ta")
    @classmethod
    def _ta(cls, v):
        v = _clean(v)
        return tr.validate_tamil_name(v) if v else ""

    @field_validator("sku")
    @classmethod
    def _sku(cls, v):
        v = (v or "").strip().upper()
        if v and not re.match(r"^[A-Z0-9][A-Z0-9._\-/]{1,29}$", v):
            raise ValueError("SKU may use letters, numbers and . _ - / (2 to 30 characters)")
        return v

    @field_validator("brand")
    @classmethod
    def _brand(cls, v):
        v = _clean(v)
        if len(v) > 60:
            raise ValueError("Brand can be at most 60 characters")
        return v

    @field_validator("description")
    @classmethod
    def _desc(cls, v):
        v = (v or "").strip()
        if len(v) > 1000:
            raise ValueError("Description can be at most 1000 characters")
        return v

    @field_validator("unit")
    @classmethod
    def _unit(cls, v):
        v = _clean(v)
        if not (1 <= len(v) <= 20):
            raise ValueError("Enter the unit of measurement (for example 1 kg)")
        return v

    @field_validator("tax_pct")
    @classmethod
    def _tax(cls, v):
        if v < 0 or v > 28:
            raise ValueError("Tax must be between 0% and 28%")
        return float(v)

    @field_validator("image_url")
    @classmethod
    def _img(cls, v):
        v = (v or "").strip()
        if v and not v.startswith("/uploads/"):
            raise ValueError("Upload the image using the image uploader")
        return v

    @field_validator("suggested_price")
    @classmethod
    def _sp(cls, v):
        if v is not None and v < 1:
            raise ValueError("Suggested price must be at least ₹1")
        return v


def _resolve_taxonomy(db: Session, body: MasterProductIn):
    cat = db.query(models.Category).get(body.category_id)
    if not cat:
        raise HTTPException(status_code=422, detail="Choose a valid category")
    sub = None
    if body.subcategory_id:
        sub = db.query(models.Subcategory).get(body.subcategory_id)
        if not sub or sub.category_id != cat.id:
            raise HTTPException(status_code=422, detail="That subcategory does not belong to the chosen category")
    return cat, sub


def _next_sku(db: Session) -> str:
    n = (db.query(func.max(models.MasterProduct.id)).scalar() or 0) + 1
    while True:
        sku = "MP-%05d" % n
        if not db.query(models.MasterProduct).filter(models.MasterProduct.sku == sku).first():
            return sku
        n += 1


@router.get("/api/master/products")
def list_master_products(q: str = "", category_id: Optional[int] = None, subcategory_id: Optional[int] = None,
                         brand: str = "", include_inactive: bool = False, sort: str = "name", page: int = 1, page_size: int = 24,
                         db: Session = Depends(get_db),
                         user: models.User = Depends(require_perm("catalog.view", "catalog.manage", "products.import"))):
    """Search / filter / paginate the master catalogue. Merchants only see active entries and
    each row says whether that merchant has already imported it."""
    query = db.query(models.MasterProduct)
    manager = rbac.has_perm(db, user, "catalog.view") or rbac.has_perm(db, user, "catalog.manage")
    if not (manager and include_inactive):
        query = query.filter(models.MasterProduct.active == True)  # noqa: E712
    if category_id:
        query = query.filter(models.MasterProduct.category_id == category_id)
    if subcategory_id:
        query = query.filter(models.MasterProduct.subcategory_id == subcategory_id)
    if brand.strip():
        query = query.filter(func.lower(models.MasterProduct.brand) == brand.strip().lower())
    for t in [t for t in (q or "").lower().split() if t][:6]:
        like = "%" + t.replace("%", "") + "%"
        query = query.filter(or_(func.lower(models.MasterProduct.name).like(like),
                                 models.MasterProduct.ta.like(like),
                                 func.lower(models.MasterProduct.brand).like(like),
                                 func.lower(models.MasterProduct.sku).like(like),
                                 func.lower(models.MasterProduct.description).like(like),
                                 func.lower(models.MasterProduct.keywords).like(like)))
    total = query.count()
    meta = _page(total, page, page_size)
    order = {"name": [models.MasterProduct.name], "name_desc": [models.MasterProduct.name.desc()],
             "sku": [models.MasterProduct.sku], "newest": [models.MasterProduct.id.desc()],
             "brand": [models.MasterProduct.brand, models.MasterProduct.name]}.get(sort, [models.MasterProduct.name])
    rows = (query.order_by(*order).offset((meta["page"] - 1) * meta["page_size"])
            .limit(meta["page_size"]).all())
    imported = None
    if user.role == "merchant" and user.merchant_id:
        imported = {r[0] for r in db.query(models.ProductImport.master_id).filter(
            models.ProductImport.merchant_id == user.merchant_id).all()}
    return {"items": [_mp_out(r, imported) for r in rows], **meta}


@router.get("/api/master/brands")
def master_brands(db: Session = Depends(get_db),
                  user: models.User = Depends(require_perm("catalog.view", "catalog.manage", "products.import"))):
    rows = db.query(models.MasterProduct.brand).filter(models.MasterProduct.brand != "").distinct().all()
    return sorted({r[0] for r in rows}, key=str.lower)


@router.get("/api/master/products/{mp_id}")
def get_master_product(mp_id: int, db: Session = Depends(get_db),
                       user: models.User = Depends(require_perm("catalog.view", "catalog.manage", "products.import"))):
    mp = db.query(models.MasterProduct).get(mp_id)
    if not mp or (not mp.active and user.role == "merchant"):
        raise HTTPException(status_code=404, detail="Master product not found")
    return _mp_out(mp)


@router.post("/api/master/products")
def create_master_product(body: MasterProductIn, request: Request, db: Session = Depends(get_db),
                          user: models.User = Depends(require_perm("catalog.manage"))):
    cat, sub = _resolve_taxonomy(db, body)
    sku = body.sku or _next_sku(db)
    if db.query(models.MasterProduct).filter(models.MasterProduct.sku == sku).first():
        raise HTTPException(status_code=409, detail="SKU %s is already used by another master product" % sku)
    ta = body.ta or tr.translate(body.name)[0]
    mp = models.MasterProduct(
        sku=sku, name=body.name, ta=ta, brand=body.brand, description=body.description, category_id=cat.id,
        subcategory_id=sub.id if sub else None, unit=body.unit, tax_pct=body.tax_pct, image_url=body.image_url,
        emoji=body.emoji or "🛒", keywords=_clean(body.keywords), suggested_price=body.suggested_price,
        active=body.active, created_by=user.id, created_at=services.now_str(), updated_at=services.now_str())
    db.add(mp)
    db.flush()
    rbac.audit(db, user, "master.create", "master_product", mp.id, {"sku": sku, "name": mp.name}, _ip(request))
    db.commit()
    db.refresh(mp)
    return _mp_out(mp)


@router.put("/api/master/products/{mp_id}")
def update_master_product(mp_id: int, body: MasterProductIn, request: Request, db: Session = Depends(get_db),
                          user: models.User = Depends(require_perm("catalog.manage"))):
    mp = db.query(models.MasterProduct).get(mp_id)
    if not mp:
        raise HTTPException(status_code=404, detail="Master product not found")
    cat, sub = _resolve_taxonomy(db, body)
    sku = body.sku or mp.sku
    if db.query(models.MasterProduct).filter(models.MasterProduct.sku == sku, models.MasterProduct.id != mp.id).first():
        raise HTTPException(status_code=409, detail="SKU %s is already used by another master product" % sku)
    before = {"name": mp.name, "sku": mp.sku, "active": mp.active}
    mp.sku, mp.name, mp.brand, mp.description = sku, body.name, body.brand, body.description
    mp.ta = body.ta or mp.ta or tr.translate(body.name)[0]
    mp.category_id, mp.subcategory_id = cat.id, sub.id if sub else None
    mp.unit, mp.tax_pct, mp.image_url, mp.emoji = body.unit, body.tax_pct, body.image_url, body.emoji or "🛒"
    mp.keywords, mp.suggested_price, mp.active = _clean(body.keywords), body.suggested_price, body.active
    mp.updated_at = services.now_str()
    rbac.audit(db, user, "master.update", "master_product", mp.id, {"before": before, "after": {
        "name": mp.name, "sku": mp.sku, "active": mp.active}}, _ip(request))
    db.commit()
    db.refresh(mp)
    return _mp_out(mp)      # merchants' imported copies are NOT changed: they own their records


@router.delete("/api/master/products/{mp_id}")
def delete_master_product(mp_id: int, request: Request, db: Session = Depends(get_db),
                          user: models.User = Depends(require_perm("catalog.manage"))):
    mp = db.query(models.MasterProduct).get(mp_id)
    if not mp:
        return {"ok": True}
    linked = db.query(models.Product).filter(models.Product.master_id == mp.id).all()
    for p in linked:                      # merchants keep their product; only the link goes
        p.master_id = None
    db.query(models.ProductImport).filter(models.ProductImport.master_id == mp.id).delete()
    rbac.audit(db, user, "master.delete", "master_product", mp.id, {"sku": mp.sku, "name": mp.name, "detached": len(linked)}, _ip(request))
    db.delete(mp)
    db.commit()
    return {"ok": True, "detached_store_products": len(linked)}


# ---------------------------------------------------------------- merchant import
class ImportItem(BaseModel):
    master_id: int
    price: int
    stock: int = 0
    was: Optional[int] = None
    purchase_price: Optional[int] = None
    merchant_sku: str = ""

    @field_validator("purchase_price")
    @classmethod
    def _pp(cls, v):
        if v is not None and v < 0:
            raise ValueError("Purchase price cannot be negative")
        return v

    @field_validator("merchant_sku")
    @classmethod
    def _ms(cls, v):
        v = (v or "").strip()
        if len(v) > 30:
            raise ValueError("Your SKU can be at most 30 characters")
        return v

    @field_validator("price")
    @classmethod
    def _p(cls, v):
        if v < 1:
            raise ValueError("Selling price must be at least ₹1")
        return v

    @field_validator("stock")
    @classmethod
    def _s(cls, v):
        if v < 0:
            raise ValueError("Stock cannot be negative")
        return v


class ImportIn(BaseModel):
    items: List[ImportItem]


@router.post("/api/master/import")
def import_master_products(body: ImportIn, request: Request, db: Session = Depends(get_db),
                           user: models.User = Depends(require_perm("products.import"))):
    """Copy master products into the caller's store as merchant-owned records linked by master_id.
    The merchant sets the selling price and stock; the master record is never modified."""
    if user.role != "merchant":
        raise HTTPException(status_code=403, detail="Only the merchant can import products")
    if not body.items:
        raise HTTPException(status_code=422, detail="Select at least one product to import")
    if len(body.items) > 200:
        raise HTTPException(status_code=422, detail="Import at most 200 products at a time")
    m = my_merchant(db, user)
    services.sync_subscription(db, m)
    if m.status == "inactive":
        raise HTTPException(status_code=403, detail="Your store is inactive after an unsubscribe request. Contact the Super Admin to reactivate it.")
    if m.status in ("expired", "cancelled"):
        raise HTTPException(status_code=402, detail="Your subscription has expired. Renew your plan to manage products.")
    import ledger
    if ledger.block_reason(db, m):
        raise HTTPException(status_code=402, detail="Your subscription points are used up. Renew your subscription to manage products.")
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    limit = services.plan_limit(plan, "products")
    count = db.query(models.Product).filter(models.Product.merchant_id == m.id).count()
    existing = {(p.name.lower(), (p.unit or "").lower()) for p in db.query(models.Product).filter(models.Product.merchant_id == m.id)}
    already = {r[0] for r in db.query(models.ProductImport.master_id).filter(models.ProductImport.merchant_id == m.id)}
    batch = uuid.uuid4().hex[:10]
    imported, skipped, seen = [], [], set()
    for it in body.items:
        mp = db.query(models.MasterProduct).get(it.master_id)
        if not mp or not mp.active:
            skipped.append({"master_id": it.master_id, "name": mp.name if mp else "", "reason": "Not available in the master catalogue"})
            continue
        if it.master_id in already or it.master_id in seen:
            skipped.append({"master_id": mp.id, "name": mp.name, "reason": "Already imported"})
            continue
        if (mp.name.lower(), (mp.unit or "").lower()) in existing:
            skipped.append({"master_id": mp.id, "name": mp.name, "reason": "You already have a product with this name and unit"})
            continue
        if limit is not None and count >= limit:
            skipped.append({"master_id": mp.id, "name": mp.name, "reason": "Plan product limit (%d) reached" % limit})
            continue
        p = models.Product(
            id="p" + uuid.uuid4().hex[:12], merchant_id=m.id, name=mp.name, ta=mp.ta or tr.translate(mp.name)[0],
            category=mp.category.code if mp.category else "", subcategory=mp.subcategory.name if mp.subcategory else "",
            price=it.price, was=it.was if it.was and it.was > it.price else None, unit=mp.unit or "", emoji=mp.emoji or "🛒",
            stock=it.stock, tags=[], sizes=[], keywords=mp.keywords or "", image_url=mp.image_url or "",
            tax_pct=mp.tax_pct or 0.0, master_id=mp.id, sku=mp.sku, brand=mp.brand or "", description=mp.description or "",
            purchase_price=it.purchase_price, merchant_sku=it.merchant_sku)
        db.add(p)
        db.flush()
        db.add(models.ProductImport(merchant_id=m.id, master_id=mp.id, product_id=p.id, imported_by=user.id,
                                    batch_id=batch, imported_at=services.now_str()))
        seen.add(mp.id)
        existing.add((mp.name.lower(), (mp.unit or "").lower()))
        count += 1
        imported.append({"master_id": mp.id, "product_id": p.id, "name": mp.name})
    if imported:
        rbac.audit(db, user, "product.import", "merchant", m.id, {"count": len(imported), "batch": batch}, _ip(request))
    db.commit()
    return {"imported": imported, "skipped": skipped, "batch_id": batch}


# =====================================================================
# Admin accounts (Super Admin only)
# =====================================================================
def _user_row(db: Session, u: models.User, with_perms: bool = False) -> dict:
    d = {"id": u.id, "name": u.name, "email": u.email, "phone": u.phone or "", "role": u.role,
         "status": u.status or "active", "merchant_id": u.merchant_id, "rider_id": u.rider_id,
         "created_at": str(u.created_at or "")[:16], "last_login": u.last_login or ""}
    if u.merchant_id:
        m = db.query(models.Merchant).get(u.merchant_id)
        d["merchant_name"] = m.name if m else ""
    if with_perms:
        d["permissions"] = sorted(rbac.permissions_of(db, u))
    return d


class AdminIn(BaseModel):
    name: str
    email: str
    phone: str = ""
    password: Optional[str] = None
    permissions: List[str] = []
    status: str = "active"

    @field_validator("name")
    @classmethod
    def _n(cls, v):
        v = _clean(v)
        if len(v) < 2:
            raise ValueError("Enter the admin's full name")
        return v

    @field_validator("email")
    @classmethod
    def _e(cls, v):
        v = (v or "").strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address")
        return v

    @field_validator("status")
    @classmethod
    def _s(cls, v):
        if v not in ACCOUNT_STATUSES:
            raise ValueError("Status must be active, inactive or suspended")
        return v


def _valid_admin_perms(perms: List[str]) -> List[str]:
    bad = [p for p in perms if p not in rbac.ADMIN_GRANTABLE]
    if bad:
        raise HTTPException(status_code=422, detail="These permissions cannot be granted to an Admin: " + ", ".join(bad))
    return sorted(set(perms))


def _set_user_perms(db: Session, u: models.User, perms: List[str], actor: models.User):
    db.query(models.UserPermission).filter(models.UserPermission.user_id == u.id).delete()
    for p in perms:
        db.add(models.UserPermission(user_id=u.id, permission=p, granted_by=actor.id))


@router.get("/api/superadmin/admins")
def list_admins(db: Session = Depends(get_db), user: models.User = Depends(require_perm("admins.manage"))):
    rows = db.query(models.User).filter(models.User.role == "admin").order_by(models.User.name).all()
    return [_user_row(db, u, True) for u in rows]


@router.post("/api/superadmin/admins")
def create_admin(body: AdminIn, request: Request, db: Session = Depends(get_db),
                 user: models.User = Depends(require_perm("admins.manage"))):
    perms = _valid_admin_perms(body.permissions)
    _check_password(body.password or "")
    if db.query(models.User).filter(models.User.email == body.email).first():
        raise HTTPException(status_code=409, detail="That email is already registered")
    u = models.User(email=body.email, name=body.name, role="admin", phone=_phone(body.phone) if body.phone.strip() else "",
                    password_hash=hash_password(body.password), status=body.status, created_by_id=user.id)
    db.add(u)
    db.flush()
    _set_user_perms(db, u, perms, user)
    rbac.audit(db, user, "admin.create", "user", u.id, {"email": u.email, "permissions": perms}, _ip(request))
    db.commit()
    return _user_row(db, u, True)


def _admin_or_404(db: Session, uid: int) -> models.User:
    u = db.query(models.User).get(uid)
    if not u or u.role != "admin":
        raise HTTPException(status_code=404, detail="Admin account not found")
    return u


@router.put("/api/superadmin/admins/{uid}")
def update_admin(uid: int, body: AdminIn, request: Request, db: Session = Depends(get_db),
                 user: models.User = Depends(require_perm("admins.manage"))):
    u = _admin_or_404(db, uid)
    perms = _valid_admin_perms(body.permissions)
    if db.query(models.User).filter(models.User.email == body.email, models.User.id != u.id).first():
        raise HTTPException(status_code=409, detail="That email is already registered")
    before = {"permissions": sorted(rbac.permissions_of(db, u)), "status": u.status, "email": u.email}
    u.name, u.email, u.status = body.name, body.email, body.status
    u.phone = _phone(body.phone) if body.phone.strip() else ""
    if body.password:
        _check_password(body.password)
        u.password_hash = hash_password(body.password)
        u.token_version = (u.token_version or 0) + 1
    if body.status != "active":
        u.token_version = (u.token_version or 0) + 1
    _set_user_perms(db, u, perms, user)
    rbac.audit(db, user, "admin.update", "user", u.id, {"before": before, "after": {
        "permissions": perms, "status": u.status, "email": u.email}, "password_changed": bool(body.password)}, _ip(request))
    db.commit()
    return _user_row(db, u, True)


@router.delete("/api/superadmin/admins/{uid}")
def delete_admin(uid: int, request: Request, db: Session = Depends(get_db),
                 user: models.User = Depends(require_perm("admins.manage"))):
    u = db.query(models.User).get(uid)
    if not u:
        return {"ok": True}
    if u.role != "admin":
        raise HTTPException(status_code=403, detail="Only Admin accounts can be deleted here")
    db.query(models.UserPermission).filter(models.UserPermission.user_id == u.id).delete()
    db.query(models.Notification).filter(models.Notification.user_id == u.id).delete()
    rbac.audit(db, user, "admin.delete", "user", u.id, {"email": u.email}, _ip(request))
    db.delete(u)
    db.commit()
    return {"ok": True}


# =====================================================================
# Users, account status, role permissions, audit, stats, transactions
# =====================================================================
class StatusIn(BaseModel):
    status: str
    reason: str = ""

    @field_validator("status")
    @classmethod
    def _s(cls, v):
        if v not in ACCOUNT_STATUSES:
            raise ValueError("Status must be active, inactive or suspended")
        return v


@router.post("/api/superadmin/users/{uid}/status")
def set_user_status(uid: int, body: StatusIn, request: Request, db: Session = Depends(get_db),
                    user: models.User = Depends(require_perm("accounts.status"))):
    u = db.query(models.User).get(uid)
    if not u:
        raise HTTPException(status_code=404, detail="Account not found")
    if u.role == "superadmin" or u.id == user.id:
        raise HTTPException(status_code=403, detail="The Super Admin account cannot be deactivated or suspended")
    old = u.status or "active"
    u.status = body.status
    if body.status != "active":
        u.token_version = (u.token_version or 0) + 1      # sign the user out everywhere
    rbac.audit(db, user, "account.status", "user", u.id, {"email": u.email, "role": u.role, "from": old,
                                                          "to": body.status, "reason": _clean(body.reason)}, _ip(request))
    db.commit()
    return _user_row(db, u)


@router.get("/api/superadmin/permissions")
def permission_catalogue(user: models.User = Depends(require_perm("roles.manage", "admins.manage"))):
    return {"permissions": rbac.PERMISSIONS, "admin_grantable": rbac.ADMIN_GRANTABLE,
            "superadmin_only": rbac.SUPERADMIN_ONLY, "staff_forbidden": sorted(rbac.STAFF_FORBIDDEN)}


@router.get("/api/superadmin/roles")
def list_roles(db: Session = Depends(get_db), user: models.User = Depends(require_perm("roles.manage"))):
    out = []
    for role in ("superadmin", "admin", "merchant", "staff", "rider", "customer"):
        if role == "superadmin":
            perms, assignable = sorted(rbac.PERMISSIONS), []
        elif role == "customer":
            perms, assignable = [], []
        else:
            rows = db.query(models.RolePermission.permission).filter(models.RolePermission.role == role).all()
            perms = sorted({r[0] for r in rows} if rows else set(rbac.ROLE_DEFAULTS[role]))
            assignable = sorted(rbac.ROLE_ASSIGNABLE[role])
        out.append({"role": role, "label": rbac.ROLE_LABELS[role], "permissions": perms, "assignable": assignable,
                    "users": db.query(models.User).filter(models.User.role == role).count()})
    return out


class RolePermsIn(BaseModel):
    permissions: List[str]


@router.put("/api/superadmin/roles/{role}")
def set_role_permissions(role: str, body: RolePermsIn, request: Request, db: Session = Depends(get_db),
                         user: models.User = Depends(require_perm("roles.manage"))):
    if role not in rbac.ROLE_ASSIGNABLE:
        raise HTTPException(status_code=422, detail="This role's permissions are fixed")
    perms = sorted(set(body.permissions))
    if role == "staff":
        locked = [p for p in perms if p in rbac.STAFF_FORBIDDEN]
        if locked:
            raise HTTPException(status_code=422, detail="Staff can never be given: " + ", ".join(locked))
    bad = [p for p in perms if p not in rbac.ROLE_ASSIGNABLE[role]]
    if bad:
        raise HTTPException(status_code=422, detail="Not assignable to %s: %s" % (rbac.ROLE_LABELS[role], ", ".join(bad)))
    before = sorted(r[0] for r in db.query(models.RolePermission.permission).filter(models.RolePermission.role == role))
    db.query(models.RolePermission).filter(models.RolePermission.role == role).delete()
    for p in perms:
        db.add(models.RolePermission(role=role, permission=p))
    rbac.audit(db, user, "role.permissions", "role", role, {"before": before, "after": perms}, _ip(request))
    db.commit()
    return {"role": role, "permissions": perms}


@router.get("/api/superadmin/audit")
def audit_log(q: str = "", action: str = "", page: int = 1, page_size: int = 30, db: Session = Depends(get_db),
              user: models.User = Depends(require_perm("audit.view"))):
    query = db.query(models.AuditLog)
    if action:
        query = query.filter(models.AuditLog.action.like(action + "%"))
    if q.strip():
        like = "%" + q.strip().lower() + "%"
        query = query.filter(or_(func.lower(models.AuditLog.actor_email).like(like),
                                 func.lower(models.AuditLog.action).like(like),
                                 func.lower(models.AuditLog.entity_id).like(like)))
    total = query.count()
    meta = _page(total, page, page_size)
    rows = query.order_by(models.AuditLog.id.desc()).offset((meta["page"] - 1) * meta["page_size"]).limit(meta["page_size"]).all()
    return {"items": [{"id": r.id, "actor": r.actor_email, "role": r.actor_role, "action": r.action, "entity": r.entity,
                       "entity_id": r.entity_id, "detail": r.detail or {}, "ip": r.ip, "at": r.created_at} for r in rows], **meta}


@router.get("/api/superadmin/stats")
def dashboard_stats(db: Session = Depends(get_db), user: models.User = Depends(require_perm("reports.view"))):
    """Application-wide figures for the Super Admin / reporting dashboard."""
    perms = rbac.permissions_of(db, user)
    users_by_role = dict(db.query(models.User.role, func.count(models.User.id)).group_by(models.User.role).all())
    suspended = db.query(models.User).filter(models.User.status != "active").count()
    merch_status = dict(db.query(models.Merchant.status, func.count(models.Merchant.id)).group_by(models.Merchant.status).all())
    orders_by = dict(db.query(models.Order.status, func.count(models.Order.id)).group_by(models.Order.status).all())
    today = datetime.now().strftime("%Y-%m-%d")
    out = {
        "users": {"by_role": users_by_role, "suspended": suspended},
        "merchants": {"total": sum(merch_status.values()), "by_status": merch_status},
        "orders": {"total": sum(orders_by.values()), "by_status": orders_by,
                   "today": db.query(models.Order).filter(models.Order.placed_at.like(today + "%")).count(),
                   "gmv": int(db.query(func.coalesce(func.sum(models.Order.total), 0)).filter(models.Order.status == "delivered").scalar() or 0)},
        "catalog": {"master_products": db.query(models.MasterProduct).count(),
                    "active": db.query(models.MasterProduct).filter(models.MasterProduct.active == True).count(),  # noqa: E712
                    "categories": db.query(models.Category).count(),
                    "imports": db.query(models.ProductImport).count(),
                    "store_products": db.query(models.Product).count()},
        "delivery_partners": db.query(models.Rider).count(),
        "staff": users_by_role.get("staff", 0),
        "admins": users_by_role.get("admin", 0),
    }
    if "transactions.view" in perms:
        paid = db.query(models.SubscriptionPayment).filter(models.SubscriptionPayment.status == "paid")
        def total(col):
            return float(paid.with_entities(func.coalesce(func.sum(col), 0)).scalar() or 0)
        out["subscriptions"] = {
            "paid_payments": paid.count(),
            "pending_verification": db.query(models.SubscriptionPayment).filter(models.SubscriptionPayment.status == "verifying").count(),
            "revenue_base": total(models.SubscriptionPayment.base_amount),
            "cgst": total(models.SubscriptionPayment.cgst_amount), "sgst": total(models.SubscriptionPayment.sgst_amount),
            "igst": total(models.SubscriptionPayment.igst_amount), "gst_total": total(models.SubscriptionPayment.gst_amount),
            "collected": total(models.SubscriptionPayment.final_amount)}
    if "audit.view" in perms:
        out["recent_audit"] = [{"actor": r.actor_email, "action": r.action, "entity": r.entity, "entity_id": r.entity_id, "at": r.created_at}
                               for r in db.query(models.AuditLog).order_by(models.AuditLog.id.desc()).limit(8).all()]
    return out


@router.get("/api/superadmin/transactions")
def transactions(kind: str = "subscription", q: str = "", status: str = "", page: int = 1, page_size: int = 25,
                 db: Session = Depends(get_db), user: models.User = Depends(require_perm("transactions.view"))):
    """All payment records: subscription payments (with the GST breakup) or customer-order payments."""
    like = "%" + q.strip().lower() + "%" if q.strip() else None
    if kind == "orders":
        query = db.query(models.Order)
        if status:
            query = query.filter(models.Order.payment_status == status)
        if like:
            query = query.filter(or_(func.lower(models.Order.order_no).like(like), func.lower(models.Order.customer).like(like)))
        total = query.count()
        meta = _page(total, page, page_size)
        rows = query.order_by(models.Order.placed_at.desc()).offset((meta["page"] - 1) * meta["page_size"]).limit(meta["page_size"]).all()
        names = {m.id: m.name for m in db.query(models.Merchant).all()}
        return {"kind": "orders", "items": [{"id": o.order_no or o.id, "merchant": names.get(o.merchant_id, ""), "customer": o.customer,
                                             "method": o.payment, "status": o.payment_status, "amount": o.total, "at": o.placed_at,
                                             "ref": o.payment_ref} for o in rows], **meta}
    query = db.query(models.SubscriptionPayment)
    if status:
        query = query.filter(models.SubscriptionPayment.status == status)
    if like:
        query = query.join(models.Merchant, models.Merchant.id == models.SubscriptionPayment.merchant_id).filter(
            or_(func.lower(models.Merchant.name).like(like), func.lower(models.SubscriptionPayment.invoice_no).like(like),
                func.lower(models.SubscriptionPayment.txn_ref).like(like)))
    total = query.count()
    meta = _page(total, page, page_size)
    rows = (query.order_by(models.SubscriptionPayment.created_at.desc()).offset((meta["page"] - 1) * meta["page_size"])
            .limit(meta["page_size"]).all())
    names = {m.id: m.name for m in db.query(models.Merchant).all()}
    return {"kind": "subscription", "items": [{
        "id": p.id, "merchant": names.get(p.merchant_id, ""), "plan": p.plan_name or p.plan_id, "cycle": p.billing_cycle,
        "base": p.base_amount, "tax_type": p.tax_type or "", "cgst": p.cgst_amount, "sgst": p.sgst_amount, "igst": p.igst_amount,
        "gst": p.gst_amount, "amount": p.final_amount if p.final_amount is not None else p.amount, "status": p.status,
        "method": p.method, "ref": p.txn_ref, "invoice_no": p.invoice_no, "at": p.paid_at or p.created_at} for p in rows], **meta}


# =====================================================================
# Staff accounts
# =====================================================================
class StaffIn(BaseModel):
    name: str
    email: str
    phone: str = ""
    password: Optional[str] = None
    status: str = "active"
    merchant_id: Optional[str] = None      # Super Admin only
    permissions: Optional[List[str]] = None   # None = keep; list = exactly these (see rbac.MERCHANT_STAFF_GRANTABLE)

    @field_validator("name")
    @classmethod
    def _n(cls, v):
        v = _clean(v)
        if len(v) < 2:
            raise ValueError("Enter the staff member's full name")
        return v

    @field_validator("email")
    @classmethod
    def _e(cls, v):
        v = (v or "").strip().lower()
        if not EMAIL_RE.match(v):
            raise ValueError("Enter a valid email address")
        return v

    @field_validator("status")
    @classmethod
    def _s(cls, v):
        if v not in ACCOUNT_STATUSES:
            raise ValueError("Status must be active, inactive or suspended")
        return v


def _staff_out(db: Session, u: models.User) -> dict:
    d = _user_row(db, u)
    d["permissions"] = sorted(rbac.permissions_of(db, u))
    return d


def _staff_create(db: Session, actor: models.User, m: models.Merchant, body: StaffIn, ip: str, enforce_limit: bool) -> models.User:
    _check_password(body.password or "")
    if db.query(models.User).filter(models.User.email == body.email).first():
        raise HTTPException(status_code=409, detail="That email is already registered")
    if enforce_limit:
        plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
        limit = services.plan_limit(plan, "staff")
        used = db.query(models.User).filter(models.User.role == "staff", models.User.merchant_id == m.id).count()
        if limit is not None and used >= limit:
            raise HTTPException(status_code=403, detail="Your %s plan allows %d staff account%s. Upgrade your plan to add more." % (
                plan.name if plan else "current", limit, "" if limit == 1 else "s"))
    u = models.User(email=body.email, name=body.name, role="staff", merchant_id=m.id,
                    phone=_phone(body.phone) if body.phone.strip() else "", pincode=m.pincode, area=m.area or "",
                    password_hash=hash_password(body.password), status=body.status, created_by_id=actor.id)
    db.add(u)
    db.flush()
    rbac.audit(db, actor, "staff.create", "user", u.id, {"email": u.email, "merchant_id": m.id}, ip)
    return u


def _staff_of(db: Session, uid: int, merchant_id: Optional[str]) -> models.User:
    u = db.query(models.User).get(uid)
    if not u or u.role != "staff" or (merchant_id is not None and u.merchant_id != merchant_id):
        raise HTTPException(status_code=404, detail="Staff account not found")   # 404 even for another store's staff
    return u


def _staff_update(db: Session, actor: models.User, u: models.User, body: StaffIn, ip: str):
    if db.query(models.User).filter(models.User.email == body.email, models.User.id != u.id).first():
        raise HTTPException(status_code=409, detail="That email is already registered")
    before = {"email": u.email, "status": u.status}
    u.name, u.email, u.status = body.name, body.email, body.status
    u.phone = _phone(body.phone) if body.phone.strip() else ""
    if body.password:
        _check_password(body.password)
        u.password_hash = hash_password(body.password)
        u.token_version = (u.token_version or 0) + 1
    if body.status != "active":
        u.token_version = (u.token_version or 0) + 1
    rbac.audit(db, actor, "staff.update", "user", u.id, {"before": before, "after": {"email": u.email, "status": u.status},
                                                         "password_changed": bool(body.password)}, ip)


def _staff_set_perms(db: Session, actor: models.User, u: models.User, perms: Optional[List[str]], ip: str):
    """Set a staff member's permissions explicitly. A merchant may only grant store-level permissions."""
    if perms is None:
        return
    perms = sorted(set(perms))
    bad = [p for p in perms if p not in set(rbac.MERCHANT_STAFF_GRANTABLE)]
    if bad:
        raise HTTPException(status_code=422, detail="Staff can't be given: " + ", ".join(bad))
    if "orders.manage" in perms and "orders.view" not in perms:
        perms.append("orders.view")                     # managing orders implies seeing them
    before = sorted(rbac.permissions_of(db, u))
    db.query(models.UserPermission).filter(models.UserPermission.user_id == u.id).delete()
    for p in perms:
        db.add(models.UserPermission(user_id=u.id, permission=p, granted_by=actor.id))
    u.perm_override = True
    db.flush()
    if before != sorted(perms):
        rbac.audit(db, actor, "staff.permissions", "user", u.id, {"before": before, "after": sorted(perms)}, ip)


def _staff_delete(db: Session, actor: models.User, u: models.User, ip: str):
    db.query(models.Notification).filter(models.Notification.user_id == u.id).delete()
    # SQLite can reuse the id of a deleted row: never leave permission rows behind for the next account
    db.query(models.UserPermission).filter(models.UserPermission.user_id == u.id).delete()
    rbac.audit(db, actor, "staff.delete", "user", u.id, {"email": u.email, "merchant_id": u.merchant_id}, ip)
    db.delete(u)


# --- the merchant's own staff
@router.get("/api/merchants/me/staff")
def my_staff(db: Session = Depends(get_db), user: models.User = Depends(require_perm("staff.manage"))):
    m = my_merchant(db, user)
    plan = db.query(models.Plan).get(m.plan_id) if m.plan_id else None
    rows = db.query(models.User).filter(models.User.role == "staff", models.User.merchant_id == m.id).order_by(models.User.name).all()
    return {"staff": [_staff_out(db, u) for u in rows], "limit": services.plan_limit(plan, "staff"), "used": len(rows)}


@router.post("/api/merchants/me/staff")
def add_my_staff(body: StaffIn, request: Request, db: Session = Depends(get_db),
                 user: models.User = Depends(require_perm("staff.manage"))):
    if user.role != "merchant":
        raise HTTPException(status_code=403, detail="Only the merchant can register staff")
    m = my_merchant(db, user)
    if m.status == "inactive":
        raise HTTPException(status_code=403, detail="Your store is inactive after an unsubscribe request.")
    u = _staff_create(db, user, m, body, _ip(request), True)
    _staff_set_perms(db, user, u, body.permissions, _ip(request))
    db.commit()
    return _staff_out(db, u)


@router.put("/api/merchants/me/staff/{uid}")
def edit_my_staff(uid: int, body: StaffIn, request: Request, db: Session = Depends(get_db),
                  user: models.User = Depends(require_perm("staff.manage"))):
    if user.role != "merchant":
        raise HTTPException(status_code=403, detail="Only the merchant can manage staff")
    m = my_merchant(db, user)
    u = _staff_of(db, uid, m.id)
    _staff_update(db, user, u, body, _ip(request))
    _staff_set_perms(db, user, u, body.permissions, _ip(request))
    db.commit()
    return _staff_out(db, u)


@router.delete("/api/merchants/me/staff/{uid}")
def remove_my_staff(uid: int, request: Request, db: Session = Depends(get_db),
                    user: models.User = Depends(require_perm("staff.manage"))):
    if user.role != "merchant":
        raise HTTPException(status_code=403, detail="Only the merchant can manage staff")
    m = my_merchant(db, user)
    u = _staff_of(db, uid, m.id)
    _staff_delete(db, user, u, _ip(request))
    db.commit()
    return {"ok": True}


# --- Super Admin: staff of every merchant
@router.get("/api/superadmin/staff")
def all_staff(merchant_id: str = "", q: str = "", db: Session = Depends(get_db),
              user: models.User = Depends(require_perm("staff.manage_all"))):
    query = db.query(models.User).filter(models.User.role == "staff")
    if merchant_id:
        query = query.filter(models.User.merchant_id == merchant_id)
    if q.strip():
        like = "%" + q.strip().lower() + "%"
        query = query.filter(or_(func.lower(models.User.name).like(like), func.lower(models.User.email).like(like)))
    return [_staff_out(db, u) for u in query.order_by(models.User.name).all()]


@router.post("/api/superadmin/staff")
def create_staff_any(body: StaffIn, request: Request, db: Session = Depends(get_db),
                     user: models.User = Depends(require_perm("staff.manage_all"))):
    m = db.query(models.Merchant).get(body.merchant_id) if body.merchant_id else None
    if not m:
        raise HTTPException(status_code=422, detail="Choose the merchant this staff member belongs to")
    u = _staff_create(db, user, m, body, _ip(request), False)
    _staff_set_perms(db, user, u, body.permissions, _ip(request))
    db.commit()
    return _staff_out(db, u)


@router.put("/api/superadmin/staff/{uid}")
def update_staff_any(uid: int, body: StaffIn, request: Request, db: Session = Depends(get_db),
                     user: models.User = Depends(require_perm("staff.manage_all"))):
    u = _staff_of(db, uid, None)
    if body.merchant_id and body.merchant_id != u.merchant_id:
        if not db.query(models.Merchant).get(body.merchant_id):
            raise HTTPException(status_code=422, detail="Merchant not found")
        u.merchant_id = body.merchant_id
    _staff_update(db, user, u, body, _ip(request))
    _staff_set_perms(db, user, u, body.permissions, _ip(request))
    db.commit()
    return _staff_out(db, u)


@router.delete("/api/superadmin/staff/{uid}")
def delete_staff_any(uid: int, request: Request, db: Session = Depends(get_db),
                     user: models.User = Depends(require_perm("staff.manage_all"))):
    u = _staff_of(db, uid, None)
    _staff_delete(db, user, u, _ip(request))
    db.commit()
    return {"ok": True}
