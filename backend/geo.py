"""Vaasal — PIN code / distance helpers.

Distance rules (used for store discovery, serviceability and rider matching):
  1. If both sides have latitude/longitude -> great-circle (haversine) distance.
  2. Otherwise fall back to PIN codes: the PIN reference table supplies an
     approximate centroid; if the PIN is unknown we compare PIN codes directly
     (same PIN = local, same 3-digit sorting district = nearby area).
"""
import math
import re
from typing import Optional, Tuple

from sqlalchemy import func
from sqlalchemy.orm import Session

import models

PIN_RE = re.compile(r"^[1-9][0-9]{5}$")
EARTH_KM = 6371.0088


def valid_pincode(pin: Optional[str]) -> bool:
    return bool(pin and PIN_RE.match(str(pin).strip()))


def haversine_km(lat1, lng1, lat2, lng2) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dphi = p2 - p1
    dl = math.radians(lng2 - lng1)
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_KM * math.asin(math.sqrt(a))


def pin_point(db: Session, pincode: Optional[str]) -> Optional[Tuple[float, float]]:
    if not pincode:
        return None
    row = db.query(models.Pincode).get(str(pincode).strip())
    if row and row.lat is not None and row.lng is not None:
        return (row.lat, row.lng)
    return None


def point_of(db: Session, obj) -> Optional[Tuple[float, float]]:
    """Best known coordinates for a merchant/user/rider/address: own lat/lng,
    else the centroid of its PIN code."""
    lat, lng = getattr(obj, "lat", None), getattr(obj, "lng", None)
    if lat is not None and lng is not None:
        return (lat, lng)
    return pin_point(db, getattr(obj, "pincode", None))


def distance_between(db: Session, a, b) -> Tuple[Optional[float], str]:
    """Returns (distance_km | None, method) where method is
    'geo' | 'pin-centroid' | 'pincode' | 'area' | 'none'."""
    pa, pb = point_of(db, a), point_of(db, b)
    if pa and pb:
        exact = (getattr(a, "lat", None) is not None and getattr(b, "lat", None) is not None)
        return round(haversine_km(pa[0], pa[1], pb[0], pb[1]), 1), ("geo" if exact else "pin-centroid")
    ap, bp = getattr(a, "pincode", None), getattr(b, "pincode", None)
    if ap and bp:
        if ap == bp:
            return 0.0, "pincode"
        if ap[:3] == bp[:3]:
            return None, "area"
    return None, "none"


def service_pins(db: Session, owner_type: str, owner_id: str) -> set:
    rows = db.query(models.ServiceArea.pincode).filter(
        models.ServiceArea.owner_type == owner_type,
        models.ServiceArea.owner_id == owner_id,
        func.coalesce(models.ServiceArea.active, True) == True).all()  # noqa: E712  (NULL counts as active)
    return {r[0] for r in rows}


def merchant_serves(db: Session, merchant: models.Merchant, target) -> Tuple[bool, Optional[float], str]:
    """Can `merchant` deliver to `target` (object with pincode/lat/lng)?
    Returns (serviceable, distance_km, method)."""
    pin = getattr(target, "pincode", None)
    dist, method = distance_between(db, merchant, target)
    if pin and (pin == merchant.pincode or pin in service_pins(db, "merchant", merchant.id)):
        return True, dist, method
    radius = merchant.service_radius_km or 10.0
    if dist is not None and method in ("geo", "pin-centroid"):
        return dist <= radius, dist, method
    return False, dist, method


class Point:
    """Tiny value object so callers can pass raw pincode/lat/lng around."""
    def __init__(self, pincode=None, lat=None, lng=None):
        self.pincode, self.lat, self.lng = pincode, lat, lng


def rider_serves(db: Session, r, pincode: Optional[str], target=None) -> bool:
    """Does delivery partner `r` cover this PIN code (explicit service area, own
    PIN, or - when coordinates are known - within 7 km)?"""
    if pincode and (pincode == r.pincode or pincode in service_pins(db, "rider", r.id)):
        return True
    if target is not None:
        dist, method = distance_between(db, r, target)
        return dist is not None and method in ("geo", "pin-centroid") and dist <= 7.0
    return False


def zone_pins(db: Session, obj, radius_km: float, limit: Optional[int] = None) -> list:
    """Delivery zones to seed for a new merchant: its own PIN first, then the nearest PINs
    inside `radius_km`, never more than the plan's zone `limit` (None = no cap)."""
    own = [obj.pincode] if getattr(obj, "pincode", None) else []
    near = []
    if obj.lat is not None and obj.lng is not None:
        for p in db.query(models.Pincode).all():
            if p.lat is not None and p.pincode not in own:
                d = haversine_km(obj.lat, obj.lng, p.lat, p.lng)
                if d <= radius_km:
                    near.append((d, p.pincode))
    pins = own + [pin for _, pin in sorted(near)]
    return pins if limit is None else pins[:max(limit, 1)]
