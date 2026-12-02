/* ============================================================
   VAASAL — Shared components & helpers
   ============================================================ */

window.UI = (function () {

  // ---------- SVG icon set (Vaasal) ----------
  const icons = {
    logo: `<svg viewBox="0 0 100 100" aria-hidden="true">
      <path d="M17 86 V47 a33 33 0 0 1 66 0 V86 Z" fill="#1b6b3c"/>
      <circle cx="50" cy="24" r="5.4" fill="#f5b120"/><circle cx="29.5" cy="31" r="3.4" fill="#f5b120"/><circle cx="70.5" cy="31" r="3.4" fill="#f5b120"/>
      <text x="50" y="71" text-anchor="middle" font-family="Poppins,'Plus Jakarta Sans',Arial,sans-serif" font-weight="800" font-size="24" letter-spacing="-.5"><tspan fill="#fff6dc">G</tspan><tspan fill="#f5b120">2</tspan><tspan fill="#fff6dc">V</tspan></text>
      <rect x="5" y="85.5" width="90" height="8" rx="4" fill="#f5b120"/>
    </svg>`,
    cart: `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="20" r="1.4"/><circle cx="18" cy="20" r="1.4"/><path d="M2 3h2.2l2.1 12.2a2 2 0 0 0 2 1.6h8.4a2 2 0 0 0 2-1.6L21 7H6"/></svg>`,
    plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
    search: `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>`,
    close: `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
    user: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>`,
    store: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9 4.5 4h15L21 9"/><path d="M4 9v11h16V9"/><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M9 20v-5h6v5"/></svg>`,
    shield: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 5 6v5c0 4.5 3 8.5 7 10 4-1.5 7-5.5 7-10V6z"/><path d="m9 12 2 2 4-4"/></svg>`,
    trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>`,
    edit: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>`,
    bolt: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7z"/></svg>`,
    check: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>`,
    truck: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 3h15v13H1z"/><path d="M16 8h4l3 3v5h-7z"/><circle cx="5.5" cy="18.5" r="1.8"/><circle cx="18.5" cy="18.5" r="1.8"/></svg>`,
  };

  function brandMark() {
    return `<span class="mark">${icons.logo}</span>`;
  }

  // ---------- Toast ----------
  let toastTimer;
  function toast(msg, variant) {
    const root = document.getElementById("toast-root");
    const el = document.createElement("div");
    el.className = "toast" + (variant ? " " + variant : "");
    el.innerHTML = `${variant === "err" ? "" : icons.check} <span>${escapeHtml(msg)}</span>`;
    root.appendChild(el);
    setTimeout(() => {
      el.style.transition = "opacity .3s, transform .3s";
      el.style.opacity = "0";
      el.style.transform = "translateY(10px)";
      setTimeout(() => el.remove(), 300);
    }, variant === "err" ? 5000 : 2400);
  }

  // ---------- Modal ----------
  function modal({ title, body, footer, onClose }) {
    const scrim = document.createElement("div");
    scrim.className = "modal-scrim";
    scrim.innerHTML = `
      <div class="modal" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${title}</h3>
          <button class="x-btn" data-x>${icons.close}</button>
        </div>
        <div class="modal-body"></div>
        ${footer ? `<div class="modal-foot"></div>` : ""}
      </div>`;
    document.body.appendChild(scrim);
    const bodyEl = scrim.querySelector(".modal-body");
    if (typeof body === "string") bodyEl.innerHTML = body; else bodyEl.appendChild(body);
    const footEl = scrim.querySelector(".modal-foot");
    if (footer && footEl) { if (typeof footer === "string") footEl.innerHTML = footer; else footEl.appendChild(footer); }

    function close() { scrim.remove(); if (onClose) onClose(); }
    scrim.querySelector("[data-x]").onclick = close;
    scrim.addEventListener("click", (e) => { if (e.target === scrim) close(); });
    document.addEventListener("keydown", function esc(e){ if(e.key==="Escape"){ close(); document.removeEventListener("keydown", esc);} });

    return { scrim, close, bodyEl, footEl };
  }

  // ---------- Money ----------
  let CUR = "₹";                      // currency symbol comes from Settings → Application (public config)
  const setCurrency = (sym) => { CUR = sym || "₹"; };
  const money = (n) => {
    const v = Number(n);
    // whole rupees stay as-is; amounts with paise (e.g. GST) always show 2 decimals
    return CUR + (Number.isInteger(v) ? v.toLocaleString("en-IN") : v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  };

  // ---------- Small helpers ----------
  function el(html) {
    const t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
  }

  // ---------- Order statuses ----------
  // stored status -> [merchant label, customer label]
  const STATUS = {
    placed:    ["New", "Placed"],
    pending:   ["Pending", "Pending"],
    confirmed: ["Confirmed", "Confirmed"],
    packing:   ["Processing", "Processing"],
    out:       ["Out for delivery", "On the way"],
    delivered: ["Completed", "Delivered"],
    cancelled: ["Cancelled", "Cancelled"],
  };
  const STATUS_KEYS = Object.keys(STATUS);
  // Store-pickup orders use pickup wording for the last two steps.
  const PICKUP = { out: ["Ready for pickup", "Ready for pickup"], delivered: ["Picked up", "Picked up"] };
  function statusLabel(st, role, method) {
    const l = (method === "pickup" && PICKUP[st]) || STATUS[st];
    return l ? l[role === "customer" ? 1 : 0] : st;
  }
  function statusPill(st, role, method) {
    return `<span class="pill ${st}">${escapeHtml(statusLabel(st, role, method))}</span>`;
  }
  // Legal next steps for the merchant UI (mirrors the server rules).
  const NEXT = {
    placed: ["confirmed", "pending", "cancelled"], pending: ["confirmed", "cancelled"],
    confirmed: ["packing", "cancelled"], packing: ["out", "cancelled"], out: ["delivered", "cancelled"],
  };

  // ---------- Order summary widgets (clickable deep links) ----------
  // counts: {total, placed, pending, ...}; role decides the labels.
  function orderWidgets(counts, role, active) {
    const items = [
      { key: "all", label: "Total Orders", icon: "🧾", cls: "c-total" },
      { key: "placed", label: "New Orders", icon: "🆕", cls: "c-new" },
      { key: "pending", label: "Pending Orders", icon: "⏳", cls: "c-pending" },
      { key: "confirmed", label: "Confirmed Orders", icon: "✅", cls: "c-confirmed" },
      { key: "packing", label: "Processing Orders", icon: "📦", cls: "c-packing" },
      { key: "out", label: "Out / Ready for Pickup", icon: "🛵", cls: "c-out" },
      { key: "delivered", label: role === "customer" ? "Delivered Orders" : "Completed Orders", icon: "🎉", cls: "c-done" },
      { key: "cancelled", label: "Cancelled Orders", icon: "✖", cls: "c-cancel" },
    ];
    return `<div class="widget-grid" role="list">${items.map((w) => {
      const n = w.key === "all" ? counts.total : (counts[w.key] || 0);
      return `<button type="button" role="listitem" class="widget ${w.cls} ${active === w.key ? "active" : ""}"
                data-widget="${w.key}" aria-label="${escapeHtml(w.label)}: ${n}. View list">
        <span class="w-ico" aria-hidden="true">${w.icon}</span>
        <span class="w-count">${n}</span>
        <span class="w-label">${escapeHtml(w.label)}</span>
      </button>`;
    }).join("")}</div>`;
  }
  // ---------- Module tiles (dashboard widgets) ----------
  // items: [{ key, title, icon, summary (html, optional), note, href, attrs, tone: "g"|"y"|"c"|"r", badge }]
  // Each tile is a real link (href) so it works with keyboard, middle-click and the back button.
  function tiles(items, label, cls) {
    return `<div class="tile-grid ${cls || ""}" role="list" aria-label="${escapeHtml(label || "Modules")}">${items.map((t) => `
      <a role="listitem" class="tile tone-${t.tone || "g"}" href="${escapeHtml(t.href || "#")}" ${t.attrs || ""} data-tile="${escapeHtml(t.key)}"
         aria-label="${escapeHtml(t.title)}${t.aria ? ". " + escapeHtml(t.aria) : ""}">
        <span class="tile-ico" aria-hidden="true">${t.icon}</span>
        <span class="tile-body"><span class="tile-title">${escapeHtml(t.title)}${t.badge ? ` <span class="tile-badge">${escapeHtml(String(t.badge))}</span>` : ""}</span>
          <span class="tile-sum" data-sum="${escapeHtml(t.key)}">${t.summary != null ? t.summary : ""}</span>
          ${t.note ? `<span class="tile-note">${escapeHtml(t.note)}</span>` : ""}</span>
        <span class="tile-go" aria-hidden="true">›</span>
      </a>`).join("")}</div>`;
  }
  // ☰ Menu: the same modules as the dashboard widgets, as a dropdown list (works without JS: <details>)
  // items: [{ key, title, icon, href, attrs }]
  function menu(items, label) {
    return `<details class="mod-menu"><summary class="btn btn-ghost btn-sm" aria-label="${escapeHtml(label || "Menu")}">☰ Menu</summary>
      <nav class="mod-menu-list" aria-label="${escapeHtml(label || "Menu")}">${items.map((t) =>
        `<a href="${escapeHtml(t.href || "#")}" ${t.attrs || ""}><span aria-hidden="true">${t.icon || "▫"}</span> ${escapeHtml(t.title)}</a>`).join("")}</nav></details>`;
  }
  // "← Dashboard" bar shown above a module page
  function backBar(title, href, attrs, menuHtml) {
    return `<div class="back-bar"><a class="btn btn-ghost btn-sm" href="${escapeHtml(href || "#/dashboard")}" ${attrs || "data-backdash"}>← Dashboard</a>
      <span class="back-title">${escapeHtml(title || "")}</span>${menuHtml ? `<span class="spacer" style="flex:1"></span>${menuHtml}` : ""}</div>`;
  }
  function countOrders(orders) {
    const c = { total: orders.length };
    STATUS_KEYS.forEach((k) => { c[k] = 0; });
    orders.forEach((o) => { c[o.status] = (c[o.status] || 0) + 1; });
    return c;
  }

  // ---------- Misc helpers ----------
  const orderRef = (o) => (o && (o.orderNo || o.id)) || "";
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  function download(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  // disable a button + show a spinner while an async action runs
  async function busy(btn, fn, label) {
    if (!btn || btn.disabled) return;
    const html = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="btn-spin"></span>${label || "Please wait…"}`;
    try { return await fn(); }
    finally { if (document.body.contains(btn)) { btn.disabled = false; btn.innerHTML = html; } }
  }
  // Promise-based confirmation dialog (replaces window.confirm)
  function confirmDialog({ title, message, confirmText, danger }) {
    return new Promise((resolve) => {
      const body = el(`<p style="line-height:1.6">${message}</p>`);
      const foot = el(`<div style="display:flex;gap:10px">
        <button class="btn btn-ghost" data-no>Cancel</button>
        <button class="btn ${danger ? "btn-danger-solid" : "btn-primary"}" data-yes>${confirmText || "Confirm"}</button></div>`);
      let done = false;
      const m = modal({ title: title || "Please confirm", body, footer: foot, onClose: () => { if (!done) { done = true; resolve(false); } } });
      foot.querySelector("[data-no]").onclick = () => m.close();
      foot.querySelector("[data-yes]").onclick = () => { done = true; m.scrim.remove(); resolve(true); };
    });
  }
  function productThumb(p, cls) {
    return p.imageUrl
      ? `<img class="${cls || "pimg"}" src="${escapeHtml(p.imageUrl)}" alt="${escapeHtml(p.name)}" loading="lazy">`
      : `<span class="${cls ? cls + "-emoji" : "pemoji"}" aria-hidden="true">${escapeHtml(p.emoji || "🛒")}</span>`;
  }
  const isPhone = (v) => /^(\+?91)?[\s-]?[6-9]\d{4}[\s-]?\d{5}$/.test(String(v || "").trim());
  const isPin = (v) => /^[1-9]\d{5}$/.test(String(v || "").trim());
  // read a File as a resized data URL (keeps uploads small)
  function readImage(file, maxSide) {
    return new Promise((resolve, reject) => {
      if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) return reject(new Error("Choose a PNG, JPG or WebP image"));
      if (file.size > 6 * 1024 * 1024) return reject(new Error("Image is too large (max 6 MB)"));
      const fr = new FileReader();
      fr.onerror = () => reject(new Error("Could not read the image"));
      fr.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("That file is not a valid image"));
        img.onload = () => {
          const r = Math.min(1, maxSide / Math.max(img.width, img.height));
          const c = document.createElement("canvas");
          c.width = Math.round(img.width * r); c.height = Math.round(img.height * r);
          c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
          resolve(c.toDataURL(file.type === "image/png" ? "image/png" : "image/jpeg", 0.88));
        };
        img.src = fr.result;
      };
      fr.readAsDataURL(file);
    });
  }
  function fmtDateTime(s) { return s || ""; }
  function skeleton(n) {
    return `<div class="skel-wrap" aria-busy="true">${Array.from({ length: n || 3 }).map(() => `<div class="skel"></div>`).join("")}</div>`;
  }

  // Pagination bar: buttons carry data-page so the caller only has to read it.
  function pager(meta) {
    if (!meta || meta.pages <= 1) return meta && meta.total ? `<div class="pager"><span class="muted">${meta.total} result${meta.total === 1 ? "" : "s"}</span></div>` : "";
    return `<nav class="pager" aria-label="Pagination">
      <button class="btn btn-ghost btn-sm" data-page="${meta.page - 1}" ${meta.page <= 1 ? "disabled" : ""} aria-label="Previous page">‹ Prev</button>
      <span class="muted">Page ${meta.page} of ${meta.pages} · ${meta.total} results</span>
      <button class="btn btn-ghost btn-sm" data-page="${meta.page + 1}" ${meta.page >= meta.pages ? "disabled" : ""} aria-label="Next page">Next ›</button></nav>`;
  }
  // Inline "nothing here" block
  const empty = (icon, title, text) => `<div class="card card-pad"><div class="empty"><div class="big">${icon}</div><h3>${escapeHtml(title)}</h3>${text ? `<p>${text}</p>` : ""}</div></div>`;
  return { tiles, menu, backBar, icons, brandMark, toast, modal, money, el, escapeHtml, STATUS, STATUS_KEYS, statusLabel, statusPill,
    NEXT, orderWidgets, countOrders, orderRef, debounce, download, busy, confirmDialog, productThumb,
    isPhone, isPin, readImage, fmtDateTime, skeleton, pager, empty, setCurrency };
})();
