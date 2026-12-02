/* ============================================================
   VAASAL — Merchant console (also used, read-only, by Staff)
   dashboard · orders · order detail · products (import from the Master Catalogue or add
   individually) · customers · delivery · bills & payments · staff · subscription · store profile
   Staff see only: dashboard, orders, delivery tracking, bills. The server enforces this too.
   ============================================================ */

window.MerchantView = (function () {
  const { icons, money, modal, toast, escapeHtml: esc, statusPill, orderWidgets, countOrders } = UI;

  // Every module is a dashboard widget. `staff` lists the permissions that open it for a staff member
  // (any one of them); modules without `staff` are for the store owner only. The server checks the same.
  const NAV = [
    { id: "dashboard", label: "Dashboard", staff: [] },
    { id: "orders", label: "Orders", icon: "🧾", tone: "g", staff: ["orders.view"] },
    { id: "products", label: "Products", icon: "📦", tone: "y" },
    { id: "customers", label: "Customers", icon: "👥", tone: "c" },
    { id: "preferred", label: "Preferred Customers", icon: "⭐", tone: "y" },
    { id: "delivery", label: "Delivery", icon: "🛵", tone: "g", staff: ["delivery.track"] },
    { id: "bills", label: "Bills & payments", icon: "💳", tone: "c", staff: ["bills.view", "payments.view"] },
    { id: "staff", label: "Staff", icon: "🧑‍💼", tone: "g" },
    { id: "payments", label: "Payment settings", icon: "🏦", tone: "y" },
    { id: "subscription", label: "Subscription", icon: "💠", tone: "g" },
    { id: "points", label: "Points & commission", icon: "🪙", tone: "y" },
    { id: "reports", label: "Monthly reports", icon: "📊", tone: "c", staff: ["reports.view"] },
    { id: "archived", label: "Archived orders", icon: "🗄", tone: "c", staff: ["orders.view"] },
    { id: "profile", label: "Store profile", icon: "🏪", tone: "g" },
    { id: "unsubscribe", label: "Unsubscribe portal", icon: "🚪", tone: "r" },
  ];
  const isStaff = () => Store.get().auth.role === "staff";
  const canSee = (n) => !isStaff() || (n.staff && (!n.staff.length || n.staff.some((p) => Store.can(p))));
  const navItems = () => NAV.filter(canSee);
  const activeTab = (view) => (view === "order" ? "orders" : view);
  let dash = null, dashAt = 0;          // dashboard figures (GET /api/merchants/me/dashboard)
  let cache = { customers: null, customersPin: "" };
  let subAt = 0;

  function me() { return Store.myMerchant(); }

  function noStore() {
    return `<section class="page"><div class="wrap"><div class="card card-pad"><div class="empty">
      <div class="big">🏪</div><h3>No store linked</h3><p>This account isn't linked to a store yet. Contact Vaasal support.</p></div></div></div></section>`;
  }

  // Module pages get a "← Dashboard" bar; the dashboard itself lists every module as a widget.
  function subNav(view) {
    const n = NAV.find((x) => x.id === activeTab(view));
    return UI.backBar(n ? n.label : "", "#/dashboard", 'data-sub="dashboard"', menuHtml());
  }
  // ☰ Menu: the same modules as "Manage your store"
  function menuHtml() {
    return UI.menu([{ title: "Dashboard", icon: "🏠", href: "#/dashboard", attrs: 'data-go="dashboard"' }]
      .concat(navItems().filter((n) => n.id !== "dashboard").map((n) => ({ title: n.label, icon: n.icon, href: "#/" + n.id, attrs: `data-go="${n.id}"` }))),
      isStaff() ? "Your modules" : "Manage your store");
  }

  function storeHead(m) {
    return `<div class="store-head">
      ${m.logoUrl ? `<img class="store-logo" src="${esc(m.logoUrl)}" alt="${esc(m.name)} logo">`
        : `<span class="store-logo ph" aria-hidden="true">${esc(m.name.split(" ").slice(0, 2).map((w) => w[0]).join(""))}</span>`}
      <div><div class="eyebrow">${isStaff() ? "Staff console (view only)" : "Merchant console"} · ${esc(m.shortCode)}</div>
        <h2 class="page-title" style="margin:0">${esc(m.name)}</h2>
        <p class="soft">${esc(m.owner)} · ${esc(m.address || m.area)}${m.pincode ? " · PIN " + esc(m.pincode) : ""}</p></div></div>`;
  }

  function render() {
    const s = Store.get();
    const m = me();
    if (!m) return noStore();
    let body = "";
    const view = isStaff() && !navItems().some((n) => n.id === s.view) && s.view !== "order" ? "dashboard" : s.view;
    switch (view) {
      case "orders": body = OrdersPage.render(); break;
      case "order": body = OrderDetail.render(); break;
      case "products": body = productsPage(m); break;
      case "customers": body = customersPage(m); break;
      case "delivery": body = deliveryPage(m); break;
      case "bills": body = billsPage(m); break;
      case "staff": body = staffPage(m); break;
      case "subscription": body = SubscriptionView.render(); break;
      case "payments": body = paymentSettingsPage(m); break;
      case "profile": body = profilePage(m); break;
      case "preferred": case "points": case "reports": case "archived": case "unsubscribe":
        body = CRViews.merchant[view].render(); break;
      default: body = dashboard(m);
    }
    if (view === "dashboard" || !["orders", "order", "products", "customers", "delivery", "bills", "staff", "payments", "subscription", "profile",
      "preferred", "points", "reports", "archived", "unsubscribe"].includes(view)) return body;
    return `<div class="wrap subnav-wrap">${subNav(view)}</div>` + body;
  }

  // ------------------------------------------------------------ dashboard
  function dashboard(m) {
    const s = Store.get();
    const plan = Store.planById(m.planId);
    const orders = s.orders;
    const counts = countOrders(orders);
    const revenue = orders.filter((o) => o.status === "delivered").reduce((a, o) => a + o.total, 0);
    const products = Store.productsByMerchant(m.id);
    const action = (counts.placed || 0) + (counts.pending || 0);
    const expired = ["expired", "cancelled"].includes(m.status);
    const days = m.planExpiry ? Math.ceil((new Date(m.planExpiry + "T23:59:59") - new Date()) / 86400000) : null;
    const sub = s.sub;
    const left = sub && sub.orders_left != null ? sub.orders_left : null;
    const lowOrders = sub && sub.orders_limit && left !== null && left <= Math.max(1, Math.floor(sub.orders_limit * 0.1));
    const why = m.expiryReason === "orders"
      ? `Your plan ended early because its <b>order limit</b> was reached.`
      : m.expiryReason === "duration" ? `Your plan reached the <b>end of its validity</b>.` : `Your subscription has expired.`;
    const banner = expired
      ? `<div class="alert alert-danger"><span><b>${why}</b> Customers can't place new orders and product editing is locked until you renew. You can still process existing orders.</span>
          <button class="btn btn-primary btn-sm" data-sub-go>Renew now</button></div>`
      : (lowOrders ? `<div class="alert alert-warn"><span><b>Only ${left} order${left === 1 ? "" : "s"} left</b> in your ${esc(plan ? plan.name : "")} plan. The plan ends when they run out, even before ${esc(m.planExpiry || "its end date")}.</span>
          <button class="btn btn-gold btn-sm" data-sub-go>Renew / upgrade</button></div>`
        : (days !== null && days <= 7 ? `<div class="alert alert-warn"><span><b>Your ${esc(plan ? plan.name : "")} plan expires in ${Math.max(days, 0)} day${days === 1 ? "" : "s"}</b> (${esc(m.planExpiry)}).</span>
          <button class="btn btn-gold btn-sm" data-sub-go>Renew plan</button></div>` : ""));
    const recent = orders.slice(0, 6);
    const sec = (Store.get().params || {}).section || "";
    const seeOrders = !isStaff() || Store.can("orders.view");
    const canSec = { orders: seeOrders, modules: true, recent: seeOrders };
    const cur = canSec[sec] ? sec : "";
    const latest = recent[0];
    const landing = [
      seeOrders && { key: "w-orders", title: "Order Details", icon: "🧾", tone: "g", href: "#/dashboard?section=orders", attrs: 'data-dash="orders"',
        summary: `<b>${counts.placed || 0}</b> new · <b>${action}</b> need action · ${counts.total} total`, badge: counts.placed || "" },
      { key: "w-modules", title: isStaff() ? "Your modules" : "Manage your store", icon: "🧭", tone: "y", href: "#/dashboard?section=modules", attrs: 'data-dash="modules"',
        summary: `<b>${navItems().length - 1}</b> modules`, note: "Also in ☰ Menu" },
      seeOrders && { key: "w-recent", title: "Recent Orders", icon: "🕒", tone: "c", href: "#/dashboard?section=recent", attrs: 'data-dash="recent"',
        summary: latest ? `Latest <b>${esc(latest.orderNo)}</b> · ${esc(latest.placedAt)}` : "No orders yet" },
    ].filter(Boolean);
    const titles = { orders: "Order Details", modules: isStaff() ? "Your modules" : "Manage your store", recent: "Recent Orders" };
    return `<section class="page"><div class="wrap">

      <div class="row between center wrap-gap">${storeHead(m)}
        <span class="row center wrap-gap" style="gap:10px">${!cur ? menuHtml() : ""}
        ${isStaff() ? `<span class="pill ${m.acceptingOrders ? "active" : "expired"}">${m.acceptingOrders ? "Store accepting orders" : "Store paused"}</span>` : `<label class="online-toggle" title="Turn off to stop receiving new orders">
          <input type="checkbox" id="acceptToggle" ${m.acceptingOrders ? "checked" : ""}><span class="track"></span>
          <span class="online-label">${m.acceptingOrders ? "Accepting orders" : "Paused"}</span></label>`}</span>
      </div>
      ${isStaff() ? "" : banner}
      ${!isStaff() && sub && sub.terms && sub.terms.needs_acceptance ? `<div class="alert alert-warn terms-banner"><span><b>Merchant Terms &amp; Conditions (version ${esc(sub.terms.current_version)})</b> ${sub.terms.accepted_version ? "have been updated" : "have not been accepted yet"}. Please review and accept them before your next subscription purchase or renewal.</span>
          <button class="btn btn-gold btn-sm" data-terms>Review &amp; accept</button></div>` : ""}
      <div id="dashAlerts"></div>
      ${!cur ? `<div class="sec-head" style="margin-top:18px"><div><div class="eyebrow">Dashboard</div><h2>Welcome${isStaff() ? "" : ", " + esc((m.owner || "").split(" ")[0])}</h2>
        <p class="soft">Tap a widget to open it.</p></div></div>
      ${UI.tiles(landing, "Dashboard widgets", "landing")}` : UI.backBar(titles[cur], "#/dashboard", 'data-sub="dashboard"', menuHtml())}
      ${cur === "modules" ? `      <div class="sec-head" style="margin-top:18px"><div><div class="eyebrow">Workspace</div><h2>${isStaff() ? "Your modules" : "Manage your store"}</h2>
        <p class="soft">Tap a module to open it.</p></div></div>
      ${UI.tiles(moduleTiles(m, counts, products.length, plan), "Store modules")}
` : ""}
      ${cur === "orders" ? `      ${isStaff() && !Store.can("orders.view") ? "" : `<div class="sec-head" style="margin-top:22px"><div><div class="eyebrow">Today at a glance</div><h2>Order details</h2>
        <p class="soft">Tap a count to open those orders.</p></div></div>
      ${orderWidgets(counts, "merchant", "")}`}

      <div class="stat-grid mt24">
        <div class="stat"><div class="ico c">🔔</div><div class="v">${action}</div><div class="l">Need your action (new + pending)</div></div>
        <div class="stat"><div class="ico g">💰</div><div class="v">${money(revenue)}</div><div class="l">Completed revenue</div></div>
        <div class="stat"><div class="ico y">📦</div><div class="v">${products.length}</div><div class="l">Products listed</div></div>
        ${isStaff() ? "" : `<div class="stat"><div class="ico g">💳</div><div class="v" style="font-size:20px">${plan ? esc(plan.name) : "—"}</div>
          <div class="l">${m.planExpiry ? "Valid till " + esc(m.planExpiry) : "No active plan"}</div></div>
        <div class="stat"><div class="ico y">🎟️</div><div class="v" style="font-size:${sub && left === null ? 20 : 28}px">${!sub ? "…" : left === null ? "Unlimited" : left}</div>
          <div class="l">${sub && sub.orders_limit ? `Orders left of ${sub.orders_limit.toLocaleString("en-IN")} in this plan` : "Orders left in plan"}</div></div>`}
      </div>

` : ""}
      ${cur === "recent" ? `      <div class="sec-head"><div><div class="eyebrow">Fulfilment</div><h2>Recent orders</h2></div>
        <a class="btn btn-ghost btn-sm" href="#/orders" data-go="orders">View all orders</a></div>
      ${recent.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Order no.</th><th>Customer</th><th>PIN</th><th>Items</th><th>Total</th><th>Status</th><th>Placed</th></tr></thead>
        <tbody>${recent.map((o) => `<tr class="row-link" data-open="${esc(o.id)}" tabindex="0">
          <td class="fw800 nowrap">${esc(o.orderNo)}${o.deliveryMethod === "pickup" ? ` <span class="chip">🏬 Pickup</span>` : ""}</td><td>${esc(o.customer)}</td><td class="muted">${esc(o.pincode || "-")}</td>
          <td>${o.items}</td><td class="fw800">${money(o.total)}</td><td>${statusPill(o.status, "merchant", o.deliveryMethod)}</td>
          <td class="muted nowrap">${esc(o.placedAt)}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card card-pad"><div class="empty"><div class="big">🧾</div><h3>No orders yet</h3><p>New orders will show up here with a notification.</p></div></div>`}
` : ""}
    </div></section>`;
  }

  // Widget tiles for the dashboard (figures from local state first, then GET /api/merchants/me/dashboard)
  function moduleTiles(m, counts, productCount, plan) {
    const d = dash || {};
    const sum = {
      orders: `<b>${counts.placed || 0}</b> new · ${counts.total} total`,
      products: `<b>${productCount}</b> listed`,
      customers: d.customers != null ? `<b>${d.customers}</b> ordered from you` : "View your customers",
      preferred: d.preferred ? `<b>${d.preferred.count}</b> customer${d.preferred.count === 1 ? "" : "s"} · ${d.preferred.discount_pct ? CRViews.pct(d.preferred.discount_pct) + " off" : "offer off"}` : "Special discounts",
      delivery: d.delivery_partners != null ? `<b>${d.delivery_partners}</b> partner${d.delivery_partners === 1 ? "" : "s"}` : "Partners & tracking",
      bills: "Invoices & payment records",
      staff: d.staff != null ? `<b>${d.staff}</b> staff account${d.staff === 1 ? "" : "s"}` : "Team accounts",
      payments: m.upiId ? "UPI " + esc(m.upiId) : "Set up UPI / QR",
      subscription: plan ? `<b>${esc(plan.name)}</b>${m.planExpiry ? " · till " + esc(m.planExpiry) : ""}` : "Choose a plan",
      points: d.points ? `<b>${CRViews.pts(d.points.pending_points)}</b> points left` : "Balance & commission",
      reports: d.latest_report ? "Latest: " + esc(d.latest_report) : "Month-wise sales",
      archived: d.orders && d.orders.archived != null ? `<b>${d.orders.archived}</b> archived` : "Older closed orders",
      profile: esc(m.shortCode || "") + (m.pincode ? " · PIN " + esc(m.pincode) : ""),
      unsubscribe: m.status === "inactive" ? "<b>Store inactive</b>" : "Leave the portal",
    };
    return navItems().filter((n) => n.id !== "dashboard").map((n) => ({
      key: n.id, title: n.label, icon: n.icon, tone: n.tone, href: "#/" + n.id, attrs: `data-go="${n.id}"`, summary: sum[n.id] || "",
      badge: n.id === "orders" && counts.placed ? counts.placed : (n.id === "points" && d.points && d.points.blocked ? "!" : ""),
    }));
  }
  async function loadDashboard(root, m) {
    try {
      if (!dash || Date.now() - dashAt > 15000) { dash = await Api.merchantDashboard(); dashAt = Date.now(); }
    } catch (e) { return; }
    const s = Store.get();
    const tiles = moduleTiles(m, countOrders(s.orders), Store.productsByMerchant(m.id).length, Store.planById(m.planId));
    tiles.forEach((t) => { const el = root.querySelector(`[data-sum="${t.key}"]`); if (el) el.innerHTML = t.summary; });
    const al = root.querySelector("#dashAlerts");
    if (!al || isStaff()) return;
    const p = dash.points;
    al.innerHTML = dash.store_status === "inactive"
      ? `<div class="alert alert-warn"><span><b>Your store is inactive</b> after your unsubscribe request. Customers can't order. Your records stay available.</span><button class="btn btn-ghost btn-sm" data-go="unsubscribe">Details</button></div>`
      : p && p.blocked ? `<div class="alert alert-danger"><span><b>Your subscription points are used up.</b> New orders are paused until you renew.</span><button class="btn btn-primary btn-sm" data-go="subscription">Renew now</button></div>`
      : p && p.paid_plan && p.pending_points < 50 ? `<div class="alert alert-warn"><span><b>Only ${CRViews.pts(p.pending_points)} points left.</b> New orders pause at zero.</span><button class="btn btn-gold btn-sm" data-go="points">View points</button></div>` : "";
    al.querySelectorAll("[data-go]").forEach((a) => a.onclick = (e) => { e.preventDefault(); Store.go(a.dataset.go, {}); });
  }

  // ------------------------------------------------------------- products
  function planUsage(m) {
    const plan = Store.planById(m.planId);
    const lim = plan && typeof plan.limits.products === "number" ? plan.limits.products : null;
    const used = Store.productsByMerchant(m.id).length;
    return { used, lim, plan, full: lim !== null && used >= lim };
  }
  const catLabel = (id) => (VAASAL_SEED.CATEGORIES.find((c) => c.id === id) || {}).name || id;

  // ---- My Products: server-side search / filter / sort / pagination, Tile or List view ----
  const mp = { q: "", cat: "all", brand: "", stock: "all", source: "all", sort: "newest", page: 1, items: [], meta: null, brands: null };
  const stockCell = (n) => (n > 0 ? String(n) : `<span class="pill cancelled">Out</span>`);
  function myProductCard(p) {
    const stock = p.stock > 0 ? (p.stock <= 10 ? `<span class="stock low">${p.stock} left</span>` : `<span class="stock in">Stock ${p.stock}</span>`) : `<span class="stock out">Out of stock</span>`;
    const code = p.master_id ? `📚 Master${p.sku ? " " + esc(p.sku) : ""}` : "";
    return ProductList.card({
      id: p.id, image: p.image_url, emoji: p.emoji, name: p.name, sub: p.ta, brand: p.brand, desc: p.description, out: !(p.stock > 0),
      badge: p.discount_pct ? p.discount_pct + "% OFF" : "",
      meta: `${esc(p.unit)} · ${esc(catLabel(p.category))}${code ? " · " + code : ""}${p.merchant_sku ? " · Your SKU " + esc(p.merchant_sku) : ""} ${stock}`,
      price: `<span class="price">${money(p.price)}</span>${p.was ? `<span class="was">${money(p.was)}</span>` : ""}${p.purchase_price != null ? `<span class="muted pi-cost">Cost ${money(p.purchase_price)}</span>` : ""}${p.tax_pct ? `<span class="muted pi-cost">GST ${p.tax_pct}%</span>` : ""}`,
      action: `<div class="pi-actions"><button type="button" class="btn btn-ghost btn-sm" data-edit="${esc(p.id)}" aria-label="Edit ${esc(p.name)}">${icons.edit} <span class="hide-sm">Edit</span></button>
        <button type="button" class="btn btn-danger btn-sm" data-del="${esc(p.id)}" aria-label="Delete ${esc(p.name)}">${icons.trash}</button></div>` });
  }
  function productsPage(m) {
    const u = planUsage(m);
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Catalog</div><h2>My Products</h2>
        <p class="soft">${u.used}${u.lim !== null ? " of " + u.lim : ""} products used${u.plan ? " on the " + esc(u.plan.name) + " plan" : ""}.</p></div>
        <button class="btn btn-primary btn-sm" id="addProduct">${icons.plus} Add product</button></div>
      ${u.full ? `<div class="alert alert-warn">You've reached your plan's product limit. <button class="btn btn-gold btn-sm" data-sub-go>Upgrade plan</button></div>` : ""}
      <div class="prod-tools">
        <div class="searchbar prod-search">${icons.search}
          <input id="prodSearch" type="search" enterkeyhint="search" placeholder="Search name, brand, SKU…" value="${esc(mp.q)}" aria-label="Search your products" autocomplete="off">
          <button id="prodClear" type="button" class="search-clear ${mp.q ? "" : "hidden"}" aria-label="Clear search">${icons.close}</button></div>
        <select id="prodCat" aria-label="Filter by category"><option value="all">All categories</option>
          ${VAASAL_SEED.CATEGORIES.filter((c) => c.id !== "all").map((c) => `<option value="${c.id}" ${mp.cat === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>
        <select id="prodBrand" aria-label="Filter by brand"><option value="">All brands</option></select>
        <select id="prodStock" aria-label="Filter by stock">${[["all", "Any stock"], ["in", "In stock"], ["low", "Low stock (≤ 10)"], ["out", "Out of stock"]].map(([v, l]) => `<option value="${v}" ${mp.stock === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <select id="prodSource" aria-label="Filter by source">${[["all", "All sources"], ["master", "From Master Catalogue"], ["manual", "Added manually"]].map(([v, l]) => `<option value="${v}" ${mp.source === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <select id="prodSort" aria-label="Sort">${[["newest", "Newest"], ["name", "Name A–Z"], ["price_asc", "Price: low to high"], ["price_desc", "Price: high to low"], ["stock", "Stock: low first"]].map(([v, l]) => `<option value="${v}" ${mp.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        ${ProductList.toggle()}
      </div>
      <div class="muted" id="prodCount" role="status"></div>
      <div id="prodBody">${ProductList.skeleton(6)}</div>
    </div></section>`;
  }
  async function loadMyProducts(root, first) {
    const body = root.querySelector("#prodBody"); if (!body) return;
    try {
      const r = await Api.myProducts({ q: mp.q.trim(), category: mp.cat, brand: mp.brand, stock: mp.stock, source: mp.source, sort: mp.sort, page: mp.page, page_size: 20, facets: first ? "1" : "" });
      if (!document.body.contains(body)) return;
      mp.items = r.items; mp.meta = r; mp.page = r.page;
      if (r.facets) { mp.brands = r.facets.brands; const bs = root.querySelector("#prodBrand"); bs.innerHTML = `<option value="">All brands</option>` + mp.brands.map((b) => `<option ${b.toLowerCase() === mp.brand.toLowerCase() ? "selected" : ""}>${esc(b)}</option>`).join(""); }
      root.querySelector("#prodCount").textContent = `${r.total} of ${r.counts.all} product${r.counts.all === 1 ? "" : "s"}`;
      body.innerHTML = r.items.length ? ProductList.container("", r.items.map(myProductCard).join("")) + UI.pager(r)
        : UI.empty("📦", r.counts.all ? "No products match" : "No products yet", r.counts.all ? "Try a different search or filter." : "Use Add product to import from the Master Catalogue or add your own.");
    } catch (e) { body.innerHTML = `<div class="alert alert-danger"><span>${esc(e.message)}</span><button class="btn btn-ghost btn-sm" id="prodRetry">Retry</button></div>`; }
  }
  function bindProducts(root, m) {
    const add = root.querySelector("#addProduct");
    if (add) add.onclick = () => {
      if (planUsage(m).full) return toast("Product limit reached. Upgrade your plan to add more.", "err");
      if (["expired", "cancelled"].includes(m.status)) return toast("Renew your subscription to add products.", "err");
      CatalogUI.addProductChooser(() => productForm());      // Add Manually · Add from Master Catalogue
    };
    const reload = (resetPage) => { if (resetPage) mp.page = 1; loadMyProducts(root, false); };
    const ps = root.querySelector("#prodSearch"), clr = root.querySelector("#prodClear");
    ps.oninput = UI.debounce(() => { mp.q = ps.value; clr.classList.toggle("hidden", !mp.q); reload(true); }, 300);
    ps.onkeydown = (e) => { if (e.key === "Escape") { ps.value = ""; mp.q = ""; clr.classList.add("hidden"); reload(true); } };
    clr.onclick = () => { ps.value = ""; mp.q = ""; clr.classList.add("hidden"); ps.focus(); reload(true); };
    [["#prodCat", "cat"], ["#prodBrand", "brand"], ["#prodStock", "stock"], ["#prodSource", "source"], ["#prodSort", "sort"]].forEach(([sel, k]) => {
      root.querySelector(sel).onchange = (e) => { mp[k] = e.target.value; reload(true); };
    });
    ProductList.bindToggle(root, () => { root.querySelector("#prodBody .plist") && null; });     // same data, CSS switches the layout
    root.querySelector("#prodBody").onclick = async (e) => {
      const ed = e.target.closest("[data-edit]"), del = e.target.closest("[data-del]"), pg = e.target.closest("[data-page]");
      if (e.target.closest("#prodRetry")) return reload(false);
      if (pg && !pg.disabled) { mp.page = +pg.dataset.page; reload(false); window.scrollTo({ top: 0, behavior: "smooth" }); }
      if (ed) productForm(ed.dataset.edit);
      if (del) {
        const p = mp.items.find((x) => x.id === del.dataset.del);
        if (p && await UI.confirmDialog({ title: "Remove product?", danger: true, confirmText: "Remove",
          message: `Remove <b>${esc(p.name)}</b> from your catalog? Customers will no longer see it.${p.master_id ? " The Master Catalogue entry is not affected, and you can import it again later." : ""}` })) {
          try { await Store.removeProduct(p.id); toast("Product removed"); } catch (er) { toast(er.message, "err"); }
        }
      }
    };
    loadMyProducts(root, true);
  }

  const EN_RE = /^[A-Za-z0-9][A-Za-z0-9 .,&'()\-/%+]*$/;
  const TA_CHAR = /[\u0B80-\u0BFF]/;
  const TA_RE = /^[\u0B80-\u0BFFA-Za-z0-9 .,&'()\-/%+]+$/;
  function checkEnglish(v) {
    v = v.trim().replace(/\s+/g, " ");
    if (v.length < 2 || v.length > 80) return "Enter 2 to 80 characters";
    if (TA_CHAR.test(v)) return "Use English letters here; the Tamil name goes in the next field";
    if (!EN_RE.test(v) || !/[A-Za-z]/.test(v)) return "Use letters, numbers and . , & ' ( ) - / % + only";
    return "";
  }
  function checkTamil(v) {
    v = v.trim().replace(/\s+/g, " ");
    if (v.length < 2 || v.length > 120) return "Enter 2 to 120 characters";
    if (!TA_CHAR.test(v)) return "Tamil name must contain Tamil script (தமிழ்)";
    if (!TA_RE.test(v)) return "Tamil name has unsupported characters";
    return "";
  }

  function productForm(editId) {
    const s = Store.get();
    const m = me();
    const p = editId ? s.products.find((x) => x.id === editId) : null;
    const priv = editId ? (mp.items.find((x) => x.id === editId) || {}) : {};      // merchant-private fields from My Products
    const locked = !!(p && p.masterId);            // imported: master-owned fields are read-only
    const lk = locked ? "disabled" : "";
    const cats = VAASAL_SEED.CATEGORIES.filter((c) => c.id !== "all");
    let imageUrl = p ? p.imageUrl : "";
    let manual = !!(p && p.ta);           // an existing Tamil name is never overwritten automatically
    let seq = 0;

    const form = UI.el(`<form novalidate>
      ${locked ? `<div class="alert alert-info" style="font-size:13px">📚 Imported from the Master Catalogue${p.sku ? " (" + esc(p.sku) + ")" : ""}. You can change price, MRP, stock, image and tags. Other details are managed centrally.</div>` : ""}
      <div class="field"><label for="pfName">Product name (English)</label>
        <input id="pfName" name="name" value="${p ? esc(p.name) : ""}" autocomplete="off" maxlength="80" required ${lk}>
        <div class="field-err" data-err="name"></div></div>
      <div class="field"><label for="pfTa">Tamil name (தமிழ்) <span class="muted" style="font-weight:500">— auto-filled, you can edit</span></label>
        <div class="row" style="gap:8px"><input id="pfTa" name="ta" class="tamil" style="flex:1" value="${p ? esc(p.ta) : ""}" maxlength="120" required ${lk}>
          <button type="button" class="btn btn-ghost btn-sm" id="pfRetr" title="Translate again from the English name" ${lk}>↻ Translate</button></div>
        <div class="field-hint" id="pfTaHint">${p ? "Saved Tamil name" : "Type the English name and the Tamil name fills in automatically."}</div>
        <div class="field-err" data-err="ta"></div></div>
      <div class="field-row">
        <div class="field"><label for="pfCat">Category</label><select id="pfCat" name="category" ${lk}>
          ${cats.map((c) => `<option value="${c.id}" ${p && p.category === c.id ? "selected" : ""}>${c.emoji} ${c.name}</option>`).join("")}</select></div>
        <div class="field"><label for="pfSubcat">Subcategory</label><select id="pfSubcat" name="subcategory" ${lk}></select></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="pfUnit">Unit</label><input id="pfUnit" name="unit" value="${p ? esc(p.unit) : ""}" placeholder="e.g. 1 kg" maxlength="20" required ${lk}>
          <div class="field-err" data-err="unit"></div></div>
        <div class="field"><label for="pfBrand">Brand <span class="muted" style="font-weight:500">(optional)</span></label>
          <input id="pfBrand" name="brand" value="${p ? esc(p.brand) : ""}" maxlength="60" ${lk}></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="pfSku">SKU / product code <span class="muted" style="font-weight:500">(optional)</span></label>
          <input id="pfSku" name="sku" value="${p ? esc(p.sku) : ""}" maxlength="30" ${lk}></div>
        <div class="field"><label for="pfDesc">Description <span class="muted" style="font-weight:500">(optional)</span></label>
          <input id="pfDesc" name="description" value="${p ? esc(p.description) : ""}" maxlength="500" ${lk}></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="pfPrice">Price (₹)</label><input id="pfPrice" name="price" type="number" min="1" step="1" value="${p ? p.price : ""}" required>
          <div class="field-err" data-err="price"></div></div>
        <div class="field"><label for="pfWas">MRP / was (optional)</label><input id="pfWas" name="was" type="number" min="0" value="${p && p.was ? p.was : ""}"></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="pfCost">Purchase price (₹) <span class="muted" style="font-weight:500">(private, optional)</span></label>
          <input id="pfCost" name="purchase_price" type="number" min="0" step="1" inputmode="numeric" value="${priv.purchase_price != null ? priv.purchase_price : ""}">
          <div class="field-err" data-err="purchase_price"></div></div>
        <div class="field"><label for="pfMsku">Your SKU <span class="muted" style="font-weight:500">(optional)</span></label>
          <input id="pfMsku" name="merchant_sku" maxlength="30" value="${esc(priv.merchant_sku || "")}"><div class="field-err" data-err="merchant_sku"></div></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="pfStock">Stock</label><input id="pfStock" name="stock" type="number" min="0" step="1" value="${p ? p.stock : 50}" required>
          <div class="field-err" data-err="stock"></div></div>
        <div class="field"><label for="pfTax">GST on this item</label><select id="pfTax" name="tax" ${lk}>
          ${[0, 5, 12, 18].map((t) => `<option value="${t}" ${p && p.taxPct === t ? "selected" : ""}>${t === 0 ? "No tax" : t + "%"}</option>`).join("")}</select></div>
      </div>
      <div class="field"><label>Product image <span class="muted" style="font-weight:500">(optional)</span></label>
        <div class="row center" style="gap:12px"><div class="img-prev" id="pfPrev"></div>
          <div><input type="file" id="pfFile" accept="image/png,image/jpeg,image/webp" aria-label="Upload product image">
            <button type="button" class="btn btn-ghost btn-sm hidden" id="pfImgRm">Remove image</button></div></div>
        <div class="field-hint">Shown on the customer's product card. Falls back to the emoji below if empty.</div></div>
      <div class="field"><label for="pfEmoji">Emoji / icon</label><input id="pfEmoji" name="emoji" value="${p ? esc(p.emoji) : "🛒"}" maxlength="4"></div>
    </form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${icons.check} ${p ? "Save changes" : "Add product"}</button></div>`);
    const mod = modal({ title: p ? "Edit product" : "Add product", body: form, footer: foot });

    const $ = (sel) => form.querySelector(sel);
    const fillSubcats = (selName) => {
      const c = VAASAL_SEED.CATEGORIES.find((x) => x.id === $("#pfCat").value);
      const subs = (c && c.subcategories) || [];
      $("#pfSubcat").innerHTML = `<option value="">None</option>` + subs.map((x) => `<option ${x.name === selName ? "selected" : ""}>${esc(x.name)}</option>`).join("");
    };
    fillSubcats(p ? p.subcategory : "");
    $("#pfCat").onchange = () => fillSubcats("");
    const nameEl = $("#pfName"), taEl = $("#pfTa"), hint = $("#pfTaHint");
    const setErr = (k, msg) => { const e = form.querySelector(`[data-err="${k}"]`); if (e) e.textContent = msg || ""; };
    const prev = () => {
      $("#pfPrev").innerHTML = imageUrl ? `<img src="${esc(imageUrl)}" alt="Product preview">` : `<span>${esc($("#pfEmoji").value || "🛒")}</span>`;
      $("#pfImgRm").classList.toggle("hidden", !imageUrl);
    };
    prev();
    $("#pfEmoji").oninput = prev;

    async function autoTranslate(force) {
      const text = nameEl.value.trim();
      if (!text || checkEnglish(text)) return;
      const my = ++seq;
      hint.textContent = "Translating…";
      try {
        const r = await Api.translate(text);
        if (my !== seq) return;                                   // a newer request superseded this one
        if (manual && !force) return;                             // never overwrite manual edits
        taEl.value = r.tamil; manual = false; setErr("ta", "");
        hint.textContent = r.approximate
          ? "Auto-translated (some words were transliterated). Please review and correct if needed."
          : "Auto-translated from the English name. You can edit it.";
        hint.className = "field-hint " + (r.approximate ? "warn" : "ok");
      } catch (e) {
        if (my === seq) { hint.textContent = "Couldn't auto-translate. Please type the Tamil name."; hint.className = "field-hint warn"; }
      }
    }
    const debounced = UI.debounce(() => autoTranslate(false), 450);
    nameEl.addEventListener("input", () => { setErr("name", ""); debounced(); });
    nameEl.addEventListener("blur", () => { setErr("name", nameEl.value ? checkEnglish(nameEl.value) : ""); });
    taEl.addEventListener("input", () => {
      // typing = manual edit (stop auto-fill); emptying the box re-enables auto-fill
      manual = taEl.value.trim() !== "";
      hint.textContent = manual ? "Edited by you — won't be overwritten." : "Type the English name to auto-fill.";
      hint.className = "field-hint";
      setErr("ta", "");
    });
    taEl.addEventListener("blur", () => { if (taEl.value) setErr("ta", checkTamil(taEl.value)); });
    $("#pfRetr").onclick = async () => {
      if (manual && taEl.value.trim()) {
        const ok = await UI.confirmDialog({ title: "Replace Tamil name?", message: "This replaces the Tamil name you entered with a fresh translation.", confirmText: "Replace" });
        if (!ok) return;
      }
      autoTranslate(true);
    };

    $("#pfFile").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const data = await UI.readImage(f, 800);
        const r = await Api.upload({ kind: "product", data_url: data });
        imageUrl = r.url; prev();
      } catch (err) { toast(err.message || "Image upload failed", "err"); }
      e.target.value = "";
    };
    $("#pfImgRm").onclick = () => { imageUrl = ""; prev(); };

    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => {
      const fd = new FormData(form);
      let bad = false;
      const e1 = locked ? "" : checkEnglish(fd.get("name") || ""); setErr("name", e1);
      const e2 = locked ? "" : checkTamil(fd.get("ta") || ""); setErr("ta", e2);
      const price = +fd.get("price"), stock = fd.get("stock") === "" ? -1 : +fd.get("stock");
      const e3 = !(price >= 1) ? "Enter a price of ₹1 or more" : ""; setErr("price", e3);
      const e4 = !locked && !(fd.get("unit") || "").trim() ? "Enter a unit, e.g. 1 kg" : ""; setErr("unit", e4);
      const e5 = !(stock >= 0) || !Number.isInteger(stock) ? "Enter a whole number, 0 or more" : ""; setErr("stock", e5);
      bad = !!(e1 || e2 || e3 || e4 || e5);
      if (bad) { const first = form.querySelector(".field-err:not(:empty)"); if (first) first.scrollIntoView({ block: "center" }); return; }
      // (disabled inputs of imported products are not in FormData, so fall back to the saved record)
      const pick = (k, cur) => (locked ? cur : fd.get(k));
      const data = {
        name: (pick("name", p && p.name) || "").trim().replace(/\s+/g, " "), ta: (pick("ta", p && p.ta) || "").trim().replace(/\s+/g, " "),
        category: pick("category", p && p.category), subcategory: pick("subcategory", p && p.subcategory) || "",
        brand: (pick("brand", p && p.brand) || "").trim(), sku: (pick("sku", p && p.sku) || "").trim().toUpperCase(),
        description: (pick("description", p && p.description) || "").trim(), emoji: fd.get("emoji") || "🛒", price,
        unit: (pick("unit", p && p.unit) || "").trim(), stock, was: fd.get("was") ? +fd.get("was") : null,
        taxPct: locked ? p.taxPct : +fd.get("tax"), imageUrl,
        purchasePrice: fd.get("purchase_price") === "" ? null : +fd.get("purchase_price"), merchantSku: (fd.get("merchant_sku") || "").trim(),
      };
      UI.busy(ev.currentTarget, async () => {
        try {
          if (p) { await Store.updateProduct(p.id, data); toast("Product updated", "gold"); }
          else {
            await Store.addProduct(Object.assign({ merchantId: m.id, tags: data.was ? ["deal"] : [] }, data));
            toast("Product added", "gold");
          }
          mod.close();
        } catch (err) {
          if (err.fields) { Object.entries(err.fields).forEach(([k, v]) => setErr(k, v)); }
          toast(err.message || "Could not save the product", "err");
        }
      }, "Saving…");
    };
  }

  // ------------------------------------------------------------ customers
  function customersPage(m) {
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Your service area</div><h2>Customers</h2>
        <p class="soft">Customers who have ordered from you or live in PIN codes you deliver to.</p></div>
        <input id="custPin" inputmode="numeric" maxlength="6" placeholder="Filter by PIN" value="${esc(cache.customersPin)}" aria-label="Filter customers by PIN code"></div>
      <div id="custBody">${UI.skeleton(3)}</div></div></section>`;
  }
  async function loadCustomers(root) {
    const box = root.querySelector("#custBody");
    if (!box) return;
    try {
      const pin = cache.customersPin.length === 6 ? cache.customersPin : "";
      const list = await Api.myCustomers({ pincode: pin });
      if (!document.body.contains(box)) return;
      setTimeout(() => {
        box.querySelectorAll("[data-pref]").forEach((b) => b.onclick = () => UI.busy(b, async () => {
          try { await Api.addPreferred({ customer_id: +b.dataset.pref }); toast("Marked as a Preferred Customer", "gold"); dash = null; loadCustomers(root); } catch (e) { toast(e.message, "err"); }
        }, "Saving…"));
        box.querySelectorAll("[data-unpref]").forEach((b) => b.onclick = () => UI.busy(b, async () => {
          try { await Api.removePreferred(+b.dataset.unpref); toast("No longer a Preferred Customer"); dash = null; loadCustomers(root); } catch (e) { toast(e.message, "err"); }
        }, "Saving…"));
        box.querySelectorAll("[data-go]").forEach((a) => a.onclick = (e) => { e.preventDefault(); Store.go(a.dataset.go, {}); });
      }, 0);
      box.innerHTML = list.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Customer</th><th>Mobile</th><th>PIN</th><th>Area</th><th>Distance</th><th>Orders</th><th>Spent</th><th class="right">Preferred</th></tr></thead>
        <tbody>${list.map((c) => `<tr><td class="fw800">${esc(c.name)}${c.preferred ? ` <span class="chip" title="Preferred Customer">⭐ Preferred</span>` : ""}</td><td>${esc(c.phone || "")}</td>
          <td>${esc(c.pincode || "-")}</td><td class="muted">${esc(c.area || "")}</td>
          <td>${c.distance_km != null ? c.distance_km + " km" : "–"}</td><td>${c.orders}</td><td>${money(c.spent)}</td>
          <td class="right nowrap">${c.preferred ? `<button class="btn btn-ghost btn-sm" data-unpref="${c.id}">Remove</button>`
            : `<button class="btn btn-gold btn-sm" data-pref="${c.id}">⭐ Make preferred</button>`}</td></tr>`).join("")}</tbody></table></div>
        <p class="muted mt8" style="font-size:12.5px">Preferred Customers get your special discount. <a href="#/preferred" data-go="preferred">Set the discount →</a></p>`
        : `<div class="card card-pad"><div class="empty"><div class="big">👥</div><h3>No customers found</h3><p>${pin ? "No customers for PIN " + esc(pin) + "." : "Customers in your service area will appear here."}</p></div></div>`;
    } catch (e) { box.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
  }

  // ------------------------------------------------------------- delivery
  let delPin = "";
  function deliveryPage(m) {
    const s = Store.get();
    let riders = s.riders.slice();
    if (delPin.length === 6) riders = riders.filter((r) => r.servicePincodes.includes(delPin));
    const jobs = s.orders.filter((o) => ["confirmed", "packing", "out"].includes(o.status));
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Fleet near you</div><h2>Delivery partners</h2>
        <p class="soft">${isStaff() ? "Track partners and active deliveries for your store." : "Partners you register work only for your store. Legacy platform partners serving your area are listed too."}</p></div>
        <div class="filter-bar"><input id="delPin" inputmode="numeric" maxlength="6" placeholder="Filter by PIN" value="${esc(delPin)}" aria-label="Filter delivery partners by PIN code">
          ${isStaff() ? "" : `<button class="btn btn-primary btn-sm" id="addPartner">${icons.plus} Register delivery partner</button>`}</div></div>
      ${riders.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Partner</th><th>Vehicle</th><th>Base PIN</th><th>Serves</th><th>Distance</th><th>Status</th>${isStaff() ? "" : `<th class="right">Actions</th>`}</tr></thead>
        <tbody>${riders.map((r) => `<tr><td class="fw800">${esc(r.name)} ${r.createdByMerchantId === m.id ? `<span class="chip">Your store</span>` : `<span class="chip">Platform</span>`}<div class="muted" style="font-weight:500">${esc(r.phone)}</div></td>
          <td class="muted">${esc(r.vehicle)}</td><td>${esc(r.pincode || "-")}</td>
          <td style="max-width:220px"><span class="chips">${r.servicePincodes.slice(0, 6).map((p) => `<span class="chip">${esc(p)}</span>`).join("")}${r.servicePincodes.length > 6 ? `<span class="chip">+${r.servicePincodes.length - 6}</span>` : ""}</span></td>
          <td>${r.distanceKm != null ? r.distanceKm + " km" : "–"}</td>
          <td><span class="pill ${r.online ? "active" : "expired"}">${r.online ? "Online" : "Offline"}</span></td>
          ${isStaff() ? "" : `<td class="right nowrap">${r.createdByMerchantId === m.id ? `<button class="btn btn-ghost btn-sm" data-pedit="${esc(r.id)}" aria-label="Edit ${esc(r.name)}">${icons.edit}</button>
            <button class="btn btn-danger btn-sm" data-pdel="${esc(r.id)}" aria-label="Delete ${esc(r.name)}">${icons.trash}</button>` : `<span class="muted" style="font-size:12px">Managed by platform</span>`}</td>`}</tr>`).join("")}</tbody></table></div>`
        : `<div class="card card-pad"><div class="empty"><div class="big">🛵</div><h3>No delivery partners found</h3><p>No partner serves ${delPin.length === 6 ? "PIN " + esc(delPin) : "your area"} yet.</p></div></div>`}

      <div class="sec-head"><div><div class="eyebrow">Assignments</div><h2>Active deliveries</h2></div></div>
      ${jobs.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Order</th><th>Deliver to</th><th>PIN</th><th>Status</th><th>Partner</th><th></th></tr></thead>
        <tbody>${jobs.map((o) => { const r = o.assignedTo ? Store.riderById(o.assignedTo) : null; return `<tr>
          <td class="fw800 nowrap">${esc(o.orderNo)}</td><td>${esc(o.customer)}<div class="muted" style="font-size:12px">${esc(o.address)}</div></td>
          <td>${esc(o.pincode || "-")}</td><td>${statusPill(o.status, "merchant", o.deliveryMethod)}</td>
          <td>${r ? "🛵 " + esc(r.name) : `<span class="muted">Unassigned</span>`}</td>
          <td class="right"><button class="btn btn-ghost btn-sm" data-open="${esc(o.id)}">${isStaff() ? "View" : r ? "Manage" : "Assign"}</button></td></tr>`; }).join("")}</tbody></table></div>`
        : `<div class="card card-pad"><div class="empty"><div class="big">📦</div><h3>No active deliveries</h3><p>Confirmed orders waiting for a delivery partner show up here.</p></div></div>`}
    </div></section>`;
  }

  // ------------------------------------------------------- bills & payments
  let billQ = "", billPay = "all", billPage = 1;
  const BILL_PAGE = 10;
  const payBadge = (o) => {
    const st = o.status === "cancelled" ? "cancelled" : o.paymentStatus;
    const label = { paid: "Paid", pending: "Awaiting payment", cod: "Cash on delivery", failed: "Failed", cancelled: "Cancelled" }[st] || st;
    return `<span class="pill ${st === "paid" ? "active" : st === "cancelled" ? "cancelled" : "pending"}">${label}</span>`;
  };
  function billFiltered() {
    const q = billQ.toLowerCase();
    return Store.get().orders.filter((o) => {
      if (billPay !== "all" && (o.status === "cancelled" ? "cancelled" : o.paymentStatus) !== billPay) return false;
      return !q || [o.orderNo, o.customer, o.payment, o.phone].join(" ").toLowerCase().includes(q);
    });
  }
  function billRows() {
    const list = billFiltered();
    const pages = Math.max(1, Math.ceil(list.length / BILL_PAGE));
    billPage = Math.min(billPage, pages);
    const rows = list.slice((billPage - 1) * BILL_PAGE, billPage * BILL_PAGE);
    if (!rows.length) return UI.empty("🧾", "No bills found", "Orders and their bills appear here as customers order.");
    return `<div class="card table-card table-scroll"><table class="table-stack">
      <thead><tr><th>Order</th><th>Date</th><th>Customer</th><th>Payment</th><th>Status</th><th class="n">Tax</th><th class="n">Bill total</th><th class="right">Bill</th></tr></thead>
      <tbody>${rows.map((o) => `<tr>
        <td data-label="Order" class="fw800 nowrap">${esc(o.orderNo)}</td><td data-label="Date" class="muted nowrap">${esc(o.placedAt)}</td>
        <td data-label="Customer">${esc(o.customer)}</td><td data-label="Payment">${esc(o.payment)}</td>
        <td data-label="Status">${payBadge(o)}</td><td data-label="Tax" class="n">${o.tax ? money(o.tax) : "–"}</td>
        <td data-label="Total" class="n fw800">${money(o.total)}</td>
        <td data-label="Bill" class="right nowrap"><button class="btn btn-ghost btn-sm" data-open="${esc(o.id)}">View</button>
          <button class="btn btn-ghost btn-sm" data-billpdf="${esc(o.id)}" aria-label="Download bill ${esc(o.orderNo)}">PDF</button></td></tr>`).join("")}</tbody></table></div>
      ${UI.pager({ page: billPage, pages, total: list.length })}`;
  }
  function billsPage(m) {
    const orders = Store.get().orders;
    const live = orders.filter((o) => o.status !== "cancelled");
    const sum = (arr) => arr.reduce((a, o) => a + o.total, 0);
    const billed = sum(live), received = sum(live.filter((o) => o.paymentStatus === "paid"));
    const cod = sum(live.filter((o) => o.paymentStatus === "cod")), awaiting = sum(live.filter((o) => o.paymentStatus === "pending"));
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Billing</div><h2>Bills &amp; payments</h2>
        <p class="soft">Customer bills and payment records for ${esc(m.name)}. ${isStaff() ? "View only." : ""}</p></div>
        ${isStaff() ? "" : `<button class="btn btn-ghost btn-sm" data-go="subscription">Subscription payments &amp; invoices</button>`}</div>
      <div class="stat-grid">
        <div class="stat"><div class="ico g">🧾</div><div class="v">${money(billed)}</div><div class="l">Billed (excl. cancelled)</div></div>
        <div class="stat"><div class="ico g">✅</div><div class="v">${money(received)}</div><div class="l">Payments received</div></div>
        <div class="stat"><div class="ico y">💵</div><div class="v">${money(cod)}</div><div class="l">Cash on delivery to collect</div></div>
        <div class="stat"><div class="ico c">⏳</div><div class="v">${money(awaiting)}</div><div class="l">Online payments awaiting</div></div>
      </div>
      <div class="prod-tools mt16">
        <div class="searchbar prod-search">${icons.search}<input id="billSearch" type="search" placeholder="Search order no., customer, method…" value="${esc(billQ)}" aria-label="Search bills" autocomplete="off"></div>
        <select id="billPay" aria-label="Filter by payment status">
          ${[["all", "All payments"], ["paid", "Paid"], ["cod", "Cash on delivery"], ["pending", "Awaiting payment"], ["cancelled", "Cancelled"]].map(([v, l]) => `<option value="${v}" ${billPay === v ? "selected" : ""}>${l}</option>`).join("")}</select>
      </div>
      <div id="billBody">${billRows()}</div>
    </div></section>`;
  }
  function bindBills(root) {
    const body = root.querySelector("#billBody");
    const refresh = () => { body.innerHTML = billRows(); wire(); };
    const wire = () => {
      body.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => Store.go("order", { id: b.dataset.open }));
      body.querySelectorAll("[data-billpdf]").forEach((b) => b.onclick = () => UI.busy(b, async () => {
        try { UI.download(await Api.invoicePdf(b.dataset.billpdf, "a4"), b.dataset.billpdf + ".pdf"); }
        catch (e) { toast(e.message || "Could not download the bill", "err"); }
      }, "…"));
      body.querySelectorAll("[data-page]").forEach((b) => b.onclick = () => { if (!b.disabled) { billPage = +b.dataset.page; refresh(); } });
    };
    const si = root.querySelector("#billSearch");
    si.oninput = UI.debounce(() => { billQ = si.value.trim(); billPage = 1; refresh(); }, 200);
    root.querySelector("#billPay").onchange = (e) => { billPay = e.target.value; billPage = 1; refresh(); };
    wire();
  }

  // ------------------------------------------------------------------ staff
  function staffPage(m) {
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Team</div><h2>Staff accounts</h2>
        <p class="soft">Staff are linked to <b>${esc(m.name)}</b> only and see just the modules you tick for them. <b>Manage orders</b> lets a staff member confirm, process and dispatch this store's orders (not cancel them or mark payments). Staff never get product, price, stock, payment, points or settings access.</p></div>
        <button class="btn btn-primary btn-sm" id="addStaff">${icons.plus} Register staff</button></div>
      <div id="staffBody">${UI.skeleton(3)}</div></div></section>`;
  }
  async function loadStaff(root) {
    const box = root.querySelector("#staffBody");
    if (!box) return;
    try {
      const r = await Api.myStaff();
      if (!document.body.contains(box)) return;
      box.innerHTML = `<p class="muted" style="margin-bottom:10px">${r.used} of ${r.limit == null ? "unlimited" : r.limit} staff account${r.limit === 1 ? "" : "s"} used on your plan.</p>` +
        (r.staff.length ? `<div class="card table-card table-scroll"><table class="table-stack">
          <thead><tr><th>Name</th><th>Login email</th><th>Mobile</th><th>Access</th><th>Status</th><th>Last sign-in</th><th class="right">Actions</th></tr></thead>
          <tbody>${r.staff.map((u) => `<tr><td data-label="Name" class="fw800">${esc(u.name)}</td><td data-label="Email">${esc(u.email)}</td>
            <td data-label="Mobile">${esc(u.phone || "–")}</td>
            <td data-label="Access">${(u.permissions || []).includes("orders.manage") ? `<span class="chip">✅ Manage orders</span>` : ((u.permissions || []).includes("orders.view") ? `<span class="chip">👁 View orders</span>` : `<span class="chip">No order access</span>`)}
              <div class="muted" style="font-size:11.5px">${(u.permissions || []).filter((p) => !p.startsWith("orders.")).map((p) => STAFF_PERMS_LABEL[p] || p).join(", ")}</div></td>
            <td data-label="Status"><span class="pill ${u.status === "active" ? "active" : "expired"}">${esc(u.status)}</span></td>
            <td data-label="Last sign-in" class="muted nowrap">${esc(u.last_login || "Never")}</td>
            <td data-label="Actions" class="right nowrap"><button class="btn btn-ghost btn-sm" data-sedit="${u.id}" aria-label="Edit ${esc(u.name)}">${icons.edit}</button>
              <button class="btn btn-danger btn-sm" data-sdel="${u.id}" aria-label="Delete ${esc(u.name)}">${icons.trash}</button></td></tr>`).join("")}</tbody></table></div>`
          : UI.empty("👥", "No staff yet", "Register staff so they can follow orders and bills without access to products or payments."));
      box.querySelectorAll("[data-sedit]").forEach((b) => b.onclick = () => staffForm(r.staff.find((x) => x.id === +b.dataset.sedit), root));
      box.querySelectorAll("[data-sdel]").forEach((b) => b.onclick = async () => {
        const u = r.staff.find((x) => x.id === +b.dataset.sdel);
        if (!await UI.confirmDialog({ title: "Delete staff account?", danger: true, confirmText: "Delete", message: `Delete <b>${esc(u.name)}</b>? They will no longer be able to sign in.` })) return;
        try { await Api.deleteStaff(u.id); toast("Staff account deleted"); loadStaff(root); } catch (e) { toast(e.message || "Could not delete", "err"); }
      });
    } catch (e) { box.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
  }
  const STAFF_PERMS = [
    ["orders.view", "View orders", "See this store's orders and their bills"],
    ["orders.manage", "Manage orders", "Confirm, process, dispatch and complete orders; assign delivery partners"],
    ["delivery.track", "Track deliveries", "Delivery partners and live delivery status"],
    ["bills.view", "View bills", "Order invoices"],
    ["payments.view", "View payment records", "Payment status of orders"],
    ["reports.view", "View monthly reports", "This store's monthly sales reports"],
  ];
  const STAFF_PERMS_LABEL = Object.fromEntries(STAFF_PERMS.map(([k, l]) => [k, l]));
  const STAFF_DEFAULT = ["orders.view", "delivery.track", "bills.view", "payments.view"];
  function staffForm(u, root) {
    const have = u ? (u.permissions || []) : STAFF_DEFAULT;
    const form = UI.el(`<form novalidate>
      <div class="field"><label for="sfName">Full name</label><input id="sfName" name="name" value="${u ? esc(u.name) : ""}" maxlength="60" required><div class="field-err" data-err="name"></div></div>
      <div class="field"><label for="sfEmail">Login email</label><input id="sfEmail" name="email" type="email" autocomplete="off" value="${u ? esc(u.email) : ""}" required><div class="field-err" data-err="email"></div></div>
      <div class="field"><label for="sfPhone">Mobile number</label><input id="sfPhone" name="phone" type="tel" inputmode="tel" value="${u ? esc(u.phone || "") : ""}" placeholder="98765 43210"><div class="field-err" data-err="phone"></div></div>
      <div class="field"><label for="sfPw">${u ? "New password (leave empty to keep)" : "Password"}</label><input id="sfPw" name="password" type="password" autocomplete="new-password" minlength="8" ${u ? "" : "required"}>
        <div class="field-hint">At least 8 characters.</div><div class="field-err" data-err="password"></div></div>
      ${u ? `<div class="field"><label for="sfStatus">Status</label><select id="sfStatus" name="status">
        ${["active", "suspended", "inactive"].map((x) => `<option value="${x}" ${u.status === x ? "selected" : ""}>${x[0].toUpperCase() + x.slice(1)}</option>`).join("")}</select></div>` : ""}
      <fieldset class="field"><legend class="fw800" style="font-size:14px;margin-bottom:6px">Access for this staff member</legend>
        <div class="perm-grid">${STAFF_PERMS.map(([k, l, h]) => `<label><input type="checkbox" name="perm" value="${k}" ${have.includes(k) ? "checked" : ""}>
          <span><b>${esc(l)}</b><br><span class="muted" style="font-size:12px">${esc(h)}</span></span></label>`).join("")}</div>
        <div class="field-hint">Manage orders includes View orders.</div></fieldset>
    </form>`);
    const mg = form.querySelector('input[value="orders.manage"]'), vw = form.querySelector('input[value="orders.view"]');
    mg.onchange = () => { if (mg.checked) vw.checked = true; };
    vw.onchange = () => { if (!vw.checked) mg.checked = false; };
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${icons.check} ${u ? "Save changes" : "Register staff"}</button></div>`);
    const mod = modal({ title: u ? "Edit staff" : "Register staff", body: form, footer: foot });
    const err = (k, msg) => { const e = form.querySelector(`[data-err="${k}"]`); if (e) e.textContent = msg || ""; };
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => {
      const fd = new FormData(form);
      const name = (fd.get("name") || "").trim(), email = (fd.get("email") || "").trim().toLowerCase(), phone = (fd.get("phone") || "").trim(), pw = fd.get("password") || "";
      let bad = false;
      err("name", name.length < 2 ? (bad = true, "Enter the staff member's name") : "");
      err("email", !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? (bad = true, "Enter a valid email address") : "");
      err("phone", phone && !UI.isPhone(phone) ? (bad = true, "Enter a valid 10-digit mobile number") : "");
      err("password", (!u || pw) && pw.length < 8 ? (bad = true, "Use at least 8 characters") : "");
      if (bad) return;
      const body = { name, email, phone, password: pw || null, status: u ? fd.get("status") : "active",
        permissions: [...form.querySelectorAll('input[name="perm"]:checked')].map((x) => x.value) };
      UI.busy(ev.currentTarget, async () => {
        try {
          if (u) await Api.updateStaff(u.id, body); else await Api.addStaff(body);
          toast(u ? "Staff updated" : "Staff registered", "gold"); mod.close(); loadStaff(root);
        } catch (e) { if (e.fields) Object.entries(e.fields).forEach(([k, v]) => err(k, v)); toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }

  // ------------------------------------------------------- payment settings
  // Where CUSTOMERS send money for their orders: the store's UPI ID and/or QR image.
  function paymentSettingsPage(m) {
    const s = Store.get();
    const waiting = s.orders.filter((o) => o.paymentMethod !== "cod" && o.paymentStatus === "pending" && o.status !== "cancelled").slice(0, 8);
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Get paid</div><h2>Payment settings</h2>
        <p class="soft">Add your store's UPI ID or QR code. Customers who pay online see it on their order, with the exact amount filled in, and you mark the order paid when the money arrives.</p></div></div>
      <div id="payCfgBox">${UI.skeleton(2)}</div>
      <div class="sec-head"><div><div class="eyebrow">Follow up</div><h2>Online orders awaiting payment</h2></div></div>
      ${waiting.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Order</th><th>Customer</th><th>Method</th><th>Amount</th><th>Status</th><th></th></tr></thead>
        <tbody>${waiting.map((o) => `<tr><td class="fw800 nowrap">${esc(o.orderNo)}</td><td>${esc(o.customer)}</td><td>${esc(o.payment)}</td>
          <td class="fw800">${money(o.total)}</td><td>${statusPill(o.status, "merchant", o.deliveryMethod)}</td>
          <td class="right"><button class="btn btn-gold btn-sm" data-open="${esc(o.id)}">Open &amp; confirm payment</button></td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card card-pad"><div class="empty"><div class="big">✅</div><h3>Nothing waiting</h3><p>Online payments that still need your confirmation will be listed here.</p></div></div>`}
    </div></section>`;
  }
  async function bindPaymentSettings(root) {
    const box = root.querySelector("#payCfgBox");
    let cfg;
    try { cfg = await Api.myPaymentSettings(); } catch (e) { if (box) box.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; return; }
    if (!box || !document.body.contains(box)) return;
    let qrUrl = cfg.qr_url || "";
    const methods = cfg.methods || [];
    box.innerHTML = `
      <form id="pmForm" class="card card-pad" novalidate style="margin-bottom:16px">
        <h3 style="margin-top:0">Payment options for your customers</h3>
        <p class="soft" style="font-size:13px">Choose how customers of <b>${esc(me().name)}</b> may pay. Only the options you switch on are shown at checkout for your store; other stores choose their own.</p>
        <div class="pay-list" style="margin-top:10px">${methods.map((pm) => `
          <label class="pay-card ${pm.enabled ? "sel" : ""}">
            <input type="checkbox" name="pm" value="${esc(pm.code)}" ${pm.enabled ? "checked" : ""}>
            <img src="${esc(pm.logo)}" alt="" loading="lazy">
            <div class="grow"><div class="fw800">${esc(pm.label)}</div><div class="muted" style="font-size:12px">${esc(pm.description || "")}</div>
              ${pm.needs_upi ? `<div class="muted" style="font-size:11px">Shown to customers once you save a UPI ID or QR image below.</div>` : ""}</div>
            <span class="pay-check" aria-hidden="true">✓</span></label>`).join("") || `<div class="muted">No payment options are available on Vaasal right now.</div>`}</div>
        <div class="field-err" id="pmErr" role="alert"></div>
        <div class="row wrap-gap center mt12"><button class="btn btn-primary" type="submit">${icons.check} Save payment options</button>
          <span class="muted" style="font-size:12px" id="pmNow">Customers see now: ${esc(methods.filter((x) => (cfg.offered || []).includes(x.code)).map((x) => x.label).join(", ") || "none")}</span></div>
      </form>`;
    box.insertAdjacentHTML("beforeend", `
      ${cfg.configured ? "" : `<div class="alert alert-warn" style="margin-bottom:14px">No UPI ID or QR yet, so customers can't see how to pay you online.</div>`}
      <form id="storePayForm" class="card card-pad settings-grid" novalidate>
        <div>
          <div class="field"><label for="spUpi">Store UPI ID (VPA)</label><input id="spUpi" name="upi_id" value="${esc(cfg.upi_id)}" placeholder="store@bank" autocomplete="off"><div class="field-err" data-err="upi_id"></div>
            <div class="field-hint">Customers get a QR made from this ID with the order amount. Same UPI ID as in your Store profile.</div></div>
          <div class="field"><label for="spNote">Message for customers (optional)</label><input id="spNote" name="note" value="${esc(cfg.note)}" maxlength="200" placeholder="e.g. Add your order number in the remark"></div>
          <div class="field"><label>Your own QR image (optional)</label>
            <div class="row center wrap-gap" style="gap:12px"><div class="qr-box small" id="spQrPrev"></div>
              <div><label class="btn btn-ghost btn-sm" for="spQrFile">Upload QR image</label><input type="file" id="spQrFile" accept="image/png,image/jpeg,image/webp" class="sr-only">
                <button type="button" class="btn btn-ghost btn-sm" id="spQrRm">Remove</button>
                <div class="field-hint">Used when you have no UPI ID. PNG / JPG / WebP.</div></div></div></div>
          <button class="btn btn-primary" type="submit">${icons.check} Save payment settings</button>
        </div>
        <div class="settings-preview"><div class="eyebrow">What customers scan</div><div class="qr-box" id="spPrev" aria-live="polite"></div>
          <div class="muted" style="font-size:12px;margin-top:6px;text-align:center" id="spCap"></div></div>
      </form>`);
    const pmForm = box.querySelector("#pmForm");
    pmForm.querySelectorAll('input[name="pm"]').forEach((c) => c.onchange = () => c.closest(".pay-card").classList.toggle("sel", c.checked));
    pmForm.onsubmit = (ev) => {
      ev.preventDefault();
      pmForm.querySelectorAll('input[name="pm"]').forEach((c) => c.closest(".pay-card").classList.toggle("sel", c.checked));
      const codes = [...pmForm.querySelectorAll('input[name="pm"]:checked')].map((x) => x.value);
      const perr = pmForm.querySelector("#pmErr"); perr.textContent = "";
      if (!codes.length) { perr.textContent = "Keep at least one payment option for your customers"; return; }
      UI.busy(pmForm.querySelector("button[type=submit]"), async () => {
        try {
          const saved = await Api.saveMyPaymentSettings({ upi_id: cfg.upi_id, note: cfg.note, qr_url: cfg.qr_url, payment_methods: codes });
          Object.assign(cfg, saved);
          pmForm.querySelector("#pmNow").textContent = "Customers see now: " + (saved.methods || []).filter((x) => (saved.offered || []).includes(x.code)).map((x) => x.label).join(", ");
          toast("Payment options saved", "gold");
        } catch (e) { perr.textContent = e.message || "Could not save"; }
      }, "Saving…");
    };
    const form = box.querySelector("#storePayForm");
    const drawUp = () => { box.querySelector("#spQrPrev").innerHTML = qrUrl ? `<img src="${esc(qrUrl)}" alt="Uploaded QR image">` : `<span class="muted">None</span>`; box.querySelector("#spQrRm").classList.toggle("hidden", !qrUrl); };
    const drawPrev = (c) => {
      const el = box.querySelector("#spPrev"), cap = box.querySelector("#spCap");
      if (c.preview_qr) { el.innerHTML = `<img src="${c.preview_qr}" alt="QR code for ${esc(c.upi_id)}">`; cap.textContent = c.upi_id + " · the amount is added per order"; }
      else if (c.qr_url) { el.innerHTML = `<img src="${esc(c.qr_url)}" alt="Uploaded QR image">`; cap.textContent = "Your uploaded QR image"; }
      else { el.innerHTML = `<span class="muted">Save a UPI ID to see the QR</span>`; cap.textContent = ""; }
    };
    drawUp(); drawPrev(cfg);
    box.querySelector("#spQrFile").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const r = await Api.upload({ kind: "logo", data_url: await UI.readImage(f, 800) }); qrUrl = r.url; drawUp(); toast("QR image uploaded. Remember to save.", "gold"); }
      catch (err) { toast(err.message || "Upload failed", "err"); }
      e.target.value = "";
    };
    box.querySelector("#spQrRm").onclick = () => { qrUrl = ""; drawUp(); };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = new FormData(form), upi = (fd.get("upi_id") || "").trim();
      const err = form.querySelector('[data-err="upi_id"]'); err.textContent = "";
      if (upi && !/^[A-Za-z0-9.\-_]{2,}@[A-Za-z][A-Za-z0-9.]{1,}$/.test(upi)) { err.textContent = "Enter a valid UPI ID, e.g. name@bank"; return; }
      UI.busy(form.querySelector("button[type=submit]"), async () => {
        try {
          const saved = await Api.saveMyPaymentSettings({ upi_id: upi, note: fd.get("note"), qr_url: qrUrl });
          Object.assign(cfg, saved); drawPrev(saved); await Store.refreshMerchants(); toast("Payment settings saved", "gold");
          const now = box.querySelector("#pmNow");
          if (now) now.textContent = "Customers see now: " + (saved.methods || []).filter((x) => (saved.offered || []).includes(x.code)).map((x) => x.label).join(", ");
        } catch (e) { err.textContent = e.message || "Could not save"; toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
    root.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => Store.go("order", { id: b.dataset.open }));
  }

  // Merchant Admin registers a delivery partner for THEIR store (private to this store).
  function partnerForm(editId) {
    const m = me();
    const r = editId ? Store.riderById(editId) : null;
    const form = UI.el(`<form novalidate>
      <div class="alert alert-info" style="font-size:12px;margin-bottom:12px">This partner works only for <b>${esc(m.name)}</b> and must serve PIN codes inside your delivery zones.</div>
      <div class="field-row">
        <div class="field"><label for="pfName">Full name</label><input id="pfName" value="${r ? esc(r.name) : ""}"><div class="field-err" data-err="name"></div></div>
        <div class="field"><label for="pfMob">Mobile number</label><input id="pfMob" inputmode="tel" value="${r ? esc(r.phone || "") : ""}" placeholder="98765 43210"><div class="field-err" data-err="phone"></div></div></div>
      <div class="field-row">
        <div class="field"><label for="pfVeh">Vehicle</label><input id="pfVeh" value="${r ? esc(r.vehicle || "") : ""}" placeholder="Bike · TN 09 AB 1234"></div>
        <div class="field"><label for="pfBase">Base PIN code</label><input id="pfBase" inputmode="numeric" maxlength="6" value="${r ? esc(r.pincode || "") : esc(m.pincode || "")}"><div class="field-err" data-err="pin"></div></div></div>
      <div class="field"><label for="pfServes">PIN codes served (optional)</label><input id="pfServes" value="${r ? esc(r.servicePincodes.join(", ")) : ""}" placeholder="Leave empty to serve the base PIN only"><div class="field-err" data-err="svc"></div></div>
      <label class="save-addr"><input type="checkbox" id="pfOnline" ${!r || r.online ? "checked" : ""}> Online (can accept orders)</label>
      <div class="eyebrow" style="margin:12px 0 8px">Login account ${r && r.loginEmail ? "(leave password empty to keep it)" : "(required)"}</div>
      <div class="field-row">
        <div class="field"><label for="pfLogin">Login email</label><input id="pfLogin" type="email" value="${r && r.loginEmail ? esc(r.loginEmail) : ""}" placeholder="partner@example.com"><div class="field-err" data-err="email"></div></div>
        <div class="field"><label for="pfPass">${r && r.loginEmail ? "New password" : "Password"}</label><input id="pfPass" type="password" autocomplete="new-password" placeholder="min 6 characters"><div class="field-err" data-err="pwd"></div></div></div>
    </form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${icons.check} ${r ? "Save changes" : "Register partner"}</button></div>`);
    const mod = modal({ title: r ? "Edit delivery partner" : "Register delivery partner", body: form, footer: foot });
    const $ = (id) => form.querySelector(id), err = (k, t) => { form.querySelector(`[data-err="${k}"]`).textContent = t || ""; };
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => {
      const name = $("#pfName").value.trim(), phone = $("#pfMob").value.trim(), pin = $("#pfBase").value.trim();
      const svc = $("#pfServes").value.split(/[\s,]+/).filter(Boolean), email = $("#pfLogin").value.trim(), pwd = $("#pfPass").value;
      let bad = false;
      const chk = (k, cond, msg) => { err(k, cond ? "" : msg); if (!cond) bad = true; };
      chk("name", name.length >= 2, "Enter the partner's name");
      chk("phone", UI.isPhone(phone), "Enter a valid 10-digit mobile number");
      chk("pin", UI.isPin(pin), "Enter a valid 6-digit PIN code");
      chk("svc", svc.every(UI.isPin), "Each PIN must be 6 digits");
      chk("email", /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), "Enter a valid login email");
      chk("pwd", (r && r.loginEmail && !pwd) || pwd.length >= 6, "Password needs at least 6 characters");
      if (bad) return;
      UI.busy(ev.currentTarget, async () => {
        try {
          await Store.saveRider(r ? r.id : null, { name, phone, vehicle: $("#pfVeh").value.trim(), zone: m.area || "", pincode: pin,
            online: $("#pfOnline").checked, service_pincodes: svc, login_email: email, password: pwd || null });
          toast(r ? "Delivery partner updated" : "Delivery partner registered", "gold"); mod.close();
        } catch (e) { toast(e.message || "Could not save the partner", "err"); }
      }, "Saving…");
    };
  }
  // -------------------------------------------------------------- profile
  function profilePage(m) {
    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Branding &amp; service</div><h2>Store profile</h2>
        <p class="soft">These details appear on every customer invoice.</p></div></div>
      <form id="profForm" class="card card-pad" novalidate>
        <div class="eyebrow">Invoice branding</div>
        <div class="row center wrap-gap mt8" style="gap:16px">
          <div class="logo-prev" id="logoPrev"></div>
          <div><label class="btn btn-ghost btn-sm" for="logoFile">Upload logo</label>
            <input type="file" id="logoFile" accept="image/png,image/jpeg,image/webp" class="sr-only">
            <button type="button" class="btn btn-ghost btn-sm" id="logoRm">Remove</button>
            <div class="field-hint">PNG / JPG / WebP, square works best. Shown on invoices and your store card.</div></div></div>
        <div class="field-row mt16">
          <div class="field"><label>Store name</label><input value="${esc(m.name)}" disabled></div>
          <div class="field"><label for="pfCode">Merchant short code</label><input id="pfCode" name="short_code" value="${esc(m.shortCode)}" maxlength="6" style="text-transform:uppercase">
            <div class="field-hint">Used in order numbers: VAASAL_<b>${esc(m.shortCode)}</b>_DDMMYYYY_0001. Locked once you have orders.</div></div></div>
        <div class="field-row">
          <div class="field"><label for="pfPhone">Contact mobile</label><input id="pfPhone" name="phone" value="${esc(m.phone)}" inputmode="tel"><div class="field-err" data-err="phone"></div></div>
          <div class="field"><label for="pfEmail">Contact email</label><input id="pfEmail" name="email" type="email" value="${esc(m.email)}"></div></div>
        <div class="field"><label for="pfAddr">Business address</label><textarea id="pfAddr" name="address" rows="2">${esc(m.address)}</textarea></div>
        <div class="field-row">
          <div class="field"><label for="pfPin">PIN code</label><input id="pfPin" name="pincode" inputmode="numeric" maxlength="6" value="${esc(m.pincode)}"><div class="field-err" data-err="pincode"></div></div>
          <div class="field"><label for="pfGst">GSTIN (optional)</label><input id="pfGst" name="gstin" value="${esc(m.gstin)}" maxlength="15"></div></div>

        <div class="eyebrow" style="margin-top:8px">Location &amp; delivery area</div>
        <div class="field-row mt8">
          <div class="field"><label for="pfLat">Latitude</label><input id="pfLat" name="lat" value="${m.lat != null ? m.lat : ""}" inputmode="decimal"></div>
          <div class="field"><label for="pfLng">Longitude</label><input id="pfLng" name="lng" value="${m.lng != null ? m.lng : ""}" inputmode="decimal"></div></div>
        <button type="button" class="btn btn-ghost btn-sm" id="geoBtn" style="margin:-4px 0 14px">📍 Use my current location</button>
        <div class="field-row">
          <div class="field"><label for="pfRad">Delivery radius (km)</label><input id="pfRad" name="service_radius_km" type="number" min="1" max="50" step="0.5" value="${m.serviceRadiusKm}"><div class="field-err" data-err="radius"></div></div>
          <div class="field"><label for="pfSvc">Delivery zones (extra PIN codes you serve)</label><input id="pfSvc" name="svc" placeholder="600017, 600034" value=""><div class="field-hint" id="svcHint">Loading…</div></div></div>

        <div class="eyebrow" style="margin-top:8px">Delivery &amp; payments</div>
        <label class="save-addr mt8"><input type="checkbox" name="pickup_enabled" ${m.pickupEnabled ? "checked" : ""}> Offer <b>Store pickup</b> (customers collect from your store, no delivery charge)</label>
        <div class="field-row mt8">
          <div class="field"><label for="pfFee">Delivery charge (₹)</label><input id="pfFee" name="delivery_fee" type="number" min="0" value="${m.deliveryFee != null ? m.deliveryFee : 29}"></div>
          <div class="field"><label for="pfFree">Free delivery above (₹)</label><input id="pfFree" name="free_delivery_above" type="number" min="0" value="${m.freeDeliveryAbove != null ? m.freeDeliveryAbove : 499}"></div></div>
        <div class="field-row">
          <div class="field"><label for="pfEta">Delivery time shown to customers</label><input id="pfEta" name="delivery_eta" value="${esc(m.deliveryEta)}" maxlength="40" placeholder="Leave empty to show none">
            <div class="field-hint">Only shown if you fill it in, e.g. "Same day" or "Within 2 hours".</div></div>
          <div class="field"><label for="pfUpi">UPI ID</label><input id="pfUpi" name="upi_id" value="${esc(m.upiId)}" placeholder="store@bank"><div class="field-err" data-err="upi"></div>
            <div class="field-hint">Enables UPI, Google Pay, PhonePe and Paytm at checkout.</div></div></div>
        <div class="row" style="gap:10px;margin-top:6px"><button class="btn btn-primary" type="submit">${icons.check} Save profile</button></div>
      </form></div></section>`;
  }

  function bindProfile(root) {
    const m = me();
    const form = root.querySelector("#profForm");
    if (!form) return;
    let logo = m.logoUrl;
    const prev = () => {
      root.querySelector("#logoPrev").innerHTML = logo ? `<img src="${esc(logo)}" alt="Store logo">` : `<span>${esc(m.name.split(" ").slice(0, 2).map((w) => w[0]).join(""))}</span>`;
      root.querySelector("#logoRm").classList.toggle("hidden", !logo);
    };
    prev();
    root.querySelector("#logoFile").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const r = await Api.upload({ kind: "logo", data_url: await UI.readImage(f, 600) });
        logo = r.url; prev(); toast("Logo uploaded. Remember to save.", "gold");
      } catch (err) { toast(err.message || "Upload failed", "err"); }
      e.target.value = "";
    };
    root.querySelector("#logoRm").onclick = () => { logo = ""; prev(); };
    Api.myZones().then((z) => {
      const extra = z.zones.filter((x) => x.active && x.pincode !== m.pincode).map((x) => x.pincode);
      const off = z.zones.filter((x) => !x.active).map((x) => x.pincode);
      form.querySelector("#pfSvc").value = extra.join(", ");
      const h = form.querySelector("#svcHint");
      if (h) h.innerHTML = `Comma-separated 6-digit PINs, in addition to your own PIN. <b>Active zones: ${z.active}${z.limit != null ? " of " + z.limit : ""}</b>${z.plan ? " on the " + esc(z.plan) + " plan" : ""}.`
        + (off.length ? ` Inactive (don't count): ${off.map(esc).join(", ")}. Add one back to reactivate it.` : "")
        + (z.limit != null && z.active > z.limit ? " You are over your plan's limit: you can swap or remove zones but not add more." : "");
    }).catch(() => {});
    root.querySelector("#geoBtn").onclick = () => {
      if (!navigator.geolocation) return toast("Location is not available in this browser", "err");
      navigator.geolocation.getCurrentPosition((pos) => {
        form.querySelector("#pfLat").value = pos.coords.latitude.toFixed(6);
        form.querySelector("#pfLng").value = pos.coords.longitude.toFixed(6);
        toast("Location captured", "gold");
      }, () => toast("Couldn't get your location. Enter it manually.", "err"), { timeout: 8000 });
    };
    const err = (k, msg) => { const e = form.querySelector(`[data-err="${k}"]`); if (e) e.textContent = msg || ""; };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = new FormData(form);
      const phone = (fd.get("phone") || "").trim(), pin = (fd.get("pincode") || "").trim(), upi = (fd.get("upi_id") || "").trim();
      const rad = +fd.get("service_radius_km");
      let bad = false;
      err("phone", phone && !UI.isPhone(phone) ? "Enter a valid 10-digit mobile number" : ""); bad = bad || (phone && !UI.isPhone(phone));
      err("pincode", pin && !UI.isPin(pin) ? "Enter a valid 6-digit PIN code" : ""); bad = bad || (pin && !UI.isPin(pin));
      err("radius", !(rad >= 1 && rad <= 50) ? "Between 1 and 50 km" : ""); bad = bad || !(rad >= 1 && rad <= 50);
      const upiBad = upi && !/^[A-Za-z0-9.\-_]{2,}@[A-Za-z][A-Za-z0-9.]+$/.test(upi);
      err("upi", upiBad ? "Enter a valid UPI ID, e.g. store@bank" : ""); bad = bad || upiBad;
      const svc = (fd.get("svc") || "").split(/[\s,]+/).filter(Boolean);
      if (svc.some((p) => !UI.isPin(p))) { toast("Extra PIN codes must be 6 digits each", "err"); bad = true; }
      if (bad) return;
      const num = (v) => (v === "" || v == null ? null : +v);
      const patch = {
        phone, address: fd.get("address"), email: fd.get("email"), gstin: (fd.get("gstin") || "").toUpperCase(),
        pincode: pin || null, lat: num(fd.get("lat")), lng: num(fd.get("lng")), service_radius_km: rad,
        delivery_fee: +fd.get("delivery_fee") || 0, free_delivery_above: +fd.get("free_delivery_above") || 0,
        delivery_eta: fd.get("delivery_eta") || "", pickup_enabled: !!fd.get("pickup_enabled"), upi_id: upi, logo_url: logo, service_pincodes: svc,
      };
      const code = (fd.get("short_code") || "").trim().toUpperCase();
      if (code && code !== m.shortCode) patch.short_code = code;
      UI.busy(form.querySelector("button[type=submit]"), async () => {
        try { await Store.updateMyStore(patch); toast("Store profile saved", "gold"); }
        catch (e) { toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }

  // ----------------------------------------------------------------- bind
  function bind(root) {
    const s = Store.get();
    const m = me();
    if (!m) return;
    root.querySelectorAll("[data-sub]").forEach((a) => a.onclick = (e) => { e.preventDefault(); Store.go(a.dataset.sub, {}); });
    root.querySelectorAll("[data-go]").forEach((a) => a.onclick = (e) => {
      e.preventDefault(); const dd = a.closest("details"); if (dd) dd.open = false; Store.go(a.dataset.go, {});
    });
    root.querySelectorAll("[data-dash]").forEach((a) => a.onclick = (e) => { e.preventDefault(); Store.go("dashboard", { section: a.dataset.dash }); });
    root.querySelectorAll("[data-sub-go]").forEach((b) => b.onclick = () => Store.go("subscription", {}));
    root.querySelectorAll("[data-terms]").forEach((b) => b.onclick = () => TermsUI.show({ acceptable: true, onAccept: () => Store.loadSubscription() }));
    root.querySelectorAll("[data-open]").forEach((el) => {
      const open = () => Store.go("order", { id: el.dataset.open });
      el.onclick = open; el.onkeydown = (e) => { if (e.key === "Enter") open(); };
    });
    root.querySelectorAll("[data-widget]").forEach((w) => w.onclick = () => {
      const k = w.dataset.widget;
      Store.go("orders", k === "all" ? {} : { status: k });
    });

    switch (s.view) {
      case "orders": OrdersPage.bind(root); break;
      case "order": OrderDetail.bind(root); break;
      case "subscription": SubscriptionView.bind(root); break;
      case "payments": bindPaymentSettings(root); break;
      case "bills": bindBills(root); break;
      case "staff": {
        const as = root.querySelector("#addStaff");
        if (as) as.onclick = () => staffForm(null, root);
        loadStaff(root);
        break;
      }
      case "profile": bindProfile(root); break;
      case "preferred": case "points": case "reports": case "archived": case "unsubscribe":
        CRViews.merchant[s.view].bind(root); break;
      case "products": bindProducts(root, m); break;
      case "customers": {
        const pi = root.querySelector("#custPin");
        if (pi) pi.oninput = UI.debounce((e) => { cache.customersPin = e.target.value.replace(/\D/g, "").slice(0, 6); loadCustomers(root); }, 300);
        loadCustomers(root);
        break;
      }
      case "delivery": {
        const pi = root.querySelector("#delPin");
        if (pi) pi.oninput = (e) => {
          delPin = e.target.value.replace(/\D/g, "").slice(0, 6);
          const pos = delPin.length;
          UI_rerender(); const n = document.querySelector("#delPin"); if (n) { n.focus(); n.setSelectionRange(pos, pos); }
        };
        const addP = root.querySelector("#addPartner"); if (addP) addP.onclick = () => partnerForm();
        root.querySelectorAll("[data-pedit]").forEach((b) => b.onclick = () => partnerForm(b.dataset.pedit));
        root.querySelectorAll("[data-pdel]").forEach((b) => b.onclick = async () => {
          const r = Store.riderById(b.dataset.pdel);
          const ok = await UI.confirmDialog({ title: "Delete delivery partner?", danger: true, confirmText: "Delete partner",
            message: `Delete <b>${esc(r.name)}</b>${r.loginEmail ? " and their login" : ""}? Finished deliveries stay on record.` });
          if (!ok) return;
          try { await Store.removeRider(r.id); toast("Delivery partner deleted"); } catch (e) { toast(e.message || "Could not delete", "err"); }
        });
        break;
      }
      default: {
        loadDashboard(root, m);
        if (!isStaff() && (!Store.get().sub || Date.now() - subAt > 20000)) { subAt = Date.now(); Store.loadSubscription().catch(() => {}); }
        const at = root.querySelector("#acceptToggle");
        if (at) at.onchange = async () => {
          try { await Store.updateMyStore({ accepting_orders: at.checked }); toast(at.checked ? "Now accepting orders" : "Orders paused", "gold"); }
          catch (e) { at.checked = !at.checked; toast(e.message, "err"); }
        };
      }
    }
  }
  function UI_rerender() { const main = document.getElementById("main"); if (main) { main.innerHTML = render(); bind(main); } }

  return { render, bind };
})();
