"use strict";
/* Vaasal — PIN code / distance helpers (port of backend/geo.py).
   1. both sides with lat/lng -> haversine; 2. else PIN centroid from the `pincodes` table;
   3. else compare PIN codes (same PIN = local, same first 3 digits = nearby area). */
const PIN_RE = /^[1-9][0-9]{5}$/;
const EARTH_KM = 6371.0088;

// Python's round(): half to even on the decimal value
function pyRound(x, n = 0) {
  const f = Math.pow(10, n), v = x * f, r = Math.round(v);
  const diff = Math.abs(v - Math.trunc(v));
  if (Math.abs(diff - 0.5) < 1e-9) return (2 * Math.round(v / 2)) / f;
  return r / f;
}

const validPincode = (pin) => !!(pin && PIN_RE.test(String(pin).trim()));

function haversineKm(lat1, lng1, lat2, lng2) {
  const rad = (d) => (d * Math.PI) / 180;
  const p1 = rad(lat1), p2 = rad(lat2), dphi = p2 - p1, dl = rad(lng2 - lng1);
  const a = Math.sin(dphi / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(a));
}

async function pinPoint(db, pincode) {
  if (!pincode) return null;
  const row = await db.get("pincodes", String(pincode).trim());
  return row && row.lat !== null && row.lng !== null ? [row.lat, row.lng] : null;
}

async function pointOf(db, obj) {
  if (obj && obj.lat !== null && obj.lat !== undefined && obj.lng !== null && obj.lng !== undefined) return [obj.lat, obj.lng];
  return pinPoint(db, obj && obj.pincode);
}

// -> [distance_km | null, method]  method: geo | pin-centroid | pincode | area | none
async function distanceBetween(db, a, b) {
  const pa = await pointOf(db, a), pb = await pointOf(db, b);
  if (pa && pb) {
    const exact = a.lat !== null && a.lat !== undefined && b.lat !== null && b.lat !== undefined;
    return [pyRound(haversineKm(pa[0], pa[1], pb[0], pb[1]), 1), exact ? "geo" : "pin-centroid"];
  }
  const ap = a && a.pincode, bp = b && b.pincode;
  if (ap && bp) {
    if (ap === bp) return [0.0, "pincode"];
    if (ap.slice(0, 3) === bp.slice(0, 3)) return [null, "area"];
  }
  return [null, "none"];
}

async function servicePins(db, ownerType, ownerId) {
  const rows = await db.query("SELECT pincode FROM service_areas WHERE owner_type = ? AND owner_id = ? AND COALESCE(active, 1) = 1", [ownerType, ownerId]);
  return new Set(rows.map((r) => r.pincode));
}

// -> [serviceable, distance_km, method]
async function merchantServes(db, m, target) {
  const pin = target && target.pincode;
  const [dist, method] = await distanceBetween(db, m, target);
  if (pin && (pin === m.pincode || (await servicePins(db, "merchant", m.id)).has(pin))) return [true, dist, method];
  const radius = m.service_radius_km || 10.0;
  if (dist !== null && (method === "geo" || method === "pin-centroid")) return [dist <= radius, dist, method];
  return [false, dist, method];
}

async function riderServes(db, r, pincode, target) {
  if (pincode && (pincode === r.pincode || (await servicePins(db, "rider", r.id)).has(pincode))) return true;
  if (target) {
    const [dist, method] = await distanceBetween(db, r, target);
    return dist !== null && (method === "geo" || method === "pin-centroid") && dist <= 7.0;
  }
  return false;
}

async function zonePins(db, obj, radiusKm, limit) {
  const own = obj.pincode ? [obj.pincode] : [];
  const near = [];
  if (obj.lat !== null && obj.lat !== undefined && obj.lng !== null && obj.lng !== undefined) {
    for (const p of await db.all("pincodes", "SELECT pincode, lat, lng FROM pincodes")) {
      if (p.lat !== null && !own.includes(p.pincode)) {
        const d = haversineKm(obj.lat, obj.lng, p.lat, p.lng);
        if (d <= radiusKm) near.push([d, p.pincode]);
      }
    }
  }
  near.sort((x, y) => x[0] - y[0] || (x[1] < y[1] ? -1 : 1));
  const pins = own.concat(near.map((x) => x[1]));
  return limit === null || limit === undefined ? pins : pins.slice(0, Math.max(limit, 1));
}

const point = (pincode, lat, lng) => ({ pincode: pincode || null, lat: lat === undefined ? null : lat, lng: lng === undefined ? null : lng });

module.exports = { PIN_RE, pyRound, validPincode, haversineKm, pinPoint, pointOf, distanceBetween, servicePins, merchantServes, riderServes, zonePins, point };
