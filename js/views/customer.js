/* ============================================================
   VAASAL — Customer view
   shop (nearby stores + products) · cart · checkout · order
   confirmation · placed · my orders (via OrdersPage/OrderDetail)
   ============================================================ */

window.CustomerView = (function () {
  const { icons, money, modal, toast, escapeHtml: esc } = UI;

  const RADII = [5, 10, 15, 25, 50];
  const draft = { owner: "", addressId: null,                 // checkout form memory (never persisted, never shared between users)
    upiApp: "gpay", upiId: "", utr: "", card: { number: "", expiry: "", cvv: "", name: "" } };
  let coStep = 1, paying = false;                              // checkout: 1 Delivery -> 2 Order details -> 3 Payment -> 4 Place order
  function resetDraft() {
    Object.assign(draft, { owner: "", addressId: null, upiApp: "gpay", upiId: "", utr: "", card: { number: "", expiry: "", cvv: "", name: "" } });
    coStep = 1; paying = false;
  }
  // Root cause of the "wrong customer name" bug: this form memory used to hold the PREVIOUS user's name and phone
  // after a sign-out / sign-in on the same browser. It is now cleared on every login / logout.
  window.addEventListener("vaasal:session", resetDraft);
  const UPI_APPS = [
    { id: "gpay", label: "Google Pay", logo: "assets/pay/gpay.svg" },
    { id: "phonepe", label: "PhonePe", logo: "assets/pay/phonepe.svg" },
    { id: "paytm", label: "Paytm", logo: "assets/pay/paytm.svg" },
    { id: "other", label: "Other UPI app", logo: "assets/pay/upi.svg" },
  ];
  const SAMPLE_HANDLES = ["okaxis", "ybl", "paytm", "oksbi", "okhdfcbank"];
  const sampleUpiIds = () => {
    const base = ((Store.get().auth.name || "customer").split(/\s+/)[0] || "customer").toLowerCase().replace(/[^a-z0-9]/g, "") || "customer";
    return SAMPLE_HANDLES.map((h) => base + "@" + h);
  };
  const UPI_RE = /^[A-Za-z0-9.\-_]{2,}@[A-Za-z][A-Za-z0-9.]{1,}$/;
  const luhn = (n) => { const d = n.replace(/\D/g, ""); if (d.length < 12) return false; let sum = 0;
    d.split("").reverse().forEach((c, i) => { let x = +c; if (i % 2) { x *= 2; if (x > 9) x -= 9; } sum += x; }); return sum % 10 === 0; };
  const cardOk = (c) => {
    if (!luhn(c.number)) return "Enter a valid card number";
    const m = /^(0[1-9]|1[0-2])\s*\/\s*(\d{2})$/.exec(c.expiry.trim());
    if (!m) return "Enter expiry as MM/YY";
    const now = new Date();
    if (2000 + +m[2] < now.getFullYear() || (2000 + +m[2] === now.getFullYear() && +m[1] < now.getMonth() + 1)) return "This card has expired";
    if (!/^\d{3,4}$/.test(c.cvv.trim())) return "Enter the 3 or 4 digit CVV";
    if (c.name.trim().length < 2) return "Enter the name on the card";
    return "";
  };
  function payDetails(code) {
    if (code === "card") {
      return `<div class="pay-detail" data-detail="card">
        <div class="field"><label for="cdNum">Card number</label><input id="cdNum" inputmode="numeric" autocomplete="cc-number" placeholder="4242 4242 4242 4242" maxlength="23" value="${esc(draft.card.number)}"></div>
        <div class="field-row3">
          <div class="field"><label for="cdExp">Expiry (MM/YY)</label><input id="cdExp" inputmode="numeric" autocomplete="cc-exp" placeholder="08/29" maxlength="5" value="${esc(draft.card.expiry)}"></div>
          <div class="field"><label for="cdCvv">CVV</label><input id="cdCvv" type="password" inputmode="numeric" autocomplete="cc-csc" placeholder="•••" maxlength="4" value="${esc(draft.card.cvv)}"></div>
          <div class="field"><label for="cdName">Name on card</label><input id="cdName" autocomplete="cc-name" value="${esc(draft.card.name)}"></div></div>
        <div class="field-hint">Test mode: use 4242 4242 4242 4242 with any future expiry and CVV. 4000 0000 0000 0002 simulates a decline. Card details are never stored.</div>
        <div class="field-err" data-err="card"></div></div>`;
    }
    if (code === "upi") {
      return `<div class="pay-detail" data-detail="upi">
        <div class="eyebrow" style="margin-bottom:8px">Choose your UPI app</div>
        <div class="upi-apps" role="radiogroup" aria-label="UPI app">${UPI_APPS.map((a) => `
          <label class="upi-app ${draft.upiApp === a.id ? "sel" : ""}"><input type="radio" name="upiapp" value="${a.id}" ${draft.upiApp === a.id ? "checked" : ""}>
            <img src="${a.logo}" alt=""><span>${esc(a.label)}</span></label>`).join("")}</div>
        <div class="field mt12"><label for="upiId">UPI ID</label><input id="upiId" autocomplete="off" placeholder="name@bank" value="${esc(draft.upiId)}"></div>
        <div class="field-hint" style="margin-bottom:6px">Sample UPI IDs: tap one to use it</div>
        <div class="chips">${sampleUpiIds().map((id) => `<button type="button" class="chip chip-btn ${draft.upiId === id ? "on" : ""}" data-sampleupi="${esc(id)}">${esc(id)}</button>`).join("")}</div>
        <div class="field-hint" style="margin-top:8px">Test mode: any valid-format UPI ID works and no money is charged.</div>
        <div class="field-err" data-err="upi"></div></div>`;
    }
    if (code === "qr") {
      // The store's QR / UPI ID are filled in by bindCheckout (needs the order amount from the server-side store record).
      return `<div class="pay-detail" data-detail="qr">
        <div id="qrPayInfo" class="upi-pay" aria-live="polite"><div class="muted">Loading the store's QR code…</div></div>
        <div class="field mt12"><label for="qrUtr">UPI reference number (UTR)</label>
          <input id="qrUtr" inputmode="text" maxlength="22" autocomplete="off" placeholder="e.g. 412345678901" value="${esc(draft.utr)}">
          <div class="field-hint">After paying, copy the transaction / UTR number from your payment app. The store checks it and confirms your payment.</div></div>
        <div class="field-err" data-err="qr"></div></div>`;
    }
    return "";
  }
  let svcCache = {};                                          // serviceability results

  function catName(id) {
    const c = VAASAL_SEED.CATEGORIES.find((x) => x.id === id);
    return c ? c.name : "all items";
  }
  const distText = (st) => {
    if (st.distanceKm != null) return st.distanceKm < 0.1 ? "Under 0.1 km" : st.distanceKm + " km away";
    if (st.match === "pincode") return "Same PIN code area";
    if (st.match === "area") return "Nearby area";
    return "In your delivery area";
  };

  function render() {
    const s = Store.get();
    switch (s.view) {
      case "orders": return OrdersPage.render();
      case "order": return OrderDetail.render();
      case "stores": return storesPage(s);
      case "checkout": return checkoutPage();
      case "confirm": return confirmPage();
      case "placed": return placedPage();
      case "search": case "categories": case "product": case "account": return SearchView.renderFor(s.view);
      case "addresses": case "addaddress": return AddressView.renderFor(s.view);
      default: return shopPage(s);
    }
  }

  // ------------------------------------------------------------ shop page
  function locationBar(s) {
    const a = Store.selectedAddress(), loc = s.loc, chk = s.addrCheck;
    return `<div class="loc-bar card">
      <div class="loc-main"><span class="loc-ico" aria-hidden="true">📍</span>
        <div><div class="loc-label">Delivering to${a ? " · " + esc(a.label) : ""}</div>
          <div class="loc-val">${a ? esc(a.line1) + (a.area ? ", " + esc(a.area) : "") + " – PIN " + esc(a.pincode) : "Select a delivery address"}</div>
          ${chk && chk.serviceable ? `<div class="muted" style="font-size:12px">${esc(chk.message)}</div>` : ""}</div></div>
      <div class="loc-actions">
        <label class="sr-only" for="radiusSel">Search radius</label>
        <select id="radiusSel" aria-label="Search radius">${RADII.map((r) => `<option value="${r}" ${r === loc.radius ? "selected" : ""}>Within ${r} km</option>`).join("")}</select>
        <button class="btn btn-ghost btn-sm" id="locChange">Change address</button>
      </div></div>`;
  }
  function storeCards(s) {
    const n = s.nearby;
    if (n.loading) return UI.skeleton(3);
    if (n.error) return `<div class="alert alert-danger">${esc(n.error)} <button class="btn btn-ghost btn-sm" id="retryStores">Retry</button></div>`;
    if (!s.loc.pincode && s.loc.lat == null) {
      return `<div class="card card-pad"><div class="empty" style="padding:30px 10px"><div class="big">📍</div><h3>Where should we deliver?</h3>
        <p>Add your PIN code to see stores that deliver to you.</p>
        <button class="btn btn-primary mt16" id="locChange2">Set delivery location</button></div></div>`;
    }
    if (!n.stores.length) {
      return `<div class="card card-pad"><div class="empty" style="padding:30px 10px"><div class="big">🏪</div><h3>No stores in this area yet</h3>
        <p>${esc(n.message || "No stores found nearby.")}</p>
        <div class="row wrap-gap mt16" style="justify-content:center">
          ${s.loc.radius < 50 ? `<button class="btn btn-primary" id="widen">Search within ${s.loc.radius < 25 ? 25 : 50} km</button>` : ""}
          <button class="btn btn-ghost" id="locChange2">Try another PIN code</button></div></div></div>`;
    }
    return `<div class="store-grid">${n.stores.map((st) => {
      const active = s.shop === st.id;
      const initials = st.name.split(" ").slice(0, 2).map((w) => w[0]).join("");
      const fav = s.auth.favoriteShop === st.id;
      const disabled = !st.available;
      return `<div class="store-card ${active ? "active" : ""} ${disabled ? "is-off" : ""} ${fav ? "fav" : ""}" data-store="${esc(st.id)}">
        <div class="store-card-top">
          ${st.logoUrl ? `<img class="store-avatar img" src="${esc(st.logoUrl)}" alt="">` : `<span class="store-avatar">${esc(initials)}</span>`}
          <div class="row center" style="gap:6px"><span class="store-rating">⭐ ${st.rating}</span>
            <button class="fav-btn ${fav ? "on" : ""}" data-fav="${esc(st.id)}" aria-label="${fav ? "Remove favourite" : "Save as favourite"}">${fav ? "★" : "☆"}</button></div></div>
        <div class="store-name">${esc(st.name)}${fav ? ` <span class="fav-chip">Favourite</span>` : ""}</div>
        <div class="store-area">📍 ${esc(st.area || "")}${st.pincode ? " · " + esc(st.pincode) : ""}</div>
        <div class="store-dist">${esc(distText(st))}</div>
        <div class="store-meta">
          <span class="avail ${disabled ? "off" : "on"}">${disabled ? esc(st.note || "Unavailable") : "● Open"}</span>
          <span>${st.itemCount} item${st.itemCount === 1 ? "" : "s"}</span>
          ${st.pickupEnabled ? `<span>🏬 Pickup</span>` : ""}
          ${st.deliveryEta ? `<span>🕒 ${esc(st.deliveryEta)}</span>` : ""}</div>
        ${!disabled && !st.serviceable ? `<div class="muted" style="font-size:12px;margin-top:4px">${esc(st.note)}</div>` : ""}
        <button class="btn ${active ? "btn-primary" : "btn-outline"} btn-sm btn-block mt8" data-store="${esc(st.id)}" ${disabled ? "disabled" : ""}>
          ${active ? "Selected ✓" : disabled ? "Unavailable" : "Shop this store"}</button></div>`;
    }).join("")}</div>`;
  }

  // Select Store screen: shown after login and again only via "Change store".
  function storesPage(s) {
    const hasChoice = s.storeChosen && s.shop && Store.storeInfo(s.shop);
    return `<section class="page"><div class="wrap">
      <div class="shop-hero">
        <div><div class="eyebrow">Hello, ${esc((s.auth.name || "").split(" ")[0])}</div>
          <h1>Choose your store</h1>
          <p class="tamil">மளிகை உங்கள் வாசலுக்கு</p></div>
        <div class="hero-points"><span>✓ Free delivery on bigger baskets</span><span>✓ Pay on delivery or UPI</span><span>✓ Tamil &amp; English names</span></div>
      </div>
      ${locationBar(s)}
      <div class="sec-head" id="stores" style="margin-top:26px"><div><div class="eyebrow">Stores near you</div>
        <h2>${s.nearby.stores.length ? "Select a store to start shopping" : "Nearby stores"}</h2>
        <p class="soft">${s.nearby.stores.length ? `Showing stores within ${s.loc.radius} km, nearest first.` : "We show stores that deliver to your area."}</p></div>
        ${hasChoice ? `<button class="btn btn-ghost btn-sm" id="backToShop">← Back to ${esc(Store.storeInfo(s.shop).name)}</button>` : ""}</div>
      ${storeCards(s)}
    </div></section>`;
  }

  // Product Selection screen for the store the customer already picked.
  function shopPage(s) {
    const cats = VAASAL_SEED.CATEGORIES;
    const sel = s.shop ? Store.storeInfo(s.shop) : null;
    const m = s.shop ? Store.merchantById(s.shop) : null;
    const catChips = cats.map((c) => `
      <div class="cat-chip ${s.category === c.id ? "active" : ""}" data-cat="${c.id}" role="button" tabindex="0">
        <span class="emoji">${c.emoji}</span><span>${c.name}<br><small class="tamil">${c.ta}</small></span></div>`).join("");

    return `<section class="page"><div class="wrap">
      ${storeBanner(sel, m)}
      <div class="sec-head category-head"><div><div class="eyebrow">Shop by category</div><h2>What do you need today?</h2></div>
        <div class="row center wrap-gap" style="gap:10px">
          <div class="searchbar">${icons.search}
            <input id="searchInput" placeholder="Search in ${esc(catName(s.category))}…" value="${esc(s.search)}" aria-label="Search products" />
            <button id="searchClear" class="search-clear ${s.search ? "" : "hidden"}" aria-label="Clear search">${icons.close}</button></div>
          <div class="segmented" id="langSw" role="group" aria-label="Product name language">
            <button data-lang="en" class="${s.lang === "en" ? "active" : ""}">EN</button>
            <button data-lang="ta" class="${s.lang === "ta" ? "active" : ""}">தமிழ்</button>
            <button data-lang="both" class="${s.lang === "both" ? "active" : ""}">Both</button></div></div></div>
      <div class="cat-strip">${catChips}</div>
      <div class="list-toolbar shop-toolbar"><div class="muted" id="resultCount"></div>${ProductList.toggle()}</div>
      ${ProductList.container("productGrid", "")}
    </div></section>
    <div id="cartBar"></div>`;
  }

  function storeBanner(st, m) {
    if (!m) return "";
    return `<div class="card card-pad store-banner"><div class="row center between wrap-gap">
      <div class="row center" style="gap:14px">
        ${m.logoUrl ? `<img class="store-logo" src="${esc(m.logoUrl)}" alt="">` : `<div class="store-ico">🏪</div>`}
        <div><div class="eyebrow">Shopping from</div>
          <div style="font-family:var(--font-brand);font-size:20px;color:var(--green-800)">${esc(m.name)}</div>
          <div class="muted" style="font-size:13px">${esc(m.address || m.area)}${st ? " · " + esc(distText(st)) : ""} · ⭐ ${m.rating}${m.deliveryEta ? " · 🕒 " + esc(m.deliveryEta) : ""}</div></div></div>
      <div class="row center wrap-gap" style="gap:12px">
        <div class="muted" style="font-size:13px">Delivery ${m.deliveryFee ? money(m.deliveryFee) : "free"}${m.freeDeliveryAbove ? " · free above " + money(m.freeDeliveryAbove) : ""}</div>
        <button class="btn btn-outline btn-sm" id="changeStore">⇄ Change store</button></div></div>
      <div id="offerBanner">${offerBanner(m.id)}</div></div>`;
  }
  // Preferred Customer offer of this store for the signed-in customer (GET /api/offers)
  function offerBanner(mid) {
    const o = Store.get().offers[mid];
    return o && o.preferred ? `<div class="offer-banner" role="status">⭐ <span>You're a Preferred Customer here: <b>${CRViews.pct(o.preferred_pct)} off</b> your items, applied at checkout.</span></div>` : "";
  }
  function loadOffersFor(root, mid) {
    Store.loadOffers(mid).then(() => {
      const b = root.querySelector("#offerBanner");
      if (b) b.innerHTML = offerBanner(mid);
    });
  }

  // -------------------------------------------------------- product card
  function nameBlock(p, lang) {
    if (lang === "ta") return `<div class="pname tamil">${esc(p.ta || p.name)}</div>`;
    if (lang === "en") return `<div class="pname">${esc(p.name)}</div>`;
    return `<div class="pname">${esc(p.name)}</div><div class="pta tamil">${esc(p.ta)}</div>`;
  }
  const productCard = (p) => ProductList.customerItem(p, { showSeller: false });
  function productList() {
    const s = Store.get();
    let list = s.products.filter((p) => p.merchantId === s.shop);
    if (s.category !== "all") list = list.filter((p) => p.category === s.category);
    if (s.search.trim()) {
      const terms = s.search.toLowerCase().split(/\s+/).filter(Boolean);
      const hay = (p) => [p.name, p.ta, p.category, p.keywords || "", p.unit || "", (p.sizes || []).map((z) => z.unit).join(" ")].join(" ").toLowerCase();
      list = list.filter((p) => { const h = hay(p); return terms.every((t) => h.includes(t)); });
    }
    return list;
  }

  function renderProducts() {
    const s = Store.get();
    renderCartBar();
    if (["search", "product"].includes(s.view)) { SearchView.refresh(); return; }
    const grid = document.getElementById("productGrid");
    if (!grid || s.view !== "shop") return;
    const list = productList();
    const rc = document.getElementById("resultCount");
    if (rc) rc.textContent = `${list.length} item${list.length === 1 ? "" : "s"}`;
    if (!list.length) {
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><div class="big">🧺</div><h3>No items found</h3>
        <p>Try a different category or search.</p></div>`;
      return;
    }
    grid.innerHTML = list.map(productCard).join("");
  }

  // sticky "go to cart" bar (next ordering step)
  function renderCartBar() {
    const bar = document.getElementById("cartBar");
    if (!bar) return;
    const s = Store.get();
    if (!["shop", "search", "categories", "product"].includes(s.view)) { bar.innerHTML = ""; return; }
    const n = Store.cartCount();
    if (!n) { bar.innerHTML = ""; return; }
    bar.innerHTML = `<div class="cart-bar" role="region" aria-label="Cart summary">
      <div><b>${n} item${n === 1 ? "" : "s"}</b> · ${money(Store.cartSubtotal())}</div>
      <div class="row" style="gap:8px"><button class="btn btn-ghost btn-sm" id="cbView">View cart</button>
      <button class="btn btn-gold btn-sm" id="cbCheckout">Checkout →</button></div></div>`;
    bar.querySelector("#cbView").onclick = openCart;
    bar.querySelector("#cbCheckout").onclick = () => Store.go("checkout");
  }

  // adding with the one-store-per-order rule
  async function addProduct(id) {
    let r = Store.addToCart(id, 1);
    if (r === "conflict") {
      const cm = Store.merchantById(Store.cartMerchantId());
      const ok = await UI.confirmDialog({ title: "Start a new cart?",
        message: `Your cart has items from <b>${esc(cm ? cm.name : "another store")}</b>. Orders are placed with one store at a time. Clear the cart and add this item?`,
        confirmText: "Clear cart & add" });
      if (!ok) return;
      Store.clearCart();
      r = Store.addToCart(id, 1);
    }
    const p = Store.get().products.find((x) => x.id === id);
    if (r === "ok") toast(`${p ? p.name : "Item"} added to cart`, "gold");
    else if (r === "max") toast("That's all we have in stock", "err");
    else if (r === "soldout") toast("This item is out of stock", "err");
  }

  // ------------------------------------------------------------ locations
  function locationModal() {
    const s = Store.get();
    const body = UI.el(`<div>
      <div class="field"><label for="locPin">PIN code</label>
        <input id="locPin" inputmode="numeric" maxlength="6" placeholder="e.g. 600017" value="${esc(s.loc.pincode || "")}" autocomplete="postal-code">
        <div class="field-hint" id="locHint"></div><div class="field-err" id="locErr"></div></div>
      ${s.addresses.length ? `<div class="eyebrow" style="margin:8px 0">Or use a saved address</div>
        <div class="chips">${s.addresses.map((a) => `<button type="button" class="chip chip-btn" data-addrpin="${esc(a.pincode)}" data-lat="${a.lat ?? ""}" data-lng="${a.lng ?? ""}">${esc(a.label)} · ${esc(a.pincode)}</button>`).join("")}</div>` : ""}
      <div class="divider-or"><span>or</span></div>
      <button type="button" class="btn btn-ghost btn-block" id="geoLoc">📍 Use my current location</button></div>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-apply>Show stores</button></div>`);
    const mod = modal({ title: "Delivery location", body, footer: foot });
    const pin = body.querySelector("#locPin"), err = body.querySelector("#locErr"), hint = body.querySelector("#locHint");
    pin.oninput = UI.debounce(async () => {
      pin.value = pin.value.replace(/\D/g, "").slice(0, 6); err.textContent = ""; hint.textContent = "";
      if (pin.value.length === 6) {
        try { const r = await Api.pincode(pin.value); hint.textContent = r.known ? `${r.area}, ${r.city}` : "Area not in our directory. We'll match stores by PIN code."; } catch (e) {}
      }
    }, 250);
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-apply]").onclick = async (ev) => {
      if (!UI.isPin(pin.value)) { err.textContent = "Enter a valid 6-digit PIN code"; return; }
      await UI.busy(ev.currentTarget, () => Store.setLocation({ pincode: pin.value }), "Finding stores…");
      mod.close();
    };
    body.querySelectorAll("[data-addrpin]").forEach((b) => b.onclick = async () => {
      mod.close();
      await Store.setLocation({ pincode: b.dataset.addrpin, lat: b.dataset.lat ? +b.dataset.lat : null, lng: b.dataset.lng ? +b.dataset.lng : null });
    });
    body.querySelector("#geoLoc").onclick = (ev) => {
      if (!navigator.geolocation) return toast("Location is not available in this browser", "err");
      UI.busy(ev.currentTarget, () => new Promise((resolve) => {
        navigator.geolocation.getCurrentPosition(async (pos) => {
          mod.close();
          await Store.setLocation({ lat: +pos.coords.latitude.toFixed(6), lng: +pos.coords.longitude.toFixed(6) });
          resolve();
        }, () => { err.textContent = "Couldn't get your location. Enter your PIN code instead."; resolve(); }, { timeout: 8000 });
      }), "Locating…");
    };
    setTimeout(() => pin.focus(), 50);
  }

  // ----------------------------------------------------------- shop bind
  function bindShop(root) {
    root.querySelectorAll("[data-cat]").forEach((c) => {
      const go = () => Store.set({ category: c.dataset.cat });
      c.onclick = go; c.onkeydown = (e) => { if (e.key === "Enter") go(); };
    });
    const si = root.querySelector("#searchInput"), clearBtn = root.querySelector("#searchClear");
    const syncClear = () => { if (clearBtn) clearBtn.classList.toggle("hidden", !Store.get().search); };
    if (si) si.oninput = (e) => { Store.get().search = e.target.value; syncClear(); renderProducts(); };
    if (clearBtn) clearBtn.onclick = () => { Store.get().search = ""; if (si) { si.value = ""; si.focus(); } syncClear(); renderProducts(); };
    const lang = root.querySelector("#langSw");
    if (lang) lang.onclick = (e) => { const b = e.target.closest("[data-lang]"); if (b) Store.setLang(b.dataset.lang); };

    const cs = root.querySelector("#changeStore"); if (cs) cs.onclick = () => Store.changeStore();
    const bk = root.querySelector("#backToShop"); if (bk) bk.onclick = () => Store.go("shop");
    root.querySelectorAll("[data-fav]").forEach((b) => b.onclick = (e) => { e.stopPropagation(); toggleFavorite(b.dataset.fav); });
    root.querySelectorAll("[data-store]").forEach((c) => c.onclick = (e) => {
      e.stopPropagation();   // the card and its button both carry data-store
      if (e.target.closest("[data-fav]") || c.disabled) return;
      const st = Store.storeInfo(c.dataset.store);
      if (st && !st.available) return toast(st.note || "This store is unavailable right now", "err");
      Store.selectShop(c.dataset.store); announceStore(c.dataset.store);   // → Product Selection
    });
    const rs = root.querySelector("#radiusSel");
    if (rs) rs.onchange = (e) => Store.setRadius(+e.target.value);
    ["#locChange", "#locChange2"].forEach((id) => { const b = root.querySelector(id); if (b) b.onclick = () => Store.go("addresses"); });
    const wd = root.querySelector("#widen"); if (wd) wd.onclick = () => Store.setRadius(Store.get().loc.radius < 25 ? 25 : 50);
    const rt = root.querySelector("#retryStores"); if (rt) rt.onclick = () => Store.reloadNearby();
    bindProductGrid(root);
    ProductList.bindToggle(root, () => renderProducts());
    renderCartBar();
  }
  function announceStore(id) {
    const m = Store.merchantById(id);
    if (m) toast("Shopping from " + m.name, "gold");
  }
  async function toggleFavorite(merchantId) {
    const s = Store.get();
    const next = s.auth.favoriteShop === merchantId ? "" : merchantId;
    try {
      await Store.setFavoriteShop(next);
      const m = Store.merchantById(merchantId);
      toast(next ? `${m ? m.name : "Store"} saved as favourite ★` : "Favourite removed", next ? "gold" : undefined);
    } catch (e) { toast(e.message || "Could not update favourite", "err"); }
  }

  function bindProductGrid(root) {
    const grid = root.querySelector("#productGrid") || document.getElementById("productGrid");
    if (!grid) return;
    grid.onclick = (e) => {
      const det = e.target.closest("[data-details]");
      if (det) { e.preventDefault(); Store.go("product", { id: det.dataset.details }); return; }
      const size = e.target.closest("[data-size]");
      if (size) { Store.setSize(size.dataset.pid, size.dataset.size); return; }
      const add = e.target.closest("[data-add]");
      if (add) { addProduct(add.dataset.add); return; }
      const q = e.target.closest(".qty");
      if (q) {
        const id = q.dataset.id;
        const r = e.target.closest("[data-inc]") ? Store.addToCart(id, 1) : e.target.closest("[data-dec]") ? Store.addToCart(id, -1) : "ok";
        if (r === "max") toast("That's all we have in stock", "err");
      }
    };
  }

  // ----------------------------------------------------------- cart drawer
  function openCart() {
    let scrim = document.querySelector(".drawer-scrim");
    if (!scrim) {
      scrim = document.createElement("div");
      scrim.className = "drawer-scrim";
      scrim.innerHTML = `<aside class="drawer" role="dialog" aria-label="Cart"></aside>`;
      document.body.appendChild(scrim);
      scrim.addEventListener("click", (e) => { if (e.target === scrim) closeCart(); });
    }
    renderCart();
    requestAnimationFrame(() => { scrim.classList.add("open"); scrim.querySelector(".drawer").classList.add("open"); });
  }
  function closeCart() {
    const scrim = document.querySelector(".drawer-scrim");
    if (!scrim) return;
    scrim.querySelector(".drawer").classList.remove("open");
    scrim.classList.remove("open");
    setTimeout(() => scrim.remove(), 260);
  }

  function summaryRows(q, coupon) {
    return `<div class="summary-row"><span>Subtotal</span><span>${money(q.subtotal)}</span></div>
      ${q.discount ? `<div class="summary-row discount"><span>Coupon ${esc(coupon)} (10%)</span><span>− ${money(q.discount)}</span></div>` : ""}
      ${q.preferred ? `<div class="summary-row discount preferred"><span>⭐ Preferred Customer (${CRViews.pct(q.preferredPct)})</span><span>− ${money(q.preferred)}</span></div>` : ""}
      ${q.tax ? `<div class="summary-row"><span>Taxes (GST)</span><span>${money(q.tax)}</span></div>` : ""}
      <div class="summary-row"><span>${q.pickup ? "Store pickup" : "Delivery charges"}</span><span>${q.delivery ? money(q.delivery) : (q.pickup ? "No charge" : "FREE")}</span></div>
      ${q.convenience ? `<div class="summary-row"><span>Convenience fee</span><span>${money(q.convenience)}</span></div>` : ""}`;
  }

  function renderCart() {
    const drawer = document.querySelector(".drawer");
    if (!drawer) return;
    const q = Store.quote();
    const coupon = Store.get().coupon;
    const lines = q.items.length ? q.items.map(({ product: p, qty, unit, price }) => `
      <div class="cart-line">
        <div class="ci">${UI.productThumb(p, "pimg-s")}</div>
        <div class="grow"><div class="cn">${esc(p.name)}</div>
          <div class="cm tamil">${esc(p.ta)}</div><div class="cm">${esc(unit)} · ${money(price)}</div></div>
        <div class="qty" data-id="${p.id}"><button data-dec aria-label="Decrease">−</button><span>${qty}</span><button data-inc aria-label="Increase">+</button></div>
      </div>`).join("") : `<div class="empty"><div class="big">🛒</div><h3>Your cart is empty</h3><p>Add some groceries to get started.</p></div>`;
    const couponBlock = coupon
      ? `<div class="coupon-applied"><span>🏷️ <b>${esc(coupon)}</b> applied · 10% off</span><button data-coupon-clear>Remove</button></div>`
      : `<div class="coupon-input"><input id="couponInput" placeholder="Coupon code (try SAVE10)" aria-label="Coupon code" /><button class="btn btn-ghost btn-sm" data-coupon-apply>Apply</button></div>`;
    drawer.innerHTML = `
      <div class="drawer-head"><div><h3>Your Cart</h3>${q.merchant ? `<div class="muted" style="font-size:12px">from ${esc(q.merchant.name)}</div>` : ""}</div>
        <button class="x-btn" data-close aria-label="Close cart">${icons.close}</button></div>
      <div class="drawer-body">${lines}</div>
      ${q.items.length ? `<div class="drawer-foot">${couponBlock}${summaryRows(q, coupon)}
        <div class="summary-row total"><span>Total</span><span>${money(q.total)}</span></div>
        <button class="btn btn-primary btn-block mt12" data-checkout>${icons.bolt} Checkout · ${money(q.total)}</button>
        <button class="btn btn-ghost btn-block mt8" data-continue>Continue shopping</button></div>` : ""}`;
    drawer.querySelector("[data-close]").onclick = closeCart;
    const ap = drawer.querySelector("[data-coupon-apply]");
    if (ap) ap.onclick = () => {
      if (Store.applyCoupon(drawer.querySelector("#couponInput").value)) toast("Coupon applied · 10% off", "gold");
      else toast("Invalid coupon code", "err");
    };
    const cc = drawer.querySelector("[data-coupon-clear]"); if (cc) cc.onclick = () => { Store.clearCoupon(); toast("Coupon removed"); };
    drawer.querySelector(".drawer-body").onclick = (e) => {
      const qq = e.target.closest(".qty"); if (!qq) return;
      const r = e.target.closest("[data-inc]") ? Store.addToCart(qq.dataset.id, 1) : Store.addToCart(qq.dataset.id, -1);
      if (r === "max") toast("That's all we have in stock", "err");
      renderCart();
    };
    const co = drawer.querySelector("[data-checkout]"); if (co) co.onclick = () => { closeCart(); Store.go("checkout"); };
    const cs = drawer.querySelector("[data-continue]"); if (cs) cs.onclick = () => { closeCart(); if (Store.get().view !== "shop") Store.go("shop"); };
  }
  function renderCartIfOpen() { if (document.querySelector(".drawer.open")) renderCart(); }

  // -------------------------------------------------------------- checkout
  function selectedAddress() {
    const s = Store.get();
    return s.addresses.find((a) => a.id === (draft.addressId || s.checkout.addressId))
      || s.addresses.find((a) => a.id === s.selectedAddressId) || s.addresses.find((a) => a.isDefault) || s.addresses[0] || null;
  }
  function emptyCart(title, msg) {
    return `<section class="page"><div class="wrap"><div class="card card-pad"><div class="empty"><div class="big">🛒</div>
      <h3>${title}</h3><p>${msg}</p><button class="btn btn-primary mt16" data-backshop>Browse stores</button></div></div></div></section>`;
  }
  function stepper(step) {
    const steps = ["Delivery", "Order details", "Payment", "Place order"];
    return `<ol class="steps" aria-label="Checkout progress">${steps.map((t, i) => `<li class="${i + 1 < step ? "done" : i + 1 === step ? "cur" : ""}"><span>${i + 1 < step ? "✓" : i + 1}</span>${t}</li>`).join("")}</ol>`;
  }
  function itemsSummary(q) {
    return q.items.map(({ product: p, qty, unit, price }) => `
      <div class="sum-line"><div class="sum-thumb">${UI.productThumb(p, "pimg-s")}</div>
        <div class="grow"><div class="cn">${esc(p.name)}</div><div class="cm">${esc(unit)} · ${qty} × ${money(price)}</div></div>
        <b>${money(price * qty)}</b></div>`).join("");
  }

  function pickupCard(m) {
    if (!m) return "";
    return `<div class="card card-pad co-sec"><h3>3 · Pick up from</h3>
      <div class="pickup-box"><div class="fw800" style="font-size:16px">🏬 ${esc(m.name)}</div>
        <div class="soft">${esc(m.address || m.area)}${m.pincode ? " – " + esc(m.pincode) : ""}</div>
        ${m.phone ? `<div class="muted" style="font-size:13px">📞 ${esc(m.phone)}</div>` : ""}
        <div class="muted" style="font-size:12px;margin-top:6px">We'll notify you when your order is ready to collect. Bring your order number.</div></div></div>`;
  }

  function checkoutPage() {
    const s = Store.get();
    const q = Store.quote();
    if (!q.items.length) return emptyCart("Your cart is empty", "Add items from a store to check out.");
    if (draft.owner !== s.auth.email) { resetDraft(); draft.owner = s.auth.email; }
    const addr = selectedAddress();
    const methods = s.checkout.methods;
    const canPickup = !!(q.merchant && q.merchant.pickupEnabled);
    if (coStep > 1 && !q.pickup && !addr) coStep = 1;
    if (coStep > 3 && !s.checkout.payment) coStep = 3;
    const pm = methods.find((m) => m.code === s.checkout.payment);
    const addrLine = (a) => `${esc(a.line1)}${a.landmark ? " (" + esc(a.landmark) + ")" : ""}${a.area ? ", " + esc(a.area) : ""}${a.city ? ", " + esc(a.city) : ""}${a.state ? ", " + esc(a.state) : ""} – ${esc(a.pincode)}`;
    // the customer is ALWAYS the signed-in profile (never editable here, never taken from the browser)
    const custBox = `<div class="cust-box"><div class="kv"><span>Name</span><b>${esc(s.auth.name)}</b></div>
      <div class="kv"><span>Mobile</span><b>${esc(s.auth.phone || (addr && addr.phone) || "–")}</b></div>
      <div class="kv"><span>Email</span><b>${esc(s.auth.email)}</b></div></div>`;
    const addrCards = s.addresses.map((a) => `
      <label class="addr-card ${addr && addr.id === a.id ? "sel" : ""}">
        <input type="radio" name="addr" value="${a.id}" ${addr && addr.id === a.id ? "checked" : ""}>
        <div class="grow"><div class="fw800">${esc(a.label)} ${a.isDefault ? `<span class="fav-chip">Default</span>` : ""}</div>
          <div class="soft">${esc(a.name)}${a.phone ? " · " + esc(a.phone) : ""}</div>
          <div class="muted" style="font-size:13px">${addrLine(a)}</div></div>
        <div class="addr-actions"><button type="button" class="btn btn-ghost btn-sm" data-editaddr="${a.id}">Edit</button></div>
      </label>`).join("");
    const payCards = methods.length ? methods.map((m) => `
      <label class="pay-card ${s.checkout.payment === m.code ? "sel" : ""}">
        <input type="radio" name="pay" value="${esc(m.code)}" ${s.checkout.payment === m.code ? "checked" : ""}>
        <img src="${esc(m.logo)}" alt="${esc(m.label)}" loading="lazy">
        <div class="grow"><div class="fw800">${esc(m.label)}</div><div class="muted" style="font-size:12px">${esc(m.description)}</div>${m.note ? `<div class="muted" style="font-size:11px">${esc(m.note)}</div>` : ""}</div>
        <span class="pay-check" aria-hidden="true">✓</span></label>
      ${s.checkout.payment === m.code ? payDetails(m.code) : ""}`).join("")
      : UI.skeleton(2);
    const done = (n, label, html) => `<div class="card card-pad co-sec co-done"><div class="row between center wrap-gap"><div><h3>${n} · ${label}</h3>${html}</div>
      <button type="button" class="btn btn-ghost btn-sm" data-step="${n}">Change</button></div></div>`;

    // ---- Step 1: delivery information
    const sec1 = coStep > 1 ? done(1, "Delivery information", `${custBox}
        ${q.pickup ? `<div class="kv"><span>Receive by</span><b>🏬 Store pickup · ${esc(q.merchant.address || q.merchant.area)}</b></div>`
          : `<div class="kv"><span>Deliver to</span><b>${esc(addr.label)} · ${esc(addr.name)}<br><span class="muted" style="font-weight:500">${addrLine(addr)}</span></b></div>`}`) : `
      <div class="card card-pad co-sec"><h3>1 · Delivery information</h3>
        ${custBox}
        <div class="method-grid mt12" role="radiogroup" aria-label="Delivery method">
          <label class="method-card ${!q.pickup ? "sel" : ""}"><input type="radio" name="dm" value="delivery" ${!q.pickup ? "checked" : ""}>
            <span class="m-ico" aria-hidden="true">🛵</span><span><b>Home delivery</b><small>${q.merchant && q.merchant.deliveryEta ? esc(q.merchant.deliveryEta) : "To your address"}${q.delivery || q.pickup ? "" : " · free"}</small></span></label>
          <label class="method-card ${q.pickup ? "sel" : ""} ${canPickup ? "" : "off"}"><input type="radio" name="dm" value="pickup" ${q.pickup ? "checked" : ""} ${canPickup ? "" : "disabled"}>
            <span class="m-ico" aria-hidden="true">🏬</span><span><b>Store pickup</b><small>${canPickup ? "Collect from the store · no delivery charge" : "Not offered by this store"}</small></span></label></div>
        ${q.pickup ? pickupCard(q.merchant).replace("3 · Pick up from", "Pick up from") : `
        <div class="row between center wrap-gap mt16"><b>Delivery address</b>
          <span><button type="button" class="btn btn-ghost btn-sm" id="manageAddr">Manage addresses</button> <button type="button" class="btn btn-outline btn-sm" id="addAddr">${icons.plus} Add new address</button></span></div>
        <div class="addr-list" id="addrList">${addrCards}</div>
        <div id="svcBanner" class="svc-banner" role="status"></div><div class="field-err" data-err="addr"></div>`}
        <div class="co-next"><button type="button" class="btn btn-primary btn-block" id="toPayment">Continue to payment →</button>
          <button type="button" class="btn btn-ghost btn-block mt8" id="editCart">Edit cart</button></div></div>`;

    // ---- Step 2: order details (review items, address and totals)
    const sec2 = coStep < 2 ? "" : coStep > 2 ? done(2, "Order details", `
        <div class="kv"><span>Store</span><b>${q.merchant ? esc(q.merchant.name) : ""}</b></div>
        <div class="kv"><span>Items</span><b>${q.count} item${q.count === 1 ? "" : "s"}</b></div>
        <div class="kv"><span>Grand total</span><b>${money(q.total)}</b></div>`) : `
      <div class="card card-pad co-sec"><h3>2 · Order details</h3>
        <div class="eyebrow">Customer</div>${custBox}
        <div class="kv"><span>${q.pickup ? "Pick up from" : "Delivery address"}</span><b>${q.pickup ? esc(q.merchant.address || q.merchant.area) : addrLine(addr)}</b></div>
        ${q.pickup ? "" : `<div class="kv"><span>PIN code</span><b>${esc(addr.pincode)}</b></div>`}
        <div class="kv"><span>Store</span><b>${q.merchant ? esc(q.merchant.name) : ""}</b></div>
        ${!q.pickup && q.merchant && q.merchant.deliveryEta ? `<div class="kv"><span>Estimated delivery</span><b>${esc(q.merchant.deliveryEta)}</b></div>` : ""}
        <div class="eyebrow" style="margin-top:14px">Items</div>${itemsSummary(q)}
        <hr class="sep">
        ${summaryRows(q, s.coupon)}
        <div class="pay-total"><span>Grand total</span><b>${money(q.total)}</b></div>
        ${q.discount || q.preferred ? `<div class="savings-note">🎉 You save ${money(q.discount + q.preferred)}</div>` : ""}
        <div class="row wrap-gap mt12"><button type="button" class="btn btn-ghost btn-sm" data-step="1">Change delivery</button><button type="button" class="btn btn-ghost btn-sm" id="modCart">Edit cart</button></div>
        <div class="co-next"><button type="button" class="btn btn-primary btn-block" id="toPay2">Continue to payment →</button>
          <button type="button" class="btn btn-ghost btn-block mt8" data-step="1">← Back to delivery</button></div></div>`;

    // ---- Step 3: payment method (nothing is charged here)
    const sec3 = coStep < 3 ? "" : coStep > 3 ? done(3, "Payment method", `<div class="kv"><span>Pay with</span><b class="row center" style="gap:8px">${pm ? `<img class="pay-mini" src="${esc(pm.logo)}" alt="">${esc(pm.label)}` : "–"}</b></div>
        ${pm && pm.code === "card" ? `<div class="kv"><span>Card</span><b>···· ${esc(draft.card.number.replace(/\D/g, "").slice(-4))}</b></div>` : ""}
        ${pm && pm.code === "upi" ? `<div class="kv"><span>UPI</span><b>${esc((UPI_APPS.find((x) => x.id === draft.upiApp) || {}).label || "")} · ${esc(draft.upiId)}</b></div>` : ""}
        ${pm && pm.code === "qr" ? `<div class="kv"><span>UPI reference</span><b>${esc(draft.utr)}</b></div>` : ""}`) : `
      <div class="card card-pad co-sec"><h3>3 · Payment method</h3>
        <p class="muted" style="font-size:13px;margin-bottom:10px">Choose how you'd like to pay. Nothing is charged until you place the order.</p>
        <div class="pay-list" id="payList" role="radiogroup" aria-label="Payment method">${payCards}</div>
        <div class="field-err" data-err="pay"></div>
        <div class="co-next"><button type="button" class="btn btn-primary btn-block" id="toPlace" ${methods.length ? "" : "disabled"}>Continue to place order →</button>
          <button type="button" class="btn btn-ghost btn-block mt8" data-step="2">← Back to order details</button></div></div>`;

    // ---- Step 4: place the order (always the very last thing on the page)
    const sec4 = coStep < 4 ? "" : `
      <div class="card card-pad co-sec co-final"><h3>4 · Place order</h3>
        <div class="kv"><span>Grand total</span><b>${money(q.total)}</b></div>
        <div class="row wrap-gap mt12"><button type="button" class="btn btn-ghost btn-sm" data-step="2">Review order</button><button type="button" class="btn btn-ghost btn-sm" data-step="3">Change payment</button></div>
        <div class="field-err" id="payErr" role="alert"></div>
        <button type="button" class="btn btn-primary btn-block btn-lg mt12" id="payNow">${icons.check} ${payLabel(pm, q)}</button>
        <p class="muted" style="font-size:12px;text-align:center;margin-top:8px">${pm && pm.code === "cod" ? "You pay in cash when the order arrives." : pm && pm.code === "qr" ? "The store confirms your payment after checking your UPI reference." : "Your payment is processed securely. Please don't close this page."}</p>
      </div>`;
    return `<section class="page"><div class="wrap co-flow">
      ${stepper(coStep)}
      ${sec1}${sec2}${sec3}${sec4}
    </div></section>`;
  }
  const payLabel = (pm, q) => (!pm || pm.kind === "offline" || pm.code === "qr" ? "Place Order" : "Pay Now") + " · " + money(q.total);
  function validatePayment(root) {
    const set = (k, m) => { const e = root.querySelector(`[data-err="${k}"]`); if (e) e.textContent = m || ""; };
    let ok = true;
    const pay = Store.get().checkout.payment;
    if (!pay) { set("pay", "Choose a payment method"); ok = false; } else set("pay", "");
    if (pay === "card") { const e = cardOk(draft.card); set("card", e); if (e) ok = false; }
    if (pay === "upi") { const e = UPI_RE.test(draft.upiId.trim()) ? "" : "Enter a valid UPI ID (e.g. name@okaxis) or pick a sample"; set("upi", e); if (e) ok = false; }
    if (pay === "qr") { const e = /^[A-Za-z0-9]{10,22}$/.test(draft.utr.trim()) ? "" : "Scan and pay, then enter the UPI reference (UTR) from your payment app"; set("qr", e); if (e) ok = false; }
    return ok;
  }
  async function checkServiceability(root) {
    const banner = root.querySelector("#svcBanner");
    const a = selectedAddress();
    const merchantId = Store.cartMerchantId();
    if (Store.quote().pickup) return true;
    if (!banner || !a || !merchantId) { if (banner) banner.innerHTML = ""; return !!a || !banner; }
    const key = merchantId + "|" + a.pincode + "|" + (a.lat || "");
    if (!svcCache[key]) {
      banner.className = "svc-banner"; banner.textContent = "Checking delivery to PIN " + a.pincode + "…";
      try { svcCache[key] = await Api.serviceability(merchantId, { pincode: a.pincode, lat: a.lat ?? undefined, lng: a.lng ?? undefined }); }
      catch (e) { banner.className = "svc-banner bad"; banner.textContent = e.message; return false; }
    }
    const r = svcCache[key];
    if (!document.body.contains(banner)) return r.serviceable;
    banner.className = "svc-banner " + (r.serviceable ? "good" : "bad");
    banner.innerHTML = r.serviceable
      ? `✓ ${esc(Store.merchantById(merchantId).name)} delivers to PIN ${esc(a.pincode)}${r.distance_km != null ? " (" + r.distance_km + " km)" : ""}.`
      : `✖ ${esc(r.message)} Choose another address or store.`;
    return r.serviceable;
  }
  function rerenderMain() { const m = document.getElementById("main"); if (m) { m.innerHTML = render(); bind(m); } }
  async function bindCheckout(root) {
    const s = Store.get();
    root.querySelectorAll("[data-backshop]").forEach((b) => b.onclick = () => Store.go("shop"));
    if (!Store.cartCount()) return;
    const mid = Store.cartMerchantId();
    if (!s.checkout.methods.length || s.checkout.forMerchant !== mid) {
      s.checkout.forMerchant = mid;
      Store.loadPaymentMethods(mid).then(() => rerenderMain()).catch((e) => toast(e.message, "err"));
    }
    root.querySelectorAll("[data-step]").forEach((b) => b.onclick = () => { coStep = +b.dataset.step; rerenderMain(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    root.querySelectorAll("input[name=dm]").forEach((r) => r.onchange = () => {
      Store.get().checkout.method = r.value;
      Store.get().checkout.idemKey = null;
      rerenderMain();
    });
    const addAddr = root.querySelector("#addAddr"); if (addAddr) addAddr.onclick = () => Store.go("addaddress", { return: "checkout" });
    const manage = root.querySelector("#manageAddr"); if (manage) manage.onclick = () => Store.go("addresses");
    const em = root.querySelector("#editCart"); if (em) em.onclick = openCart;
    const mc = root.querySelector("#modCart"); if (mc) mc.onclick = openCart;
    root.querySelectorAll("[data-editaddr]").forEach((b) => b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); Store.go("addaddress", { id: +b.dataset.editaddr, return: "checkout" }); });
    root.querySelectorAll("input[name=addr]").forEach((r) => r.onchange = () => {
      draft.addressId = +r.value; Store.get().checkout.addressId = +r.value;
      root.querySelectorAll(".addr-card").forEach((c) => c.classList.toggle("sel", c.contains(r) && r.checked));
      checkServiceability(root);
    });
    root.querySelectorAll("input[name=pay]").forEach((r) => r.onchange = () => {
      Store.get().checkout.payment = r.value;
      rerenderMain();
    });
    // "Scan QR Code": show the store's QR (exact amount) and UPI ID
    const qrInfo = root.querySelector("#qrPayInfo");
    if (qrInfo) {
      const total = Store.quote().total;
      Api.storePayQr(mid, total).then((i) => {
        if (!document.body.contains(qrInfo)) return;
        if (!i.configured) { qrInfo.innerHTML = `<div class="alert alert-warn">This store hasn't set up QR payments. Please choose another payment method.</div>`; return; }
        const img = i.qr_data_uri || i.qr_url;
        qrInfo.innerHTML = (img ? `<div class="qr-box"><img src="${esc(img)}" alt="Scan with any UPI app to pay ${esc(money(total))}"></div>
            <div class="muted" style="font-size:12px;text-align:center">${i.qr_data_uri ? "Scan with any UPI app. The amount is filled in for you." : "Scan with any UPI app and pay " + esc(money(total)) + "."}</div>` : "")
          + `<div style="text-align:center">Pay <b>${money(total)}</b>${i.payee_name ? " to <b>" + esc(i.payee_name) + "</b>" : ""}</div>`
          + (i.upi_id ? `<div class="upi-id-row"><code>${esc(i.upi_id)}</code><button type="button" class="btn btn-ghost btn-sm" data-copyupi>Copy UPI ID</button>
              ${i.upi_link ? `<a class="btn btn-outline btn-sm" href="${esc(i.upi_link)}">Open UPI app</a>` : ""}</div>` : "")
          + (i.note ? `<div class="alert alert-info" style="font-size:12px">${esc(i.note)}</div>` : "");
        const cp = qrInfo.querySelector("[data-copyupi]");
        if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(i.upi_id); toast("UPI ID copied"); } catch (e) { toast(i.upi_id); } };
      }).catch((e) => { if (document.body.contains(qrInfo)) qrInfo.innerHTML = `<div class="alert alert-danger">${esc(e.message || "Could not load the QR code")}</div>`; });
    }
    const utrIn = root.querySelector("#qrUtr");
    if (utrIn) utrIn.oninput = () => { draft.utr = utrIn.value.replace(/[^A-Za-z0-9]/g, "").slice(0, 22); if (utrIn.value !== draft.utr) utrIn.value = draft.utr; };
    const fmtCard = (v) => v.replace(/\D/g, "").slice(0, 19).replace(/(.{4})/g, "$1 ").trim();
    const num = root.querySelector("#cdNum");
    if (num) {
      num.oninput = () => { num.value = fmtCard(num.value); draft.card.number = num.value; };
      const exp = root.querySelector("#cdExp");
      exp.oninput = () => { let v = exp.value.replace(/\D/g, "").slice(0, 4); if (v.length > 2) v = v.slice(0, 2) + "/" + v.slice(2); exp.value = v; draft.card.expiry = v; };
      root.querySelector("#cdCvv").oninput = (e) => { e.target.value = e.target.value.replace(/\D/g, "").slice(0, 4); draft.card.cvv = e.target.value; };
      root.querySelector("#cdName").oninput = (e) => { draft.card.name = e.target.value; };
    }
    root.querySelectorAll("input[name=upiapp]").forEach((r) => r.onchange = () => {
      draft.upiApp = r.value;
      root.querySelectorAll(".upi-app").forEach((c) => c.classList.toggle("sel", c.contains(r) && r.checked));
    });
    const upiId = root.querySelector("#upiId");
    if (upiId) upiId.oninput = () => { draft.upiId = upiId.value.trim(); root.querySelectorAll("[data-sampleupi]").forEach((b) => b.classList.toggle("on", b.dataset.sampleupi === draft.upiId)); };
    root.querySelectorAll("[data-sampleupi]").forEach((b) => b.onclick = () => {
      draft.upiId = b.dataset.sampleupi; if (upiId) upiId.value = draft.upiId;
      root.querySelectorAll("[data-sampleupi]").forEach((x) => x.classList.toggle("on", x === b));
    });
    checkServiceability(root);
    const toPay = root.querySelector("#toPayment");
    if (toPay) toPay.onclick = async () => {
      const q = Store.quote(), set = (m) => { const e = root.querySelector('[data-err="addr"]'); if (e) e.textContent = m || ""; };
      if (!q.pickup && !selectedAddress()) return set("Add or select a delivery address to continue");
      set("");
      if (!q.pickup && !(await checkServiceability(root))) return toast("This store doesn't deliver to the selected address", "err");
      coStep = 2; rerenderMain(); window.scrollTo({ top: 0, behavior: "smooth" });
    };
    const toPay2 = root.querySelector("#toPay2");
    if (toPay2) toPay2.onclick = () => { coStep = 3; rerenderMain(); window.scrollTo({ top: 0, behavior: "smooth" }); };
    const toDet = root.querySelector("#toPlace");
    if (toDet) toDet.onclick = () => { if (!validatePayment(root)) return; coStep = 4; rerenderMain(); window.scrollTo({ top: 0, behavior: "smooth" }); };
    const payNow = root.querySelector("#payNow");
    if (payNow) payNow.onclick = () => {
      if (paying) return;                                            // no duplicate submissions / payment requests
      const q = Store.quote(), a = q.pickup ? null : selectedAddress(), errEl = root.querySelector("#payErr");
      errEl.textContent = "";
      UI.busy(payNow, async () => {
        paying = true;
        try {
          if (!q.pickup && !a) throw new Error("Select a delivery address");
          if (!q.pickup && !(await checkServiceability(root))) { coStep = 1; rerenderMain(); throw new Error("This store doesn't deliver to the selected address"); }
          const pay = Store.get().checkout.payment;
          const order = await Store.placeOrder({
            addressId: a ? a.id : null, phone: (a && a.phone) || Store.get().auth.phone || "", payment: pay,
            paymentDetails: pay === "card"
              ? { card_number: draft.card.number, card_expiry: draft.card.expiry, card_cvv: draft.card.cvv, card_name: draft.card.name }
              : pay === "upi" ? { upi_app: draft.upiApp, upi_id: draft.upiId }
              : pay === "qr" ? { utr: draft.utr } : null });
          draft.card = { number: "", expiry: "", cvv: "", name: "" }; draft.utr = ""; coStep = 1;        // never keep card data around
          toast("Order " + order.orderNo + " placed!", "gold");
          Store.go("placed", { id: order.id });
        } catch (e) {
          const el = document.getElementById("payErr");
          if (el) el.textContent = e.message || "Could not place the order";
          toast(e.message || "Could not place the order", "err");
          if (e.status === 422 && /address|deliver|PIN/i.test(e.message || "")) { coStep = 1; rerenderMain(); }
        } finally { paying = false; }
      }, q.pickup || (Store.get().checkout.payment === "cod") ? "Placing order…" : "Processing payment…");
    };
  }
  // ---------------------------------------------------- order confirmation
  function nowText() { return new Date().toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }); }

  // The old separate "review & confirm" page is now step 4 (place order) of the checkout page.
  function confirmPage() { setTimeout(() => { coStep = 4; Store.go("checkout"); }, 0); return `<section class="page"><div class="wrap">${UI.skeleton(3)}</div></section>`; }
  function bindConfirm() {}
  // ------------------------------------------------------------ order placed
  function placedPage() {
    const s = Store.get();
    const o = Store.orderById(s.params && s.params.id);
    if (!o) return `<section class="page"><div class="wrap">${UI.skeleton(3)}</div></section>`;
    const m = Store.merchantById(o.merchantId);
    const lines = o.lines.map((l) => `<div class="row between" style="font-size:14px;padding:5px 0"><span>${esc(l.base_name || l.name)}${l.unit ? ` <span class="muted">(${esc(l.unit)})</span>` : ""} <span class="muted">× ${l.qty}</span></span><b>${money(l.price * l.qty)}</b></div>`).join("");
    const link = m && m.upiId && o.paymentMethod !== "cod" ? OrderDetailUpi(o, m) : "";
    return `<section class="page"><div class="wrap" style="max-width:760px">
      <div class="card card-pad placed">
        <div class="placed-ico" aria-hidden="true">✅</div>
        <h2 class="page-title" style="text-align:center">Order placed!</h2>
        <p class="soft" style="text-align:center">Thanks, ${esc(o.customer)}. ${m ? esc(m.name) + " has received your order." : ""}</p>
        <div class="order-receipt mt16">
          <div class="receipt-row"><span class="receipt-label">Order number</span><span class="receipt-id">${esc(o.orderNo)}</span></div>
          <div class="receipt-row"><span class="receipt-label">Placed</span><span>${esc(o.placedAt)}</span></div>
          <div class="receipt-row"><span class="receipt-label">Customer</span><span style="text-align:right">${esc(o.customer)}<br><span class="muted" style="font-size:12px">${esc(o.customerPhone || o.phone)}${o.customerEmail ? " · " + esc(o.customerEmail) : ""}</span></span></div>
          <div class="receipt-row"><span class="receipt-label">Payment</span><span>${esc(o.payment)} · ${o.paymentStatus === "paid" ? "Paid" : o.paymentMethod === "cod" ? "Pay on delivery" : "Pending"}</span></div>
          <div class="receipt-row"><span class="receipt-label">${o.deliveryMethod === "pickup" ? "Pick up from" : "Deliver to"}</span><span style="text-align:right;max-width:60%">${esc(o.address.replace(/^Store pickup: /, ""))}${o.deliveryMethod === "pickup" ? "" : [o.area, o.city, o.state].filter(Boolean).map((x) => ", " + esc(x)).join("")} – ${esc(o.pincode)}</span></div>
        </div>
        <div class="card card-pad mt16">${lines}<hr class="sep">
          <div class="summary-row"><span>Subtotal</span><span>${money(o.subtotal)}</span></div>
          ${o.discount ? `<div class="summary-row discount"><span>Discount</span><span>− ${money(o.discount)}</span></div>` : ""}
          ${o.preferredDiscount ? `<div class="summary-row discount preferred"><span>⭐ Preferred Customer (${CRViews.pct(o.preferredPct)})</span><span>− ${money(o.preferredDiscount)}</span></div>` : ""}
          ${o.tax ? `<div class="summary-row"><span>Taxes</span><span>${money(o.tax)}</span></div>` : ""}
          <div class="summary-row"><span>${o.deliveryMethod === "pickup" ? "Store pickup" : "Delivery"}</span><span>${o.delivery ? money(o.delivery) : (o.deliveryMethod === "pickup" ? "No charge" : "FREE")}</span></div>
          ${o.convenience ? `<div class="summary-row"><span>Convenience fee</span><span>${money(o.convenience)}</span></div>` : ""}
          <div class="summary-row total"><span>Total</span><span>${money(o.total)}</span></div></div>
        ${link}
        <div class="mt16">${OrderDetail.tracker(o, "customer")}</div>
        <div class="mt16"><div class="eyebrow" style="margin-bottom:8px">Invoice</div>${Invoice.actions(o)}</div>
        <div class="row wrap-gap mt24" style="justify-content:center">
          <button class="btn btn-ghost" id="goShop">Continue shopping</button>
          <button class="btn btn-primary" id="goOrder">Track order</button></div>
      </div></div></section>`;
  }
  function OrderDetailUpi(o, m) {
    const url = "upi://pay?" + new URLSearchParams({ pa: m.upiId, pn: m.name, am: String(o.total), cu: "INR", tn: o.orderNo }).toString();
    return `<div class="upi-box mt16"><b>Complete your payment</b>
      <div style="font-size:13px;margin-top:4px">Pay <b>${money(o.total)}</b> to <b>${esc(m.upiId)}</b> with ${esc(o.payment)}.</div>
      <a class="btn btn-primary btn-sm mt8" href="${esc(url)}">Open UPI app</a></div>`;
  }
  function bindPlaced(root) {
    Invoice.bind(root);
    const a = root.querySelector("#goShop"); if (a) a.onclick = () => Store.go("shop");
    const b = root.querySelector("#goOrder"); if (b) b.onclick = () => Store.go("order", { id: Store.get().params.id });
    if (!Store.orderById(Store.get().params && Store.get().params.id)) Store.fetchOrder(Store.get().params.id).catch(() => Store.go("orders"));
  }

  // -------------------------------------------------------------------- bind
  function bind(root) {
    const s = Store.get();
    const offerMid = s.view === "checkout" ? Store.cartMerchantId() : (s.view === "shop" ? s.shop : null);
    if (offerMid) loadOffersFor(root, offerMid);
    switch (s.view) {
      case "orders": OrdersPage.bind(root); break;
      case "order": OrderDetail.bind(root); break;
      case "checkout": bindCheckout(root); break;
      case "confirm": bindConfirm(root); break;
      case "placed": bindPlaced(root); break;
      case "search": case "categories": case "product": case "account": SearchView.bindFor(s.view, root); break;
      case "addresses": case "addaddress": AddressView.bindFor(s.view, root); break;
      default: bindShop(root);
    }
  }

  return { render, bind, renderProducts, openCart, renderCartIfOpen, addProduct, renderCartBar, resetDraft,
    useAddressForCheckout: (id) => { draft.addressId = id; Store.get().checkout.addressId = id; svcCache = {}; coStep = 1; } };
})();
