/* ============================================================
   VAASAL — App shell: top bar, routing, render loop, notifications
   ============================================================ */

(function () {
  const { icons, escapeHtml } = UI;
  const appEl = document.getElementById("app");

  // A signed-in user only ever sees the workspace for their own role.
  function currentView() {
    const role = Store.get().role;
    if (role === "merchant" || role === "staff") return MerchantView;
    if (role === "rider") return RiderView;
    if (role === "admin" || role === "superadmin") return AdminView;
    return CustomerView;
  }

  const bellIcon = `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>`;

  function topbar() {
    const s = Store.get();
    const auth = s.auth;
    const cartCount = Store.cartCount();
    const unread = s.notifs.unread;
    const roleLabel = auth.roleLabel || { customer: "Customer", merchant: "Merchant", staff: "Staff", rider: "Delivery Partner", admin: "Admin", superadmin: "Super Admin" }[auth.role];
    return `
      <header class="topbar">
        <div class="wrap topbar-inner">
          <a class="brand" href="#/${Store.defaultView(auth.role)}" data-home aria-label="Vaasal home">
            ${UI.brandMark()}
            <div><div class="word">${escapeHtml((window.AppConfig && AppConfig.app_name) || "Vaasal")}</div><div class="sub tamil">மளிகை உங்கள் வாசலுக்கு</div></div>
          </a>
          <div class="spacer"></div>
          ${auth.role === "customer" ? `
          <button class="icon-btn" id="cartBtn" title="Cart" aria-label="Open cart">${icons.cart}
            <span class="badge ${cartCount ? "" : "hidden"}" id="cartBadge">${cartCount}</span></button>` : ""}
          <div class="notif-wrap">
            <button class="icon-btn" id="bellBtn" title="Notifications" aria-label="Notifications" aria-haspopup="true">${bellIcon}
              <span class="badge ${unread ? "" : "hidden"}" id="bellBadge">${unread}</span></button>
            <div class="notif-panel hidden" id="notifPanel" role="dialog" aria-label="Notifications"></div>
          </div>
          <div class="user-chip" title="Signed in as ${escapeHtml(auth.name)} (${roleLabel})">
            <span class="avatar">${escapeHtml(auth.name[0] || "U")}</span>
            <span class="uname rl">${escapeHtml(auth.name)}<small class="uname-role">${escapeHtml(roleLabel || "")}</small></span>
            <button class="logout-btn" id="logoutBtn" title="Sign out" aria-label="Sign out">${icons.close}</button>
          </div>
        </div>
      </header>
      ${auth.role === "customer" ? `
      <div class="wrap subnav-wrap customer-subnav"><nav class="subnav" aria-label="Customer sections">
        <a href="#/shop" data-nav="shop" class="${["shop", "stores", "checkout", "confirm", "placed"].includes(s.view) ? "active" : ""}">Shop</a>
        <a href="#/orders" data-nav="orders" class="${["orders", "order"].includes(s.view) ? "active" : ""}">My Orders</a>
      </nav></div>` : ""}`;
  }

  // Android-style bottom navigation for customers: Home · Categories · Search · Cart · My Account
  function bottomNav() {
    const s = Store.get();
    if (s.auth.role !== "customer") return "";
    const v = s.view, n = Store.cartCount();
    const on = (list) => (list.includes(v) ? "active" : "");
    const item = (id, label, ico, views) => `<button type="button" class="bn-item ${on(views)}" data-bn="${id}" aria-label="${label}" ${on(views) ? 'aria-current="page"' : ""}>
      <span class="bn-ico">${ico}${id === "cart" ? `<span class="badge ${n ? "" : "hidden"}" id="bnBadge">${n}</span>` : ""}</span><span class="bn-label">${label}</span></button>`;
    const svg = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
    return `<nav class="bottom-nav" aria-label="Customer navigation">
      ${item("shop", "Home", svg('<path d="M3 11l9-8 9 8"/><path d="M5 10v10h14V10"/>'), ["shop", "stores", "checkout", "confirm", "placed"])}
      ${item("categories", "Categories", svg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'), ["categories"])}
      ${item("search", "Search", svg('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>'), ["search", "product"])}
      ${item("cart", "Cart", svg('<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.7 12.4a2 2 0 0 0 2 1.6h7.6a2 2 0 0 0 2-1.5L21 8H6"/>'), ["__cart"])}
      ${item("account", "Account", svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>'), ["account", "orders", "order"])}
    </nav>`;
  }
  function bindBottomNav() {
    appEl.querySelectorAll("[data-bn]").forEach((b) => b.onclick = () => {
      const id = b.dataset.bn;
      if (id === "cart") return CustomerView.openCart();
      Store.go(id, id === "search" || id === "categories" ? {} : {});
    });
  }

  function footer() {
    return `
      <footer class="footer"><div class="wrap">
        <div class="row center" style="gap:10px">${UI.brandMark()}
          <div><div class="fw800" style="color:var(--green-700)">G2V-Vaasal</div>
            <div class="tamil" style="font-size:13px">மளிகை உங்கள் வாசலுக்கு</div></div></div>
        <div class="muted">Grocery to your doorstep · © 2026 G2V-Vaasal</div>
      </div></footer>`;
  }

  // ---------- render ----------
  let sig = null, lastAuthed = null, lastRole = null;

  function signature(s) {
    return JSON.stringify([!!s.auth, s.role, s.view, s.params, s.shop, s.storeChosen, s.category, s.lang, s.loc, s.nearby,
      s.auth && s.auth.favoriteShop, s.addresses.length, s.checkout.methods.length]);
  }

  function render() {
    const s = Store.get();
    if (!s.auth) {
      document.body.classList.remove("has-bottom-nav");
      appEl.innerHTML = `<main id="main"></main>`;
      const main = document.getElementById("main");
      main.innerHTML = AuthView.render();
      AuthView.bind(main);
      lastAuthed = false; sig = signature(s);
      return;
    }
    const view = currentView();
    appEl.innerHTML = topbar() + `<main id="main"></main>` + footer() + bottomNav();
    if (s.auth.role === "customer") document.body.classList.add("has-bottom-nav"); else document.body.classList.remove("has-bottom-nav");
    const main = document.getElementById("main");
    main.innerHTML = view.render();

    appEl.querySelector("[data-home]").onclick = (e) => { e.preventDefault(); Store.go(Store.defaultView(Store.get().auth.role), {}); };
    appEl.querySelectorAll("[data-nav]").forEach((a) => a.onclick = (e) => { e.preventDefault(); Store.go(a.dataset.nav, {}); });
    const cartBtn = appEl.querySelector("#cartBtn");
    if (cartBtn) cartBtn.onclick = () => CustomerView.openCart();
    const logoutBtn = appEl.querySelector("#logoutBtn");
    if (logoutBtn) logoutBtn.onclick = async (e) => {
      e.stopPropagation();
      const ok = await UI.confirmDialog({ title: "Sign out?", message: "You'll need to sign in again to continue. Your cart is cleared on sign out.", confirmText: "Sign out" });
      if (ok) { Store.logout(); UI.toast("Signed out"); }
    };
    bindNotifications();
    bindBottomNav();
    view.bind(main);
    if (view.renderProducts) view.renderProducts();
    lastAuthed = true; lastRole = s.role; sig = signature(s);
    syncHash();
    document.title = ((window.AppConfig && AppConfig.app_name) || "Vaasal") + " · மளிகை உங்கள் வாசலுக்கு";
  }

  function rerenderMain() {
    const main = document.getElementById("main");
    if (!main) return;
    const view = currentView();
    main.innerHTML = view.render();
    view.bind(main);
    if (view.renderProducts) view.renderProducts();
  }

  function syncHash() {
    const s = Store.get();
    if (!s.auth) return;
    const h = Store.hashFor(s.view, s.params);
    if (location.hash !== h) history.pushState(null, "", h);
  }

  function updateBadges() {
    const s = Store.get();
    const cb = document.getElementById("cartBadge");
    if (cb) { const n = Store.cartCount(); cb.textContent = n; cb.classList.toggle("hidden", !n); }
    const bn = document.getElementById("bnBadge");
    if (bn) { bn.textContent = Store.cartCount(); bn.classList.toggle("hidden", !Store.cartCount()); }
    const bb = document.getElementById("bellBadge");
    if (bb) { bb.textContent = s.notifs.unread; bb.classList.toggle("hidden", !s.notifs.unread); }
  }

  Store.subscribe((s) => {
    const authed = !!s.auth;
    const now = signature(s);
    if (authed !== lastAuthed || s.role !== lastRole) { render(); startPolling(); return; }
    if (!authed) return;
    if (now !== sig) {
      const viewChanged = JSON.parse(sig)[2] !== s.view || JSON.stringify(JSON.parse(sig)[3]) !== JSON.stringify(s.params);
      if (viewChanged) { render(); return; }
      sig = now;
      rerenderMain();
      updateBadges();
      return;
    }
    // same screen: light update
    updateBadges();
    if (s.role === "customer" && s.view === "addaddress") return;      // never re-render a form the customer is typing in
    if (s.role === "customer" && ["shop", "search", "product"].includes(s.view)) {
      CustomerView.renderProducts();
      CustomerView.renderCartIfOpen();
    } else {
      CustomerView.renderCartIfOpen();
      rerenderMain();
    }
  });

  // ---------- notifications ----------
  function notifHtml(s) {
    const items = s.notifs.items;
    return `<div class="notif-head"><b>Notifications</b>${items.length ? `<button class="link-btn" id="markRead">Mark all read</button>` : ""}</div>
      <div class="notif-list">${items.length ? items.map((n) => `
        <button class="notif-item ${n.read ? "" : "unread"}" data-order="${escapeHtml(n.order_id || "")}">
          <div class="nt">${escapeHtml(n.title)}</div><div class="nb">${escapeHtml(n.body)}</div><div class="nd">${escapeHtml(n.created_at)}</div></button>`).join("")
        : `<div class="empty" style="padding:24px"><div class="big" style="font-size:34px">🔔</div><p>No notifications yet</p></div>`}</div>`;
  }
  function bindNotifications() {
    const btn = document.getElementById("bellBtn"), panel = document.getElementById("notifPanel");
    if (!btn || !panel) return;
    btn.onclick = async (e) => {
      e.stopPropagation();
      const open = panel.classList.contains("hidden");
      document.querySelectorAll(".notif-panel").forEach((p) => p.classList.add("hidden"));
      if (!open) return;
      await Store.refreshNotifications();
      panel.innerHTML = notifHtml(Store.get());
      panel.classList.remove("hidden");
      const mr = panel.querySelector("#markRead");
      if (mr) mr.onclick = async () => { await Store.markNotificationsRead(); panel.innerHTML = notifHtml(Store.get()); };
      panel.querySelectorAll("[data-order]").forEach((b) => b.onclick = () => {
        panel.classList.add("hidden");
        if (b.dataset.order && ["customer", "merchant", "staff"].includes(Store.get().auth.role)) {
          Store.markNotificationsRead().catch(() => {});
          Store.fetchOrder(b.dataset.order).then(() => Store.go("order", { id: b.dataset.order })).catch(() => {});
        }
      });
    };
  }
  document.addEventListener("click", (e) => {
    const panel = document.getElementById("notifPanel");
    if (panel && !panel.classList.contains("hidden") && !e.target.closest(".notif-wrap")) panel.classList.add("hidden");
  });

  let pollTimer = null;
  function startPolling() {
    clearInterval(pollTimer);
    if (!Store.get().auth) return;
    Store.refreshNotifications();
    pollTimer = setInterval(() => {
      if (document.hidden) return;
      Store.refreshNotifications();
      const s = Store.get();
      // keep order lists live (status changes by the store / rider)
      if (s.auth && ["customer", "merchant", "staff", "rider"].includes(s.auth.role) && !document.querySelector(".modal-scrim")) {
        const before = JSON.stringify(s.orders.map((o) => [o.id, o.status, o.assignedTo, o.paymentStatus]));
        Api.orders().then((rows) => {
          const orders = rows.map(Store.normOrder);
          if (JSON.stringify(orders.map((o) => [o.id, o.status, o.assignedTo, o.paymentStatus])) !== before) {
            Store.get().orders = orders;
            Store.set({});
          }
        }).catch(() => {});
      }
    }, 30000);
  }

  // ---------- boot / loading ----------
  function loadingScreen(msg) {
    appEl.innerHTML = `
      <div class="boot"><div class="boot-card">
        ${UI.brandMark()}
        <div class="word" style="font-family:var(--font-brand);font-weight:800;font-size:28px;color:var(--green-700);margin-top:14px">Vaasal</div>
        <div class="tamil" style="color:var(--gold-600);font-weight:600;margin-top:4px">மளிகை உங்கள் வாசலுக்கு</div>
        <div class="boot-spinner" role="status" aria-label="Loading"></div>
        <div class="muted" style="font-size:13px">${msg || "Loading…"}</div>
      </div></div>`;
  }
  function errorScreen() {
    appEl.innerHTML = `
      <div class="boot"><div class="boot-card">
        <div style="font-size:52px">🔌</div>
        <h3 style="font-family:var(--font-brand);color:var(--green-800);margin:10px 0">Can't reach the server</h3>
        <p class="muted" style="max-width:340px">The Vaasal API isn't responding. Make sure the backend is running, then retry.</p>
        <button class="btn btn-primary mt16" id="retryBtn">Retry</button>
        <p class="muted" style="font-size:12px;margin-top:14px">Start it with:<br><code>cd backend && ./run.sh</code></p>
      </div></div>`;
    document.getElementById("retryBtn").onclick = boot;
  }

  window.addEventListener("unhandledrejection", (e) => {
    const msg = e && e.reason && e.reason.message ? e.reason.message : "Something went wrong";
    UI.toast(msg, "err");
  });
  window.addEventListener("vaasal:unauthorized", () => {
    if (Store.get().auth) { Store.logout(); UI.toast("Your session expired. Please sign in again.", "err"); }
  });
  window.addEventListener("hashchange", () => Store.syncFromHash());
  window.addEventListener("popstate", () => Store.syncFromHash());

  function maintenanceScreen(msg) {
    appEl.innerHTML = `<div class="boot"><div class="boot-card">
      <div style="font-size:52px">🛠️</div>
      <h3 style="font-family:var(--font-brand);color:var(--green-800);margin:10px 0">We'll be right back</h3>
      <p class="muted" style="max-width:340px">${escapeHtml(msg || "Vaasal is under maintenance.")}</p>
      ${window.AppConfig && AppConfig.contact_number ? `<p class="muted" style="margin-top:8px">Need help? ${escapeHtml(AppConfig.contact_number)}</p>` : ""}
      <button class="btn btn-ghost mt16" id="mtAdmin">Administrator sign in</button></div></div>`;
    document.getElementById("mtAdmin").onclick = () => { appEl.innerHTML = `<main id="main"></main>`; const m = document.getElementById("main"); m.innerHTML = AuthView.render(); AuthView.bind(m); };
  }
  window.addEventListener("vaasal:maintenance", (e) => { Api.setToken(null); maintenanceScreen(e.detail); });

  // Public, non-secret configuration from Settings → Application (name, logo, favicon, currency, maintenance)
  async function applyConfig() {
    try {
      window.AppConfig = await Api.publicConfig();
      UI.setCurrency(AppConfig.currency_symbol);
      document.title = AppConfig.app_name + " · மளிகை உங்கள் வாசலுக்கு";
      if (AppConfig.favicon_url) { const l = document.querySelector("link[rel=icon]"); if (l) l.href = AppConfig.favicon_url; }
    } catch (e) { window.AppConfig = window.AppConfig || {}; }
  }

  async function boot() {
    loadingScreen("Connecting to Vaasal…");
    await applyConfig();
    try {
      await Store.init();       // emits when ready → the subscriber renders
    } catch (e) { if (e && e.status === 503) return; errorScreen(); }
  }

  boot();
})();
