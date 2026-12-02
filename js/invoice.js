/* ============================================================
   VAASAL — Invoices: merchant-branded HTML invoice (A4 + receipt),
   print, PDF download and share.
   Data comes from GET /api/orders/{id}/invoice; the PDF from the server.
   ============================================================ */

window.Invoice = (function () {
  const { escapeHtml: esc, money, toast } = UI;

  const inr = (n) => "₹" + Number(n).toLocaleString("en-IN", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

  function logoHtml(m, size) {
    if (m.logo_url) return `<img src="${esc(m.logo_url)}" alt="${esc(m.name)} logo" style="width:${size}px;height:${size}px;object-fit:contain;border-radius:8px">`;
    const initials = (m.name || "V").split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
    return `<div style="width:${size}px;height:${size}px;border-radius:${Math.round(size * .2)}px;background:#145a32;color:#fff;display:grid;place-items:center;font:800 ${Math.round(size * .4)}px Arial,sans-serif">${esc(initials)}</div>`;
  }

  // English label + Tamil translation (shown beside/below each other)
  const T = (en, ta) => `${en} <span class="ta">${ta}</span>`;

  // A complete standalone document (used for preview iframe + printing).
  function html(inv, layout) {
    const m = inv.merchant, c = inv.customer, receipt = layout === "receipt";
    const rows = inv.lines.map((l, i) => `
      <tr><td>${i + 1}</td>
        <td>${esc(l.name)}${l.unit && l.name.indexOf(l.unit) < 0 ? ` <small>(${esc(l.unit)})</small>` : ""}${l.ta ? `<div class="ta">${esc(l.ta)}</div>` : ""}</td>
        <td class="n">${l.qty}</td><td class="n">${inr(l.price)}</td><td class="n">${inr(l.amount)}</td></tr>`).join("");
    const addr = [m.address, m.pincode].filter(Boolean).join(", ");
    const pst = String(inv.payment_status || "").trim().toLowerCase();
    const showStatus = !!pst && pst !== "cod" && pst !== "cash" && String(inv.payment || "").toLowerCase().indexOf(pst) < 0;
    const digits = String(inv.order_no || "").replace(/\D/g, "");
    const last6 = (digits || String(inv.order_no || "")).slice(-6);
    const contact = [m.phone, m.email].filter(Boolean).join("  |  ");
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${esc(inv.order_no)}</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans+Tamil:wght@400;600;700&display=swap">
<style>
  .ta { font-family: 'Noto Sans Tamil','Tamil Sangam MN','Nirmala UI','Latha',sans-serif; color:#5b6d62; font-weight:500; font-size:.92em; }
  th .ta { color:#e6f2ea; display:block; font-size:.85em; }
  @page { size: ${receipt ? "80mm auto" : "A4"}; margin: ${receipt ? "4mm" : "12mm"}; }
  * { box-sizing: border-box; }
  body { font-family: 'Plus Jakarta Sans', Arial, sans-serif; color:#14291d; margin:0; padding:${receipt ? "6px" : "20px"}; background:#fff; font-size:${receipt ? "11px" : "13px"}; }
  .sheet { max-width:${receipt ? "300px" : "800px"}; margin:0 auto; }
  .bar { height:8px; background:#145a32; border-bottom:3px solid #f0ad1f; border-radius:4px; margin-bottom:16px; }
  .head { display:flex; gap:14px; align-items:flex-start; justify-content:space-between; flex-wrap:wrap; ${receipt ? "flex-direction:column;align-items:center;text-align:center;" : ""} }
  .brand { display:flex; gap:12px; align-items:flex-start; ${receipt ? "flex-direction:column;align-items:center;" : ""} }
  .brand h1 { margin:0 0 3px; font-size:${receipt ? "15px" : "21px"}; }
  .muted { color:#6b7d71; }
  .title { text-align:${receipt ? "center" : "right"}; }
  .title small { display:block; font-size:10px; letter-spacing:1.2px; color:#6b7d71; margin-top:6px; }
  .title b.oid { display:block; font-size:18px; color:#145a32; letter-spacing:.3px; white-space:nowrap; }
  .title strong { display:block; font-size:14px; }
  .rc-pay { font-weight:800; font-size:13px; margin:10px 0 0; }
  .rc-pay .rc-no { font-size:26px; line-height:1.15; margin-top:4px; }
  .rc-pay .rc-full { font-size:11pt; font-weight:500; color:#6b7d71; }
  .bt-name { font-size:14px; } .bt-name span { font-weight:700; }
  .bt-addr { white-space:${receipt ? "normal" : "nowrap"}; overflow:hidden; text-overflow:ellipsis; }
  .box { display:grid; grid-template-columns:1fr; gap:12px; background:#faf6e9; border-radius:10px; padding:10px 14px; margin:16px 0; }
  .box h4 { margin:0 0 4px; font-size:10px; letter-spacing:1.5px; text-transform:uppercase; color:#145a32; }
  table { width:100%; border-collapse:collapse; }
  th { background:#145a32; color:#fff; text-align:left; font-size:${receipt ? "10px" : "11px"}; padding:8px; letter-spacing:.5px; }
  td { padding:8px; border-bottom:1px solid #eee7cc; vertical-align:top; }
  .n { text-align:right; white-space:nowrap; }
  th.n { text-align:right; }
  .tot { margin-left:auto; width:${receipt ? "100%" : "290px"}; margin-top:12px; }
  .tot div { display:flex; justify-content:space-between; padding:4px 0; }
  .tot .grand .ta { color:#e6f2ea; }
  .tot .grand { background:#145a32; color:#fff; border-radius:8px; padding:9px 12px; font-weight:800; font-size:${receipt ? "13px" : "15px"}; margin-top:6px; }
  .foot { text-align:center; margin-top:22px; font-size:11px; color:#6b7d71; }
  .powered { display:inline-flex; align-items:center; gap:6px; margin-top:6px; color:#145a32; font-weight:700; }
  .powered svg { width:20px; height:20px; }
  .paid { display:inline-block; padding:2px 8px; border-radius:99px; background:#eef7f1; color:#1b6b3d; font-weight:700; font-size:11px; }
  @media (max-width:520px) { .box { grid-template-columns:1fr; } .title { text-align:left; } body { padding:10px; } th:nth-child(1),td:nth-child(1){display:none} }
  @media print { body { padding:0; } .noprint { display:none; } }
</style></head><body><div class="sheet">
  <div class="bar"></div>
  <div class="head">
    <div class="brand">${logoHtml(m, receipt ? 54 : 64)}
      <div><h1>${esc(m.name)}</h1>
        <div class="muted">${esc(addr)}</div>
        ${contact ? `<div class="muted">${esc(contact)}</div>` : ""}
        ${m.gstin ? `<div class="muted">GSTIN: ${esc(m.gstin)}</div>` : ""}</div></div>
    ${receipt ? "" : `<div class="title"><small>ORDER ID</small><b class="oid">${esc(inv.order_no)}</b><small>PAYMENT TYPE</small><strong>${esc(inv.payment || "-")}</strong>${showStatus ? `<div class="muted">${esc(String(inv.payment_status).toUpperCase())}</div>` : ""}</div>`}
  </div>
  ${receipt ? `<div class="rc-pay"><div>Payment Type: ${esc(inv.payment || "-")}</div><div class="rc-no">Order: ${esc(last6)}</div><div class="rc-full">${esc(inv.order_no)}</div></div>` : ""}
  <div class="box">
    <div class="billto"><h4>${T("Bill to","பில் பெறுபவர்")}</h4>
      <div class="bt-name"><b>${esc(c.name || "-")}</b>${c.phone ? `<span> | ${esc(c.phone)}</span>` : ""}</div>
      <div class="muted bt-addr">${esc(c.address || "")}</div></div>
  </div>
  <table><thead><tr><th>#</th><th>Item<span class="ta">பொருள்</span></th><th class="n">Qty<span class="ta">எண்ணிக்கை</span></th><th class="n">Unit price<span class="ta">விலை</span></th><th class="n">Amount<span class="ta">தொகை</span></th></tr></thead>
    <tbody>${rows}</tbody></table>
  <div class="tot">
    <div><span class="muted">${T("Subtotal","துணை மொத்தம்")}</span><span>${inr(inv.subtotal)}</span></div>
    ${inv.discount ? `<div><span class="muted">${T("Discount","தள்ளுபடி")}${inv.coupon ? " (" + esc(inv.coupon) + ")" : ""}</span><span>− ${inr(inv.discount)}</span></div>` : ""}
    ${inv.preferred_discount ? `<div><span class="muted">${T("Preferred customer discount","சிறப்பு வாடிக்கையாளர் தள்ளுபடி")} (${inv.preferred_pct}%)</span><span>− ${inr(inv.preferred_discount)}</span></div>` : ""}
    ${inv.tax ? `<div><span class="muted">${T("Tax (GST)","வரி")}</span><span>${inr(inv.tax)}</span></div>` : ""}
    <div>${inv.pickup
      ? `<span class="muted">${T("Delivery","பெறும் முறை")}</span><span>${T("Store pickup","கடையில் பெறுதல்")}</span>`
      : `<span class="muted">${T("Delivery charges","டெலிவரி கட்டணம்")}</span><span>${inv.delivery ? inr(inv.delivery) : T("FREE","இலவசம்")}</span>`}</div>
    ${inv.convenience ? `<div><span class="muted">${T("Convenience fee","வசதிக் கட்டணம்")}</span><span>${inr(inv.convenience)}</span></div>` : ""}
    <div class="grand"><span>${T("Total payable","மொத்த தொகை")}</span><span>${inr(inv.total)}</span></div>
  </div>
  <div class="foot">Thank you for shopping with ${esc(m.name)}.<br><div class="ta">நன்றி! மீண்டும் வருக.</div>This is a computer-generated invoice.
    <div class="powered">${UI.icons.logo} Powered by Vaasal</div></div>
</div></body></html>`;
  }

  async function load(orderId) { return Api.invoice(orderId); }

  async function print(orderId, layout) {
    try {
      const inv = await load(orderId);
      const frame = document.createElement("iframe");
      frame.setAttribute("aria-hidden", "true");
      frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
      document.body.appendChild(frame);
      frame.srcdoc = html(inv, layout || "a4");
      frame.onload = () => {
        setTimeout(() => {
          try { frame.contentWindow.focus(); frame.contentWindow.print(); }
          catch (e) { toast("Printing is blocked by the browser. Use Download PDF instead.", "err"); }
          setTimeout(() => frame.remove(), 60000);
        }, 250);
      };
    } catch (e) { toast(e.message || "Could not load the invoice", "err"); }
  }

  async function download(orderId, layout, refNo) {
    try {
      const blob = await Api.invoicePdf(orderId, layout || "a4");
      UI.download(blob, (refNo || orderId) + (layout === "receipt" ? "_receipt" : "") + ".pdf");
      toast("Invoice downloaded", "gold");
    } catch (e) { toast(e.message || "Could not download the invoice", "err"); }
  }

  async function share(orderId, refNo) {
    try {
      const inv = await load(orderId);
      const text = `Invoice ${inv.order_no} from ${inv.merchant.name}\nTotal: ${inr(inv.total)} · ${inv.status_label}`;
      const blob = await Api.invoicePdf(orderId, "a4");
      const file = new File([blob], (refNo || inv.order_no) + ".pdf", { type: "application/pdf" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: "Invoice " + inv.order_no, text, files: [file] });
        return;
      }
      if (navigator.share) { await navigator.share({ title: "Invoice " + inv.order_no, text }); return; }
      // Desktop fallback: copy the summary and offer WhatsApp.
      try { await navigator.clipboard.writeText(text); } catch (e) {}
      window.open("https://wa.me/?text=" + encodeURIComponent(text), "_blank", "noopener");
      toast("Invoice summary copied. Use Download PDF to attach the file.");
    } catch (e) {
      if (e && e.name === "AbortError") return;
      toast(e.message || "Could not share the invoice", "err");
    }
  }

  // Preview modal with all actions.
  async function view(orderId, refNo) {
    let inv;
    try { inv = await load(orderId); } catch (e) { toast(e.message || "Could not load the invoice", "err"); return; }
    let layout = "a4";
    const body = UI.el(`<div>
      <div class="segmented" id="invLayout" role="group" aria-label="Invoice layout">
        <button class="active" data-l="a4">A4 invoice</button><button data-l="receipt">Receipt (80 mm)</button></div>
      <iframe class="inv-frame" title="Invoice preview"></iframe></div>`);
    const foot = UI.el(`<div class="inv-actions">
      <button class="btn btn-ghost" data-share>Share</button>
      <button class="btn btn-ghost" data-pdf>Download PDF</button>
      <button class="btn btn-primary" data-print>Print</button></div>`);
    const m = UI.modal({ title: "Invoice " + inv.order_no, body, footer: foot });
    m.scrim.querySelector(".modal").classList.add("modal-wide");
    const frame = body.querySelector("iframe");
    const draw = () => { frame.srcdoc = html(inv, layout); };
    draw();
    body.querySelector("#invLayout").onclick = (e) => {
      const b = e.target.closest("[data-l]"); if (!b) return;
      layout = b.dataset.l;
      body.querySelectorAll("#invLayout button").forEach((x) => x.classList.toggle("active", x === b));
      draw();
    };
    foot.querySelector("[data-print]").onclick = () => print(orderId, layout);
    foot.querySelector("[data-pdf]").onclick = (e) => UI.busy(e.currentTarget, () => download(orderId, layout, refNo || inv.order_no), "Preparing…");
    foot.querySelector("[data-share]").onclick = (e) => UI.busy(e.currentTarget, () => share(orderId, refNo || inv.order_no), "Sharing…");
  }

  // Reusable button row (data-inv-* handled by Invoice.bind).
  function actions(order, opts) {
    const id = order.id;
    return `<div class="inv-btns">
      <button class="btn btn-ghost btn-sm" data-inv-view="${esc(id)}">🧾 View invoice</button>
      <button class="btn btn-ghost btn-sm" data-inv-pdf="${esc(id)}">⬇ Download PDF</button>
      <button class="btn btn-ghost btn-sm" data-inv-print="${esc(id)}">🖨 Print</button>
      ${opts && opts.noShare ? "" : `<button class="btn btn-ghost btn-sm" data-inv-share="${esc(id)}">↗ Share</button>`}
    </div>`;
  }
  function bind(root) {
    const ref = (id) => { const o = Store.orderById(id); return o ? o.orderNo : id; };
    root.querySelectorAll("[data-inv-view]").forEach((b) => b.onclick = () => view(b.dataset.invView, ref(b.dataset.invView)));
    root.querySelectorAll("[data-inv-pdf]").forEach((b) => b.onclick = () => UI.busy(b, () => download(b.dataset.invPdf, "a4", ref(b.dataset.invPdf)), "Preparing…"));
    root.querySelectorAll("[data-inv-print]").forEach((b) => b.onclick = () => print(b.dataset.invPrint, "a4"));
    root.querySelectorAll("[data-inv-share]").forEach((b) => b.onclick = () => UI.busy(b, () => share(b.dataset.invShare, ref(b.dataset.invShare)), "Sharing…"));
  }

  return { html, view, print, download, share, actions, bind };
})();
