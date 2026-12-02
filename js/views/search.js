/* ============================================================
   VAASAL — Customer browsing: Search · Categories · Product details · Account
   Mobile-first (Android): sticky search bar with autocomplete, category chips, filter sheet,
   sort, Tile/List switch, "load more" with infinite scroll, bottom navigation (see app.js).
   All data comes from the backend (/api/products/search|suggest|trending|{id}); results are
   paginated server-side and merged into the product cache so the cart can price them.
   ============================================================ */

window.SearchView = (function () {
  const { icons, money, toast, escapeHtml: esc } = UI;
  const RECENT_KEY = "vaasal.recentSearches", VIEWED_KEY = "vaasal.recentlyViewed";
  const PAGE = 20;

  // ------------------------------------------------------------ state (survives navigation)
  const st = { q: "", cat: "all", brand: "", minP: "", maxP: "", avail: "", sort: "relevance", scopeAll: null,
    items: [], meta: null, facets: null, page: 1, loading: false, error: "", key: "", scrollY: 0, token: 0 };
  const cache = new Map();                       // request key -> {t, data}   (20 s)
  let trendingCache = null;

  const read = (k) => { try { return JSON.parse(localStorage.getItem(k) || "[]"); } catch (e) { return []; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const recent = () => read(RECENT_KEY);
  function remember(term) {
    term = (term || "").trim();
    if (term.length < 2) return;
    write(RECENT_KEY, [term].concat(recent().filter((x) => x.toLowerCase() !== term.toLowerCase())).slice(0, 8));
  }
  const filterCount = () => (st.brand ? 1 : 0) + (st.minP !== "" || st.maxP !== "" ? 1 : 0) + (st.avail ? 1 : 0);
  const hasQuery = () => !!(st.q.trim() || st.cat !== "all" || filterCount());

  // which stores are searched
  function scope() {
    const s = Store.get();
    if (st.scopeAll === null) st.scopeAll = !s.shop;
    const pin = s.loc && s.loc.pincode ? s.loc.pincode : "";              // the selected delivery address: enforced by the server too
    if (!st.scopeAll && s.shop) return { merchant_id: s.shop, pincode: pin };
    const ids = (s.nearby.stores || []).filter((x) => x.available && x.serviceable !== false).map((x) => x.id);
    return ids.length ? { merchant_ids: ids.join(","), pincode: pin } : { pincode: pin };
  }
  const storeName = () => { const m = Store.merchantById(Store.get().shop); return m ? m.name : "your store"; };
  const catName = (id) => (VAASAL_SEED.CATEGORIES.find((c) => c.id === id) || {}).name || id;

  // consume #/search?q=..&cat=..&brand=.. (set by Store.go) once
  function consumeParams() {
    const p = Store.get().params || {};
    if (!("q" in p || "cat" in p || "brand" in p)) return;
    st.q = p.q || ""; st.cat = p.cat || "all"; st.brand = p.brand || "";
    st.minP = st.maxP = ""; st.avail = ""; st.sort = "relevance"; st.items = []; st.meta = null; st.key = "";
    Store.get().params = {};
  }

  // ---------------------------------------------------------------- data
  function paramsFor(page) {
    const p = Object.assign({ q: st.q.trim(), category: st.cat === "all" ? "" : st.cat, brand: st.brand, sort: st.sort, page, page_size: PAGE,
      facets: page === 1 ? "1" : "", availability: st.avail }, scope());
    if (st.minP !== "") p.min_price = st.minP;
    if (st.maxP !== "") p.max_price = st.maxP;
    return p;
  }
  async function load(page) {
    const my = ++st.token;
    st.loading = true; st.error = "";
    drawStatus();
    const params = paramsFor(page), key = JSON.stringify(params);
    try {
      let data, hit = cache.get(key);
      if (hit && Date.now() - hit.t < 20000) data = hit.data;
      else { data = await Api.searchProducts(params); cache.set(key, { t: Date.now(), data }); if (cache.size > 40) cache.delete(cache.keys().next().value); }
      if (my !== st.token) return;                       // a newer search superseded this one
      Store.upsertProducts(data.items);
      st.items = page === 1 ? data.items : st.items.concat(data.items.filter((n) => !st.items.some((o) => o.id === n.id)));
      st.meta = data; st.page = data.page; if (data.facets) st.facets = data.facets;
      st.key = JSON.stringify(Object.assign({}, paramsFor(1), { facets: "" }));
    } catch (e) { if (my === st.token) st.error = e.message || "Could not load products"; }
    if (my === st.token) { st.loading = false; drawResults(); drawStatus(); drawChips(); }
  }
  const reload = () => { st.page = 1; st.items = []; st.meta = null; drawResults(); load(1); };

  // ------------------------------------------------------------------ search page
  function render() {
    consumeParams();
    const s = Store.get();
    return `<section class="page search-page"><div class="wrap">
      <div class="search-sticky">
        <div class="search-row">
          <div class="searchbar searchbar-lg">${icons.search}
            <input id="sq" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="none" spellcheck="false"
              placeholder="Search products, brands, categories…" value="${esc(st.q)}" aria-label="Search products" aria-autocomplete="list" aria-controls="sugBox">
            <button id="sqClear" type="button" class="search-clear ${st.q ? "" : "hidden"}" aria-label="Clear search">${icons.close}</button></div>
        </div>
        <div id="sugBox" class="sug hidden" role="listbox" aria-label="Suggestions"></div>
      </div>
      <div class="chip-scroll" id="catChips" role="tablist" aria-label="Categories">${catChips()}</div>
      <div class="list-toolbar">
        <button type="button" class="btn btn-ghost btn-sm" id="openFilters">⚙ Filters <span class="count-badge ${filterCount() ? "" : "hidden"}" id="fCount">${filterCount()}</span></button>
        <label class="sort-sel"><span class="sr-only">Sort by</span><select id="sortSel" aria-label="Sort by">
          ${[["relevance", "Relevance"], ["price_asc", "Price: low to high"], ["price_desc", "Price: high to low"], ["newest", "Newest"], ["name", "Name A–Z"]]
            .map(([v, l]) => `<option value="${v}" ${st.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        ${ProductList.toggle()}
      </div>
      <div class="scope-row">${s.shop ? `<label class="check-inline"><input type="checkbox" id="scopeAll" ${st.scopeAll ? "checked" : ""}> Search all nearby stores</label>
        <span class="muted" id="scopeNote">${st.scopeAll ? "All stores near you" : "In " + esc(storeName())}</span>` : `<span class="muted">Searching all stores near you</span>`}</div>
      <div id="activeChips" class="chips active-filters"></div>
      <div id="idleBox"></div>
      <div id="statusBox" class="muted list-status" role="status" aria-live="polite"></div>
      <div id="listBox"></div>
      <div id="moreBox" class="more-box"></div>
    </div></section><div id="cartBar"></div>`;
  }
  function catChips() {
    return VAASAL_SEED.CATEGORIES.map((c) => `<button type="button" role="tab" class="chip-tab ${st.cat === c.id ? "active" : ""}" data-cat="${esc(c.id)}" aria-selected="${st.cat === c.id}">${esc(c.emoji || "")} ${esc(c.name)}</button>`).join("");
  }
  function drawChips() {
    const box = document.getElementById("activeChips"); if (!box) return;
    const c = [];
    if (st.brand) c.push(["brand", "Brand: " + st.brand]);
    if (st.minP !== "" || st.maxP !== "") c.push(["price", "₹" + (st.minP || 0) + " – " + (st.maxP !== "" ? "₹" + st.maxP : "any")]);
    if (st.avail) c.push(["avail", st.avail === "in_stock" ? "In stock" : "Out of stock"]);
    box.innerHTML = c.map(([k, l]) => `<button type="button" class="chip chip-btn on" data-rm="${k}">${esc(l)} ✕</button>`).join("") + (c.length ? `<button type="button" class="link-btn" data-rm="all">Clear all</button>` : "");
    const fc = document.getElementById("fCount"); if (fc) { fc.textContent = filterCount(); fc.classList.toggle("hidden", !filterCount()); }
  }
  function drawStatus() {
    const b = document.getElementById("statusBox"); if (!b) return;
    if (st.loading && !st.items.length) b.textContent = "Searching…";
    else if (st.error) b.innerHTML = "";
    else if (st.meta) b.textContent = st.meta.total + " item" + (st.meta.total === 1 ? "" : "s") + (st.q.trim() ? ` for “${st.q.trim()}”` : st.cat !== "all" ? " in " + catName(st.cat) : "");
    else b.textContent = "";
  }
  function drawResults() {
    const box = document.getElementById("listBox"), more = document.getElementById("moreBox");
    if (!box) return;
    if (st.loading && !st.items.length) { box.innerHTML = ProductList.skeleton(6); more.innerHTML = ""; return; }
    if (st.error) {
      box.innerHTML = `<div class="alert alert-danger"><span>${esc(st.error)}</span><button class="btn btn-ghost btn-sm" id="retrySearch">Retry</button></div>`;
      more.innerHTML = ""; return;
    }
    if (!st.items.length) {
      box.innerHTML = UI.empty("🔎", "No products found", "Try a different word, or clear the filters.");
      more.innerHTML = `${hasQuery() ? `<button class="btn btn-outline btn-sm" id="clearAll">Clear search &amp; filters</button>` : ""}`; return;
    }
    box.innerHTML = ProductList.container("plist", st.items.map((p) => ProductList.customerItem(p, { showSeller: !!st.scopeAll || !Store.get().shop })).join(""));
    const left = st.meta ? st.meta.total - st.items.length : 0;
    more.innerHTML = left > 0 ? `<button class="btn btn-outline btn-block" id="loadMore">${st.loading ? "Loading…" : "Show more (" + left + " left)"}</button><div id="sentinel" aria-hidden="true"></div>` : `<div class="muted">You've reached the end</div>`;
    watchSentinel();
  }
  let io = null;
  function watchSentinel() {
    if (io) io.disconnect();
    const s = document.getElementById("sentinel");
    if (!s || !("IntersectionObserver" in window)) return;
    io = new IntersectionObserver((en) => { if (en[0].isIntersecting && !st.loading && st.meta && st.page < st.meta.pages) load(st.page + 1); }, { rootMargin: "500px" });
    io.observe(s);
  }
  // refresh only the product list (cart quantities, language, view mode) without touching the search box
  function refresh() {
    const s = Store.get();
    if (s.view === "search") drawResults();
    else if (s.view === "product") drawProduct();
    renderCartBar();
  }

  // ---------------------------------------------------------------- idle: recent + trending + viewed
  async function drawIdle() {
    const box = document.getElementById("idleBox"); if (!box) return;
    if (hasQuery()) { box.innerHTML = ""; return; }
    const rec = recent(), viewed = read(VIEWED_KEY);
    box.innerHTML = `
      ${rec.length ? `<div class="idle-sec"><div class="idle-head"><b>Recent searches</b><button type="button" class="link-btn" id="clearRecent">Clear</button></div>
        <div class="chips">${rec.map((r) => `<button type="button" class="chip chip-btn" data-recent="${esc(r)}">🕘 ${esc(r)}</button>`).join("")}</div></div>` : ""}
      ${viewed.length ? `<div class="idle-sec"><div class="idle-head"><b>Recently viewed</b></div>
        <div class="mini-row">${viewed.map((v) => `<a class="mini-card" href="#/product/${encodeURIComponent(v.id)}" data-details="${esc(v.id)}">${ProductList.img(v.image, v.name, "🛒", 120)}<span>${esc(v.name)}</span><b>${money(v.price)}</b></a>`).join("")}</div></div>` : ""}
      <div class="idle-sec"><div class="idle-head"><b>🔥 Trending now</b></div><div id="trendBox">${ProductList.skeleton(4)}</div></div>
      <div class="idle-head" style="margin-top:6px"><b>All products</b></div>`;
    try {
      const key = JSON.stringify(scope());
      if (!trendingCache || trendingCache.key !== key || Date.now() - trendingCache.t > 60000)
        trendingCache = { key, t: Date.now(), items: (await Api.trending(Object.assign({ limit: 6 }, scope()))).items };
      Store.upsertProducts(trendingCache.items);
      const tb = document.getElementById("trendBox");
      if (tb) tb.innerHTML = trendingCache.items.length ? ProductList.container("trendList", trendingCache.items.map((p) => ProductList.customerItem(p, { showSeller: !Store.get().shop || st.scopeAll })).join("")) : `<div class="muted">Nothing trending yet.</div>`;
    } catch (e) { const tb = document.getElementById("trendBox"); if (tb) tb.innerHTML = ""; }
  }

  // ------------------------------------------------------------------ autocomplete
  let sugItems = [], sugIdx = -1, sugSeq = 0;
  async function suggest(term) {
    const box = document.getElementById("sugBox"); if (!box) return;
    term = term.trim();
    if (!term) { box.classList.add("hidden"); return; }
    const my = ++sugSeq;
    try {
      const r = await Api.suggest(Object.assign({ q: term }, scope()));
      if (my !== sugSeq) return;
      sugItems = r.suggestions; sugIdx = -1;
      if (!sugItems.length) { box.innerHTML = `<div class="sug-empty">No suggestions. Press search to look everywhere.</div>`; box.classList.remove("hidden"); return; }
      const label = { product: "", brand: "in Brands", category: "in Categories" };
      box.innerHTML = sugItems.map((x, i) => `<button type="button" role="option" class="sug-item" data-sug="${i}">
        ${x.type === "product" ? `<span class="sug-img">${ProductList.img(x.image, x.text, "🛒", 120)}</span>` : `<span class="sug-img sug-ico">${x.type === "brand" ? "🏷️" : "📂"}</span>`}
        <span class="sug-text">${hl(x.text, term)}</span><span class="sug-type">${label[x.type]}</span></button>`).join("");
      box.classList.remove("hidden");
    } catch (e) { box.classList.add("hidden"); }
  }
  const hl = (text, term) => { const i = text.toLowerCase().indexOf(term.toLowerCase()); return i < 0 ? esc(text) : esc(text.slice(0, i)) + "<b>" + esc(text.slice(i, i + term.length)) + "</b>" + esc(text.slice(i + term.length)); };
  function pickSuggestion(x, root) {
    const input = root.querySelector("#sq");
    if (x.type === "brand") { st.brand = x.text; st.q = ""; input.value = ""; }
    else if (x.type === "category") { st.cat = x.code; st.q = ""; input.value = ""; remember(x.text); }
    else { st.q = x.text; input.value = x.text; remember(x.text); }
    closeSug(); input.blur(); root.querySelector("#sqClear").classList.toggle("hidden", !st.q);
    syncChips(root); drawIdle(); reload();
  }
  const closeSug = () => { const b = document.getElementById("sugBox"); if (b) b.classList.add("hidden"); };
  function syncChips(root) {
    root.querySelector("#catChips").innerHTML = catChips();
  }

  // ---------------------------------------------------------------- filter sheet
  function filterSheet(root) {
    const f = st.facets || { brands: [], price: { min: 0, max: 0 } };
    const body = UI.el(`<form novalidate class="filter-form">
      <div class="field"><label for="fBrand">Brand</label><select id="fBrand"><option value="">All brands</option>
        ${f.brands.map((b) => `<option value="${esc(b.name)}" ${st.brand.toLowerCase() === b.name.toLowerCase() ? "selected" : ""}>${esc(b.name)} (${b.count})</option>`).join("")}</select></div>
      <div class="field"><label>Price range (₹)</label>
        <div class="field-row"><input id="fMin" type="number" inputmode="numeric" min="0" placeholder="Min${f.price.min ? " " + f.price.min : ""}" value="${esc(st.minP)}" aria-label="Minimum price">
          <input id="fMax" type="number" inputmode="numeric" min="0" placeholder="Max${f.price.max ? " " + f.price.max : ""}" value="${esc(st.maxP)}" aria-label="Maximum price"></div>
        <div class="field-err" id="fErr"></div></div>
      <div class="field"><label>Availability</label><div class="seg-choice" role="radiogroup">
        ${[["", "All"], ["in_stock", "In stock"], ["out_of_stock", "Out of stock"]].map(([v, l]) => `<label class="seg-opt"><input type="radio" name="av" value="${v}" ${st.avail === v ? "checked" : ""}><span>${l}</span></label>`).join("")}</div></div>
    </form>`);
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-reset>Reset</button><button class="btn btn-primary" data-apply>Show results</button></div>`);
    const mod = UI.modal({ title: "Filters", body, footer: foot });
    foot.querySelector("[data-reset]").onclick = () => { st.brand = ""; st.minP = st.maxP = ""; st.avail = ""; mod.close(); drawChips(); drawIdle(); reload(); };
    foot.querySelector("[data-apply]").onclick = () => {
      const mn = body.querySelector("#fMin").value.trim(), mx = body.querySelector("#fMax").value.trim();
      if ((mn !== "" && !(+mn >= 0)) || (mx !== "" && !(+mx >= 0)) || (mn !== "" && mx !== "" && +mn > +mx)) { body.querySelector("#fErr").textContent = "Enter a valid price range (min not above max)"; return; }
      st.brand = body.querySelector("#fBrand").value; st.minP = mn; st.maxP = mx;
      st.avail = (body.querySelector("input[name=av]:checked") || {}).value || "";
      mod.close(); drawChips(); drawIdle(); reload();
    };
  }

  // ----------------------------------------------------------------- bind (search page)
  function bindSearch(root) {
    const input = root.querySelector("#sq"), clear = root.querySelector("#sqClear");
    const submit = () => { st.q = input.value; remember(st.q); closeSug(); input.blur(); drawIdle(); reload(); };
    const onType = UI.debounce(() => suggest(input.value), 180);
    input.oninput = () => { clear.classList.toggle("hidden", !input.value); onType(); };
    input.onfocus = () => { if (input.value.trim()) suggest(input.value); };
    input.onkeydown = (e) => {
      const items = [...root.querySelectorAll(".sug-item")];
      if (e.key === "Enter") { e.preventDefault(); if (sugIdx >= 0 && sugItems[sugIdx]) pickSuggestion(sugItems[sugIdx], root); else submit(); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault(); if (!items.length) return;
        sugIdx = (sugIdx + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items.forEach((x, i) => x.classList.toggle("on", i === sugIdx));
      } else if (e.key === "Escape") closeSug();
    };
    clear.onclick = () => { input.value = ""; st.q = ""; clear.classList.add("hidden"); closeSug(); input.focus(); drawIdle(); reload(); };
    document.addEventListener("click", outsideClose);
    root.querySelector("#sugBox").onmousedown = (e) => e.preventDefault();      // keep focus while tapping a suggestion
    root.querySelector("#sugBox").onclick = (e) => { const b = e.target.closest("[data-sug]"); if (b) pickSuggestion(sugItems[+b.dataset.sug], root); };
    root.querySelector("#catChips").onclick = (e) => {
      const b = e.target.closest("[data-cat]"); if (!b) return;
      st.cat = b.dataset.cat; syncChips(root); drawIdle(); reload();
    };
    root.querySelector("#sortSel").onchange = (e) => { st.sort = e.target.value; reload(); };
    root.querySelector("#openFilters").onclick = () => filterSheet(root);
    const sa = root.querySelector("#scopeAll");
    if (sa) sa.onchange = () => { st.scopeAll = sa.checked; root.querySelector("#scopeNote").textContent = st.scopeAll ? "All stores near you" : "In " + storeName(); trendingCache = null; drawIdle(); reload(); };
    ProductList.bindToggle(root);                   // switches the container class only: filters, query and results are untouched
    root.addEventListener("click", (e) => {
      const rm = e.target.closest("[data-rm]"), rc = e.target.closest("[data-recent]");
      if (rm) { if (rm.dataset.rm === "brand" || rm.dataset.rm === "all") st.brand = ""; if (rm.dataset.rm === "price" || rm.dataset.rm === "all") st.minP = st.maxP = ""; if (rm.dataset.rm === "avail" || rm.dataset.rm === "all") st.avail = ""; drawChips(); drawIdle(); reload(); }
      if (rc) { st.q = rc.dataset.recent; input.value = st.q; clear.classList.remove("hidden"); remember(st.q); drawIdle(); reload(); }
      if (e.target.closest("#clearRecent")) { write(RECENT_KEY, []); drawIdle(); }
      if (e.target.closest("#loadMore") && !st.loading) load(st.page + 1);
      if (e.target.closest("#retrySearch")) reload();
      if (e.target.closest("#clearAll")) { st.q = ""; st.cat = "all"; st.brand = ""; st.minP = st.maxP = ""; st.avail = ""; input.value = ""; clear.classList.add("hidden"); syncChips(root); drawChips(); drawIdle(); reload(); }
    });
    ProductList.bindCart(root, (id) => CustomerView.addProduct(id));
    drawChips(); drawIdle(); renderCartBar();
    // returning from a product page: show the previous results instantly and restore the scroll position
    const same = st.key && st.key === JSON.stringify(Object.assign({}, paramsFor(1), { facets: "" })) && st.items.length;
    if (same) { drawResults(); drawStatus(); setTimeout(() => window.scrollTo({ top: st.scrollY || 0 }), 0); }
    else { st.page = 1; st.items = []; load(1); }
  }
  function outsideClose(e) {
    const bar = document.querySelector(".search-sticky");
    if (!bar) return document.removeEventListener("click", outsideClose);
    if (!bar.contains(e.target)) closeSug();
  }

  // --------------------------------------------------------------- categories page
  function renderCategories() {
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Browse</div><h2>Categories</h2></div></div>
      <div class="cat-tiles" id="catTiles">${VAASAL_SEED.CATEGORIES.filter((c) => c.id !== "all").map((c) => `
        <button type="button" class="cat-tile" data-cat="${esc(c.id)}"><span class="cat-ico">${esc(c.emoji || "🛒")}</span>
          <b>${esc(c.name)}</b><span class="tamil muted">${esc(c.ta || "")}</span><small class="muted" data-count="${esc(c.id)}">&nbsp;</small></button>`).join("")}
        <button type="button" class="cat-tile" data-cat="all"><span class="cat-ico">🛒</span><b>All products</b><small class="muted">Browse everything</small></button></div>
      <div class="sec-head"><div><div class="eyebrow">Shop by</div><h2>Brands</h2></div></div>
      <div class="chips" id="brandChips">${UI.skeleton(1)}</div></div></section><div id="cartBar"></div>`;
  }
  async function bindCategories(root) {
    root.addEventListener("click", (e) => {
      const c = e.target.closest("[data-cat]"), b = e.target.closest("[data-brand]");
      if (c) Store.go("search", { cat: c.dataset.cat, q: "", brand: "" });
      if (b) Store.go("search", { brand: b.dataset.brand, q: "", cat: "all" });
    });
    renderCartBar();
    try {
      const r = await Api.searchProducts(Object.assign({ page_size: 1, facets: "1" }, scope()));
      if (!document.body.contains(root)) return;
      (r.facets.categories || []).forEach((c) => { const el = root.querySelector(`[data-count="${c.code}"]`); if (el) el.textContent = c.count + " items"; });
      root.querySelector("#brandChips").innerHTML = r.facets.brands.length
        ? r.facets.brands.map((b) => `<button type="button" class="chip chip-btn" data-brand="${esc(b.name)}">${esc(b.name)} <small>${b.count}</small></button>`).join("") : `<span class="muted">No brands listed yet.</span>`;
    } catch (e) { const bc = root.querySelector("#brandChips"); if (bc) bc.innerHTML = `<span class="muted">${esc(e.message)}</span>`; }
  }

  // ----------------------------------------------------------------- product details
  let detail = null, detailId = null, detailErr = "";
  function renderProduct() {
    const id = (Store.get().params || {}).id;
    return `<section class="page"><div class="wrap">
      <button type="button" class="back-link" id="pdBack">← Back</button>
      <div id="pdBox">${UI.skeleton(3)}</div></div></section><div id="cartBar"></div>`;
  }
  function drawProduct() {
    const box = document.getElementById("pdBox"); if (!box) return;
    if (detailErr) { box.innerHTML = `<div class="alert alert-danger"><span>${esc(detailErr)}</span></div>`; return; }
    if (!detail) return;
    const s = Store.get();
    const p = s.products.find((x) => x.id === detail.id) || detail;     // cart controls use the cached (normalised) product
    const d = detail;
    const qty = s.cart[d.id] || 0, out = !(d.stock > 0) || d.accepting_orders === false;
    const hasSizes = d.sizes && d.sizes.length;
    const unit = hasSizes ? Store.unitFor(p) : d.unit, price = hasSizes ? Store.priceFor(p) : d.price;
    const disc = !hasSizes && d.was && d.was > d.price ? Math.round((d.was - d.price) * 100 / d.was) : 0;
    const control = out ? `<button class="btn btn-ghost btn-block" disabled>${d.accepting_orders === false ? "Store not accepting orders" : "Out of stock"}</button>`
      : qty > 0 ? `<div class="incart"><div class="qty" data-id="${d.id}"><button type="button" data-dec aria-label="Decrease quantity">−</button><span>${qty}</span><button type="button" data-inc aria-label="Increase quantity">+</button></div><span class="incart-tag">✓ In cart</span></div>`
        : `<button type="button" class="btn btn-primary btn-block add-cart" data-add="${d.id}">${icons.cart} Add to Cart</button>`;
    box.innerHTML = `<article class="pd">
      <div class="pd-img">${ProductList.img(d.image_url, d.name, d.emoji, 480)}${disc ? `<span class="pi-badge">${disc}% OFF</span>` : ""}</div>
      <div class="pd-info">
        <div class="eyebrow">${esc(d.category_name || "")}${d.subcategory ? " · " + esc(d.subcategory) : ""}</div>
        <h1 class="pd-name">${esc(d.name)}</h1>${d.ta ? `<div class="tamil pd-ta">${esc(d.ta)}</div>` : ""}
        ${d.brand ? `<div class="pi-brand">${esc(d.brand)}</div>` : ""}
        <div class="pd-price"><span class="price">${money(price)}<span class="per-unit"> / ${esc(unit || "")}</span></span>${disc ? `<span class="was">${money(d.was)}</span><span class="pi-off">${disc}% off</span>` : ""}</div>
        <div class="pi-meta">${ProductList.stockText(d.stock)} ${d.tax_pct ? `<span class="muted">GST ${d.tax_pct}% extra</span>` : ""}</div>
        ${hasSizes ? `<div class="size-row">${d.sizes.map((sz) => `<button type="button" class="size-pill ${sz.unit === unit ? "active" : ""}" data-size="${esc(sz.unit)}" data-pid="${d.id}">${esc(sz.unit)}</button>`).join("")}</div>` : ""}
        <div class="pd-seller card card-pad"><div class="muted" style="font-size:12px">Sold by</div><b>🏪 ${esc(d.merchant_name)}</b><div class="muted" style="font-size:13px">${esc(d.merchant_area)}</div></div>
        ${d.description ? `<h3 class="pd-h">About this product</h3><p class="pd-desc">${esc(d.description)}</p>` : ""}
        <dl class="pd-facts">${d.sku ? `<div><dt>Product code</dt><dd>${esc(d.sku)}</dd></div>` : ""}<div><dt>Unit</dt><dd>${esc(d.unit || "–")}</dd></div></dl>
        <div class="pd-cta">${control}</div>
      </div></article>`;
  }
  async function bindProduct(root) {
    const id = (Store.get().params || {}).id;
    root.querySelector("#pdBack").onclick = () => history.length > 1 ? history.back() : Store.go("search", {});
    ProductList.bindCart(root, (pid) => CustomerView.addProduct(pid));
    renderCartBar();
    if (detail && detailId === id) { drawProduct(); return; }
    detail = null; detailErr = ""; detailId = id;
    try {
      detail = await Api.productDetail(id);
      Store.upsertProducts([detail]);
      const viewed = [{ id: detail.id, name: detail.name, image: detail.image_url, price: detail.price }].concat(read(VIEWED_KEY).filter((v) => v.id !== detail.id)).slice(0, 8);
      write(VIEWED_KEY, viewed);
    } catch (e) { detailErr = e.status === 404 ? "This product is no longer available." : (e.message || "Could not load the product"); }
    if (document.body.contains(root)) drawProduct();
  }

  // ------------------------------------------------------------------ account
  function renderAccount() {
    const s = Store.get(), a = s.auth, fav = a.favoriteShop && Store.merchantById(a.favoriteShop);
    const def = (s.addresses || []).find((x) => x.isDefault) || (s.addresses || [])[0];
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">My Account</div><h2>${esc(a.name)}</h2><p class="soft">${esc(a.email)}</p></div></div>
      <div class="acct-grid">
        <div class="card card-pad"><div class="eyebrow">Contact</div><div class="fw800">${esc(a.name)}</div>
          <div>${esc(a.phone || "No mobile number saved")}</div><div class="muted">${esc(a.email)}</div></div>
        <div class="card card-pad"><div class="eyebrow">Default delivery address</div>
          ${def ? `<div class="fw800">${esc(def.label || "Home")}</div><div>${esc(def.line1)}${def.area ? ", " + esc(def.area) : ""}</div><div class="muted">PIN ${esc(def.pincode || "")}</div>` : `<div class="muted">No saved address yet. You can add one at checkout.</div>`}</div>
        <div class="card card-pad"><div class="eyebrow">Favourite store</div><div class="fw800">${fav ? esc(fav.name) : "None"}</div><div class="muted">${fav ? esc(fav.area || "") : "Star a store on the store list to save it."}</div></div>
      </div>
      <div class="acct-actions">
        <button class="btn btn-primary" data-go="orders">My Orders</button>
        <button class="btn btn-outline" data-go="stores">Change store</button>
        <button class="btn btn-ghost" id="acctLogout">Sign out</button></div></div></section>`;
  }
  function bindAccount(root) {
    root.querySelectorAll("[data-go]").forEach((b) => b.onclick = () => Store.go(b.dataset.go, {}));
    root.querySelector("#acctLogout").onclick = async () => {
      if (await UI.confirmDialog({ title: "Sign out?", message: "You'll need to sign in again. Your cart is cleared on sign out.", confirmText: "Sign out" })) { Store.logout(); toast("Signed out"); }
    };
  }

  // sticky "go to cart" bar (shared with the shop page)
  function renderCartBar() { if (window.CustomerView && CustomerView.renderCartBar) CustomerView.renderCartBar(); }

  window.addEventListener("scroll", () => { if (Store.get().view === "search") st.scrollY = window.scrollY; }, { passive: true });

  function renderFor(view) { return view === "categories" ? renderCategories() : view === "product" ? renderProduct() : view === "account" ? renderAccount() : render(); }
  function bindFor(view, root) { return view === "categories" ? bindCategories(root) : view === "product" ? bindProduct(root) : view === "account" ? bindAccount(root) : bindSearch(root); }
  return { renderFor, bindFor, refresh, resetCache: () => cache.clear() };
})();
