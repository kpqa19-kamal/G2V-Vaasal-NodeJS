# -*- coding: utf-8 -*-
"""Vaasal — invoice data + PDF rendering (A4 and 80 mm receipt layouts)."""
import io
import os
from typing import Optional

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

import models
import services

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")

GREEN = colors.HexColor("#145a32")
GOLD = colors.HexColor("#f0ad1f")
INK = colors.HexColor("#14291d")
MUTED = colors.HexColor("#6b7d71")
LINE = colors.HexColor("#dcd5b8")
CREAM = colors.HexColor("#faf6e9")

# ---------------------------------------------------------------- Tamil text
# ReportLab's built-in fonts have no Tamil and ReportLab does not shape Indic
# scripts, so Tamil runs are shaped with HarfBuzz (uharfbuzz) and drawn as
# vector outlines from the bundled Noto Sans Tamil (SIL OFL).
FONT_PATH = os.path.join(BASE_DIR, "fonts", "NotoSansTamil.ttf")
_hb = {"font": None, "failed": False}

TA = {
    "invoice": "விலைப்பட்டியல்", "bill_to": "பில் பெறுபவர்", "order_details": "ஆர்டர் விவரங்கள்",
    "item": "பொருள்", "qty": "எண்ணிக்கை", "unit_price": "விலை", "amount": "தொகை",
    "subtotal": "துணை மொத்தம்", "discount": "தள்ளுபடி", "tax": "வரி", "delivery": "டெலிவரி கட்டணம்",
    "total": "மொத்த தொகை", "free": "இலவசம்", "thanks": "நன்றி! மீண்டும் வருக.",
    "pickup": "கடையில் பெறுதல்", "delivery_method": "பெறும் முறை", "payment": "கட்டணம்", "date": "தேதி", "order_no": "ஆர்டர் எண்", "customer": "வாடிக்கையாளர்",
}


def _hb_font():
    if _hb["font"] is None and not _hb["failed"]:
        try:
            import uharfbuzz as hb
            face = hb.Face(hb.Blob.from_file_path(FONT_PATH))
            _hb["font"] = (hb, hb.Font(face), face.upem)
        except Exception:
            _hb["failed"] = True
    return _hb["font"]


def _shape(text):
    f = _hb_font()
    if not f:
        return None
    hb, font, upem = f
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(font, buf, {})
    return buf.glyph_infos, buf.glyph_positions


def ta_width(text, size):
    sh = _shape(text) if text else None
    if not sh:
        return 0
    return sum(p.x_advance for p in sh[1]) * size / _hb_font()[2]


class _Pen:
    def __init__(self, path, ox, oy, k):
        self.p, self.ox, self.oy, self.k, self.cur = path, ox, oy, k, (0, 0)

    def _pt(self, pt):
        return (self.ox + pt[0] * self.k, self.oy + pt[1] * self.k)

    def moveTo(self, pt):
        self.cur = self._pt(pt)
        self.p.moveTo(*self.cur)

    def lineTo(self, pt):
        self.cur = self._pt(pt)
        self.p.lineTo(*self.cur)

    def qCurveTo(self, *pts):
        c, e = self._pt(pts[0]), self._pt(pts[-1])
        x0, y0 = self.cur
        self.p.curveTo(x0 + 2 / 3 * (c[0] - x0), y0 + 2 / 3 * (c[1] - y0),
                       e[0] + 2 / 3 * (c[0] - e[0]), e[1] + 2 / 3 * (c[1] - e[1]), e[0], e[1])
        self.cur = e

    def curveTo(self, a, b, e):
        a, b, e = self._pt(a), self._pt(b), self._pt(e)
        self.p.curveTo(a[0], a[1], b[0], b[1], e[0], e[1])
        self.cur = e

    def closePath(self):
        self.p.close()

    def endPath(self):
        pass


def ta_draw(c, x, y, text, size, color=INK, align="left"):
    """Draw shaped Tamil text with its baseline at y. Returns the drawn width."""
    if not text:
        return 0
    sh = _shape(text)
    if not sh:
        return 0
    infos, poss = sh
    hb, font, upem = _hb_font()
    k = size / upem
    w = sum(p.x_advance for p in poss) * k
    if align == "right":
        x -= w
    elif align == "center":
        x -= w / 2
    path = c.beginPath()
    pen_x = x
    for info, pos in zip(infos, poss):
        _ = font.draw_glyph_with_pen(info.codepoint, _Pen(path, pen_x + pos.x_offset * k, y + pos.y_offset * k, k))
        pen_x += pos.x_advance * k
    c.setFillColor(color)
    c.drawPath(path, stroke=0, fill=1)
    return w


def bi(c, x, y, en, ta, size=9, color=INK, align="left", font="Helvetica", gap=1.2, ta_scale=0.92):
    """English label with its Tamil translation on the same baseline."""
    c.setFillColor(color)
    c.setFont(font, size)
    wen = c.stringWidth(en, font, size)
    wta = ta_width(ta, size * ta_scale) if ta else 0
    total = wen + (gap * mm + wta if ta else 0)
    if align == "right":
        x -= total
    c.drawString(x, y, en)
    if ta:
        ta_draw(c, x + wen + gap * mm, y, ta, size * ta_scale, color)
    return total



def rs(n) -> str:
    # Built-in PDF fonts have no rupee glyph, so the PDF uses "Rs."
    return "Rs. {:,.2f}".format(float(n)) if isinstance(n, float) and n % 1 else "Rs. {:,}".format(int(n))


def build_invoice(db, order: models.Order) -> dict:
    m = db.query(models.Merchant).get(order.merchant_id) if order.merchant_id else None
    lines = []
    ta_by_id = {}
    ids = [l.get("id") for l in (order.lines or []) if not l.get("ta")]
    if ids:
        for p in db.query(models.Product).filter(models.Product.id.in_(ids)).all():
            ta_by_id[p.id] = p.ta
    for l in (order.lines or []):
        qty = int(l.get("qty", 1))
        price = float(l.get("price", 0))
        lines.append({
            "name": l.get("name", ""), "ta": l.get("ta") or ta_by_id.get(l.get("id"), ""), "unit": l.get("unit", ""), "qty": qty, "price": price,
            "amount": round(price * qty, 2), "tax_pct": l.get("tax_pct", 0) or 0,
            "tax": l.get("line_tax", 0) or 0,
        })
    return {
        "order_no": order.order_no or order.id,
        "order_id": order.id,
        "date": order.placed_at,
        "status": order.status,
        "status_label": services.status_label(order.status, order.delivery_method or "delivery"),
        "pickup": (order.delivery_method or "delivery") == "pickup",
        "merchant": {
            "id": m.id if m else None,
            "name": m.name if m else "Vaasal Store",
            "short_code": m.short_code if m else "",
            "logo_url": (m.logo_url if m else "") or "",
            "address": ((m.address or m.area) if m else "") or "",
            "pincode": m.pincode if m else "",
            "phone": m.phone if m else "",
            "email": m.email if m else "",
            "gstin": m.gstin if m else "",
            "upi_id": m.upi_id if m else "",
        },
        "customer": {
            "name": order.customer, "phone": order.phone,
            "address": order.address if (order.delivery_method == "pickup") else ", ".join(x for x in [order.address, order.area, order.pincode] if x),
        },
        "lines": lines,
        "subtotal": order.subtotal, "discount": order.discount, "coupon": order.coupon,
        "tax": order.tax or 0, "delivery": order.delivery, "convenience": order.convenience_fee or 0, "total": order.total,
        "preferred_discount": order.preferred_discount or 0, "preferred_pct": ("%g" % (order.preferred_pct or 0)),
        "payment": order.payment, "payment_status": order.payment_status,
        "payment_ref": order.payment_ref,
    }


def _logo_reader(url: str) -> Optional[ImageReader]:
    if not url or not url.startswith("/uploads/"):
        return None
    path = os.path.normpath(os.path.join(UPLOAD_DIR, url[len("/uploads/"):]))
    if not path.startswith(UPLOAD_DIR) or not os.path.exists(path):
        return None
    try:
        return ImageReader(path)
    except Exception:
        return None


def _wrap(c, text, font, size, width):
    words, line, out = (text or "").split(), "", []
    for w in words:
        t = (line + " " + w).strip()
        if c.stringWidth(t, font, size) <= width:
            line = t
        else:
            if line:
                out.append(line)
            line = w
    if line:
        out.append(line)
    return out or [""]


def _draw_logo(c, inv, x, y_top, size):
    """Merchant logo (or a branded initials badge when none is uploaded)."""
    m = inv["merchant"]
    img = _logo_reader(m["logo_url"])
    if img:
        c.drawImage(img, x, y_top - size, width=size, height=size,
                    preserveAspectRatio=True, mask="auto", anchor="nw")
    else:
        c.setFillColor(GREEN)
        c.roundRect(x, y_top - size, size, size, size * 0.2, stroke=0, fill=1)
        initials = "".join(w[0] for w in m["name"].split()[:2]).upper() or "V"
        c.setFillColor(colors.white)
        c.setFont("Helvetica-Bold", size * 0.42)
        c.drawCentredString(x + size / 2, y_top - size / 2 - size * 0.15, initials)


def render_pdf(inv: dict, layout: str = "a4") -> bytes:
    buf = io.BytesIO()
    if layout == "receipt":
        _render_receipt(buf, inv)
    else:
        _render_a4(buf, inv)
    return buf.getvalue()


# ------------------------------------------------------------------ A4
def _render_a4(buf, inv):
    W, H = A4
    c = canvas.Canvas(buf, pagesize=A4)
    c.setTitle("Invoice " + inv["order_no"])
    L, R = 18 * mm, W - 18 * mm
    m = inv["merchant"]

    def header():
        c.setFillColor(GREEN)
        c.rect(0, H - 6 * mm, W, 6 * mm, stroke=0, fill=1)
        c.setFillColor(GOLD)
        c.rect(0, H - 7.2 * mm, W, 1.2 * mm, stroke=0, fill=1)
        y = H - 16 * mm
        _draw_logo(c, inv, L, y, 20 * mm)
        c.setFillColor(INK)
        c.setFont("Helvetica-Bold", 16)
        c.drawString(L + 25 * mm, y - 6 * mm, m["name"])
        c.setFont("Helvetica", 8.5)
        c.setFillColor(MUTED)
        yy = y - 11 * mm
        for ln in _wrap(c, ", ".join(x for x in [m["address"], m["pincode"]] if x), "Helvetica", 8.5, 85 * mm)[:2]:
            c.drawString(L + 25 * mm, yy, ln)
            yy -= 4 * mm
        contact = " | ".join(x for x in [m["phone"], m["email"]] if x)
        if contact:
            c.drawString(L + 25 * mm, yy, contact)
            yy -= 4 * mm
        if m["gstin"]:
            c.drawString(L + 25 * mm, yy, "GSTIN: " + m["gstin"])
        # top right: Order ID (large) and payment type
        zone = 62 * mm
        size = 14
        while size > 8 and c.stringWidth(inv["order_no"], "Helvetica-Bold", size) > zone:
            size -= 0.5
        c.setFillColor(MUTED)
        c.setFont("Helvetica", 7.5)
        c.drawRightString(R, y - 2 * mm, "ORDER ID")
        c.setFillColor(GREEN)
        c.setFont("Helvetica-Bold", size)
        c.drawRightString(R, y - 8 * mm, inv["order_no"])
        c.setFillColor(MUTED)
        c.setFont("Helvetica", 7.5)
        c.drawRightString(R, y - 14 * mm, "PAYMENT TYPE")
        c.setFillColor(INK)
        c.setFont("Helvetica-Bold", 10)
        c.drawRightString(R, y - 19 * mm, inv["payment"] or "-")
        c.setFillColor(MUTED)
        c.setFont("Helvetica", 8.5)
        st = (inv["payment_status"] or "").strip()
        if st and st.lower() not in ("cod", "cash") and st.lower() not in (inv["payment"] or "").lower():
            c.drawRightString(R, y - 23.5 * mm, st.upper())
        return y - 36 * mm

    y = header()
    # bill-to: two lines (name + mobile, then address)
    c.setFillColor(CREAM)
    c.roundRect(L, y - 15 * mm, R - L, 15 * mm, 3 * mm, stroke=0, fill=1)
    c.setFillColor(GREEN)
    c.setFont("Helvetica-Bold", 8)
    c.drawString(L + 4 * mm, y - 5.6 * mm, "BILL TO")
    ta_draw(c, L + 4 * mm + c.stringWidth("BILL TO", "Helvetica-Bold", 8) + 2 * mm, y - 5.6 * mm, TA["bill_to"], 7.5, GREEN)
    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 10)
    head = (inv["customer"]["name"] or "-") + (("   |   " + inv["customer"]["phone"]) if inv["customer"]["phone"] else "")
    c.drawRightString(R - 4 * mm, y - 5.6 * mm, head)
    c.setFont("Helvetica", 8.5)
    full = inv["customer"]["address"] or ""
    txt = full
    while txt and c.stringWidth(txt, "Helvetica", 8.5) > R - L - 8 * mm:
        txt = txt[:-2].rstrip(", ") + "..."if False else txt[:-1]
    if txt != full:
        txt = txt[:-3].rstrip(", ") + "..."
    c.drawString(L + 4 * mm, y - 11.2 * mm, txt)
    y -= 23 * mm

    cols = [L, L + 8 * mm, L + 92 * mm, L + 108 * mm, L + 134 * mm, R]

    def table_head(yy):
        c.setFillColor(GREEN)
        c.rect(L, yy - 9 * mm, R - L, 9 * mm, stroke=0, fill=1)
        W_ = colors.white
        c.setFillColor(W_)
        c.setFont("Helvetica-Bold", 8.5)
        c.drawString(cols[0] + 2 * mm, yy - 5.6 * mm, "#")
        for x, en, ta, al in ((cols[1], "ITEM", TA["item"], "left"), (cols[3] - 2 * mm, "QTY", TA["qty"], "right"),
                              (cols[4] - 2 * mm, "UNIT PRICE", TA["unit_price"], "right"), (cols[5] - 2 * mm, "AMOUNT", TA["amount"], "right")):
            c.setFillColor(W_)
            c.setFont("Helvetica-Bold", 8)
            if al == "right":
                c.drawRightString(x, yy - 4.2 * mm, en)
                ta_draw(c, x, yy - 7.6 * mm, ta, 6.8, W_, "right")
            else:
                c.drawString(x, yy - 4.2 * mm, en)
                ta_draw(c, x, yy - 7.6 * mm, ta, 6.8, W_)
        return yy - 9 * mm

    y = table_head(y)
    for i, l in enumerate(inv["lines"], 1):
        if y < 74 * mm:
            c.showPage()
            y = header()
            y = table_head(y)
        label = l["name"] + ((" (" + l["unit"] + ")") if l["unit"] and l["unit"] not in l["name"] else "")
        wrapped = _wrap(c, label, "Helvetica", 9, 80 * mm)
        rowh = max(8 * mm, len(wrapped) * 4 * mm + (4.6 * mm if l["ta"] else 0) + 3 * mm)
        if i % 2 == 0:
            c.setFillColor(CREAM)
            c.rect(L, y - rowh, R - L, rowh, stroke=0, fill=1)
        c.setFillColor(INK)
        c.setFont("Helvetica", 9)
        c.drawString(cols[0] + 2 * mm, y - 4.8 * mm, str(i))
        for k, ln in enumerate(wrapped):
            c.drawString(cols[1], y - 4.8 * mm - k * 4 * mm, ln)
        if l["ta"]:
            ta_draw(c, cols[1], y - 4.8 * mm - len(wrapped) * 4 * mm - 0.4 * mm, l["ta"], 8.2, MUTED)
        c.setFillColor(INK)
        c.setFont("Helvetica", 9)
        c.drawRightString(cols[3] - 2 * mm, y - 4.8 * mm, str(l["qty"]))
        c.drawRightString(cols[4] - 2 * mm, y - 4.8 * mm, rs(l["price"]))
        c.drawRightString(cols[5] - 2 * mm, y - 4.8 * mm, rs(l["amount"]))
        y -= rowh
    c.setStrokeColor(LINE)
    c.line(L, y, R, y)

    # totals
    if y < 66 * mm:
        c.showPage()
        y = header()
    y -= 7 * mm
    tx = R - 100 * mm
    rows = [("Subtotal", TA["subtotal"], rs(inv["subtotal"]))]
    if inv["discount"]:
        rows.append(("Discount" + (" (%s)" % inv["coupon"] if inv["coupon"] else ""), TA["discount"], "- " + rs(inv["discount"])))
    if inv.get("preferred_discount"):
        rows.append(("Preferred customer (%s%%)" % inv["preferred_pct"], TA["discount"], "- " + rs(inv["preferred_discount"])))
    if inv["tax"]:
        rows.append(("Tax (GST)", TA["tax"], rs(inv["tax"])))
    if inv.get("pickup"):
        rows.append(("Delivery", TA["delivery_method"], "Store pickup"))
    else:
        rows.append(("Delivery charges", TA["delivery"], rs(inv["delivery"]) if inv["delivery"] else "FREE / " + TA["free"]))
    if inv.get("convenience"):
        rows.append(("Convenience fee", "வசதிக் கட்டணம்", rs(inv["convenience"])))
    for en, ta, v in rows:
        bi(c, tx, y, en, ta, 9, MUTED)
        c.setFillColor(INK)
        c.setFont("Helvetica", 9.5)
        if v.startswith("FREE /"):
            c.drawRightString(R - 2 * mm - ta_width(TA["free"], 9) - 2 * mm, y, "FREE")
            ta_draw(c, R - 2 * mm, y, TA["free"], 9, INK, "right")
        else:
            c.drawRightString(R - 2 * mm, y, v)
        y -= 5.6 * mm
    y -= 4 * mm
    c.setFillColor(GREEN)
    c.roundRect(tx - 3 * mm, y - 4.5 * mm, R - tx + 3 * mm, 11 * mm, 2 * mm, stroke=0, fill=1)
    bi(c, tx, y - 0.6 * mm, "Total payable", TA["total"], 10.5, colors.white, font="Helvetica-Bold")
    c.setFillColor(colors.white)
    c.setFont("Helvetica-Bold", 11)
    c.drawRightString(R - 2 * mm, y - 0.6 * mm, rs(inv["total"]))

    # footer
    c.setFillColor(MUTED)
    c.setFont("Helvetica", 8)
    c.drawCentredString(W / 2, 24 * mm, "Thank you for shopping with %s." % m["name"])
    ta_draw(c, W / 2, 20 * mm, TA["thanks"], 8.5, MUTED, "center")
    c.setFillColor(MUTED)
    c.setFont("Helvetica", 7.5)
    c.drawCentredString(W / 2, 15.5 * mm, "This is a computer-generated invoice and does not require a signature.")
    c.setFillColor(GREEN)
    c.setFont("Helvetica-Bold", 8)
    c.drawCentredString(W / 2, 11 * mm, "Powered by Vaasal  |  Grocery to your doorstep")
    c.showPage()
    c.save()


# ------------------------------------------------------------- receipt
def _render_receipt(buf, inv):
    width = 80 * mm
    m = inv["merchant"]
    pad = 4 * mm
    inner = width - 2 * pad
    probe = canvas.Canvas(io.BytesIO(), pagesize=(width, 1000 * mm))
    lines_h = 0
    for l in inv["lines"]:
        label = "%s x%d" % (l["name"], l["qty"])
        lines_h += len(_wrap(probe, label, "Helvetica", 8, inner - 22 * mm)) * 3.6 * mm + (3.8 * mm if l["ta"] else 0) + 1.5 * mm
    height = 120 * mm + lines_h + (5 * mm if inv.get("convenience") else 0) + (5 * mm if inv.get("preferred_discount") else 0) + (5 * mm if inv["discount"] else 0) + (5 * mm if inv["tax"] else 0)
    c = canvas.Canvas(buf, pagesize=(width, height))
    c.setTitle("Receipt " + inv["order_no"])
    y = height - 5 * mm
    _draw_logo(c, inv, (width - 14 * mm) / 2, y, 14 * mm)
    y -= 19 * mm
    c.setFillColor(INK)
    c.setFont("Helvetica-Bold", 11)
    c.drawCentredString(width / 2, y, m["name"][:34])
    y -= 4.2 * mm
    c.setFont("Helvetica", 7.5)
    c.setFillColor(MUTED)
    for ln in _wrap(c, ", ".join(x for x in [m["address"], m["pincode"]] if x), "Helvetica", 7.5, inner)[:2]:
        c.drawCentredString(width / 2, y, ln)
        y -= 3.4 * mm
    if m["phone"]:
        c.drawCentredString(width / 2, y, m["phone"])
        y -= 3.4 * mm
    if m["gstin"]:
        c.drawCentredString(width / 2, y, "GSTIN: " + m["gstin"])
        y -= 3.4 * mm
    def rule():
        nonlocal y
        c.setDash(1, 1.5)
        c.setStrokeColor(MUTED)
        c.line(pad, y, width - pad, y)
        c.setDash()
        y -= 4 * mm

    rule()
    c.setFillColor(INK)
    digits = "".join(ch for ch in str(inv["order_no"]) if ch.isdigit())
    c.setFont("Helvetica-Bold", 9)
    c.drawString(pad, y, "Payment Type: %s" % (inv["payment"] or "-"))
    y -= 7 * mm
    c.setFont("Helvetica-Bold", 18)
    c.drawString(pad, y, "Order: %s" % (digits[-6:] or str(inv["order_no"])[-6:]))
    y -= 5 * mm
    c.setFont("Helvetica", 11)
    c.setFillColor(MUTED)
    c.drawString(pad, y, str(inv["order_no"]))
    c.setFillColor(INK)
    y -= 4.5 * mm
    c.setFont("Helvetica", 7.5)
    c.drawString(pad, y, "Customer: %s" % (inv["customer"]["name"] or "-"))
    y -= 3.8 * mm
    c.drawString(pad, y, inv["customer"]["phone"] or "")
    y -= 4 * mm
    rule()
    for l in inv["lines"]:
        label = "%s x%d" % (l["name"], l["qty"])
        wrapped = _wrap(c, label, "Helvetica", 8, inner - 22 * mm)
        c.setFillColor(INK)
        c.setFont("Helvetica", 8)
        for k, ln in enumerate(wrapped):
            c.drawString(pad, y, ln)
            if k == 0:
                c.drawRightString(width - pad, y, rs(l["amount"]))
            y -= 3.6 * mm
        if l["ta"]:
            ta_draw(c, pad, y + 0.2 * mm, l["ta"], 7.2, MUTED)
            y -= 3.8 * mm
        y -= 1.5 * mm
    rule()

    def row(en, ta, v, bold=False):
        nonlocal y
        size = 9 if bold else 8
        bi(c, pad, y, en, ta, size, INK, font="Helvetica-Bold" if bold else "Helvetica")
        c.setFillColor(INK)
        c.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        c.drawRightString(width - pad, y, v)
        y -= 4.6 * mm

    row("Subtotal", TA["subtotal"], rs(inv["subtotal"]))
    if inv["discount"]:
        row("Discount", TA["discount"], "- " + rs(inv["discount"]))
    if inv.get("preferred_discount"):
        row("Preferred (%s%%)" % inv["preferred_pct"], TA["discount"], "- " + rs(inv["preferred_discount"]))
    if inv["tax"]:
        row("Tax (GST)", TA["tax"], rs(inv["tax"]))
    if inv.get("pickup"):
        row("Delivery", TA["delivery_method"], "Store pickup")
    else:
        row("Delivery", TA["delivery"], rs(inv["delivery"]) if inv["delivery"] else "FREE")
    if inv.get("convenience"):
        row("Convenience fee", "வசதிக் கட்டணம்", rs(inv["convenience"]))
    y -= 1 * mm
    row("TOTAL", TA["total"], rs(inv["total"]), bold=True)
    y -= 1 * mm
    y -= 3 * mm
    c.setFillColor(GREEN)
    c.setFont("Helvetica-Bold", 7.5)
    c.drawCentredString(width / 2, y, "Thank you! Powered by Vaasal")
    y -= 4 * mm
    ta_draw(c, width / 2, y, TA["thanks"], 7.5, GREEN, "center")
    c.showPage()
    c.save()
