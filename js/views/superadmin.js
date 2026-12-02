/* ============================================================
   VAASAL — Super Admin / Admin panels
   dashboard statistics · GST settings · staff of every merchant · transactions ·
   Admin accounts · role permissions · account status · audit log
   Each panel is shown only when the account holds the matching permission, and the
   server re-checks that permission on every request.
   ============================================================ */

window.AdminExtras = (function () {
  const { icons, money, modal, toast, escapeHtml: esc } = UI;

  const setErr = (root, k, msg) => { const e = root.querySelector(`[data-err="${k}"]`); if (e) e.textContent = msg || ""; };
  const head = (eyebrow, title, sub, actions) => `<div class="sec-head" style="margin-top:0"><div><div class="eyebrow">${esc(eyebrow)}</div><h2>${esc(title)}</h2>
    ${sub ? `<p class="soft">${sub}</p>` : ""}</div>${actions || ""}</div>`;
  const fail = (box, e) => { box.innerHTML = `<div class="alert alert-danger">${esc(e.message || "Something went wrong")}</div>`; };
  const statusPill = (st) => `<span class="pill ${st === "active" ? "active" : "expired"}">${esc(st)}</span>`;
  const tile = (cls, ico, v, l) => `<div class="stat"><div class="ico ${cls}">${ico}</div><div class="v">${v}</div><div class="l">${l}</div></div>`;
  // Clickable dashboard value: opens the matching list with its filter applied (Super Admin drill-down)
  const ltile = (cls, ico, v, l, link) => link
    ? `<a class="stat stat-link" href="${esc(Store.hashFor("dashboard", link))}" data-dl="${esc(JSON.stringify(link))}" aria-label="${esc(String(v))} ${esc(l)}. Open the list.">
        <div class="ico ${cls}">${ico}</div><div class="v">${v}</div><div class="l">${l}</div><span class="stat-go" aria-hidden="true">View →</span></a>`
    : tile(cls, ico, v, l);
  const can = (p) => Store.can(p);

  // ===================================================================
  // Dashboard statistics
  // ===================================================================
  async function stats(panel) {
    const box = panel.querySelector("#statsBox");
    if (!box) return;
    try {
      const d = await Api.stats();
      if (!document.body.contains(box)) return;
      const r = d.users.by_role || {};
      const sub = d.subscriptions;
      let x = {};
      try { x = await Api.crStats(); } catch (e) {}
      if (!document.body.contains(box)) return;
      const L = (link, perm) => (!perm || can(perm) ? link : null);
      box.innerHTML = `<div data-part="stats">
        <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">${Store.get().auth.role === "superadmin" ? "Super Admin dashboard" : "Reports"}</div><h2>Application statistics</h2></div></div>
        <div class="stat-grid">
          ${ltile("g", "👤", r.customer || 0, "Total customers", L({ tab: "customers" }, "customers.view"))}
          ${ltile("g", "🏪", d.merchants.total, "Total merchants", L({ tab: "merchants" }, "merchants.view"))}
          ${ltile("g", "✅", (d.merchants.by_status || {}).active || 0, "Active merchants", L({ tab: "merchants", status: "active" }, "merchants.view"))}
          ${ltile("c", "🚫", x.merchants_inactive != null ? x.merchants_inactive : ((d.merchants.by_status || {}).inactive || 0), "Inactive merchants", L({ tab: "merchants", status: "inactive" }, "merchants.view"))}
          ${ltile("y", "👔", d.staff, "Staff accounts", L({ tab: "staff" }, "staff.manage_all"))}
          ${ltile("g", "🛵", d.delivery_partners, "Delivery partners", L({ tab: "riders" }, "riders.view"))}
          ${ltile("c", "🛡", d.admins, "Admins", L({ tab: "admins" }, "admins.manage"))}
          ${ltile("c", "⛔", d.users.suspended, "Suspended / inactive accounts", L({ tab: "users", status: "suspended" }, "users.manage"))}
          ${ltile("y", "📦", d.orders.total, `Total orders (${d.orders.today} today)`, L({ tab: "orders" }, "orders.view"))}
          ${ltile("y", "🆕", x.orders_new != null ? x.orders_new : ((d.orders.by_status || {}).placed || 0), "New orders", L({ tab: "orders", status: "placed" }, "orders.view"))}
          ${ltile("y", "⏳", x.orders_pending != null ? x.orders_pending : ((d.orders.by_status || {}).pending || 0), "Pending orders", L({ tab: "orders", status: "pending" }, "orders.view"))}
          ${ltile("g", "🛍", money(d.orders.gmv), "Delivered order value", L({ tab: "orders", status: "delivered" }, "orders.view"))}
          ${x.orders_archived != null && can("retention.manage") ? ltile("c", "🗄", x.orders_archived, "Archived orders", { tab: "retention" }) : ""}
          ${ltile("g", "📚", d.catalog.master_products, `Master products (${d.catalog.categories} categories)`, L({ tab: "catalog" }, "catalog.view"))}
          ${ltile("y", "⬇", d.catalog.imports, "Products imported by merchants", L({ tab: "catalog" }, "catalog.view"))}
          ${x.unsubscribe_pending != null ? ltile("c", "🚪", x.unsubscribe_pending, "Unsubscribe requests", L({ tab: "unsubscribe" }, "merchants.view")) : ""}
          ${x.commission_earned != null ? ltile("g", "🪙", money(x.commission_earned), "Commission earned", L({ tab: "commission" }, "commission.manage")) : ""}
          ${x.merchants_zero_points != null ? ltile("c", "⚠", x.merchants_zero_points, "Stores paused (zero points)", L({ tab: "commission" }, "commission.manage")) : ""}
          ${x.reports != null ? ltile("g", "📊", x.reports, "Month-end reports", L({ tab: "reports" }, "reports.view")) : ""}
        </div>
        </div>
        ${sub ? `<div data-part="revenue"><div class="sec-head"><div><div class="eyebrow">Subscriptions</div><h2>Revenue &amp; GST</h2>
            <p class="soft">GST applies to subscription payments only. Amounts are whole rupees.</p></div></div>
          <div class="stat-grid">
            ${ltile("g", "💳", sub.paid_payments, "Paid subscription payments", { tab: "payments", status: "paid" })}
            ${ltile("g", "💰", money(sub.collected), "Subscription revenue (incl. GST)", { tab: "payments", status: "paid" })}
            ${ltile("g", "🧾", money(sub.revenue_base), "Base amount", { tab: "payments", status: "paid" })}
            ${ltile("y", "🏛", money(sub.cgst), "CGST collected", { tab: "payments", status: "paid" })}
            ${ltile("y", "🏛", money(sub.sgst), "SGST collected", { tab: "payments", status: "paid" })}
            ${ltile("y", "🌐", money(sub.igst), "IGST collected", { tab: "payments", status: "paid" })}
            ${ltile("c", "⏳", sub.pending_verification, "UPI payments to verify", { tab: "payments", status: "verifying" })}
          </div></div>` : ""}
        ${d.recent_audit ? `<div data-part="stats"><div class="sec-head"><div><div class="eyebrow">Activity</div><h2>Recent administrative actions</h2></div></div>
          <div class="card card-pad"><ul class="plain-list">${d.recent_audit.map((a) => `<li><b>${esc(a.action)}</b> <span class="muted">· ${esc(a.actor)} · ${esc(a.at)}${a.entity_id ? " · " + esc(a.entity) + " " + esc(a.entity_id) : ""}</span></li>`).join("") || `<li class="muted">Nothing yet</li>`}</ul>
            ${can("audit.view") ? `<a class="btn btn-ghost btn-sm mt8" href="${esc(Store.hashFor("dashboard", { tab: "audit" }))}" data-dl="${esc(JSON.stringify({ tab: "audit" }))}">Open the audit log →</a>` : ""}</div></div>` : ""}`;
      const part = box.dataset.part || "all";          // stats | revenue | all
      if (part !== "all") box.querySelectorAll("[data-part]").forEach((el) => { if (el.dataset.part !== part) el.remove(); });
      if (part === "revenue" && !sub) box.innerHTML = `<div class="alert alert-info">You don't have access to subscription revenue.</div>`;
      box.querySelectorAll("[data-dl]").forEach((a) => a.onclick = (e) => {
        e.preventDefault();
        try { Store.go("dashboard", JSON.parse(a.dataset.dl)); } catch (er) {}
      });
    } catch (e) { fail(box, e); }
  }

  // ===================================================================
  // GST settings (Super Admin)
  // ===================================================================
  async function gstCard(panel) {
    const box = panel.querySelector("#gstBox");
    if (!box) return;
    let g;
    try { g = await Api.gstSettings(); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    const calc = (total, share) => {
      const c = total * share / 100;
      return `CGST ${+c.toFixed(2)}% + SGST ${+(total - c).toFixed(2)}% (same state) · IGST ${+total.toFixed(2)}% (other state)`;
    };
    box.innerHTML = `<form class="card card-pad" id="gstForm" novalidate>
      <div class="eyebrow">Subscription GST</div><h3 style="margin:4px 0 6px">GST rates &amp; place of supply</h3>
      <p class="soft" style="margin-bottom:14px">GST is charged on <b>subscription payments only</b>, never on product prices or customer orders. A merchant in the same state as the platform pays CGST + SGST; a merchant in another state pays IGST. Existing invoices never change.</p>
      <div class="field-row">
        <div class="field"><label for="gstTotal">Total GST rate (%)</label><input id="gstTotal" type="number" min="0" max="50" step="0.01" value="${g.gst_pct}"><div class="field-err" data-err="total"></div></div>
        <div class="field"><label for="gstShare">CGST share of the rate (%)</label><input id="gstShare" type="number" min="0" max="100" step="0.01" value="${g.cgst_share_pct}">
          <div class="field-hint">50 means CGST = SGST (for example 9% + 9%).</div><div class="field-err" data-err="share"></div></div></div>
      <div class="field-row">
        <div class="field"><label for="gstState">Platform state (supplier)</label><input id="gstState" value="${esc(g.supplier_state)}" maxlength="40"><div class="field-err" data-err="state"></div></div>
        <div class="field"><label for="gstGstin">Platform GSTIN (optional)</label><input id="gstGstin" value="${esc(g.supplier_gstin)}" maxlength="15" style="text-transform:uppercase"><div class="field-err" data-err="gstin"></div></div></div>
      <div class="alert alert-info" id="gstPrev" style="margin:6px 0 14px">${calc(g.gst_pct, g.cgst_share_pct)}</div>
      <button class="btn btn-primary" type="submit">${icons.check} Save GST settings</button></form>`;
    const f = box.querySelector("#gstForm");
    const prev = () => { box.querySelector("#gstPrev").textContent = calc(+f.gstTotal.value || 0, +f.gstShare.value || 0); };
    f.gstTotal.oninput = f.gstShare.oninput = prev;
    f.onsubmit = (ev) => {
      ev.preventDefault();
      const total = +f.gstTotal.value, share = +f.gstShare.value, state = f.gstState.value.trim(), gstin = f.gstGstin.value.trim().toUpperCase();
      let bad = false;
      setErr(f, "total", total >= 0 && total <= 50 ? "" : (bad = true, "Between 0 and 50"));
      setErr(f, "share", share >= 0 && share <= 100 ? "" : (bad = true, "Between 0 and 100"));
      setErr(f, "state", state.length >= 2 ? "" : (bad = true, "Enter the state"));
      setErr(f, "gstin", !gstin || /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z0-9]Z[A-Z0-9]$/.test(gstin) ? "" : (bad = true, "Enter a valid 15-character GSTIN"));
      if (bad) return;
      UI.busy(f.querySelector("button[type=submit]"), async () => {
        try {
          await Api.saveGstSettings({ supplier_state: state, supplier_gstin: gstin, cgst_share_pct: share });
          if (total !== g.gst_pct) await Api.setGstAll({ gst_pct: total, note: "GST rate set to " + total + "% (settings)" });
          await Store.refreshPlans();
          g = await Api.gstSettings();
          toast("GST settings saved", "gold");
        } catch (e) { toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }

  // ===================================================================
  // Staff of every merchant (Super Admin)
  // ===================================================================
  const stf = { merchant: "", q: "" };
  async function staff(panel) {
    const merchants = Store.get().merchants;
    panel.innerHTML = head("People", "Staff accounts", "Staff are always linked to one merchant and have read-only access to that merchant's orders, bills and delivery tracking.",
      `<button class="btn btn-primary btn-sm" id="stAdd">${icons.plus} Add staff</button>`) +
      `<div class="prod-tools"><div class="searchbar prod-search">${icons.search}<input id="stQ" type="search" placeholder="Search name or email" value="${esc(stf.q)}" aria-label="Search staff"></div>
        <select id="stM" aria-label="Filter by merchant"><option value="">All merchants</option>${merchants.map((m) => `<option value="${esc(m.id)}" ${stf.merchant === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></div>
      <div id="stBody">${UI.skeleton(3)}</div>`;
    const body = panel.querySelector("#stBody");
    const load = async () => {
      try {
        const list = await Api.allStaff({ merchant_id: stf.merchant, q: stf.q });
        if (!document.body.contains(body)) return;
        body.innerHTML = list.length ? `<div class="card table-card table-scroll"><table class="table-stack">
          <thead><tr><th>Name</th><th>Merchant</th><th>Email</th><th>Mobile</th><th>Status</th><th class="right">Actions</th></tr></thead>
          <tbody>${list.map((u) => `<tr><td data-label="Name" class="fw800">${esc(u.name)}</td><td data-label="Merchant">${esc(u.merchant_name || "–")}</td>
            <td data-label="Email">${esc(u.email)}</td><td data-label="Mobile">${esc(u.phone || "–")}</td><td data-label="Status">${statusPill(u.status)}</td>
            <td data-label="Actions" class="right nowrap"><button class="btn btn-ghost btn-sm" data-e="${u.id}" aria-label="Edit ${esc(u.name)}">${icons.edit}</button>
              <button class="btn btn-danger btn-sm" data-d="${u.id}" aria-label="Delete ${esc(u.name)}">${icons.trash}</button></td></tr>`).join("")}</tbody></table></div>`
          : UI.empty("🧑‍💼", "No staff accounts", "Add staff for a merchant, or merchants can register their own.");
        body.querySelectorAll("[data-e]").forEach((b) => b.onclick = () => form(list.find((x) => x.id === +b.dataset.e)));
        body.querySelectorAll("[data-d]").forEach((b) => b.onclick = async () => {
          const u = list.find((x) => x.id === +b.dataset.d);
          if (!await UI.confirmDialog({ title: "Delete staff account?", danger: true, confirmText: "Delete", message: `Delete <b>${esc(u.name)}</b> (${esc(u.merchant_name || "")})?` })) return;
          try { await Api.deleteStaffAny(u.id); toast("Staff account deleted"); load(); } catch (e) { toast(e.message || "Could not delete", "err"); }
        });
      } catch (e) { fail(body, e); }
    };
    const form = (u) => {
      const f = UI.el(`<form novalidate>
        <div class="field"><label for="sMer">Merchant</label><select id="sMer" name="merchant_id" ${u ? "" : "required"}>
          <option value="">Choose…</option>${merchants.map((m) => `<option value="${esc(m.id)}" ${u && u.merchant_id === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select><div class="field-err" data-err="merchant"></div></div>
        <div class="field"><label for="sName">Full name</label><input id="sName" name="name" value="${u ? esc(u.name) : ""}" maxlength="60"><div class="field-err" data-err="name"></div></div>
        <div class="field"><label for="sEmail">Login email</label><input id="sEmail" name="email" type="email" value="${u ? esc(u.email) : ""}"><div class="field-err" data-err="email"></div></div>
        <div class="field"><label for="sPhone">Mobile</label><input id="sPhone" name="phone" type="tel" value="${u ? esc(u.phone || "") : ""}"><div class="field-err" data-err="phone"></div></div>
        <div class="field"><label for="sPw">${u ? "New password (optional)" : "Password"}</label><input id="sPw" name="password" type="password" autocomplete="new-password"><div class="field-hint">At least 8 characters.</div><div class="field-err" data-err="password"></div></div>
        ${u ? `<div class="field"><label for="sSt">Status</label><select id="sSt" name="status">${["active", "suspended", "inactive"].map((x) => `<option ${u.status === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>` : ""}</form>`);
      const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-c>Cancel</button><button class="btn btn-primary" data-s>${icons.check} Save</button></div>`);
      const mod = modal({ title: u ? "Edit staff" : "Add staff", body: f, footer: foot });
      foot.querySelector("[data-c]").onclick = mod.close;
      foot.querySelector("[data-s]").onclick = (ev) => {
        const fd = new FormData(f), pw = fd.get("password") || "", email = (fd.get("email") || "").trim().toLowerCase(), name = (fd.get("name") || "").trim();
        let bad = false;
        setErr(f, "merchant", fd.get("merchant_id") ? "" : (bad = true, "Choose a merchant"));
        setErr(f, "name", name.length >= 2 ? "" : (bad = true, "Enter the name"));
        setErr(f, "email", /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? "" : (bad = true, "Enter a valid email"));
        setErr(f, "password", (!u || pw) && pw.length < 8 ? (bad = true, "Use at least 8 characters") : "");
        if (bad) return;
        const data = { name, email, phone: (fd.get("phone") || "").trim(), password: pw || null, status: u ? fd.get("status") : "active", merchant_id: fd.get("merchant_id") };
        UI.busy(ev.currentTarget, async () => {
          try { if (u) await Api.updateStaffAny(u.id, data); else await Api.addStaffAny(data); toast("Saved", "gold"); mod.close(); load(); }
          catch (e) { if (e.fields) Object.entries(e.fields).forEach(([k, v]) => setErr(f, k, v)); toast(e.message || "Could not save", "err"); }
        }, "Saving…");
      };
    };
    panel.querySelector("#stAdd").onclick = () => form(null);
    panel.querySelector("#stQ").oninput = UI.debounce((e) => { stf.q = e.target.value.trim(); load(); }, 250);
    panel.querySelector("#stM").onchange = (e) => { stf.merchant = e.target.value; load(); };
    load();
  }

  // ===================================================================
  // Transactions (subscription payments with the GST split, and customer-order payments)
  // ===================================================================
  const tx = { kind: "subscription", q: "", status: "", page: 1 };
  function transactions(panel) {
    panel.innerHTML = head("Money", "Transactions", "Every payment record on the platform.") + `
      <div class="prod-tools">
        <div class="segmented" id="txKind" role="group" aria-label="Transaction type">
          <button data-k="subscription" class="${tx.kind === "subscription" ? "active" : ""}">Subscription payments</button>
          <button data-k="orders" class="${tx.kind === "orders" ? "active" : ""}">Customer orders</button></div>
        <div class="searchbar prod-search">${icons.search}<input id="txQ" type="search" placeholder="Search" value="${esc(tx.q)}" aria-label="Search transactions"></div>
        <select id="txS" aria-label="Filter by status"><option value="">Any status</option>
          ${(tx.kind === "orders" ? ["paid", "pending", "cod", "failed", "cancelled"] : ["paid", "pending", "verifying", "failed"]).map((x) => `<option ${tx.status === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
      <div id="txBody">${UI.skeleton(3)}</div>`;
    const body = panel.querySelector("#txBody");
    const load = async () => {
      try {
        const r = await Api.transactions({ kind: tx.kind, q: tx.q, status: tx.status, page: tx.page, page_size: 15 });
        if (!document.body.contains(body)) return;
        tx.page = r.page;
        body.innerHTML = !r.items.length ? UI.empty("💳", "No transactions found", "") :
          (r.kind === "orders"
            ? `<div class="card table-card table-scroll"><table class="table-stack"><thead><tr><th>Order</th><th>Merchant</th><th>Customer</th><th>Method</th><th>Status</th><th class="n">Amount</th><th>Date</th></tr></thead>
              <tbody>${r.items.map((t) => `<tr><td data-label="Order" class="fw800 nowrap">${esc(t.id)}</td><td data-label="Merchant">${esc(t.merchant)}</td><td data-label="Customer">${esc(t.customer)}</td>
                <td data-label="Method">${esc(t.method)}</td><td data-label="Status">${statusPill(t.status === "paid" ? "active" : t.status)}</td><td data-label="Amount" class="n fw800">${money(t.amount)}</td><td data-label="Date" class="muted nowrap">${esc(t.at)}</td></tr>`).join("")}</tbody></table></div>`
            : `<div class="card table-card table-scroll"><table class="table-stack"><thead><tr><th>Merchant</th><th>Plan</th><th class="n">Base</th><th class="n">CGST</th><th class="n">SGST</th><th class="n">IGST</th><th class="n">Total</th><th>Status</th><th>Invoice</th><th>Date</th></tr></thead>
              <tbody>${r.items.map((t) => `<tr><td data-label="Merchant" class="fw800">${esc(t.merchant)}</td><td data-label="Plan">${esc(t.plan)}<div class="muted" style="font-size:11px">${t.cycle === "quarterly" ? "3 months" : esc(t.cycle || "")}</div></td>
                <td data-label="Base" class="n">${t.base != null ? money(t.base) : "–"}</td>
                <td data-label="CGST" class="n">${t.tax_type ? money(t.cgst || 0) : "–"}</td><td data-label="SGST" class="n">${t.tax_type ? money(t.sgst || 0) : "–"}</td><td data-label="IGST" class="n">${t.tax_type ? money(t.igst || 0) : "–"}</td>
                <td data-label="Total" class="n fw800">${money(t.amount)}</td><td data-label="Status">${statusPill(t.status === "paid" ? "active" : t.status)}</td>
                <td data-label="Invoice" class="muted nowrap">${esc(t.invoice_no || "–")}</td><td data-label="Date" class="muted nowrap">${esc(t.at)}</td></tr>`).join("")}</tbody></table></div>`) + UI.pager(r);
        body.querySelectorAll("[data-page]").forEach((b) => b.onclick = () => { if (!b.disabled) { tx.page = +b.dataset.page; load(); } });
      } catch (e) { fail(body, e); }
    };
    panel.querySelector("#txKind").onclick = (e) => { const b = e.target.closest("[data-k]"); if (b) { tx.kind = b.dataset.k; tx.status = ""; tx.page = 1; transactions(panel); } };
    panel.querySelector("#txQ").oninput = UI.debounce((e) => { tx.q = e.target.value.trim(); tx.page = 1; load(); }, 250);
    panel.querySelector("#txS").onchange = (e) => { tx.status = e.target.value; tx.page = 1; load(); };
    load();
  }

  // ===================================================================
  // Admin accounts (Super Admin only)
  // ===================================================================
  let permCat = null;
  const PERM_GROUPS = [
    ["Master catalogue", ["catalog.view", "catalog.manage", "categories.manage"]],
    ["Merchants & people", ["merchants.view", "merchants.manage", "customers.view", "customers.manage", "riders.view", "riders.manage"]],
    ["Data & reports", ["orders.view", "reports.view", "transactions.view"]],
  ];
  function permChecks(selected, locked) {
    return PERM_GROUPS.map(([g, keys]) => `<fieldset class="perm-group"><legend>${esc(g)}</legend>
      ${keys.map((k) => `<label class="check-inline"><input type="checkbox" name="perm" value="${k}" ${selected.includes(k) ? "checked" : ""} ${locked ? "disabled" : ""}> ${esc((permCat && permCat.permissions[k]) || k)}</label>`).join("")}</fieldset>`).join("");
  }

  async function admins(panel) {
    panel.innerHTML = head("Access", "Admin accounts", "Only the Super Admin can create Admins and grant or revoke their permissions. Changes take effect immediately.",
      `<button class="btn btn-primary btn-sm" id="adAdd">${icons.plus} Create admin</button>`) + `<div id="adBody">${UI.skeleton(3)}</div>`;
    const body = panel.querySelector("#adBody");
    try { permCat = permCat || await Api.permissionCatalogue(); } catch (e) { return fail(body, e); }
    let list = [];
    const load = async () => {
      try {
        list = await Api.admins();
        if (!document.body.contains(body)) return;
        body.innerHTML = list.length ? `<div class="card table-card table-scroll"><table class="table-stack">
          <thead><tr><th>Admin</th><th>Status</th><th>Permissions</th><th>Last sign-in</th><th class="right">Actions</th></tr></thead>
          <tbody>${list.map((u) => `<tr><td data-label="Admin" class="fw800">${esc(u.name)}<div class="muted" style="font-weight:500">${esc(u.email)}</div></td>
            <td data-label="Status">${statusPill(u.status)}</td>
            <td data-label="Permissions" style="max-width:340px"><span class="chips">${u.permissions.length ? u.permissions.map((p) => `<span class="chip">${esc(p)}</span>`).join("") : `<span class="muted">None</span>`}</span></td>
            <td data-label="Last sign-in" class="muted nowrap">${esc(u.last_login || "Never")}</td>
            <td data-label="Actions" class="right nowrap"><button class="btn btn-ghost btn-sm" data-e="${u.id}" aria-label="Edit ${esc(u.name)}">${icons.edit}</button>
              <button class="btn btn-danger btn-sm" data-d="${u.id}" aria-label="Delete ${esc(u.name)}">${icons.trash}</button></td></tr>`).join("")}</tbody></table></div>`
          : UI.empty("🛡️", "No Admin accounts yet", "Create an Admin and choose exactly what they may do.");
        body.querySelectorAll("[data-e]").forEach((b) => b.onclick = () => form(list.find((x) => x.id === +b.dataset.e)));
        body.querySelectorAll("[data-d]").forEach((b) => b.onclick = async () => {
          const u = list.find((x) => x.id === +b.dataset.d);
          if (!await UI.confirmDialog({ title: "Delete Admin account?", danger: true, confirmText: "Delete admin", message: `Delete <b>${esc(u.name)}</b> (${esc(u.email)})? They lose all access immediately. This can't be undone.` })) return;
          try { await Api.deleteAdmin(u.id); toast("Admin deleted"); load(); } catch (e) { toast(e.message || "Could not delete", "err"); }
        });
      } catch (e) { fail(body, e); }
    };
    const form = (u) => {
      const f = UI.el(`<form novalidate>
        <div class="field"><label for="aName">Full name</label><input id="aName" name="name" value="${u ? esc(u.name) : ""}" maxlength="60"><div class="field-err" data-err="name"></div></div>
        <div class="field-row"><div class="field"><label for="aEmail">Login email</label><input id="aEmail" name="email" type="email" value="${u ? esc(u.email) : ""}"><div class="field-err" data-err="email"></div></div>
          <div class="field"><label for="aPhone">Mobile (optional)</label><input id="aPhone" name="phone" type="tel" value="${u ? esc(u.phone || "") : ""}"><div class="field-err" data-err="phone"></div></div></div>
        <div class="field-row"><div class="field"><label for="aPw">${u ? "New password (optional)" : "Password"}</label><input id="aPw" name="password" type="password" autocomplete="new-password"><div class="field-hint">At least 8 characters.</div><div class="field-err" data-err="password"></div></div>
          <div class="field"><label for="aSt">Status</label><select id="aSt" name="status">${["active", "suspended", "inactive"].map((x) => `<option ${u && u.status === x ? "selected" : ""}>${x}</option>`).join("")}</select></div></div>
        <div class="eyebrow" style="margin:10px 0 6px">Permissions</div>${permChecks(u ? u.permissions : ["catalog.view", "catalog.manage", "categories.manage"])}
        <div class="field-hint">Subscriptions, settings, role permissions, account status, audit log and Admin management are Super Admin only.</div></form>`);
      const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-c>Cancel</button><button class="btn btn-primary" data-s>${icons.check} ${u ? "Save changes" : "Create admin"}</button></div>`);
      const mod = modal({ title: u ? "Edit admin" : "Create admin", body: f, footer: foot });
      foot.querySelector("[data-c]").onclick = mod.close;
      foot.querySelector("[data-s]").onclick = (ev) => {
        const fd = new FormData(f), pw = fd.get("password") || "", email = (fd.get("email") || "").trim().toLowerCase(), name = (fd.get("name") || "").trim(), phone = (fd.get("phone") || "").trim();
        let bad = false;
        setErr(f, "name", name.length >= 2 ? "" : (bad = true, "Enter the name"));
        setErr(f, "email", /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? "" : (bad = true, "Enter a valid email"));
        setErr(f, "phone", !phone || UI.isPhone(phone) ? "" : (bad = true, "Enter a valid 10-digit mobile number"));
        setErr(f, "password", (!u || pw) && pw.length < 8 ? (bad = true, "Use at least 8 characters") : "");
        if (bad) return;
        const data = { name, email, phone, password: pw || null, status: fd.get("status"), permissions: fd.getAll("perm") };
        UI.busy(ev.currentTarget, async () => {
          try { if (u) await Api.updateAdmin(u.id, data); else await Api.addAdmin(data); toast(u ? "Admin updated" : "Admin created", "gold"); mod.close(); load(); }
          catch (e) { if (e.fields) Object.entries(e.fields).forEach(([k, v]) => setErr(f, k, v)); toast(e.message || "Could not save", "err"); }
        }, "Saving…");
      };
    };
    panel.querySelector("#adAdd").onclick = () => form(null);
    load();
  }

  // ===================================================================
  // Roles & permissions (Super Admin)
  // ===================================================================
  async function roles(panel) {
    panel.innerHTML = head("Access", "Roles & permissions", "Default permission sets. Admin accounts also get individual permissions from the Admins tab. Staff can never be given product, payment or settings permissions.") +
      `<div id="roBody">${UI.skeleton(3)}</div>`;
    const body = panel.querySelector("#roBody");
    try {
      permCat = permCat || await Api.permissionCatalogue();
      const list = await Api.roles();
      body.innerHTML = `<div class="role-grid-cards">${list.map((r) => {
        const editable = r.assignable.length > 0;
        const universe = editable ? r.assignable : r.permissions;
        return `<form class="card card-pad role-card" data-role="${r.role}">
          <div class="row between center wrap-gap"><div><div class="fw800" style="font-size:16px">${esc(r.label)}</div><div class="muted" style="font-size:12px">${r.users} account${r.users === 1 ? "" : "s"}</div></div>
            ${editable ? `<button type="submit" class="btn btn-primary btn-sm">${icons.check} Save</button>` : `<span class="chip">Fixed</span>`}</div>
          <div class="perm-list">${universe.length ? universe.map((k) => `<label class="check-inline"><input type="checkbox" value="${k}" ${r.permissions.includes(k) ? "checked" : ""} ${editable ? "" : "disabled"}>
            ${esc((permCat.permissions[k]) || k)}</label>`).join("") : `<span class="muted">Customers use the shop; no administrative permissions.</span>`}</div>
          ${r.role === "staff" ? `<div class="field-hint" style="margin-top:8px">Locked for Staff: ${esc(permCat.staff_forbidden.slice(0, 6).join(", "))}…</div>` : ""}
        </form>`; }).join("")}</div>`;
      body.querySelectorAll("form[data-role]").forEach((f) => f.onsubmit = (e) => {
        e.preventDefault();
        const perms = [...f.querySelectorAll("input:checked")].map((i) => i.value);
        UI.busy(f.querySelector("button[type=submit]"), async () => {
          try { await Api.setRolePermissions(f.dataset.role, perms); toast("Permissions saved", "gold"); }
          catch (er) { toast(er.message || "Could not save", "err"); }
        }, "Saving…");
      });
    } catch (e) { fail(body, e); }
  }

  // ===================================================================
  // Accounts: activate / deactivate / suspend (Super Admin)
  // ===================================================================
  const ac = { role: "", status: "", q: "", page: 1 };
  function accounts(panel) {
    panel.innerHTML = head("Access", "Accounts", "Activate, deactivate or suspend any account except the Super Admin. Suspended users are signed out at once.") + `
      <div class="prod-tools">
        <div class="searchbar prod-search">${icons.search}<input id="acQ" type="search" placeholder="Search name, email, mobile" value="${esc(ac.q)}" aria-label="Search accounts"></div>
        <select id="acR" aria-label="Filter by role"><option value="">All roles</option>${["customer", "merchant", "staff", "rider", "admin", "superadmin"].map((x) => `<option value="${x}" ${ac.role === x ? "selected" : ""}>${x}</option>`).join("")}</select>
        <select id="acS" aria-label="Filter by status"><option value="">Any status</option>${["active", "suspended", "inactive"].map((x) => `<option ${ac.status === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
      <div id="acBody">${UI.skeleton(3)}</div>`;
    const body = panel.querySelector("#acBody");
    const load = async () => {
      try {
        const r = await Api.users({ role: ac.role, status: ac.status, q: ac.q, page: ac.page, page_size: 15 });
        if (!document.body.contains(body)) return;
        ac.page = r.page;
        body.innerHTML = !r.items.length ? UI.empty("👥", "No accounts found", "") : `<div class="card table-card table-scroll"><table class="table-stack">
          <thead><tr><th>Account</th><th>Role</th><th>Store</th><th>Status</th><th>Last sign-in</th><th class="right">Action</th></tr></thead>
          <tbody>${r.items.map((u) => `<tr><td data-label="Account" class="fw800">${esc(u.name)}<div class="muted" style="font-weight:500">${esc(u.email)}</div></td>
            <td data-label="Role"><span class="chip">${esc(u.role)}</span></td><td data-label="Store">${esc(u.merchant_name || "–")}</td>
            <td data-label="Status">${statusPill(u.status)}</td><td data-label="Last sign-in" class="muted nowrap">${esc(u.last_login || "Never")}</td>
            <td data-label="Action" class="right">${u.role === "superadmin" ? `<span class="muted" style="font-size:12px">Protected</span>` : `<select data-set="${u.id}" aria-label="Change status of ${esc(u.name)}">
              ${["active", "inactive", "suspended"].map((x) => `<option value="${x}" ${u.status === x ? "selected" : ""}>${x}</option>`).join("")}</select>`}</td></tr>`).join("")}</tbody></table></div>${UI.pager(r)}`;
        body.querySelectorAll("[data-page]").forEach((b) => b.onclick = () => { if (!b.disabled) { ac.page = +b.dataset.page; load(); } });
        body.querySelectorAll("[data-set]").forEach((sel) => sel.onchange = async () => {
          const u = r.items.find((x) => x.id === +sel.dataset.set), to = sel.value;
          if (!await UI.confirmDialog({ title: "Change account status?", danger: to !== "active", confirmText: "Set " + to,
            message: `Set <b>${esc(u.name)}</b> (${esc(u.role)}) to <b>${to}</b>?${to !== "active" ? " They will be signed out immediately." : ""}` })) { sel.value = u.status; return; }
          try { await Api.setUserStatus(u.id, { status: to }); toast("Account " + to, "gold"); load(); } catch (e) { toast(e.message || "Could not update", "err"); sel.value = u.status; }
        });
      } catch (e) { fail(body, e); }
    };
    panel.querySelector("#acQ").oninput = UI.debounce((e) => { ac.q = e.target.value.trim(); ac.page = 1; load(); }, 250);
    panel.querySelector("#acR").onchange = (e) => { ac.role = e.target.value; ac.page = 1; load(); };
    panel.querySelector("#acS").onchange = (e) => { ac.status = e.target.value; ac.page = 1; load(); };
    load();
  }

  // ===================================================================
  // Audit log (Super Admin)
  // ===================================================================
  const au = { q: "", action: "", page: 1 };
  function audit(panel) {
    panel.innerHTML = head("Security", "Audit log", "Who changed what, when and from where. Entries can't be edited.") + `
      <div class="prod-tools">
        <div class="searchbar prod-search">${icons.search}<input id="auQ" type="search" placeholder="Search actor, action or id" value="${esc(au.q)}" aria-label="Search audit log"></div>
        <select id="auA" aria-label="Filter by area"><option value="">All actions</option>
          ${[["admin.", "Admin accounts"], ["staff.", "Staff"], ["master.", "Master catalogue"], ["product.", "Imports"], ["category.", "Categories"], ["role.", "Role permissions"], ["account.", "Account status"], ["settings.", "Settings"], ["rider.", "Delivery partners"]]
            .map(([v, l]) => `<option value="${v}" ${au.action === v ? "selected" : ""}>${l}</option>`).join("")}</select></div>
      <div id="auBody">${UI.skeleton(3)}</div>`;
    const body = panel.querySelector("#auBody");
    const load = async () => {
      try {
        const r = await Api.auditLog({ q: au.q, action: au.action, page: au.page, page_size: 20 });
        if (!document.body.contains(body)) return;
        au.page = r.page;
        body.innerHTML = !r.items.length ? UI.empty("📜", "No audit entries", "") : `<div class="card table-card table-scroll"><table class="table-stack">
          <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th><th>IP</th></tr></thead>
          <tbody>${r.items.map((a) => `<tr><td data-label="When" class="muted nowrap">${esc(a.at)}</td><td data-label="Actor">${esc(a.actor)}<div class="muted" style="font-size:11px">${esc(a.role)}</div></td>
            <td data-label="Action" class="fw800">${esc(a.action)}</td><td data-label="Target">${esc(a.entity)} ${esc(a.entity_id)}</td>
            <td data-label="Details"><details><summary>View</summary><pre class="audit-json">${esc(JSON.stringify(a.detail, null, 2))}</pre></details></td>
            <td data-label="IP" class="muted">${esc(a.ip || "–")}</td></tr>`).join("")}</tbody></table></div>${UI.pager(r)}`;
        body.querySelectorAll("[data-page]").forEach((b) => b.onclick = () => { if (!b.disabled) { au.page = +b.dataset.page; load(); } });
      } catch (e) { fail(body, e); }
    };
    panel.querySelector("#auQ").oninput = UI.debounce((e) => { au.q = e.target.value.trim(); au.page = 1; load(); }, 250);
    panel.querySelector("#auA").onchange = (e) => { au.action = e.target.value; au.page = 1; load(); };
    load();
  }

  // ===================================================================
  // Central Settings (Super Admin): payment · WhatsApp · SMS · email · maps · application · tax · delivery
  // The form is generated from the server's schema. Credentials are write-only: the server never sends
  // them back, only whether they are set and their last 4 characters.
  // ===================================================================
  let stCache = null, stSection = "payment";
  async function appSettings(panel) {
    panel.innerHTML = head("Control centre", "Settings", "Every integration is connected to the live app. Credentials are encrypted on the server and never shown again after saving.") +
      `<div class="settings-layout"><nav class="settings-nav" id="stNav" aria-label="Settings sections"></nav><div id="stBody" class="settings-body">${UI.skeleton(3)}</div></div>`;
    try { stCache = await Api.settings(); } catch (e) { return fail(panel.querySelector("#stBody"), e); }
    const nav = panel.querySelector("#stNav");
    nav.innerHTML = stCache.sections.map((x) => `<button type="button" data-sec="${x.key}" class="${x.key === stSection ? "active" : ""}">${x.icon} <span>${esc(x.title)}</span>${x.toggle ? `<i class="dot ${x.enabled ? "on" : ""}" title="${x.enabled ? "Enabled" : "Disabled"}"></i>` : ""}</button>`).join("");
    nav.onclick = (e) => { const b = e.target.closest("[data-sec]"); if (!b) return; stSection = b.dataset.sec; nav.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b)); drawSection(panel); };
    drawSection(panel);
  }
  function fieldInput(f, v) {
    const id = "sf_" + f.name, dis = f.readonly ? "disabled" : "";
    if (f.type === "bool") return `<label class="check-inline switch-row" for="${id}"><input type="checkbox" id="${id}" data-f="${f.name}" ${v ? "checked" : ""} ${dis}> ${esc(f.label)}</label>`;
    let inner;
    if (f.type === "select") inner = `<select id="${id}" data-f="${f.name}" ${dis}>${f.choices.map((c) => `<option ${c === v ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>`;
    else if (f.type === "textarea") inner = `<textarea id="${id}" data-f="${f.name}" rows="3" maxlength="${f.max || 500}" ${dis}>${esc(v)}</textarea>`;
    else if (f.type === "multi") inner = `<div class="chips-check">${f.choices.map((c) => `<label class="check-inline"><input type="checkbox" data-multi="${f.name}" value="${c}" ${(v || []).includes(c) ? "checked" : ""}> ${esc(c)}</label>`).join("")}</div>`;
    else if (f.type === "image") inner = `<div class="row center" style="gap:12px"><div class="img-prev" data-prev="${f.name}">${v ? `<img src="${esc(v)}" alt="">` : "<span>None</span>"}</div>
        <div><input type="file" accept="image/png,image/jpeg,image/webp" data-up="${f.name}" aria-label="Upload ${esc(f.label)}"><input type="hidden" id="${id}" data-f="${f.name}" value="${esc(v)}">
        <button type="button" class="btn btn-ghost btn-sm" data-rmimg="${f.name}">Remove</button></div></div>`;
    else inner = `<input id="${id}" data-f="${f.name}" type="${f.type === "number" ? "number" : f.type === "email" ? "email" : "text"}" ${f.type === "number" ? `inputmode="decimal" step="${f.step || 1}" ${f.min !== undefined ? `min="${f.min}"` : ""} ${f.max !== undefined ? `max="${f.max}"` : ""}` : `maxlength="${f.max || 300}"`} value="${esc(v)}" ${dis} ${f.type === "url" ? 'inputmode="url" autocapitalize="none"' : ""}>`;
    return `<div class="field"><label for="${id}">${esc(f.label)}</label>${inner}${f.help ? `<div class="field-hint">${esc(f.help)}</div>` : ""}<div class="field-err" data-err="${f.name}"></div></div>`;
  }
  function drawSection(panel) {
    const sec = stCache.sections.find((x) => x.key === stSection), body = panel.querySelector("#stBody");
    const v = sec.values;
    body.innerHTML = `<form class="card card-pad settings-card" id="stForm" novalidate>
      <div class="row between center wrap-gap"><h3 style="margin:0">${sec.icon} ${esc(sec.title)}</h3>
        ${sec.toggle ? `<label class="check-inline switch-row"><input type="checkbox" id="stEnabled" ${sec.enabled ? "checked" : ""}> ${esc(sec.toggle)}</label>` : ""}</div>
      <p class="soft" style="margin:6px 0 14px">${esc(sec.help)}</p>
      ${sec.key === "payment" ? `<div class="alert alert-info" style="font-size:13px">Checkout only offers methods that are switched on here. Net banking and wallets are not integrated yet, so they cannot be enabled.</div>` : ""}
      <div class="settings-grid2">${sec.fields.map((f) => fieldInput(f, v[f.name])).join("")}</div>
      ${sec.secrets.length ? `<div class="eyebrow" style="margin:14px 0 8px">Credentials</div><div class="settings-grid2">${sec.secrets.map((c) => `
        <div class="field"><label for="sc_${c.name}">${esc(c.label)}</label>
          <input id="sc_${c.name}" type="password" autocomplete="new-password" data-secret="${c.name}" placeholder="${c.set ? "Saved " + c.hint + " · type to replace" : "Not set"}">
          <div class="field-hint">${c.set ? `<span class="pill active">Saved</span> ${esc(c.hint)} <label class="check-inline"><input type="checkbox" data-clear="${c.name}"> Remove it</label>` : "Stored encrypted. Never shown again."}</div></div>`).join("")}</div>` : ""}
      ${sec.key === "tax" ? taxExtra(sec) : ""}
      ${sec.testable ? `<div class="test-row"><input id="testTo" placeholder="${sec.key === "email" ? "Send a test email to…" : sec.key === "payment" || sec.key === "maps" ? "" : "Send a test message to mobile…"}" ${sec.key === "payment" || sec.key === "maps" ? 'class="hidden"' : ""} aria-label="Test recipient">
        <button type="button" class="btn btn-outline btn-sm" id="stTest">🔌 Test connection</button></div><div id="testOut" role="status" aria-live="polite"></div>` : ""}
      <div class="settings-actions"><button type="button" class="btn btn-ghost" id="stCancel">Cancel</button>
        <button type="button" class="btn btn-ghost" id="stHist">🕘 History</button>
        <button type="submit" class="btn btn-primary">${icons.check} Save settings</button></div>
      <div class="muted" style="font-size:12px;margin-top:8px">${sec.updated_at ? "Last saved " + esc(sec.updated_at) + " by " + esc(sec.updated_by) : "Not saved yet (defaults in use)"}</div>
    </form>
    ${["whatsapp", "sms", "email"].includes(sec.key) ? `<div class="card card-pad" style="margin-top:14px"><div class="eyebrow">Recent messages</div><div id="msgLog">${UI.skeleton(1)}</div></div>` : ""}`;
    bindSection(panel, sec);
    if (["whatsapp", "sms", "email"].includes(sec.key)) Api.notificationLog().then((rows) => {
      const el = body.querySelector("#msgLog"); if (!el) return;
      const mine = rows.filter((r) => r.channel === sec.key).slice(0, 8);
      el.innerHTML = mine.length ? `<div class="table-scroll"><table class="table-stack"><thead><tr><th>When</th><th>Event</th><th>To</th><th>Status</th><th>Detail</th></tr></thead><tbody>${mine.map((r) => `<tr><td data-label="When" class="nowrap">${esc(r.at)}</td><td data-label="Event">${esc(r.event)}</td><td data-label="To">${esc(r.to)}</td><td data-label="Status">${statusPill(r.status === "sent" ? "active" : r.status)}</td><td data-label="Detail" class="muted">${esc(r.detail)}</td></tr>`).join("")}</tbody></table></div>` : `<span class="muted">No messages sent yet.</span>`;
    }).catch(() => {});
  }
  function taxExtra(sec) {
    return `<div class="eyebrow" style="margin:14px 0 6px">Subscription plans &amp; validity</div>
      <div class="table-scroll"><table class="table-stack"><thead><tr><th>Plan</th><th class="n">Monthly (before GST)</th><th class="n">Validity</th><th class="n">GST</th></tr></thead>
      <tbody>${(sec.plans || []).map((p) => `<tr><td data-label="Plan" class="fw800">${esc(p.name)}</td><td data-label="Monthly" class="n">${p.monthly_base ? money(p.monthly_base) : "Free"}</td><td data-label="Validity" class="n">${p.duration_days} days</td><td data-label="GST" class="n">${p.monthly_base ? p.gst_pct + "%" : "–"}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted" style="font-size:13px;margin-top:8px">Edit plan prices, limits and validity under <a href="#/dashboard?tab=plans" class="auth-link" data-dl='{"tab":"plans"}'>Subscription Plans</a>. Merchants in the platform's state pay CGST + SGST; merchants in another state pay IGST.</p>`;
  }
  function bindSection(panel, sec) {
    const form = panel.querySelector("#stForm");
    const q = (sel) => form.querySelector(sel);
    form.querySelectorAll("[data-dl]").forEach((a) => a.onclick = (e) => { e.preventDefault(); Store.go("dashboard", JSON.parse(a.dataset.dl)); });
    if (sec.key === "tax") {
      const upd = () => { q('[data-f="igst_rate"]').value = (+(q('[data-f="cgst_rate"]').value || 0) + +(q('[data-f="sgst_rate"]').value || 0)).toFixed(2).replace(/\.?0+$/, ""); };
      q('[data-f="cgst_rate"]').oninput = q('[data-f="sgst_rate"]').oninput = upd;
    }
    form.querySelectorAll("[data-up]").forEach((inp) => inp.onchange = async () => {
      const f = inp.files[0]; if (!f) return;
      try { const r = await Api.upload({ kind: "logo", data_url: await UI.readImage(f, 600) }); q(`[data-f="${inp.dataset.up}"]`).value = r.url; q(`[data-prev="${inp.dataset.up}"]`).innerHTML = `<img src="${esc(r.url)}" alt="">`; toast("Image uploaded. Save to apply.", "gold"); }
      catch (e) { toast(e.message || "Upload failed", "err"); }
      inp.value = "";
    });
    form.querySelectorAll("[data-rmimg]").forEach((b) => b.onclick = () => { q(`[data-f="${b.dataset.rmimg}"]`).value = ""; q(`[data-prev="${b.dataset.rmimg}"]`).innerHTML = "<span>None</span>"; });
    q("#stCancel").onclick = () => { drawSection(panel); toast("Changes discarded"); };
    q("#stHist").onclick = async () => {
      try {
        const rows = await Api.settingsHistory(sec.key);
        const body = UI.el(`<div>${rows.length ? `<div class="table-scroll"><table class="table-stack"><thead><tr><th>When</th><th>Who</th><th>Field</th><th>From</th><th>To</th></tr></thead><tbody>${rows.map((r) => `<tr><td data-label="When" class="nowrap">${esc(r.at)}</td><td data-label="Who">${esc(r.by)}</td><td data-label="Field" class="fw800">${esc(r.field)}</td><td data-label="From" class="muted">${r.secret ? "•••" : esc(r.old)}</td><td data-label="To">${r.secret ? "<i>credential " + esc(r.new) + "</i>" : esc(r.new)}</td></tr>`).join("")}</tbody></table></div>` : UI.empty("🕘", "No changes yet", "")}</div>`);
        const m = modal({ title: esc(sec.title) + " · change history", body, footer: UI.el(`<div class="modal-actions"><button class="btn btn-primary" data-x2>Close</button></div>`) });
        m.footEl.querySelector("[data-x2]").onclick = m.close; m.scrim.querySelector(".modal").classList.add("modal-wide");
      } catch (e) { toast(e.message || "Could not load history", "err"); }
    };
    const t = q("#stTest");
    if (t) t.onclick = () => UI.busy(t, async () => {
      const out = q("#testOut"); out.innerHTML = "";
      try {
        const r = await Api.testSettings(sec.key, (q("#testTo") || {}).value || "");
        out.innerHTML = `<div class="alert ${r.ok ? "alert-ok" : "alert-danger"}"><span>${r.ok ? "✅" : "❌"} ${esc(r.message)}</span></div>`;
      } catch (e) { out.innerHTML = `<div class="alert alert-danger"><span>${esc(e.message)}</span></div>`; }
    }, "Testing…");
    form.onsubmit = (ev) => {
      ev.preventDefault();
      const data = {};
      sec.fields.forEach((f) => {
        if (f.readonly) return;
        if (f.type === "multi") data[f.name] = [...form.querySelectorAll(`[data-multi="${f.name}"]:checked`)].map((i) => i.value);
        else { const el = q(`[data-f="${f.name}"]`); data[f.name] = f.type === "bool" ? el.checked : f.type === "number" ? el.value : el.value.trim(); }
      });
      const secrets = {}, clear = [];
      form.querySelectorAll("[data-secret]").forEach((i) => { if (i.value.trim()) secrets[i.dataset.secret] = i.value.trim(); });
      form.querySelectorAll("[data-clear]:checked").forEach((c) => clear.push(c.dataset.clear));
      form.querySelectorAll("[data-err]").forEach((e) => e.textContent = "");
      const body = { data, secrets, clear_secrets: clear };
      if (sec.toggle) body.enabled = q("#stEnabled").checked;
      UI.busy(form.querySelector("button[type=submit]"), async () => {
        try {
          const saved = await Api.saveSettings(sec.key, body);
          stCache.sections = stCache.sections.map((x) => (x.key === sec.key ? saved : x));
          toast(sec.title + " settings saved", "gold");
          if (sec.key === "general") { const c = await Api.publicConfig(); window.AppConfig = c; UI.setCurrency(c.currency_symbol); }
          const dot = panel.querySelector(`#stNav [data-sec="${sec.key}"] .dot`); if (dot) dot.classList.toggle("on", saved.enabled);
          if (sec.key === "payment") await Store.set({});
          drawSection(panel);
        } catch (e) { const m = /^([\w ]+)/.exec(e.message || ""); toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }

  // ===================================================================
  // User Management (Super Admin): register / view / edit / activate / suspend / reset password / delete / history
  // ===================================================================
  const CATS = [["customer", "Customer"], ["merchant", "Merchant"], ["staff", "Staff"], ["admin", "Admin"], ["superadmin", "Super Admin"], ["rider", "Delivery Partner"]];
  const catLabel = (r) => (CATS.find((c) => c[0] === r) || [0, r])[1];
  const STAFF_PERMS = ["orders.view", "bills.view", "payments.view", "delivery.track", "reports.view"];
  const um = { q: "", role: "", status: "", from: "", to: "", page: 1 };
  async function users(panel) {
    panel.innerHTML = head("People", "User Management", "Register and manage every kind of account. Super Admin is the only role that can create Admin and Super Admin accounts.",
      `<button class="btn btn-primary btn-sm" id="umAdd">${icons.plus} Register new user</button>`) + `
      <div class="prod-tools um-filters">
        <div class="searchbar prod-search">${icons.search}<input id="umQ" type="search" placeholder="Search name, email, mobile, username" value="${esc(um.q)}" aria-label="Search users" autocomplete="off"></div>
        <select id="umRole" aria-label="Filter by category"><option value="">All categories</option>${CATS.map(([v, l]) => `<option value="${v}" ${um.role === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <select id="umStatus" aria-label="Filter by status"><option value="">Any status</option>${["active", "inactive", "suspended"].map((x) => `<option ${um.status === x ? "selected" : ""}>${x}</option>`).join("")}</select>
        <label class="inline-date">Registered from <input type="date" id="umFrom" value="${um.from}" aria-label="Registered from"></label>
        <label class="inline-date">to <input type="date" id="umTo" value="${um.to}" aria-label="Registered to"></label>
        ${um.from || um.to ? `<button class="btn btn-ghost btn-sm" id="umClearDates">Clear dates ✕</button>` : ""}
      </div><div id="umBody" aria-live="polite">${UI.skeleton(4)}</div>`;
    const body = panel.querySelector("#umBody");
    const load = async () => {
      try {
        const r = await Api.saUsers({ q: um.q, role: um.role, status: um.status, date_from: um.from, date_to: um.to, page: um.page, page_size: 15 });
        if (!document.body.contains(body)) return;
        um.page = r.page;
        body.innerHTML = !r.items.length ? UI.empty("👥", "No users found", "Change the search or filters, or register a new user.") : `<div class="card table-card table-scroll"><table class="table-stack">
          <thead><tr><th>User</th><th>Category</th><th>Linked to</th><th>Status</th><th>Registered</th><th class="right">Actions</th></tr></thead>
          <tbody>${r.items.map((u) => `<tr>
            <td data-label="User" class="fw800">${esc(u.name)}<div class="muted" style="font-weight:500;font-size:12px">${esc(u.email)}${u.phone ? " · " + esc(u.phone) : ""}${u.username ? " · @" + esc(u.username) : ""}</div></td>
            <td data-label="Category"><span class="chip">${esc(catLabel(u.role))}</span></td>
            <td data-label="Linked to">${esc(u.merchant_name || "–")}</td>
            <td data-label="Status">${statusPill(u.status)}</td>
            <td data-label="Registered" class="muted nowrap">${esc(u.created_at || "–")}${u.created_by ? `<div style="font-size:11px">by ${esc(u.created_by.name)}</div>` : ""}</td>
            <td data-label="Actions" class="right"><div class="um-actions">
              <button class="btn btn-ghost btn-sm" data-e="${u.id}" aria-label="Edit ${esc(u.name)}">${icons.edit}<span class="hide-sm"> Edit</span></button>
              <select data-st="${u.id}" aria-label="Change status of ${esc(u.name)}" ${u.role === "superadmin" ? "disabled" : ""}>${["active", "inactive", "suspended"].map((x) => `<option value="${x}" ${u.status === x ? "selected" : ""}>${x[0].toUpperCase() + x.slice(1)}</option>`).join("")}</select>
              <button class="btn btn-ghost btn-sm" data-pw="${u.id}" title="Reset password" aria-label="Reset password for ${esc(u.name)}">🔑</button>
              <button class="btn btn-ghost btn-sm" data-h="${u.id}" title="Registration history" aria-label="History of ${esc(u.name)}">🕘</button>
              <button class="btn btn-danger btn-sm" data-d="${u.id}" aria-label="Delete ${esc(u.name)}">${icons.trash}</button></div></td></tr>`).join("")}</tbody></table></div>${UI.pager(r)}`;
        const find = (id) => r.items.find((x) => x.id === +id);
        body.querySelectorAll("[data-page]").forEach((b) => b.onclick = () => { if (!b.disabled) { um.page = +b.dataset.page; load(); } });
        body.querySelectorAll("[data-e]").forEach((b) => b.onclick = () => userForm(find(b.dataset.e), load));
        body.querySelectorAll("[data-pw]").forEach((b) => b.onclick = () => resetPw(find(b.dataset.pw)));
        body.querySelectorAll("[data-h]").forEach((b) => b.onclick = () => userHistory(find(b.dataset.h)));
        body.querySelectorAll("[data-st]").forEach((sel) => sel.onchange = async () => {
          const u = find(sel.dataset.st), to = sel.value;
          if (!await UI.confirmDialog({ title: "Change status?", danger: to !== "active", confirmText: "Set " + to, message: `Set <b>${esc(u.name)}</b> (${esc(catLabel(u.role))}) to <b>${to}</b>?${to !== "active" ? " They are signed out immediately." : ""}` })) { sel.value = u.status; return; }
          try { await Api.setUserStatus(u.id, { status: to }); toast("Account " + to, "gold"); load(); } catch (e) { toast(e.message || "Could not update", "err"); sel.value = u.status; }
        });
        body.querySelectorAll("[data-d]").forEach((b) => b.onclick = async () => {
          const u = find(b.dataset.d);
          if (!await UI.confirmDialog({ title: "Delete user?", danger: true, confirmText: "Delete user", message: `Delete <b>${esc(u.name)}</b> (${esc(catLabel(u.role))}, ${esc(u.email)})? This can't be undone. Accounts with orders in progress or stores with orders can't be deleted; suspend them instead.` })) return;
          try { await Api.saDeleteUser(u.id); toast("User deleted"); load(); } catch (e) { toast(e.message || "Could not delete", "err"); }
        });
      } catch (e) { fail(body, e); }
    };
    panel.querySelector("#umAdd").onclick = () => userForm(null, load);
    panel.querySelector("#umQ").oninput = UI.debounce((e) => { um.q = e.target.value.trim(); um.page = 1; load(); }, 250);
    panel.querySelector("#umRole").onchange = (e) => { um.role = e.target.value; um.page = 1; load(); };
    panel.querySelector("#umStatus").onchange = (e) => { um.status = e.target.value; um.page = 1; load(); };
    panel.querySelector("#umFrom").onchange = (e) => { um.from = e.target.value; um.page = 1; if (um.to && um.from > um.to) um.to = um.from; users(panel); };
    panel.querySelector("#umTo").onchange = (e) => { um.to = e.target.value; um.page = 1; if (um.from && um.to < um.from) um.from = um.to; users(panel); };
    const cd = panel.querySelector("#umClearDates"); if (cd) cd.onclick = () => { um.from = um.to = ""; users(panel); };
    load();
  }

  function userForm(u, done) {
    const editing = !!u;
    let role = editing ? u.role : "customer";
    const merchants = Store.get().merchants;
    const body = UI.el(`<form novalidate class="um-form"></form>`);
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-c>Cancel</button><button class="btn btn-primary" data-s>${icons.check} ${editing ? "Save changes" : "Register user"}</button></div>`);
    const mod = modal({ title: editing ? "Edit user" : "Register new user", body, footer: foot });
    mod.scrim.querySelector(".modal").classList.add("modal-wide", "modal-tall");
    const val = (k, d) => (editing && u[k] != null ? u[k] : d || "");
    const fld = (k, label, extra, type = "text", hint = "") => `<div class="field"><label for="uf_${k}">${label}</label><input id="uf_${k}" name="${k}" type="${type}" ${extra || ""}>${hint ? `<div class="field-hint">${hint}</div>` : ""}<div class="field-err" data-err="${k}"></div></div>`;
    const permBox = (list, sel) => `<fieldset class="perm-group"><legend>${role === "admin" ? "Assigned administrative permissions" : "Staff permissions"}</legend>${list.map((k) => `<label class="check-inline"><input type="checkbox" name="perm" value="${k}" ${sel.includes(k) ? "checked" : ""}> ${esc((permCat && permCat.permissions[k]) || k)}</label>`).join("")}</fieldset>`;
    const draw = () => {
      const isBiz = role === "merchant";
      body.innerHTML = `
        ${editing ? `<div class="alert alert-info" style="font-size:13px">Editing a <b>${esc(catLabel(role))}</b>. The category can't be changed after registration.</div>` : `
        <div class="field"><label for="uf_role">User category</label><select id="uf_role">${CATS.map(([v, l]) => `<option value="${v}" ${role === v ? "selected" : ""}>${l}</option>`).join("")}</select>
          <div class="field-hint">${{ customer: "Shops and places orders.", merchant: "Owns a store; a store record is created.", staff: "Read-only access to one merchant's orders, bills and delivery tracking.", admin: "Administrative access limited to the permissions you tick.", superadmin: "Full administrative privileges.", rider: "Delivers orders for one merchant." }[role]}</div></div>`}
        <div class="settings-grid2">
          ${fld("name", isBiz ? "Owner name" : role === "staff" ? "Staff name" : role === "admin" || role === "superadmin" ? "Name" : "Full name", `value="${esc(val("name"))}" maxlength="80" autocomplete="off"`)}
          ${fld("phone", "Mobile number", `value="${esc(val("phone"))}" inputmode="tel" placeholder="98765 43210"`, "tel")}
          ${fld("email", "Email address", `value="${esc(val("email"))}" autocomplete="off" inputmode="email"`, "email")}
          ${fld("username", "Username <span class='muted'>(optional)</span>", `value="${esc(val("username"))}" maxlength="30" autocapitalize="none"`)}
          ${isBiz ? fld("business_name", "Business name", `value="${esc(val("business_name"))}" maxlength="80"`) : ""}
          ${isBiz ? fld("gstin", "GSTIN <span class='muted'>(if applicable)</span>", `value="${esc(val("gstin"))}" maxlength="15" style="text-transform:uppercase"`) : ""}
          ${["customer", "merchant", "rider"].includes(role) ? fld("address", isBiz ? "Business address" : role === "customer" ? "Delivery address" : "Address", `value="${esc(val("address"))}" maxlength="200"`) : ""}
          ${["customer", "merchant", "rider"].includes(role) ? fld("pincode", "PIN code", `value="${esc(val("pincode"))}" inputmode="numeric" maxlength="6"`) : ""}
          ${role === "customer" ? fld("area", "Area / locality", `value="${esc(val("area"))}"`) : ""}
          ${role === "rider" ? fld("vehicle", "Vehicle", `value="${esc(val("vehicle"))}" placeholder="Bike · TN 09 AB 1234"`) : ""}
          ${!editing ? fld("password", "Password", 'autocomplete="new-password"', "password", "At least 8 characters with a letter and a number") : ""}
          ${!editing ? fld("confirm_password", "Confirm password", 'autocomplete="new-password"', "password") : ""}
          <div class="field"><label for="uf_status">Account status</label><select id="uf_status" name="status">${["active", "inactive", "suspended"].map((x) => `<option value="${x}" ${val("status", "active") === x ? "selected" : ""}>${x[0].toUpperCase() + x.slice(1)}</option>`).join("")}</select></div>
        </div>
        ${role === "staff" || role === "rider" ? `<div class="field"><label for="uf_merchant">${role === "staff" ? "Associated merchant" : "Works for merchant"}</label><select id="uf_merchant" name="merchant_id"><option value="">Choose a merchant…</option>${merchants.map((m) => `<option value="${esc(m.id)}" ${val("merchant_id") === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select><div class="field-err" data-err="merchant_id"></div></div>` : ""}
        ${role === "staff" ? permBox(STAFF_PERMS, editing ? (u.permissions || []) : ["orders.view", "bills.view", "delivery.track"]) : ""}
        ${role === "admin" ? permBox(permCat ? permCat.admin_grantable : [], editing ? (u.permissions || []) : ["catalog.view"]) : ""}
        ${role === "superadmin" ? `<div class="alert alert-warn" style="font-size:13px">Super Admin has complete control of the application, including creating and deleting Admins.</div>` : ""}`;
      const sel = body.querySelector("#uf_role"); if (sel) sel.onchange = () => { role = sel.value; draw(); };
    };
    (async () => { try { permCat = permCat || await Api.permissionCatalogue(); } catch (e) {} draw(); })();
    foot.querySelector("[data-c]").onclick = mod.close;
    foot.querySelector("[data-s]").onclick = (ev) => {
      const g = (k) => ((body.querySelector(`[name="${k}"]`) || {}).value || "").trim();
      body.querySelectorAll(".field-err").forEach((x) => x.textContent = "");
      let bad = false;
      const need = (k, ok, msg) => { if (!ok) { setErr(body, k, msg); bad = true; } };
      need("name", g("name").length >= 2, "Enter the full name");
      need("phone", UI.isPhone(g("phone")), "Enter a valid 10-digit mobile number");
      need("email", /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(g("email")), "Enter a valid email address");
      if (g("username")) need("username", /^[A-Za-z0-9._-]{3,30}$/.test(g("username")), "3 to 30 letters, numbers, dot, dash or underscore");
      if (["customer", "merchant", "rider"].includes(role)) { need("pincode", UI.isPin(g("pincode")), "Enter a valid 6-digit PIN code"); if (role !== "rider") need("address", g("address").length >= 5, "Enter the complete address"); }
      if (role === "merchant") { need("business_name", g("business_name").length >= 3, "Enter the business name"); if (g("gstin")) need("gstin", /^\d{2}[A-Za-z]{5}\d{4}[A-Za-z][A-Za-z0-9]Z[A-Za-z0-9]$/.test(g("gstin")), "Enter a valid 15-character GSTIN"); }
      if (role === "staff" || role === "rider") need("merchant_id", !!g("merchant_id"), "Choose a merchant");
      if (!editing) {
        need("password", /^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(g("password")), "Use at least 8 characters with a letter and a number");
        need("confirm_password", g("confirm_password") === g("password"), "Passwords do not match");
      }
      if (bad) { const f = body.querySelector(".field-err:not(:empty)"); if (f) f.scrollIntoView({ block: "center" }); return; }
      const perms = [...body.querySelectorAll('[name="perm"]:checked')].map((i) => i.value);
      const data = { name: g("name"), phone: g("phone"), email: g("email").toLowerCase(), username: g("username") || (editing ? "" : null), status: g("status"),
        address: g("address"), area: g("area"), pincode: g("pincode"), business_name: g("business_name"), gstin: g("gstin").toUpperCase(), merchant_id: g("merchant_id") || null, vehicle: g("vehicle") };
      if (role === "staff" || role === "admin") data.permissions = perms;
      UI.busy(ev.currentTarget, async () => {
        try {
          if (editing) await Api.saEditUser(u.id, data);
          else await Api.saRegisterUser(Object.assign(data, { role, password: g("password"), confirm_password: g("confirm_password"), username: g("username") || null }));
          toast(editing ? "User updated" : catLabel(role) + " registered", "gold"); mod.close(); if (done) done();
        } catch (e) { if (e.fields) Object.entries(e.fields).forEach(([k, v]) => setErr(body, k, v)); toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }
  function resetPw(u) {
    const body = UI.el(`<form novalidate><p>Set a new password for <b>${esc(u.name)}</b> (${esc(u.email)}). They are signed out everywhere and told by SMS / email if those channels are enabled.</p>
      <div class="field"><label for="rpPw">New password</label><input id="rpPw" type="password" autocomplete="new-password" placeholder="Leave empty to generate a temporary one"><div class="field-hint">At least 8 characters with a letter and a number</div><div class="field-err" data-err="pw"></div></div><div id="rpOut"></div></form>`);
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-c>Close</button><button class="btn btn-primary" data-s>Reset password</button></div>`);
    const mod = modal({ title: "Reset password", body, footer: foot });
    foot.querySelector("[data-c]").onclick = mod.close;
    foot.querySelector("[data-s]").onclick = (ev) => {
      const pw = body.querySelector("#rpPw").value;
      if (pw && !/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(pw)) return setErr(body, "pw", "Use at least 8 characters with a letter and a number");
      UI.busy(ev.currentTarget, async () => {
        try {
          const r = await Api.saResetPassword(u.id, pw ? { password: pw } : {});
          body.querySelector("#rpOut").innerHTML = r.temporary_password ? `<div class="alert alert-ok"><span>Temporary password (shown once): <b class="temp-pw">${esc(r.temporary_password)}</b></span></div>` : `<div class="alert alert-ok"><span>Password updated.</span></div>`;
          foot.querySelector("[data-s]").remove(); toast("Password reset", "gold");
        } catch (e) { toast(e.message || "Could not reset", "err"); }
      }, "Resetting…");
    };
  }
  async function userHistory(u) {
    try {
      const rows = await Api.saUserHistory(u.id);
      const body = UI.el(`<div><p class="muted">Registered ${esc(u.created_at || "")}${u.created_by ? " by " + esc(u.created_by.name) + " (" + esc(catLabel(u.created_by.role)) + ")" : ""}</p>
        <ul class="timeline">${rows.map((h) => `<li><b>${esc(h.action)}</b> <span class="muted">· ${esc(h.at)} · ${esc(h.by)}${h.ip ? " · " + esc(h.ip) : ""}</span>${h.detail && Object.keys(h.detail).length ? `<details><summary>Details</summary><pre class="audit-json">${esc(JSON.stringify(h.detail, null, 2))}</pre></details>` : ""}</li>`).join("") || "<li class='muted'>No history</li>"}</ul></div>`);
      const m = modal({ title: "History · " + esc(u.name), body, footer: UI.el(`<div class="modal-actions"><button class="btn btn-primary" data-x2>Close</button></div>`) });
      m.footEl.querySelector("[data-x2]").onclick = m.close;
    } catch (e) { toast(e.message || "Could not load history", "err"); }
  }

  // a dashboard drill-down link may preset the User Management filters (e.g. status=suspended)
  // Figures for the landing-page widgets (one call, cached for 20 s)
  let sumCache = null, sumAt = 0;
  async function summary() {
    if (!sumCache || Date.now() - sumAt > 20000) { sumCache = await Api.stats(); sumAt = Date.now(); }
    return sumCache;
  }
  function presetUsers(p) { um.role = p.role || ""; um.status = p.status || ""; um.page = 1; }
  return { stats, gstCard, staff, transactions, admins, roles, accounts, audit, appSettings, users, presetUsers, summary };
})();
