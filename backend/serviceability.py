"""Vaasal — is a PIN code actually served? (customer address checks, checkout, product browsing)

A PIN code is serviceable when at least one eligible merchant delivers there:
  * merchant status is active / trial (not expired, cancelled or pending),
  * the merchant is accepting orders,
  * the PIN is inside the merchant's active delivery zones or service radius (geo.merchant_serves),
  * home delivery is switched on platform-wide (Settings → Delivery).
The PIN directory is only used to describe the area; it never decides serviceability.
When the PIN is missing from the directory and Google Geocoding is enabled in Settings, the area is looked up
there and cached.
"""
import json
import urllib.parse
from typing import Optional

from sqlalchemy.orm import Session

import geo
import models
import settings_service as ss

NO_MERCHANT = "Currently, no merchants are available for this PIN Code."


def geocode_pin(db: Session, pin: str) -> Optional[models.Pincode]:
    """Look an unknown PIN up with Google Geocoding (if enabled) and remember it in the PIN directory."""
    if not (ss.enabled(db, "maps") and ss.get(db, "maps")["geocoding_enabled"]):
        return None
    key = ss.secret(db, "maps", "api_key")
    if not key:
        return None
    cc = (ss.get(db, "maps")["country_restriction"] or "in").lower()
    try:
        code, txt = ss._http("GET", "https://maps.googleapis.com/maps/api/geocode/json?" + urllib.parse.urlencode(
            {"address": pin, "components": "country:" + cc, "key": key}), timeout=6)
        j = json.loads(txt)
        if j.get("status") != "OK" or not j["results"]:
            return None
        r = j["results"][0]
        comp = {t: c["long_name"] for c in r["address_components"] for t in c["types"]}
        row = models.Pincode(pincode=pin, area=comp.get("sublocality_level_1") or comp.get("locality") or comp.get("administrative_area_level_2") or "",
                             city=comp.get("locality") or comp.get("administrative_area_level_2") or "", state=comp.get("administrative_area_level_1") or "",
                             lat=r["geometry"]["location"]["lat"], lng=r["geometry"]["location"]["lng"])
        db.merge(row)
        db.commit()
        return db.query(models.Pincode).get(pin)
    except Exception:
        db.rollback()
        return None


def serving_ids(db: Session, pin: str) -> list:
    """Ids of every merchant that can deliver to `pin` right now (no truncation)."""
    target = geo.Point(pincode=pin)
    pt = geo.pin_point(db, pin)
    if pt:
        target.lat, target.lng = pt
    out = []
    for m in db.query(models.Merchant).filter(models.Merchant.status.in_(["active", "trial"])).all():
        if m.accepting_orders and geo.merchant_serves(db, m, target)[0]:
            out.append(m.id)
    return out


def check_pin(db: Session, pin: str) -> dict:
    pin = (pin or "").strip()
    if not geo.valid_pincode(pin):
        return {"pincode": pin, "valid": False, "known": False, "serviceable": False, "merchant_count": 0, "merchants": [],
                "area": "", "city": "", "state": "", "message": "Enter a valid 6-digit PIN code"}
    row = db.query(models.Pincode).get(pin) or geocode_pin(db, pin)
    target = geo.Point(pincode=pin)
    pt = geo.pin_point(db, pin)
    if pt:
        target.lat, target.lng = pt
    delivery_on = bool(ss.get(db, "delivery")["delivery_enabled"])
    merchants = []
    for m in db.query(models.Merchant).filter(models.Merchant.status.in_(["active", "trial"])).all():
        if not m.accepting_orders:
            continue
        ok, dist, _ = geo.merchant_serves(db, m, target)
        if ok:
            merchants.append({"id": m.id, "name": m.name, "area": m.area or "", "distance_km": dist, "pickup": bool(m.pickup_enabled)})
    merchants.sort(key=lambda x: (x["distance_km"] is None, x["distance_km"] or 0))
    area = row.area if row else ""
    city = row.city if row else ""
    state = row.state if row else ""
    if not area and merchants:                       # not in the directory, but real merchants serve it: describe it from them
        area = merchants[0]["area"].split(",")[0].strip()
    if not state and merchants:
        m0 = db.query(models.Merchant).get(merchants[0]["id"])
        state = m0.state or ""
    serviceable = bool(merchants) and (delivery_on or any(x["pickup"] for x in merchants))
    n = len(merchants)
    if serviceable:
        msg = "%d store%s deliver%s to %s." % (n, "" if n == 1 else "s", "s" if n == 1 else "", area or ("PIN " + pin))
        if not delivery_on:
            msg = "Home delivery is paused. Store pickup is available from %d store%s." % (n, "" if n == 1 else "s")
    else:
        msg = NO_MERCHANT
    return {"pincode": pin, "valid": True, "known": bool(row), "serviceable": serviceable, "merchant_count": n, "merchants": merchants[:10],
            "area": area, "city": city, "state": state, "delivery_enabled": delivery_on, "message": msg,
            "lat": row.lat if row else None, "lng": row.lng if row else None}
