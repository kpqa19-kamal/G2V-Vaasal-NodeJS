/* ============================================================
   VAASAL — Admin view
   Manage merchants, subscription plans, and assign subscriptions
   ============================================================ */

window.AdminView = (function () {
  const { icons, money, modal, toast, escapeHtml } = UI;

  let tab = "overview"; // overview | merchants | plans | riders | customers | orders | payments
  let pinFilter = "";   // shared PIN code filter for merchants / riders / customers / orders
  let custCache = null, payCache = null;
  // Overview tiles are deep links: they open a tab with a filter already applied.
  let merchStatus = "all", merchPlan = "all", orderStatus = "all", aFrom = "", aTo = "", payStatus = "all";
  let lastDl = "", section = "";   // section: landing-page widget opened (stats | revenue | modules)      // the deep-link params already applied (filters are applied once per link)
  // Tabs and the permission each needs. Super Admin has every permission; an Admin only the ones
  // Super Admin granted. (The server checks the same permission on every call.)
  const TAB_DEFS = [
    ["overview", "Overview", "reports.view"],
    ["merchants", "Merchants", "merchants.view"],
    ["catalog", "Master Catalogue", ["catalog.view", "catalog.manage"]],
    ["categories", "Categories", ["categories.manage", "catalog.view", "catalog.manage"]],
    ["plans", "Subscription Plans", "subscriptions.manage"],
    ["riders", "Delivery Agents", "riders.view"],
    ["staff", "Staff", "staff.manage_all"],
    ["customers", "Customers", "customers.view"],
    ["orders", "Orders", "orders.view"],
    ["payments", "Subscription payments", "transactions.view"],
    ["transactions", "Transactions", "transactions.view"],
    ["admins", "Admins", "admins.manage"],
    ["roles", "Roles & permissions", "roles.manage"],
    ["users", "User Management", "users.manage"],
    ["audit", "Audit log", "audit.view"],
    ["terms", "Terms & Conditions", "settings.manage"],
    ["config", "Settings", "settings.manage"],
    ["settings", "Subscription UPI", "settings.manage"],
    ["commission", "Commission & points", "commission.manage"],
    ["reports", "Monthly reports", "reports.view"],
    ["retention", "Data retention & archive", "retention.manage"],
    ["unsubscribe", "Unsubscribe requests", "merchants.view"],
  ];
  // Dashboard widget look per module: [icon, tone]
  const TAB_META = {
    merchants: ["🏪", "g"], catalog: ["📚", "y"], categories: ["🗂", "c"], plans: ["💠", "g"], riders: ["🛵", "g"], staff: ["🧑‍💼", "c"],
    customers: ["👤", "g"], orders: ["📦", "y"], payments: ["💳", "g"], transactions: ["🧾", "c"], admins: ["🛡", "c"], roles: ["🔐", "c"],
    users: ["👥", "g"], audit: ["📜", "c"], terms: ["📄", "y"], config: ["⚙️", "c"], settings: ["🏦", "y"], commission: ["🪙", "y"],
    reports: ["📊", "g"], retention: ["🗄", "c"], unsubscribe: ["🚪", "r"],
  };
  const PAY_STATUSES = { all: "All payments", paid: "Paid", verifying: "Awaiting verification", pending: "Pending", failed: "Failed" };
  const allowed = (need) => [].concat(need).some((p) => Store.can(p));
  const visibleTabs = () => TAB_DEFS.filter((t) => allowed(t[2]));
  const isSuper = () => Store.get().auth.role === "superadmin";
  const TABS = TAB_DEFS.map((t) => t[0]);
  const ORDER_FILTERS = { all: "All orders", active: "In progress", placed: "New", pending: "Pending", confirmed: "Confirmed",
    packing: "Processing", out: "Out for delivery", delivered: "Completed", cancelled: "Cancelled" };
  const MERCH_STATUSES = ["active", "trial", "pending", "expired", "cancelled", "inactive"];
  const dlHref = (p) => Store.hashFor("dashboard", p);
  const dlAttr = (p) => escapeHtml(JSON.stringify(p));

  // The open module lives in the URL (#/dashboard?tab=orders&status=pending), so dashboard values are
  // drill-down links and the browser back button returns to the dashboard. Filters are applied once per link.
  function consumeDeepLink() {
    const st = Store.get(), prm = st.params || {};
    if (st.view !== "dashboard") return;
    tab = prm.tab && TABS.includes(prm.tab) ? prm.tab : "overview";
    section = tab === "overview" && ["stats", "revenue", "modules"].includes(prm.section) ? prm.section : "";
    const sig = JSON.stringify(prm);
    if (sig === lastDl) return;
    lastDl = sig;
    merchStatus = prm.tab === "merchants" && MERCH_STATUSES.includes(prm.status) ? prm.status : "all";
    merchPlan = prm.tab === "merchants" && prm.plan ? prm.plan : "all";
    orderStatus = prm.tab === "orders" && ORDER_FILTERS[prm.status] ? prm.status : "all";
    payStatus = prm.tab === "payments" && PAY_STATUSES[prm.status] ? prm.status : "all";
    pinFilter = /^\d{6}$/.test(prm.pin || "") ? prm.pin : "";
    if (prm.tab === "users" && AdminExtras.presetUsers) AdminExtras.presetUsers({ role: prm.role || "", status: prm.status || "" });
  }
  const SECTIONS = { stats: ["📈", "Application statistics"], revenue: ["💰", "Revenue & GST"], modules: ["🧭", null] };
  const modulesTitle = () => (isSuper() ? "Manage the platform" : "Your modules");
  function menuHtml() {
    const items = [{ title: "Dashboard", icon: "🏠", href: dlHref({}), attrs: `data-dl="${dlAttr({})}"` }]
      .concat(moduleTiles().map((t) => ({ title: t.title, icon: t.icon, href: t.href, attrs: t.attrs })));
    return UI.menu(items, modulesTitle());
  }
  function landingTiles() {
    const out = [];
    const sec = (key, summary, tone) => {
      const [icon, title] = SECTIONS[key];
      out.push({ key: "w-" + key, title: title || modulesTitle(), icon, tone, summary,
        href: dlHref({ section: key }), attrs: `data-dl="${dlAttr({ section: key })}"` });
    };
    if (allowed("reports.view")) sec("stats", "Customers, merchants, orders and activity", "g");
    if (allowed("reports.view") && allowed("transactions.view")) sec("revenue", "Subscription revenue and GST collected", "y");
    sec("modules", `<b>${moduleTiles().length}</b> modules`, "c");
    return out;
  }
  async function fillLanding() {
    let d;
    try { d = await AdminExtras.summary(); } catch (e) { return; }
    const set = (k, html) => { const el = document.querySelector(`[data-sum="${k}"]`); if (el) el.innerHTML = html; };
    const r = d.users.by_role || {};
    set("w-stats", `<b>${r.customer || 0}</b> customers · <b>${d.merchants.total}</b> merchants · <b>${d.orders.total}</b> orders`);
    if (d.subscriptions) set("w-revenue", `<b>${money(d.subscriptions.collected)}</b> collected · GST ${money(d.subscriptions.gst_total)}${d.subscriptions.pending_verification ? ` · <b>${d.subscriptions.pending_verification}</b> to verify` : ""}`);
  }
  function moduleTiles() {
    const s = Store.get();
    const sum = {
      merchants: `<b>${s.merchants.length}</b> stores · ${s.merchants.filter((m) => m.status === "active").length} active`,
      plans: `<b>${s.plans.length}</b> plans`, riders: `<b>${s.riders.length}</b> partners`, orders: `<b>${s.orders.length}</b> orders`,
    };
    return visibleTabs().filter((t) => t[0] !== "overview").map((t) => {
      const meta = TAB_META[t[0]] || ["▫", "g"];
      return { key: t[0], title: t[1], icon: meta[0], tone: meta[1], href: dlHref({ tab: t[0] }), attrs: `data-dl="${dlAttr({ tab: t[0] })}"`, summary: sum[t[0]] || "" };
    });
  }

  function render() {
    consumeDeepLink();
    if (Store.get().view === "order") return OrderDetail.render();
    if (!visibleTabs().some((t) => t[0] === tab)) tab = visibleTabs().some((t) => t[0] === "overview") ? "overview" : (visibleTabs()[0] || ["overview"])[0];
    return `
      <section class="page"><div class="wrap">
        <div class="head-row">
          <div class="ico" style="width:46px;height:46px;border-radius:12px;background:var(--green-700);display:grid;place-items:center">
            <span style="color:#fff">${icons.shield}</span>
          </div>
          <div>
            <div class="eyebrow">${isSuper() ? "Super Admin" : "Admin"}</div>
            <h2 style="font-family:var(--font-brand);font-size:28px;color:var(--green-800)">${isSuper() ? "Platform Control" : "Administration"}</h2>
          </div>
          <span class="grow"></span>${visibleTabs().length ? menuHtml() : ""}
        </div>

        ${visibleTabs().length ? "" : `<div class="alert alert-warn mt16">Your account has no administrative permissions yet. Ask the Super Admin to grant access.</div>`}
        ${tab === "overview" && !section ? `
          <div class="sec-head" style="margin-top:18px"><div><div class="eyebrow">Dashboard</div><h2>Welcome</h2>
            <p class="soft">Tap a widget to open it. Every figure inside opens the matching list.</p></div></div>
          ${UI.tiles(landingTiles(), "Dashboard widgets", "landing")}`
        : UI.backBar(tab === "overview" ? (SECTIONS[section][1] || modulesTitle()) : ((TAB_DEFS.find((t) => t[0] === tab) || [])[1] || ""), dlHref({}), `data-dl="${dlAttr({})}"`)}
        ${tab === "overview" && section === "modules" ? `<div class="sec-head" style="margin-top:12px"><div><div class="eyebrow">Modules</div><h2>${modulesTitle()}</h2>
            <p class="soft">Tap a module to open it. The same list is in ☰ Menu.</p></div></div>
          ${UI.tiles(moduleTiles(), "Administration modules")}` : ""}
        <div id="adminPanel" class="mt16"></div>
      </div></section>`;
  }

  function renderPanel() {
    const panel = document.getElementById("adminPanel");
    if (!panel) return;
    if (tab === "overview") panel.innerHTML = section === "stats" ? overview() : section === "revenue" ? `<div id="statsBox" data-part="revenue">${UI.skeleton(2)}</div>` : "";
    else if (tab === "merchants") panel.innerHTML = merchants();
    else if (tab === "plans") panel.innerHTML = plans();
    else if (tab === "riders") panel.innerHTML = riders();
    else if (tab === "orders") panel.innerHTML = orders();
    else if (tab === "customers") panel.innerHTML = customers();
    else if (tab === "payments") panel.innerHTML = payments();
    else if (tab === "terms") panel.innerHTML = termsPanel();
    else if (tab === "settings") panel.innerHTML = settingsPanel();
    else if (tab === "catalog") panel.innerHTML = CatalogUI.masterPanel();
    else if (tab === "categories") panel.innerHTML = "";
    else if (["staff", "transactions", "admins", "roles", "users", "config", "audit", "commission", "reports", "retention", "unsubscribe"].includes(tab)) panel.innerHTML = "";
    bindPanel(panel);
  }

  function overview() {
    const s = Store.get();
    const active = s.merchants.filter((m) => m.status === "active").length;
    const trial = s.merchants.filter((m) => m.status === "trial").length;
    const expired = s.merchants.filter((m) => m.status === "expired").length;
    const mrr = s.merchants.filter((m) => m.status === "active")
      .reduce((a, m) => { const p = Store.planById(m.planId); return a + (p ? Math.round(p.price * 30 / (p.durationDays || 30)) : 0); }, 0);
    const gmv = s.orders.reduce((a, o) => a + o.total, 0);
    const inProgress = s.orders.filter((o) => !["delivered", "cancelled"].includes(o.status)).length;
    // plan distribution
    const dist = s.plans.map((pl) => ({
      plan: pl, count: s.merchants.filter((m) => m.planId === pl.id).length,
    }));
    const maxCount = Math.max(1, ...dist.map((d) => d.count));

    return `
      <div id="statsBox" data-part="stats">${UI.skeleton(2)}</div>
      <div class="sec-head"><div><div class="eyebrow">Marketplace</div><h2>At a glance</h2></div></div>
      <div class="stat-grid">
        ${[
          ["g", "🏪", s.merchants.length, "Total merchants", { tab: "merchants" }],
          ["g", "✅", active, "Active subscriptions", { tab: "merchants", status: "active" }],
          ["y", "🎁", trial, "On trial", { tab: "merchants", status: "trial" }],
          ["c", "💸", money(mrr), "Monthly recurring revenue", { tab: "payments" }],
          ["y", "🛍", money(gmv), "Gross order value", { tab: "orders" }],
          ["c", "⚠", expired, "Expired / lapsed", { tab: "merchants", status: "expired" }],
          ["g", "📦", s.orders.length, "Total orders", { tab: "orders" }],
          ["y", "🚚", inProgress, "Orders in progress", { tab: "orders", status: "active" }],
          ["g", "🛵", s.riders.length, "Delivery partners", { tab: "riders" }],
        ].map(([c, ico, v, label, link]) => `
          <a class="stat stat-link" href="${escapeHtml(dlHref(link))}" data-dl="${dlAttr(link)}" aria-label="${escapeHtml(String(v))} ${escapeHtml(label)}. Open the list.">
            <div class="ico ${c}">${ico}</div><div class="v">${v}</div><div class="l">${label}</div><span class="stat-go" aria-hidden="true">View →</span></a>`).join("")}
      </div>
      <div class="sec-head"><div><div class="eyebrow">Analytics</div><h2>Plan distribution</h2></div></div>
      <div class="card card-pad">
        ${dist.map((d) => `
          <a class="dist-row" href="${escapeHtml(dlHref({ tab: "merchants", plan: d.plan.id }))}" data-dl="${dlAttr({ tab: "merchants", plan: d.plan.id })}" style="display:block;margin-bottom:16px;color:inherit;text-decoration:none">
            <div class="row between" style="font-size:14px;margin-bottom:6px">
              <b>${escapeHtml(d.plan.name)}</b>
              <span class="muted">${d.count} merchant${d.count===1?"":"s"} · ${d.plan.isFree ? "Free" : money(d.plan.pricing.monthly.base_amount) + " / month excl. GST"}</span>
            </div>
            <div style="height:12px;background:var(--cream-100);border-radius:999px;overflow:hidden">
              <div style="height:100%;width:${(d.count/maxCount)*100}%;background:${d.plan.featured?"var(--gold-500)":"var(--green-600)"};border-radius:999px;transition:.4s"></div>
            </div>
          </a>`).join("")}
      </div>`;
  }

  function merchants() {
    const s = Store.get();
    const shown = s.merchants.filter((m) => (pinFilter.length < 6 || m.pincode === pinFilter)
      && (merchStatus === "all" || m.status === merchStatus) && (merchPlan === "all" || m.planId === merchPlan));
    const filtered = merchStatus !== "all" || merchPlan !== "all";
    return `
      <div class="sec-head">
        <div><div class="eyebrow">Partners</div><h2>Merchants & subscriptions</h2>
          <p class="soft">Assign plans, change status, onboard new stores.</p></div>
        <div class="filter-bar"><input class="pin-filter" inputmode="numeric" maxlength="6" placeholder="Filter by PIN" value="${escapeHtml(pinFilter)}" aria-label="Filter by PIN code">
        ${isSuper() ? `<button class="btn btn-primary btn-sm" id="addMerchant">${icons.plus} Onboard merchant</button>` : ""}</div>
      </div>
      <div class="filter-bar mb12" role="group" aria-label="Merchant filters">
        <select id="fMStatus" aria-label="Filter by subscription status"><option value="all">All statuses</option>${MERCH_STATUSES.map((x) => `<option value="${x}" ${merchStatus === x ? "selected" : ""}>${x[0].toUpperCase() + x.slice(1)}</option>`).join("")}</select>
        <select id="fMPlan" aria-label="Filter by plan"><option value="all">All plans</option>${s.plans.map((pl) => `<option value="${pl.id}" ${merchPlan === pl.id ? "selected" : ""}>${escapeHtml(pl.name)}</option>`).join("")}</select>
        <span class="muted" role="status">${shown.length} of ${s.merchants.length} merchant${s.merchants.length === 1 ? "" : "s"}</span>
        ${filtered ? `<button class="btn btn-ghost btn-sm" id="clearMFilter">Clear filters ✕</button>` : ""}
      </div>
      <div class="card table-card table-scroll">
        <table>
          <thead><tr><th>Store</th><th>Owner</th><th>PIN / Area</th><th>Plan</th><th>Status</th><th>Joined</th><th class="right">Actions</th></tr></thead>
          <tbody id="merchBody">
            ${shown.length ? shown.map((m) => {
              const pl = Store.planById(m.planId);
              return `<tr>
                <td class="fw800">${escapeHtml(m.name)} <span class="chip">${escapeHtml(m.shortCode)}</span><div class="muted" style="font-weight:500">⭐ ${m.rating} · ${escapeHtml(m.phone)}</div>${m.loginEmail ? `<div class="muted" style="font-weight:500;font-size:12px">🔑 ${escapeHtml(m.loginEmail)}</div>` : ""}</td>
                <td>${escapeHtml(m.owner)}</td>
                <td class="muted">${escapeHtml(m.pincode || "-")}<div style="font-size:12px">${escapeHtml(m.area)}</div></td>
                <td>${pl ? escapeHtml(pl.name) + `<div class="muted" style="font-size:12px">${pl.isFree ? "Free" : money(pl.pricing.monthly.base_amount) + " / month excl. GST"}${m.planExpiry ? " · till " + escapeHtml(m.planExpiry) : ""}</div>` : `<span class="muted">—</span>`}</td>
                <td><span class="pill ${m.status}" style="text-transform:capitalize">${m.status}</span></td>
                <td class="muted nowrap">${m.joined}</td>
                <td class="right nowrap">
                  ${isSuper() ? `<button class="btn btn-gold btn-sm" data-sub="${m.id}">Manage plan</button>
                  <button class="btn btn-outline btn-sm" data-mlogin="${m.id}">${m.loginEmail ? "Reset login" : "Add login"}</button>` : ""}
                  ${Store.can("merchants.manage") ? `<button class="btn btn-ghost btn-sm" data-medit="${m.id}" aria-label="Edit ${escapeHtml(m.name)}">${icons.edit}</button>` : ""}
                  ${isSuper() ? `<button class="btn btn-danger btn-sm" data-mdel="${m.id}" aria-label="Delete ${escapeHtml(m.name)}">${icons.trash}</button>` : ""}
                  ${!Store.can("merchants.manage") && !isSuper() ? `<span class="muted" style="font-size:12px">View only</span>` : ""}
                </td>
              </tr>`;
            }).join("") : `<tr><td colspan="7" class="muted" style="text-align:center;padding:30px">No merchants match these filters.</td></tr>`}
          </tbody>
        </table>
      </div>`;
  }

  const lim = (v) => (typeof v === "number" ? v.toLocaleString("en-IN") : "Unlimited");
  function plans() {
    const s = Store.get();
    const gstNow = (s.plans.find((p) => !p.isFree) || {}).gstPct;
    return `
      <div class="sec-head">
        <div><div class="eyebrow">Monetization</div><h2>Subscription plans</h2>
          <p class="soft">Prices are entered as the monthly base price. GST, the 3-month discount and every payable amount are calculated by the server. Each change creates a new plan version; invoices already issued never change.</p></div>
        <button class="btn btn-primary btn-sm" id="addPlan">${icons.plus} Create plan</button>
      </div>
      <div class="card card-pad gst-card">
        <div class="row between wrap-gap center">
          <div><b>GST rate for paid plans</b><div class="muted" style="font-size:12px">Sets the same rate on every paid plan at once. You can also set it per plan when editing.</div></div>
          <div class="row center" style="gap:8px"><input id="gstAll" type="number" min="0" max="50" step="0.01" value="${gstNow != null ? gstNow : 18}" style="width:90px" aria-label="GST percent"><span>%</span>
            <button class="btn btn-gold btn-sm" id="applyGst">Apply to all paid plans</button></div></div></div>
      <div class="plan-grid plan-grid-4 mt16">
        ${s.plans.map((pl) => {
          const subs = s.merchants.filter((m) => m.planId === pl.id).length;
          const mo = pl.pricing.monthly, q3 = pl.pricing.quarterly;
          return `<div class="plan ${pl.featured?"featured":""}">
            ${pl.featured?`<div class="ribbon">Featured</div>`:""}
            <h3>${escapeHtml(pl.name)} <span class="muted" style="font-size:12px;font-weight:600">v${pl.version}</span></h3>
            <div class="muted" style="font-size:13px">${escapeHtml(pl.tagline||"")}</div>
            ${pl.isFree ? `<div class="pr">Free<small> / ${pl.durationDays}-day trial</small></div>` : `
            <div class="pr">${money(pl.monthlyBase)}<small> base / month</small></div>
            <div class="price-lines"><span>GST ${pl.gstPct}%: ${money(mo.gst_amount)} → <b>${money(mo.final_amount)}</b> payable</span>
              <span>3 months (−${pl.discountPct}%): <b>${money(q3.final_amount)}</b> payable</span></div>`}
            <div class="muted" style="font-size:12px;margin-top:4px">${subs} subscriber${subs===1?"":"s"}</div>
            <ul class="spec-list">
              <li>Products: <b>${lim(pl.limits.products)}</b></li><li>Orders / month: <b>${lim(pl.limits.orders_month)}</b></li>
              <li>Total orders: <b>${lim(pl.limits.orders)}</b></li><li>Staff: <b>${lim(pl.limits.staff)}</b> · Branches: <b>${lim(pl.limits.branches)}</b></li>
              <li>Delivery zones: <b>${lim(pl.limits.zones)}</b></li>
              <li>Max order: <b>${typeof pl.limits.max_order_value === "number" ? money(pl.limits.max_order_value) : "Unlimited"}</b></li></ul>
            <div class="row" style="gap:8px;margin-top:auto">
              <button class="btn btn-ghost btn-sm grow" data-pedit="${pl.id}">${icons.edit} Edit</button>
              <button class="btn btn-ghost btn-sm" data-pver="${pl.id}" title="Version history">History</button>
              <button class="btn btn-danger btn-sm" data-pdel="${pl.id}" aria-label="Delete ${escapeHtml(pl.name)}">${icons.trash}</button>
            </div>
          </div>`;
        }).join("")}
      </div>`;
  }
  async function applyGst(panel) {
    const v = parseFloat(panel.querySelector("#gstAll").value);
    if (!(v >= 0 && v <= 50)) return toast("Enter a GST rate between 0 and 50", "err");
    const ok = await UI.confirmDialog({ title: "Change GST for all paid plans?", confirmText: "Apply " + v + "%",
      message: `New purchases and renewals will charge <b>${v}% GST</b>. Each changed plan gets a new version. Invoices already issued keep the GST that was charged.` });
    if (!ok) return;
    try {
      const r = await Api.setGstAll({ gst_pct: v, note: "GST rate set to " + v + "% for all paid plans" });
      await Store.refreshPlans();
      toast(r.updated_plans.length ? "GST updated on " + r.updated_plans.join(", ") : "Plans already use this GST rate", "gold");
      renderPanel();
    } catch (e) { toast(e.message || "Could not update GST", "err"); }
  }
  async function planHistory(id) {
    const pl = Store.planById(id);
    let rows;
    try { rows = await Api.planVersions(id); } catch (e) { return toast(e.message || "Could not load history", "err"); }
    const L = (snap, k) => lim((snap.limits || {})[k]);
    const body = UI.el(`<div>${rows.length ? `<div class="table-scroll"><table class="compare"><thead><tr><th>Version</th><th>When / who</th><th>Base</th><th>GST</th><th>Disc.</th><th>Monthly</th><th>3-month</th><th>Products</th><th>Orders/mo</th><th>Total</th><th>Staff</th><th>Branches</th><th>Zones</th><th>Max order</th></tr></thead><tbody>
      ${rows.map((r) => { const sn = r.snapshot || {}; const pr = sn.pricing || {}; const mo = pr.monthly, q3 = pr.quarterly;
        return `<tr><td><b>v${r.version}</b></td><td class="nowrap">${escapeHtml(r.changed_at)}<div class="muted" style="font-size:11px">${escapeHtml(r.changed_by)}${r.note ? " · " + escapeHtml(r.note) : ""}</div></td>
          <td>${sn.monthly_base ? money(sn.monthly_base) : "Free"}</td><td>${sn.gst_pct}%</td><td>${sn.discount_pct}%</td>
          <td>${mo ? money(mo.final_amount) : "Free"}</td><td>${q3 ? money(q3.final_amount) : "Free"}</td>
          <td>${L(sn, "products")}</td><td>${L(sn, "orders_month")}</td><td>${L(sn, "orders")}</td><td>${L(sn, "staff")}</td><td>${L(sn, "branches")}</td><td>${L(sn, "zones")}</td>
          <td>${typeof (sn.limits || {}).max_order_value === "number" ? money(sn.limits.max_order_value) : "Unlimited"}</td></tr>`; }).join("")}</tbody></table></div>`
      : `<div class="empty"><p>No saved versions yet.</p></div>`}</div>`);
    const mod = modal({ title: escapeHtml(pl ? pl.name : "Plan") + " · version history", body, footer: UI.el(`<div style="display:flex;justify-content:flex-end"><button class="btn btn-primary" data-close>Close</button></div>`) });
    mod.scrim.querySelector(".modal").classList.add("modal-wide");
    mod.footEl.querySelector("[data-close]").onclick = mod.close;
  }

  // ---------- Terms & Conditions ----------
  function termsPanel() {
    return `<div class="sec-head"><div><div class="eyebrow">Compliance</div><h2>Merchant Terms &amp; Conditions</h2>
      <p class="soft">Merchants accept the current version when they register and before they buy or renew a plan. Publishing a new version asks everyone to accept it again.</p></div>
      <button class="btn btn-primary btn-sm" id="editTerms">${icons.edit} Publish new version</button></div>
      <div id="termsBox">${UI.skeleton(2)}</div>`;
  }
  async function loadTerms(panel) {
    const box = panel.querySelector("#termsBox");
    const edit = panel.querySelector("#editTerms");
    if (!box) return;
    try {
      const d = await Api.adminTerms();
      if (!document.body.contains(box)) return;
      const cur = d.current;
      if (edit) edit.onclick = () => termsForm(cur);
      const status = (m) => m.up_to_date ? `<span class="pill active">Accepted v${escapeHtml(m.accepted_version)}</span>`
        : m.accepted_version ? `<span class="pill pending">Needs v${escapeHtml(cur.version)} (has v${escapeHtml(m.accepted_version)})</span>` : `<span class="pill expired">Never accepted</span>`;
      box.innerHTML = `
        <div class="card card-pad"><div class="row between wrap-gap"><div><b>${escapeHtml(cur.title)}</b> · version ${escapeHtml(cur.version)}
          <div class="muted" style="font-size:12px">Published ${escapeHtml(cur.published_at)} by ${escapeHtml(cur.published_by || "—")}</div></div></div>
          <div class="terms-body mt12">${escapeHtml(cur.body)}</div></div>
        <div class="sec-head"><div><div class="eyebrow">Records</div><h2>Acceptance by merchant</h2></div></div>
        <div class="card table-card table-scroll"><table><thead><tr><th>Merchant</th><th>Status</th><th>Accepted on</th><th>Accepted by</th><th>Where</th></tr></thead>
          <tbody>${d.merchants.map((m) => `<tr><td class="fw800">${escapeHtml(m.merchant_name)}</td><td>${status(m)}</td>
            <td class="muted nowrap">${escapeHtml(m.accepted_at || "—")}</td><td class="muted">${escapeHtml(m.accepted_by || "—")}</td><td class="muted">${escapeHtml(m.context || "—")}</td></tr>`).join("")}</tbody></table></div>
        <div class="sec-head"><div><div class="eyebrow">History</div><h2>Published versions</h2></div></div>
        <div class="card table-card table-scroll"><table><thead><tr><th>Version</th><th>Title</th><th>Published</th><th>By</th></tr></thead>
          <tbody>${d.history.map((h) => `<tr><td class="fw800">v${escapeHtml(h.version)}</td><td>${escapeHtml(h.title)}</td><td class="muted nowrap">${escapeHtml(h.published_at)}</td><td class="muted">${escapeHtml(h.published_by || "—")}</td></tr>`).join("")}</tbody></table></div>`;
    } catch (e) { box.innerHTML = `<div class="alert alert-danger">${escapeHtml(e.message)}</div>`; }
  }
  function termsForm(cur) {
    const form = UI.el(`<form>
      <div class="field"><label>Title</label><input name="title" value="${escapeHtml(cur ? cur.title : "Merchant Terms & Conditions")}" maxlength="120" required></div>
      <div class="field"><label>Terms &amp; Conditions text</label><textarea name="body" rows="16" required style="font-size:13px">${escapeHtml(cur ? cur.body : "")}</textarea>
        <div class="field-hint">Saving publishes a <b>new version</b>. Every merchant is notified and must accept it before their next purchase or renewal. Have your legal adviser review the text.</div></div>
    </form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${icons.check} Publish new version</button></div>`);
    const mod = modal({ title: "Publish Terms & Conditions", body: form, footer: foot });
    mod.scrim.querySelector(".modal").classList.add("modal-wide");
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => UI.busy(ev.currentTarget, async () => {
      if (!form.reportValidity()) return;
      const fd = new FormData(form);
      try { const r = await Api.adminPublishTerms({ title: fd.get("title"), body: fd.get("body") }); mod.close(); toast("Version " + r.version + " published", "gold"); renderPanel(); }
      catch (e) { toast(e.message || "Could not publish", "err"); }
    }, "Publishing…");
  }
  const pinBox = () => `<input class="pin-filter" inputmode="numeric" maxlength="6" placeholder="Filter by PIN" value="${escapeHtml(pinFilter)}" aria-label="Filter by PIN code">`;
  const pinOn = () => pinFilter.length === 6;

  function riders() {
    const s = Store.get();
    const list = s.riders.filter((r) => !pinOn() || r.servicePincodes.includes(pinFilter));
    const online = s.riders.filter((r) => r.online).length;
    const activeDeliveries = s.orders.filter((o) => o.assignedTo && !["delivered", "cancelled"].includes(o.status)).length;
    return `
      <div class="stat-grid">
        <div class="stat"><div class="ico g">🛵</div><div class="v">${s.riders.length}</div><div class="l">Delivery agents</div></div>
        <div class="stat"><div class="ico g">🟢</div><div class="v">${online}</div><div class="l">Online now</div></div>
        <div class="stat"><div class="ico y">🚚</div><div class="v">${activeDeliveries}</div><div class="l">Active deliveries</div></div>
        <div class="stat"><div class="ico c">📍</div><div class="v">${Store.availableOrders().length}</div><div class="l">Awaiting pickup</div></div>
      </div>
      <div class="sec-head"><div><div class="eyebrow">Fleet</div><h2>Delivery agents</h2>
        <p class="soft">Riders and the PIN codes they serve.</p></div><div class="filter-bar">${pinBox()}
        ${Store.can("riders.manage") ? `<button class="btn btn-primary btn-sm" id="addRider">${icons.plus} Add delivery agent</button>` : ""}</div></div>
      <div class="card table-card table-scroll">
        <table>
          <thead><tr><th>Agent</th><th>Vehicle</th><th>Base PIN</th><th>Serves</th><th>Rating</th><th>Active</th><th>Status</th><th class="right">Actions</th></tr></thead>
          <tbody>
            ${list.length ? list.map((r) => {
              const active = Store.ordersByRider(r.id).filter((o) => !["delivered", "cancelled"].includes(o.status)).length;
              return `<tr>
                <td class="fw800">${escapeHtml(r.name)}<div class="muted" style="font-weight:500">${escapeHtml(r.phone)}</div>${r.loginEmail ? `<div class="muted" style="font-weight:500;font-size:12px">🔑 ${escapeHtml(r.loginEmail)}</div>` : ""}</td>
                <td class="muted">${escapeHtml(r.vehicle)}${r.createdByMerchantId ? `<div style="font-size:12px">Store: ${escapeHtml((Store.merchantById(r.createdByMerchantId) || {}).name || r.createdByMerchantId)}</div>` : `<div style="font-size:12px">Legacy platform partner</div>`}</td>
                <td>${escapeHtml(r.pincode || "-")}</td>
                <td style="max-width:220px"><span class="chips">${r.servicePincodes.slice(0, 6).map((p) => `<span class="chip">${escapeHtml(p)}</span>`).join("")}${r.servicePincodes.length > 6 ? `<span class="chip">+${r.servicePincodes.length - 6}</span>` : ""}</span></td>
                <td>⭐ ${r.rating}</td><td>${active}</td>
                <td><span class="pill ${r.online?"active":"expired"}">${r.online?"Online":"Offline"}</span></td>
                <td class="right nowrap">${Store.can("riders.manage") ? `<button class="btn btn-ghost btn-sm" data-redit="${r.id}" aria-label="Edit ${escapeHtml(r.name)}">${icons.edit}</button>
                  <button class="btn btn-danger btn-sm" data-rdel="${r.id}" aria-label="Delete ${escapeHtml(r.name)}">${icons.trash}</button>` : `<span class="muted" style="font-size:12px">View only</span>`}</td>
                
              </tr>`;
            }).join("") : `<tr><td colspan="8" class="muted" style="text-align:center;padding:30px">No delivery agents${pinOn() ? " serve PIN " + escapeHtml(pinFilter) : ""}.</td></tr>`}
          </tbody>
        </table>
      </div>`;
  }

  function customers() {
    return `
      <div class="sec-head"><div><div class="eyebrow">People</div><h2>Customers</h2>
        <p class="soft">All registered customers, filterable by delivery PIN code.</p></div><div class="filter-bar">${pinBox()}</div></div>
      <div id="custBox">${UI.skeleton(3)}</div>`;
  }
  async function loadCustomers(panel) {
    const box = panel.querySelector("#custBox");
    if (!box) return;
    try {
      const list = await Api.adminCustomers({ pincode: pinOn() ? pinFilter : "" });
      if (!document.body.contains(box)) return;
      box.innerHTML = list.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Customer</th><th>Mobile</th><th>PIN</th><th>Area</th><th>Orders</th><th class="right">Actions</th></tr></thead>
        <tbody>${list.map((c) => `<tr><td class="fw800">${escapeHtml(c.name)}<div class="muted" style="font-weight:500">${escapeHtml(c.email)}</div></td>
          <td>${escapeHtml(c.phone || "")}</td><td>${escapeHtml(c.pincode || "-")}</td><td class="muted">${escapeHtml(c.area || "")}</td><td>${c.orders}</td>
          <td class="right nowrap">${Store.can("customers.manage") ? `<button class="btn btn-ghost btn-sm" data-cedit="${c.id}" aria-label="Edit ${escapeHtml(c.name)}">${icons.edit}</button>
            <button class="btn btn-danger btn-sm" data-cdel="${c.id}" aria-label="Delete ${escapeHtml(c.name)}">${icons.trash}</button>` : `<span class="muted" style="font-size:12px">View only</span>`}</td></tr>`).join("")}</tbody></table></div>`

        : `<div class="card card-pad"><div class="empty"><div class="big">👥</div><h3>No customers found</h3></div></div>`;
      box.querySelectorAll("[data-cedit]").forEach((b) => b.onclick = () => customerForm(list.find((x) => x.id === +b.dataset.cedit), panel));
      box.querySelectorAll("[data-cdel]").forEach((b) => b.onclick = async () => {
        const c = list.find((x) => x.id === +b.dataset.cdel);
        const ok = await UI.confirmDialog({ title: "Delete customer?", danger: true, confirmText: "Delete customer",
          message: `Delete <b>${escapeHtml(c.name)}</b> (${escapeHtml(c.email)})? Their account and saved addresses are removed. Past orders stay on record. This can't be undone.` });
        if (!ok) return;
        try { await Api.adminDeleteCustomer(c.id); toast("Customer deleted"); loadCustomers(panel); }
        catch (e) { toast(e.message || "Could not delete the customer", "err"); }
      });
    } catch (e) { box.innerHTML = `<div class="alert alert-danger">${escapeHtml(e.message)}</div>`; }
  }

  function riderForm(editId) {
    const r = editId ? Store.riderById(editId) : null;
    const form = UI.el(`<form novalidate>
      <div class="field-row">
        <div class="field"><label for="rfName">Full name</label><input id="rfName" value="${r ? escapeHtml(r.name) : ""}"><div class="field-err" data-err="name"></div></div>
        <div class="field"><label for="rfPhone">Mobile number</label><input id="rfPhone" inputmode="tel" value="${r ? escapeHtml(r.phone || "") : ""}" placeholder="98765 43210"><div class="field-err" data-err="phone"></div></div></div>
      <div class="field-row">
        <div class="field"><label for="rfVeh">Vehicle</label><input id="rfVeh" value="${r ? escapeHtml(r.vehicle || "") : ""}" placeholder="Bike · TN 09 AB 1234"></div>
        <div class="field"><label for="rfZone">Zone / area</label><input id="rfZone" value="${r ? escapeHtml(r.zone || "") : ""}" placeholder="Chennai South"></div></div>
      <div class="field-row">
        <div class="field"><label for="rfPin">Base PIN code</label><input id="rfPin" inputmode="numeric" maxlength="6" value="${r ? escapeHtml(r.pincode || "") : ""}"><div class="field-err" data-err="pin"></div></div>
        <div class="field"><label for="rfSvc">PIN codes served</label><input id="rfSvc" value="${r ? escapeHtml(r.servicePincodes.join(", ")) : ""}" placeholder="600042, 600020"><div class="field-err" data-err="svc"></div></div></div>
      ${r ? "" : `<div class="field"><label for="rfMerchant">Works for merchant</label><select id="rfMerchant"><option value="">Choose a merchant…</option>
        ${Store.get().merchants.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.name)}</option>`).join("")}</select>
        <div class="field-hint">Every delivery partner belongs to one merchant (merchants can also register their own partners).</div><div class="field-err" data-err="merchant"></div></div>`}
      <label class="save-addr"><input type="checkbox" id="rfOnline" ${!r || r.online ? "checked" : ""}> Online (can accept orders)</label>
      <div class="eyebrow" style="margin:12px 0 8px">Login account ${r && r.loginEmail ? "(leave password empty to keep it)" : "(optional)"}</div>
      <div class="field-row">
        <div class="field"><label for="rfEmail">Login email</label><input id="rfEmail" type="email" value="${r && r.loginEmail ? escapeHtml(r.loginEmail) : ""}" placeholder="agent@vaasal.app"><div class="field-err" data-err="email"></div></div>
        <div class="field"><label for="rfPwd">${r && r.loginEmail ? "New password" : "Password"}</label><input id="rfPwd" type="password" minlength="6" autocomplete="new-password" placeholder="min 6 characters"><div class="field-err" data-err="pwd"></div></div></div>
    </form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${icons.check} ${r ? "Save changes" : "Add agent"}</button></div>`);
    const mod = modal({ title: r ? "Edit delivery agent" : "Add delivery agent", body: form, footer: foot });
    const $ = (id) => form.querySelector(id), err = (k, m) => { form.querySelector(`[data-err="${k}"]`).textContent = m || ""; };
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => {
      const name = $("#rfName").value.trim(), phone = $("#rfPhone").value.trim(), pin = $("#rfPin").value.trim();
      const svc = $("#rfSvc").value.split(/[\s,]+/).filter(Boolean), email = $("#rfEmail").value.trim(), pwd = $("#rfPwd").value;
      let bad = false;
      const chk = (k, cond, msg) => { err(k, cond ? "" : msg); if (!cond) bad = true; };
      chk("name", name.length >= 2, "Enter the agent's name");
      chk("phone", UI.isPhone(phone), "Enter a valid 10-digit mobile number");
      chk("pin", UI.isPin(pin), "Enter a valid 6-digit PIN code");
      chk("svc", svc.every(UI.isPin), "Each PIN must be 6 digits");
      if (!r) chk("merchant", !!$("#rfMerchant").value, "Choose the merchant this partner works for");
      chk("email", !email && !pwd || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), "Enter a valid email");
      chk("pwd", !email && !pwd || (r && r.loginEmail && !pwd) || pwd.length >= 6, "Password needs at least 6 characters");
      if (bad) return;
      UI.busy(ev.currentTarget, async () => {
        try {
          await Store.saveRider(r ? r.id : null, { name, phone, vehicle: $("#rfVeh").value.trim(), zone: $("#rfZone").value.trim(),
            pincode: pin, online: $("#rfOnline").checked, service_pincodes: svc, login_email: email || null, password: pwd || null,
            merchant_id: r ? undefined : $("#rfMerchant").value });
          toast(r ? "Delivery agent updated" : "Delivery agent added", "gold"); mod.close(); renderPanel();
        } catch (e) { toast(e.message || "Could not save the agent", "err"); }
      }, "Saving…");
    };
  }

  function customerForm(c, panel) {
    const form = UI.el(`<form novalidate>
      <div class="field"><label>Email (account key)</label><input value="${escapeHtml(c.email)}" disabled></div>
      <div class="field"><label for="ceName">Full name</label><input id="ceName" value="${escapeHtml(c.name)}"><div class="field-err" data-err="name"></div></div>
      <div class="field"><label for="cePhone">Mobile number</label><input id="cePhone" value="${escapeHtml(c.phone || "")}" inputmode="tel"><div class="field-err" data-err="phone"></div></div>
      <div class="field"><label for="ceAddr">Address</label><textarea id="ceAddr" rows="2">${escapeHtml(c.address || "")}</textarea></div>
      <div class="field-row">
        <div class="field"><label for="cePin">PIN code</label><input id="cePin" inputmode="numeric" maxlength="6" value="${escapeHtml(c.pincode || "")}"><div class="field-err" data-err="pin"></div></div>
        <div class="field"><label for="ceArea">Area</label><input id="ceArea" value="${escapeHtml(c.area || "")}"></div></div></form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${icons.check} Save changes</button></div>`);
    const mod = modal({ title: "Edit customer", body: form, footer: foot });
    const $ = (id) => form.querySelector(id), err = (k, m) => { form.querySelector(`[data-err="${k}"]`).textContent = m || ""; };
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => {
      const name = $("#ceName").value.trim(), phone = $("#cePhone").value.trim(), pin = $("#cePin").value.trim();
      let bad = false;
      if (name.length < 2) { err("name", "Enter the customer's full name"); bad = true; } else err("name", "");
      if (phone && !UI.isPhone(phone)) { err("phone", "Enter a valid 10-digit mobile number"); bad = true; } else err("phone", "");
      if (pin && !UI.isPin(pin)) { err("pin", "Enter a valid 6-digit PIN code"); bad = true; } else err("pin", "");
      if (bad) return;
      UI.busy(ev.currentTarget, async () => {
        try {
          await Api.adminUpdateCustomer(c.id, { name, phone, address: $("#ceAddr").value, area: $("#ceArea").value, pincode: pin });
          toast("Customer updated", "gold"); mod.close(); loadCustomers(panel);
        } catch (e) { toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }

  function orders() {
    const s = Store.get();
    const byStatus = (o) => orderStatus === "all" || (orderStatus === "active" ? !["delivered", "cancelled"].includes(o.status) : o.status === orderStatus);
    const day = (o) => (o.placedAt || "").slice(0, 10);
    const list = s.orders.filter((o) => (!pinOn() || o.pincode === pinFilter) && byStatus(o)
      && (!aFrom || day(o) >= aFrom) && (!aTo || day(o) <= aTo));
    return `
      <div class="sec-head"><div><div class="eyebrow">Operations</div><h2>All platform orders</h2>
        <p class="soft">Open an order to see its details, change its status (Admin override) and read the audit history.</p></div><div class="filter-bar">${pinBox()}</div></div>
      <div class="filter-bar mb12" role="group" aria-label="Order filters">
        <select id="fOStatus" aria-label="Filter by order status">${Object.entries(ORDER_FILTERS).map(([k, v]) => `<option value="${k}" ${orderStatus === k ? "selected" : ""}>${v}</option>`).join("")}</select>
        <label class="inline-date">From <input type="date" id="aFrom" value="${aFrom}" max="${aTo || ""}" aria-label="Orders from date"></label>
        <label class="inline-date">To <input type="date" id="aTo" value="${aTo}" min="${aFrom || ""}" aria-label="Orders to date"></label>
        ${aFrom || aTo ? `<button class="btn btn-ghost btn-sm" id="clearDates">Clear dates ✕</button>` : ""}
        <span class="muted" role="status">${list.length} of ${s.orders.length} order${s.orders.length === 1 ? "" : "s"}</span>
        ${orderStatus !== "all" ? `<button class="btn btn-ghost btn-sm" id="clearOFilter">Clear filter ✕</button>` : ""}
      </div>
      <div class="card table-card table-scroll">
        <table>
          <thead><tr><th>Order no.</th><th>Store</th><th>Customer</th><th>PIN</th><th>Items</th><th>Total</th><th>Rider</th><th>Status</th><th>Placed</th></tr></thead>
          <tbody>
            ${list.length ? list.map((o) => {
              const m = Store.merchantById(o.merchantId);
              const r = o.assignedTo ? Store.riderById(o.assignedTo) : null;
              return `<tr class="row-link" data-open="${escapeHtml(o.id)}" tabindex="0">
                <td class="fw800 nowrap">${escapeHtml(o.orderNo)}</td>
                <td>${m?escapeHtml(m.name):"—"}</td>
                <td>${escapeHtml(o.customer)}</td>
                <td class="muted">${escapeHtml(o.pincode || "-")}</td>
                <td>${o.items}</td><td class="fw800">${money(o.total)}</td>
                <td>${r ? "🛵 " + escapeHtml(r.name) : `<span class="muted">—</span>`}</td>
                <td>${UI.statusPill(o.status, "merchant", o.deliveryMethod)}</td>
                <td class="muted nowrap">${escapeHtml(o.placedAt)}</td>
              </tr>`;
            }).join("") : `<tr><td colspan="9" class="muted" style="text-align:center;padding:30px">No orders${pinOn() ? " for PIN " + escapeHtml(pinFilter) : ""}.</td></tr>`}
          </tbody>
        </table>
      </div>`;
  }

  function payments() {
    return `
      <div class="sec-head"><div><div class="eyebrow">Revenue</div><h2>Subscription payments</h2>
        <p class="soft">Plan purchases and renewals across all merchants.</p></div>
        <div class="filter-bar"><select id="fPStatus" aria-label="Filter by payment status">${Object.entries(PAY_STATUSES).map(([k, l]) => `<option value="${k}" ${payStatus === k ? "selected" : ""}>${l}</option>`).join("")}</select></div></div>
      <div id="payBox">${UI.skeleton(3)}</div>`;
  }
  async function loadPayments(panel) {
    const box = panel.querySelector("#payBox");
    if (!box) return;
    try {
      const all = await Api.subscriptionHistory();
      const list = payStatus === "all" ? all : all.filter((h) => h.status === payStatus);
      if (!document.body.contains(box)) return;
      box.innerHTML = list.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Date</th><th>Merchant</th><th>Plan</th><th>Billing</th><th>Base</th><th>CGST</th><th>SGST</th><th>IGST</th><th>Total</th><th>Invoice</th><th>Method</th><th>Reference</th><th>Status</th><th class="right">Action</th></tr></thead>
        <tbody>${list.map((h) => `<tr><td class="nowrap">${escapeHtml(h.created_at)}</td><td class="fw800">${escapeHtml(h.merchant_name)}</td><td>${escapeHtml(h.plan_name)}${h.plan_version ? `<div class="muted" style="font-size:11px">v${h.plan_version}</div>` : ""}</td>
          <td>${h.billing_cycle === "quarterly" ? "3 months" : h.billing_cycle === "trial" ? "Trial" : "Monthly"}</td>
          <td>${h.base_amount != null ? money(h.base_amount) : "—"}</td>
          ${h.tax_type ? `<td>${money(h.cgst_amount)}<div class="muted" style="font-size:11px">${h.cgst_pct}%</div></td><td>${money(h.sgst_amount)}<div class="muted" style="font-size:11px">${h.sgst_pct}%</div></td><td>${money(h.igst_amount)}<div class="muted" style="font-size:11px">${h.igst_pct}%</div></td>`
            : `<td colspan="3" class="muted">${h.gst_amount != null ? "GST " + money(h.gst_amount) + " (" + h.gst_pct + "%)" : "—"}</td>`}
          <td class="fw800">${money(h.final_amount != null ? h.final_amount : h.amount)}</td><td class="muted nowrap">${escapeHtml(h.invoice_no || "—")}</td>
          <td class="muted" style="text-transform:uppercase">${escapeHtml(h.method || "—")}</td><td class="muted">${escapeHtml(h.txn_ref || "—")}</td>
          <td><span class="pill ${h.status === "paid" ? "active" : h.status === "failed" ? "expired" : "pending"}" style="text-transform:capitalize">${h.status === "verifying" ? "Awaiting verification" : escapeHtml(h.status)}</span>${h.failure_reason ? `<div class="muted" style="font-size:11px">${escapeHtml(h.failure_reason)}</div>` : ""}</td>
          <td class="right">${h.status === "verifying" ? `<button class="btn btn-gold btn-sm" data-verify="${escapeHtml(h.id)}">Verify</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card card-pad"><div class="empty"><div class="big">💳</div><h3>No subscription payments yet</h3></div></div>`;
      const byId = Object.fromEntries(list.map((h) => [h.id, h]));
      box.querySelectorAll("[data-verify]").forEach((b) => b.onclick = () => verifyPayment(byId[b.dataset.verify], panel));
    } catch (e) { box.innerHTML = `<div class="alert alert-danger">${escapeHtml(e.message)}</div>`; }
  }

  // Confirm (or reject) a merchant's UPI transfer once the money is seen in the platform account.
  function verifyPayment(h, panel) {
    const amount = h.final_amount != null ? h.final_amount : h.amount;
    const body = UI.el(`<div>
      <div class="card card-pad" style="background:var(--green-50);border-color:var(--green-100)">
        <div class="sum-row"><span>Merchant</span><b>${escapeHtml(h.merchant_name)}</b></div>
        <div class="sum-row"><span>Plan</span><b>${escapeHtml(h.plan_name)} · ${h.billing_cycle === "quarterly" ? "3 months" : "1 month"}</b></div>
        <div class="sum-row"><span>Amount to receive</span><b>${money(amount)}</b></div>
        <div class="sum-row"><span>UPI reference (UTR)</span><b>${escapeHtml(h.txn_ref)}</b></div></div>
      <p class="muted mt12" style="font-size:13px">Check your bank / UPI app for a credit of <b>${money(amount)}</b> with this reference. Approving activates the plan and issues the invoice.</p>
      <div class="field mt12"><label for="vfNote">Reason (needed only to reject)</label><input id="vfNote" maxlength="150" placeholder="e.g. Amount not received"><div class="field-err" id="vfErr" role="alert"></div></div></div>`);
    const foot = UI.el(`<div style="display:flex;gap:10px;flex-wrap:wrap"><button class="btn btn-ghost" data-cancel>Close</button>
      <button class="btn btn-danger" data-reject>Reject</button><button class="btn btn-primary" data-approve>${icons.check} Approve &amp; activate</button></div>`);
    const mod = modal({ title: "Verify UPI payment", body, footer: foot });
    foot.querySelector("[data-cancel]").onclick = mod.close;
    const send = (approve) => (ev) => UI.busy(ev.currentTarget, async () => {
      const note = body.querySelector("#vfNote").value.trim(), err = body.querySelector("#vfErr"); err.textContent = "";
      if (!approve && note.length < 3) { err.textContent = "Add a short reason so the merchant knows why."; return; }
      try {
        await Api.adminVerifyPayment(h.id, { approve, note });
        mod.close(); toast(approve ? "Payment approved. Plan activated." : "Payment rejected", approve ? "gold" : undefined);
        Store.refreshMerchants().catch(() => {});
        loadPayments(panel);
      } catch (e) { err.textContent = e.message || "Could not update the payment"; }
    }, "Saving…");
    foot.querySelector("[data-approve]").onclick = send(true);
    foot.querySelector("[data-reject]").onclick = send(false);
  }

  // ---------- Payment settings: where merchants send subscription money ----------
  function settingsPanel() {
    return `<div class="sec-head"><div><div class="eyebrow">Subscriptions</div><h2>Payment settings</h2>
      <p class="soft">The UPI ID and QR code merchants use to send money for their subscription. Merchants see them when they choose "Pay by UPI transfer", then enter the UPI reference so you can verify the payment.</p></div></div>
      <div id="settingsBox">${UI.skeleton(2)}</div>`;
  }
  async function loadSettings(panel) {
    const box = panel.querySelector("#settingsBox");
    if (!box) return;
    let cfg;
    try { cfg = await Api.adminPaymentSettings(); } catch (e) { box.innerHTML = `<div class="alert alert-danger">${escapeHtml(e.message)}</div>`; return; }
    if (!document.body.contains(box)) return;
    let qrUrl = cfg.qr_url || "";
    box.innerHTML = `
      ${cfg.configured ? "" : `<div class="alert alert-warn" style="margin-bottom:14px">No UPI ID or QR is set, so merchants can't pay by UPI transfer yet.</div>`}
      <form id="upiForm" class="card card-pad settings-grid" novalidate>
        <div>
          <div class="field"><label for="upiId">UPI ID (VPA)</label><input id="upiId" name="upi_id" value="${escapeHtml(cfg.upi_id)}" placeholder="g2vvaasal@okbank" autocomplete="off"><div class="field-err" data-err="upi_id"></div>
            <div class="field-hint">Merchants get a QR code with the exact amount generated from this ID.</div></div>
          <div class="field"><label for="upiPayee">Payee name (shown in the payment app)</label><input id="upiPayee" name="payee_name" value="${escapeHtml(cfg.payee_name || "G2V-Vaasal")}" maxlength="60"><div class="field-err" data-err="payee_name"></div></div>
          <div class="field"><label for="upiNote">Message for merchants (optional)</label><input id="upiNote" name="note" value="${escapeHtml(cfg.note || "")}" maxlength="200" placeholder="e.g. Add your store name in the payment remark"></div>
          <div class="field"><label>Your own QR image (optional)</label>
            <div class="row center wrap-gap" style="gap:12px"><div class="qr-box small" id="qrUpPrev"></div>
              <div><label class="btn btn-ghost btn-sm" for="qrFile">Upload QR image</label><input type="file" id="qrFile" accept="image/png,image/jpeg,image/webp" class="sr-only">
                <button type="button" class="btn btn-ghost btn-sm" id="qrRm">Remove</button>
                <div class="field-hint">Shown when no UPI ID is set (merchants then type the amount themselves). PNG / JPG / WebP.</div></div></div></div>
          <button class="btn btn-primary" type="submit">${icons.check} Save payment settings</button>
        </div>
        <div class="settings-preview"><div class="eyebrow">What merchants scan</div>
          <div class="qr-box" id="qrPrev" aria-live="polite"></div>
          <div class="muted" style="font-size:12px;margin-top:6px;text-align:center" id="qrCap"></div></div>
      </form>
      ${cfg.updated_at ? `<p class="muted" style="font-size:12px;margin-top:8px">Last changed ${escapeHtml(cfg.updated_at)} by ${escapeHtml(cfg.updated_by || "—")}.</p>` : ""}`;
    const form = box.querySelector("#upiForm");
    const drawUp = () => { box.querySelector("#qrUpPrev").innerHTML = qrUrl ? `<img src="${escapeHtml(qrUrl)}" alt="Uploaded QR image">` : `<span class="muted">None</span>`; box.querySelector("#qrRm").classList.toggle("hidden", !qrUrl); };
    const drawPrev = (c) => {
      const el = box.querySelector("#qrPrev");
      if (c.preview_qr) { el.innerHTML = `<img src="${c.preview_qr}" alt="QR code for ${escapeHtml(c.upi_id)}">`; box.querySelector("#qrCap").textContent = c.upi_id + " · amount is added per payment"; }
      else if (c.qr_url) { el.innerHTML = `<img src="${escapeHtml(c.qr_url)}" alt="Uploaded QR image">`; box.querySelector("#qrCap").textContent = "Your uploaded QR image"; }
      else { el.innerHTML = `<span class="muted">Save a UPI ID to see the QR</span>`; box.querySelector("#qrCap").textContent = ""; }
    };
    drawUp(); drawPrev(cfg);
    box.querySelector("#qrFile").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const r = await Api.upload({ kind: "logo", data_url: await UI.readImage(f, 800) }); qrUrl = r.url; drawUp(); toast("QR image uploaded. Remember to save.", "gold"); }
      catch (err) { toast(err.message || "Upload failed", "err"); }
      e.target.value = "";
    };
    box.querySelector("#qrRm").onclick = () => { qrUrl = ""; drawUp(); };
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const fd = new FormData(form), upi = (fd.get("upi_id") || "").trim();
      const err = (k, m) => { const n = form.querySelector(`[data-err="${k}"]`); if (n) n.textContent = m || ""; };
      err("upi_id", ""); err("payee_name", "");
      if (upi && !/^[A-Za-z0-9.\-_]{2,}@[A-Za-z][A-Za-z0-9.]{1,}$/.test(upi)) return err("upi_id", "Enter a valid UPI ID, e.g. name@bank");
      if ((fd.get("payee_name") || "").trim().length < 2) return err("payee_name", "Enter the payee name");
      UI.busy(form.querySelector("button[type=submit]"), async () => {
        try {
          const saved = await Api.saveAdminPaymentSettings({ upi_id: upi, payee_name: fd.get("payee_name"), note: fd.get("note"), qr_url: qrUrl });
          drawPrev(saved); toast("Payment settings saved", "gold");
          if (!saved.configured) toast("Merchants can't pay by UPI transfer until a UPI ID or QR is set.");
        } catch (e) { toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }

  // ---------- Binding ----------
  function bind(root) {
    if (Store.get().view === "order") return OrderDetail.bind(root);
    // module widgets + "← Dashboard" (outside the panel)
    root.querySelectorAll(".tile-grid [data-dl], .back-bar [data-dl], .mod-menu [data-dl]").forEach((a) => a.onclick = (e) => {
      e.preventDefault();
      const dd = a.closest("details"); if (dd) dd.open = false;
      try { Store.go("dashboard", JSON.parse(a.dataset.dl)); } catch (er) {}
    });
    renderPanel();
  }

  function bindPanel(panel) {
    const pf = panel.querySelector(".pin-filter");
    if (pf) pf.oninput = (e) => {
      pinFilter = e.target.value.replace(/\D/g, "").slice(0, 6);
      if (pinFilter.length === 6 || pinFilter.length === 0) {
        renderPanel();
        const n = document.querySelector(".pin-filter"); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); }
      }
    };
    if (tab === "customers") loadCustomers(panel);
    if (tab === "payments") loadPayments(panel);
    if (tab === "terms") loadTerms(panel);
    if (tab === "settings") { loadSettings(panel); }
    if (tab === "overview" && section) AdminExtras.stats(panel);
    if (tab === "overview" && !section) fillLanding();
    if (tab === "catalog") CatalogUI.bindMaster(panel);
    if (tab === "categories") CatalogUI.categoriesPanel(panel);
    if (tab === "staff") AdminExtras.staff(panel);
    if (tab === "transactions") AdminExtras.transactions(panel);
    if (tab === "admins") AdminExtras.admins(panel);
    if (tab === "roles") AdminExtras.roles(panel);
    if (tab === "users") AdminExtras.users(panel);
    if (tab === "config") AdminExtras.appSettings(panel);
    if (tab === "audit") AdminExtras.audit(panel);
    if (tab === "commission") CRViews.admin.commission(panel);
    if (tab === "reports") CRViews.admin.reports(panel);
    if (tab === "retention") CRViews.admin.retention(panel);
    if (tab === "unsubscribe") CRViews.admin.unsubscribe(panel);
    const gstBtn = panel.querySelector("#applyGst");
    if (gstBtn) gstBtn.onclick = () => applyGst(panel);
    panel.querySelectorAll("[data-pver]").forEach((b) => b.onclick = () => planHistory(b.dataset.pver));
    panel.querySelectorAll("[data-dl]").forEach((a) => a.onclick = (e) => {
      e.preventDefault();
      try { Store.go("dashboard", JSON.parse(a.dataset.dl)); } catch (er) {}
    });
    const fs = panel.querySelector("#fMStatus"); if (fs) fs.onchange = () => { merchStatus = fs.value; renderPanel(); };
    const fp = panel.querySelector("#fMPlan"); if (fp) fp.onchange = () => { merchPlan = fp.value; renderPanel(); };
    const cm = panel.querySelector("#clearMFilter"); if (cm) cm.onclick = () => { merchStatus = "all"; merchPlan = "all"; renderPanel(); };
    const fo = panel.querySelector("#fOStatus"); if (fo) fo.onchange = () => { orderStatus = fo.value; renderPanel(); };
    const fps = panel.querySelector("#fPStatus"); if (fps) fps.onchange = () => { payStatus = fps.value; renderPanel(); };
    const af = panel.querySelector("#aFrom"), at2 = panel.querySelector("#aTo"), cd = panel.querySelector("#clearDates");
    if (af) af.onchange = () => { aFrom = af.value; if (aTo && aFrom > aTo) aTo = aFrom; renderPanel(); };
    if (at2) at2.onchange = () => { aTo = at2.value; if (aFrom && aTo < aFrom) aFrom = aTo; renderPanel(); };
    if (cd) cd.onclick = () => { aFrom = aTo = ""; renderPanel(); };
    const co = panel.querySelector("#clearOFilter"); if (co) co.onclick = () => { orderStatus = "all"; renderPanel(); };
    panel.querySelectorAll("tr[data-open]").forEach((tr) => {
      const open = () => Store.go("order", { id: tr.dataset.open });
      tr.onclick = open; tr.onkeydown = (e) => { if (e.key === "Enter") open(); };
    });
    const addR = panel.querySelector("#addRider");
    if (addR) addR.onclick = () => riderForm();
    panel.querySelectorAll("[data-redit]").forEach((b) => b.onclick = () => riderForm(b.dataset.redit));
    panel.querySelectorAll("[data-rdel]").forEach((b) => b.onclick = async () => {
      const r = Store.riderById(b.dataset.rdel);
      const ok = await UI.confirmDialog({ title: "Delete delivery agent?", danger: true, confirmText: "Delete agent",
        message: `Delete <b>${escapeHtml(r.name)}</b>${r.loginEmail ? " and their login (" + escapeHtml(r.loginEmail) + ")" : ""}? Finished deliveries stay on record. This can't be undone.` });
      if (!ok) return;
      try { await Store.removeRider(r.id); toast("Delivery agent deleted"); renderPanel(); }
      catch (e) { toast(e.message || "Could not delete the agent", "err"); }
    });
    const addM = panel.querySelector("#addMerchant");
    if (addM) addM.onclick = () => merchantForm();
    const addP = panel.querySelector("#addPlan");
    if (addP) addP.onclick = () => planForm();

    const mb = panel.querySelector("#merchBody");
    if (mb) mb.onclick = (e) => {
      const sub = e.target.closest("[data-sub]");
      const ed = e.target.closest("[data-medit]");
      const del = e.target.closest("[data-mdel]");
      const login = e.target.closest("[data-mlogin]");
      if (sub) subscriptionModal(sub.dataset.sub);
      if (login) merchantLoginForm(Store.merchantById(login.dataset.mlogin));
      if (ed) merchantForm(ed.dataset.medit);
      if (del) {
        const m = Store.merchantById(del.dataset.mdel);
        if (m && confirm(`Remove merchant "${m.name}"? This cannot be undone.`)) { Store.removeMerchant(m.id); toast("Merchant removed"); renderPanel(); }
      }
    };

    panel.querySelectorAll("[data-pedit]").forEach((b) => b.onclick = () => planForm(b.dataset.pedit));
    panel.querySelectorAll("[data-pdel]").forEach((b) => b.onclick = () => {
      const pl = Store.planById(b.dataset.pdel);
      const subs = Store.get().merchants.filter((m) => m.planId === pl.id).length;
      if (subs > 0) { toast(`${subs} merchant(s) use this plan. Reassign first.`, "err"); return; }
      if (confirm(`Delete plan "${pl.name}"?`)) {
        Store.removePlan(pl.id).then(() => { toast("Plan deleted"); renderPanel(); }).catch((e) => toast(e.message || "Could not delete the plan", "err"));
      }
    });
  }

  // ---------- Subscription assignment (core admin feature) ----------
  function subscriptionModal(merchantId) {
    const s = Store.get();
    const m = Store.merchantById(merchantId);

    const body = UI.el(`<div>
      <div class="card card-pad" style="background:var(--green-50);border-color:var(--green-100);margin-bottom:18px">
        <div class="fw800" style="font-size:16px">${escapeHtml(m.name)}</div>
        <div class="muted">${escapeHtml(m.owner)} · ${escapeHtml(m.area)}</div>
      </div>
      <div class="eyebrow" style="margin-bottom:10px">Choose a subscription plan</div>
      <div class="plan-grid">
        ${s.plans.map((pl) => `
          <label class="plan ${pl.id===m.planId?"featured":""}" style="cursor:pointer">
            <input type="radio" name="plan" value="${pl.id}" ${pl.id===m.planId?"checked":""} style="position:absolute;top:16px;left:16px">
            <h3 style="margin-left:22px">${escapeHtml(pl.name)}</h3>
            <div class="pr">${money(pl.price)}<small> / ${escapeHtml(pl.cycle)}</small></div>
            <div class="muted" style="font-size:12px">${pl.isFree ? "Free" : money(pl.pricing.monthly.base_amount) + " / month excl. GST"} · ${pl.limits.products} products</div>
          </label>`).join("")}
      </div>
      <div class="field mt16"><label>Subscription status</label>
        <select id="subStatus">
          ${["active","trial","pending","expired","cancelled"].map((x)=>`<option value="${x}" ${m.status===x?"selected":""}>${x[0].toUpperCase()+x.slice(1)}</option>`).join("")}
        </select>
      </div>
    </div>`);

    const foot = UI.el(`<div style="display:flex;gap:10px">
      <button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${icons.check} Save subscription</button>
    </div>`);

    const mod = modal({ title: "Manage subscription", body, footer: foot });
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = () => {
      const planId = body.querySelector("input[name=plan]:checked").value;
      const status = body.querySelector("#subStatus").value;
      Store.assignPlan(merchantId, planId, status);
      toast(`${m.name}: ${Store.planById(planId).name} · ${status}`, "gold");
      mod.close();
      renderPanel();
    };
  }

  // ---------- Merchant onboarding / edit ----------
  function merchantForm(editId) {
    const s = Store.get();
    const m = editId ? Store.merchantById(editId) : null;

    // Login credentials section.
    // - New merchant: inline username + password (part of onboarding form).
    // - Existing merchant: show current username + a button to set/reset login.
    const credsBlock = m ? `
      <div class="card card-pad mt8" style="background:var(--cream-50)">
        <div class="row between center wrap-gap">
          <div>
            <div class="eyebrow">Merchant login</div>
            <div class="soft" style="font-size:13px;margin-top:4px">
              ${m.loginEmail ? `Username: <b>${escapeHtml(m.loginEmail)}</b>` : "No login account yet."}
            </div>
          </div>
          <button type="button" class="btn btn-ghost btn-sm" id="manageLogin">
            ${m.loginEmail ? "Reset password / username" : "Add username & password"}
          </button>
        </div>
      </div>` : `
      <div class="eyebrow mt16" style="margin-bottom:8px">Merchant login account</div>
      <div class="field-row">
        <div class="field"><label>Username (email)</label><input name="login_email" type="email" placeholder="store@vaasal.app" required></div>
        <div class="field"><label>Password</label><input name="password" type="password" placeholder="min 6 characters" minlength="6" required></div>
      </div>
      <div class="soft" style="font-size:12px;margin-top:-6px">The merchant signs in with these to manage their store.</div>`;

    const form = UI.el(`<form>
      <div class="field-row">
        <div class="field"><label>Store name</label><input name="name" value="${m?escapeHtml(m.name):""}" required></div>
        <div class="field"><label>Owner</label><input name="owner" value="${m?escapeHtml(m.owner):""}" required></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Area</label><input name="area" value="${m?escapeHtml(m.area):""}" required></div>
        <div class="field"><label>Phone</label><input name="phone" value="${m?escapeHtml(m.phone):""}" placeholder="98765 43210" required></div>
      </div>
      <div class="field-row">
        <div class="field"><label>PIN code</label><input name="pincode" inputmode="numeric" maxlength="6" pattern="[1-9][0-9]{5}" value="${m?escapeHtml(m.pincode||""):""}" required></div>
        <div class="field"><label>Short code (order numbers)</label><input name="shortCode" maxlength="6" pattern="[A-Za-z0-9]{2,6}" style="text-transform:uppercase" value="${m?escapeHtml(m.shortCode||""):""}" placeholder="auto if empty"></div>
      </div>
      <div class="field"><label>Business address</label><input name="address" value="${m?escapeHtml(m.address||""):""}"></div>
      ${isSuper() ? `<div class="field"><label>Convenience fee per order (₹)</label><input name="convenienceFee" type="number" min="0" step="1" value="${m ? (m.convenienceFee || 0) : 0}">
        <div class="soft" style="font-size:12px;margin-top:4px">Added to every order of this merchant (home delivery and pickup) and shown on the bill. Only the Super Admin can change it.</div></div>` : ""}
      <div class="field-row">
        <div class="field"><label>Plan</label><select name="planId">
          ${s.plans.map((pl)=>`<option value="${pl.id}" ${m&&m.planId===pl.id?"selected":""}>${escapeHtml(pl.name)} (${money(pl.price)} / ${escapeHtml(pl.cycle)})</option>`).join("")}
        </select></div>
        <div class="field"><label>Status</label><select name="status">
          ${["trial","active","pending","expired"].map((x)=>`<option value="${x}" ${m&&m.status===x?"selected":(!m&&x==="trial"?"selected":"")}>${x[0].toUpperCase()+x.slice(1)}</option>`).join("")}
        </select></div>
      </div>
      ${credsBlock}
    </form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px">
      <button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${icons.check} ${m?"Save":"Onboard"}</button>
    </div>`);
    const mod = modal({ title: m ? "Edit merchant" : "Onboard new merchant", body: form, footer: foot });
    foot.querySelector("[data-cancel]").onclick = mod.close;
    const manageLoginBtn = form.querySelector("#manageLogin");
    if (manageLoginBtn) manageLoginBtn.onclick = () => { mod.close(); merchantLoginForm(m); };
    foot.querySelector("[data-save]").onclick = async () => {
      if (!form.reportValidity()) return;
      const fd = new FormData(form);
      const data = { name:fd.get("name"), owner:fd.get("owner"), area:fd.get("area"), phone:fd.get("phone"), planId:fd.get("planId"), status:fd.get("status"),
        pincode:fd.get("pincode"), shortCode:(fd.get("shortCode")||"").toUpperCase(), address:fd.get("address") };
      if (isSuper()) { const cf = Math.round(+fd.get("convenienceFee") || 0); if (cf < 0) { toast("Convenience fee cannot be negative", "err"); return; } data.convenienceFee = cf; }
      if (!UI.isPhone(data.phone)) { toast("Enter a valid 10-digit mobile number", "err"); return; }
      if (!UI.isPin(data.pincode)) { toast("Enter a valid 6-digit PIN code", "err"); return; }
      if (!data.shortCode) delete data.shortCode;
      const saveBtn = foot.querySelector("[data-save]");
      saveBtn.disabled = true; saveBtn.innerHTML = "Saving…";
      try {
        if (m) { await Store.updateMerchant(m.id, data); toast("Merchant updated"); }
        else {
          await Store.addMerchant(Object.assign({
            loginEmail: fd.get("login_email"), password: fd.get("password"),
          }, data));
          toast("Merchant onboarded with login", "gold");
        }
        mod.close(); renderPanel();
      } catch (err) {
        saveBtn.disabled = false; saveBtn.innerHTML = `${icons.check} ${m?"Save":"Onboard"}`;
        toast((err && err.message) || "Could not save merchant", "err");
      }
    };
  }

  // ---------- Set / reset an existing merchant's login ----------
  function merchantLoginForm(m) {
    const hasLogin = !!m.loginEmail;
    const form = UI.el(`<form>
      <div class="card card-pad" style="background:var(--green-50);border-color:var(--green-100);margin-bottom:16px">
        <div class="fw800" style="font-size:16px">${escapeHtml(m.name)}</div>
        <div class="muted" style="font-size:13px">${hasLogin ? "Current username: <b>" + escapeHtml(m.loginEmail) + "</b>" : "No login account yet — create one below."}</div>
      </div>
      <div class="field"><label>Username (email)</label>
        <input name="login_email" type="email" value="${escapeHtml(m.loginEmail || "")}" placeholder="store@vaasal.app" required></div>
      <div class="field"><label>${hasLogin ? "New password" : "Password"}</label>
        <input name="password" type="password" placeholder="min 6 characters" minlength="6" required></div>
      <div class="soft" style="font-size:12px">The merchant uses these to sign in and manage their store.</div>
    </form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px">
      <button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${icons.check} ${hasLogin ? "Update login" : "Create login"}</button>
    </div>`);
    const mod = modal({ title: hasLogin ? "Reset merchant login" : "Add merchant login", body: form, footer: foot });
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = async () => {
      if (!form.reportValidity()) return;
      const fd = new FormData(form);
      const btn = foot.querySelector("[data-save]");
      btn.disabled = true; btn.innerHTML = "Saving…";
      try {
        await Store.setMerchantLogin(m.id, fd.get("login_email"), fd.get("password"));
        toast(hasLogin ? "Merchant login updated" : "Merchant login created", "gold");
        mod.close(); renderPanel();
      } catch (err) {
        btn.disabled = false; btn.innerHTML = `${icons.check} ${hasLogin ? "Update login" : "Create login"}`;
        toast((err && err.message) || "Could not save login", "err");
      }
    };
  }

  // ---------- Plan create / edit ----------
  function planForm(editId) {
    const pl = editId ? Store.planById(editId) : null;
    const perm = (pl && pl.permissions) || {};
    const L = (pl && pl.limits) || {};
    const lv = (k, d) => (L[k] === undefined ? d : L[k]);
    const unlimitedMax = !!pl && typeof L.max_order_value !== "number";
    const form = UI.el(`<form>
      <div class="field-row">
        <div class="field"><label>Plan name</label><input name="name" value="${pl?escapeHtml(pl.name):""}" required></div>
        <div class="field"><label>Monthly base price (₹, before GST)</label><input name="monthlyBase" type="number" min="0" step="0.01" value="${pl?pl.monthlyBase:""}" required><div class="field-hint">0 makes this a free trial plan.</div></div>
      </div>
      <div class="field-row">
        <div class="field"><label>3-month discount (%)</label><input name="discountPct" type="number" min="0" max="100" step="0.01" value="${pl&&pl.discountPct!=null?pl.discountPct:10}" required><div class="field-hint">Taken off 3 × the monthly base, before GST.</div></div>
        <div class="field"><label>GST (%)</label><input name="gstPct" type="number" min="0" max="50" step="0.01" value="${pl&&pl.gstPct!=null?pl.gstPct:18}" required></div>
      </div>
      <div class="price-preview" id="pricePreview" aria-live="polite">Calculating…</div>
      <div class="eyebrow" style="margin:14px 0 6px">Limits</div>
      <div class="field-row3">
        <div class="field"><label>Products</label><input name="products" value="${lv("products", 100)}" placeholder="number or Unlimited"></div>
        <div class="field"><label>Orders / month</label><input name="orders_month" value="${lv("orders_month", 20)}" placeholder="number or Unlimited"></div>
        <div class="field"><label>Total orders (per term)</label><input name="orders" value="${lv("orders", 600)}" placeholder="number or Unlimited"></div>
      </div>
      <div class="field-row3">
        <div class="field"><label>Staff</label><input name="staff" value="${lv("staff", 1)}" placeholder="number or Unlimited"></div>
        <div class="field"><label>Branches</label><input name="branches" value="${lv("branches", 1)}" placeholder="number or Unlimited"></div>
        <div class="field"><label>Delivery zones (active)</label><input name="zones" value="${lv("zones", 1)}" placeholder="number or Unlimited"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Maximum order value (₹)</label><input name="max_order_value" type="number" min="0" step="1" value="${typeof L.max_order_value === "number" ? L.max_order_value : ""}" ${unlimitedMax ? "disabled" : ""}></div>
        <div class="field"><label>&nbsp;</label><label class="save-addr"><input type="checkbox" name="unlimitedMax" ${unlimitedMax?"checked":""}> Unlimited order value</label></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Validity label</label><input name="cycle" value="${pl?escapeHtml(pl.cycle):"Per Month"}" required></div>
        <div class="field"><label>Trial / base validity (days)</label><input name="durationDays" type="number" min="1" max="1100" value="${pl?pl.durationDays:30}" required><div class="field-hint">Paid plans run 30 days (monthly) or 90 days (3 months).</div></div>
      </div>
      <div class="field-row">
        <div class="field"><label>Display order</label><input name="sortOrder" type="number" value="${pl?pl.sortOrder:0}"></div>
        <div class="field"><label>Tagline</label><input name="tagline" value="${pl?escapeHtml(pl.tagline||""):""}" placeholder="Short pitch"></div>
      </div>
      <div class="field"><label class="save-addr"><input type="checkbox" name="autoFeatures" ${pl?"":"checked"}> Write the feature list automatically from the limits</label></div>
      <div class="field"><label>Features (one per line)</label><textarea name="features" rows="4">${pl?pl.features.map(escapeHtml).join("\n"):""}</textarea></div>
      <div class="field"><label>Limitations (one per line)</label><textarea name="limitations" rows="2">${pl?(pl.limitations||[]).map(escapeHtml).join("\n"):""}</textarea></div>
      <div class="field"><label>Plan permissions</label>
        <label class="save-addr"><input type="checkbox" name="export_reports" ${perm.export_reports?"checked":""}> Order export (CSV)</label>
        <label class="save-addr"><input type="checkbox" name="priority_listing" ${perm.priority_listing?"checked":""}> Priority store listing</label>
        <label class="save-addr"><input type="checkbox" name="status_notifications" ${perm.status_notifications?"checked":""}> Order status notifications to customers (every step)</label></div>
      <div class="field"><label class="save-addr"><input type="checkbox" name="featured" ${pl&&pl.featured?"checked":""}> Mark as featured / popular</label></div>
      <div class="field"><label>Reason for this change (saved in the version history)</label><input name="note" maxlength="300" placeholder="e.g. Updated Starter limits"></div>
    </form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px">
      <button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${icons.check} ${pl?"Save as new version":"Create plan"}</button>
    </div>`);
    const mod = modal({ title: pl ? "Edit plan · v" + pl.version : "Create subscription plan", body: form, footer: foot });
    mod.scrim.querySelector(".modal").classList.add("modal-wide");
    foot.querySelector("[data-cancel]").onclick = mod.close;

    // Live preview: the SERVER does the maths, this only displays it.
    const prev = form.querySelector("#pricePreview");
    const refreshPreview = UI.debounce(async () => {
      const f = (n) => parseFloat(form.elements[n].value);
      const base = f("monthlyBase"), disc = f("discountPct"), gst = f("gstPct");
      if (!(base >= 0) || !(disc >= 0 && disc <= 100) || !(gst >= 0 && gst <= 50)) { prev.textContent = "Enter valid price, discount and GST values to see the payable amounts."; return; }
      try {
        const r = await Api.previewPricing({ monthly_base: base, discount_pct: disc, gst_pct: gst });
        if (r.trial) { prev.innerHTML = "<b>Free trial</b>: no charge, no GST."; return; }
        const m = r.monthly, q = r.quarterly;
        prev.innerHTML = `<div><b>Monthly:</b> ${money(m.base_amount)} + GST ${money(m.gst_amount)} = <b>${money(m.final_amount)}</b></div>
          <div><b>3 months:</b> ${money(q.gross_amount)} − ${money(q.discount_amount)} discount = ${money(q.base_amount)} + GST ${money(q.gst_amount)} → rounded down to <b>${money(q.final_amount)}</b></div>`;
      } catch (e) { prev.textContent = e.message || "Could not calculate"; }
    }, 250);
    ["monthlyBase", "discountPct", "gstPct"].forEach((n) => form.elements[n].addEventListener("input", refreshPreview));
    refreshPreview();
    const um = form.elements.unlimitedMax;
    um.onchange = () => { form.elements.max_order_value.disabled = um.checked; };

    foot.querySelector("[data-save]").onclick = async () => {
      if (!form.reportValidity()) return;
      const fd = new FormData(form);
      const lines = (k) => fd.get(k).split("\n").map((x)=>x.trim()).filter(Boolean);
      const lv2 = (k) => (fd.get(k) || "").trim();
      const maxOrder = um.checked || lv2("max_order_value") === "" ? "Unlimited" : +lv2("max_order_value");
      const data = {
        name: fd.get("name"), monthlyBase: +fd.get("monthlyBase"), discountPct: +fd.get("discountPct"), gstPct: +fd.get("gstPct"),
        cycle: fd.get("cycle"), durationDays: +fd.get("durationDays"),
        sortOrder: +fd.get("sortOrder") || 0, tagline: fd.get("tagline"), featured: !!fd.get("featured"),
        limits: Object.assign({}, L, { products: lv2("products"), orders_month: lv2("orders_month"), orders: lv2("orders"),
          staff: lv2("staff"), branches: lv2("branches"), zones: lv2("zones"), max_order_value: maxOrder }),
        features: lines("features"), autoFeatures: !!fd.get("autoFeatures"), limitations: lines("limitations"), note: lv2("note"),
        permissions: Object.assign({}, perm, { export_reports: !!fd.get("export_reports"), priority_listing: !!fd.get("priority_listing"), status_notifications: !!fd.get("status_notifications") }),
      };
      try {
        if (pl) { await Store.updatePlan(pl.id, data); toast("Plan saved"); }
        else { await Store.addPlan(data); toast("Plan created", "gold"); }
        mod.close(); renderPanel();
      } catch (e) { toast(e.message || "Could not save the plan", "err"); }
    };
  }
  return { render, bind };
})();
