/* ============================================================
   VAASAL — ProductList: the reusable listing system
   * one Tile (grid) / List mode shared by every product collection in the app
     (customer shop + search, merchant My Products + Master Catalogue, admin Master Catalogue)
   * the mode is remembered for the browser session, so it survives page changes
   * generic card builder (image, name, brand, price, status, actions) + thumbnails + skeletons
   ============================================================ */

window.ProductList = (function () {
  const { icons, money, escapeHtml: esc } = UI;
  const KEY = "vaasal.listMode";
  const listeners = new Set();

  function mode() {
    try { return sessionStorage.getItem(KEY) === "list" ? "list" : "grid"; } catch (e) { return "grid"; }
  }
  function setMode(m) {
    try { sessionStorage.setItem(KEY, m === "list" ? "list" : "grid"); } catch (e) {}
    listeners.forEach((fn) => fn(m));
  }
  // Tile / List switch (top-right of every listing)
  function toggle() {
    const m = mode();
    return `<div class="view-switch" role="group" aria-label="Display mode">
      <button type="button" data-lmode="grid" class="${m === "grid" ? "active" : ""}" aria-pressed="${m === "grid"}" aria-label="Tile view" title="Tile view">${gridIcon}</button>
      <button type="button" data-lmode="list" class="${m === "list" ? "active" : ""}" aria-pressed="${m === "list"}" aria-label="List view" title="List view">${listIcon}</button></div>`;
  }
  const gridIcon = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>`;
  const listIcon = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1.5"/><rect x="3" y="10" width="18" height="4" rx="1.5"/><rect x="3" y="16" width="18" height="4" rx="1.5"/></svg>`;
  // Wire every toggle inside `root`. `onChange` redraws only the list (no reload, filters untouched).
  function bindToggle(root, onChange) {
    root.querySelectorAll(".view-switch").forEach((sw) => sw.onclick = (e) => {
      const b = e.target.closest("[data-lmode]"); if (!b || b.dataset.lmode === mode()) return;
      setMode(b.dataset.lmode);
      root.querySelectorAll(".view-switch button").forEach((x) => { const on = x.dataset.lmode === mode(); x.classList.toggle("active", on); x.setAttribute("aria-pressed", on); });
      const c = root.querySelector(".plist"); if (c) c.className = "plist plist-" + mode() + " " + (c.dataset.extra || "");
      if (onChange) onChange(mode());
    });
  }
  const container = (id, html, extra) => `<div class="plist plist-${mode()} ${extra || ""}" data-extra="${esc(extra || "")}" ${id ? `id="${id}"` : ""}>${html}</div>`;

  // Optimised image: product uploads are served through the cached thumbnail endpoint.
  function thumb(url, w) {
    const m = /^\/uploads\/products\/([A-Za-z0-9._-]+)$/.exec(url || "");
    return m ? "/thumbs/" + (w || 240) + "/" + m[1] : url;
  }
  function img(url, alt, emoji, w) {
    return url ? `<img src="${esc(thumb(url, w))}" alt="${esc(alt)}" loading="lazy" decoding="async" width="240" height="240" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'pi-emoji',textContent:'${esc(emoji || "🛒")}'}))">`
      : `<span class="pi-emoji" aria-hidden="true">${esc(emoji || "🛒")}</span>`;
  }

  /* Generic card. Every field is optional:
     { id, image, emoji, name, sub (Tamil / secondary), brand, desc, meta (html), price (html), badge (text),
       seller, status (html), action (html), select: {checked, disabled}, href, details (data-details id), out } */
  function card(o) {
    const nameTag = o.details ? `a href="${esc(o.href || "#")}" data-details="${esc(o.details)}"` : "div";
    const nameEnd = o.details ? "a" : "div";
    return `<article class="pi ${o.out ? "is-out" : ""} ${o.select && o.select.checked ? "is-picked" : ""}" data-key="${esc(o.id || "")}">
      ${o.select ? `<label class="pi-check"><input type="checkbox" data-pick="${esc(o.id)}" ${o.select.checked ? "checked" : ""} ${o.select.disabled ? "disabled" : ""} aria-label="Select ${esc(o.name)}"></label>` : ""}
      <${o.details ? `a href="${esc(o.href || "#")}" data-details="${esc(o.details)}"` : "div"} class="pi-img" ${o.details ? `aria-label="View ${esc(o.name)}"` : ""}>${img(o.image, o.name, o.emoji)}${o.badge ? `<span class="pi-badge">${esc(o.badge)}</span>` : ""}</${o.details ? "a" : "div"}>
      <div class="pi-body">
        <${nameTag} class="pi-name">${esc(o.name)}${o.sub ? `<span class="pi-sub tamil">${esc(o.sub)}</span>` : ""}</${nameEnd}>
        ${o.brand ? `<div class="pi-brand">${esc(o.brand)}</div>` : ""}
        ${o.desc ? `<p class="pi-desc">${esc(o.desc)}</p>` : ""}
        ${o.seller ? `<div class="pi-seller">🏪 ${esc(o.seller)}</div>` : ""}
        ${o.meta ? `<div class="pi-meta">${o.meta}</div>` : ""}
        ${o.extra || ""}
        ${o.price ? `<div class="pi-price">${o.price}</div>` : ""}
        ${o.action ? `<div class="pi-ctl">${o.action}</div>` : ""}
      </div></article>`;
  }
  const skeleton = (n) => container("", Array.from({ length: n || 6 }).map(() => `<div class="pi pi-skel" aria-hidden="true"><div class="pi-img"></div><div class="pi-body"><div class="skel-line"></div><div class="skel-line short"></div></div></div>`).join(""), "is-loading");
  const stockText = (stock) => stock > 0 ? (stock <= 5 ? `<span class="stock low">Only ${stock} left</span>` : `<span class="stock in">In stock</span>`) : `<span class="stock out">Out of stock</span>`;

  // ---------------------------------------------------------------- customer item
  const nameOf = (p, lang) => (lang === "ta" ? (p.ta || p.name) : p.name);
  function customerItem(p, opts) {
    opts = opts || {};
    const s = Store.get();
    const qty = s.cart[p.id] || 0;
    const out = !(p.stock > 0);
    const hasSizes = p.sizes && p.sizes.length;
    const curUnit = hasSizes ? Store.unitFor(p) : p.unit;
    const curPrice = hasSizes ? Store.priceFor(p) : p.price;
    const disc = !hasSizes && p.was && p.was > p.price ? Math.round((p.was - p.price) * 100 / p.was) : 0;
    const sizes = hasSizes ? `<div class="size-row" data-pid="${p.id}">${p.sizes.map((sz) =>
      `<button type="button" class="size-pill ${sz.unit === curUnit ? "active" : ""}" data-size="${esc(sz.unit)}" data-pid="${p.id}">${esc(sz.unit)}</button>`).join("")}</div>` : "";
    const control = out
      ? `<button class="btn btn-ghost btn-sm btn-block" disabled>Unavailable</button>`
      : qty > 0
        ? `<div class="incart"><div class="qty" data-id="${p.id}" role="group" aria-label="Quantity of ${esc(p.name)}"><button type="button" data-dec aria-label="Decrease quantity">−</button><span>${qty}</span><button type="button" data-inc aria-label="Increase quantity">+</button></div><span class="incart-tag">✓ In cart</span></div>`
        : `<button type="button" class="btn btn-primary btn-sm btn-block add-cart" data-add="${p.id}">${icons.cart} Add to Cart</button>`;
    return card({
      id: p.id, image: p.imageUrl, emoji: p.emoji, out, details: p.id, href: "#/product/" + encodeURIComponent(p.id),
      name: nameOf(p, s.lang), sub: s.lang === "both" && p.ta ? p.ta : "", brand: p.brand, desc: p.description || "",
      seller: opts.showSeller !== false ? (p.merchantName || (Store.merchantById(p.merchantId) || {}).name || "") : "", badge: disc ? disc + "% OFF" : "",
      meta: `${hasSizes ? "" : esc(p.unit || "")} ${stockText(p.stock)}`, extra: sizes,
      price: `<span class="price">${money(curPrice)}<span class="per-unit"> / ${esc(curUnit || "")}</span></span>${disc ? `<span class="was">${money(p.was)}</span><span class="pi-off">${disc}% off</span>` : ""}`,
      action: control });
  }
  // delegated click handling for cart controls inside a list container
  function bindCart(root, addFn) {
    root.addEventListener("click", (e) => {
      const size = e.target.closest("[data-size]");
      if (size) { Store.setSize(size.dataset.pid, size.dataset.size); return; }
      const add = e.target.closest("[data-add]");
      if (add) { addFn(add.dataset.add); return; }
      const q = e.target.closest(".qty");
      if (q) {
        const id = q.dataset.id;
        const r = e.target.closest("[data-inc]") ? Store.addToCart(id, 1) : e.target.closest("[data-dec]") ? Store.addToCart(id, -1) : "ok";
        if (r === "max") UI.toast("That's all we have in stock", "err");
      }
      const d = e.target.closest("[data-details]");
      if (d) { e.preventDefault(); Store.go("product", { id: d.dataset.details }); }
    });
  }

  return { mode, setMode, toggle, bindToggle, container, thumb, img, card, skeleton, stockText, customerItem, bindCart, onMode: (fn) => listeners.add(fn) };
})();
