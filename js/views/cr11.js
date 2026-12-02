/* ============================================================
   VAASAL — CR-11 screens
   Merchant: Preferred Customers · Points & commission · Monthly reports · Archived orders · Unsubscribe
   Super Admin: Commission & points · Monthly reports · Data retention (+ archived orders, jobs) · Unsubscribe requests
   Every action is re-checked by the server (see backend/cr_api.py).
   ============================================================ */
window.CRViews = (function () {
  const { escapeHtml: esc, money, toast, modal } = UI;
  const pts = (n) => Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (n) => (Math.round(Number(n || 0) * 100) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 }) + "%";
  const fail = (box, e) => { if (box) box.innerHTML = `<div class="alert alert-danger">${esc(e.message || "Something went wrong")}</div>`; };
  const role = () => Store.get().auth.role;
  const nowMonth = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); };
  const monthLabel = (m) => { try { return new Date(+m.slice(0, 4), +m.slice(5, 7) - 1, 1).toLocaleDateString("en-IN", { month: "long", year: "numeric" }); } catch (e) { return m; } };
  const KIND = {
    subscription_credit: "Subscription points", opening_balance: "Opening balance", commission_debit: "Order commission",
    commission_reversal: "Commission reversed", shortfall_recovery: "Outstanding commission recovered", adjustment: "Adjustment by Vaasal",
  };
  const head = (eyebrow, title, sub, actions) => `<div class="sec-head" style="margin-top:0"><div><div class="eyebrow">${esc(eyebrow)}</div><h2>${esc(title)}</h2>
    ${sub ? `<p class="soft">${sub}</p>` : ""}</div>${actions || ""}</div>`;
  const page = (inner) => `<section class="page"><div class="wrap">${inner}</div></section>`;
  async function saveFile(promise, name) {
    try { UI.download(await promise, name); toast("Downloaded", "gold"); } catch (e) { toast(e.message || "Download failed", "err"); }
  }

  // =================================================================
  // Merchant · Preferred customers
  // =================================================================
  function preferredPage() {
    return page(`${head("Customers", "Preferred Customers", "Give selected customers a special discount at your store. Regular customers keep the standard offers.")}
      <div id="prefBox">${UI.skeleton(3)}</div>`);
  }
  async function bindPreferred(root) {
    const box = root.querySelector("#prefBox");
    let d;
    try { d = await Api.myPreferred(); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    box.innerHTML = `
      <div class="card card-pad">
        <form id="prefPctForm" class="row wrap-gap center" novalidate>
          <div class="field" style="margin:0;max-width:220px"><label for="prefPct">Preferred Customer discount (%)</label>
            <input id="prefPct" type="number" min="0" max="50" step="0.5" inputmode="decimal" value="${d.discount_pct}" required></div>
          <button class="btn btn-primary btn-sm" type="submit" style="align-self:flex-end">Save discount</button>
          <span class="field-err" data-err="pct" role="alert"></span>
        </form>
        <p class="muted" style="font-size:12.5px;margin-top:8px">Taken off the items total of orders at your store only. 0% switches the offer off.
          It is shown to these customers in the shop and at checkout, and adds to standard coupon offers.</p>
      </div>
      <div class="card card-pad mt16">
        <form id="prefAddForm" class="row wrap-gap center" novalidate>
          <div class="field grow" style="margin:0;min-width:220px"><label for="prefWho">Add a registered customer</label>
            <input id="prefWho" placeholder="Mobile number or e-mail address" autocomplete="off" required></div>
          <button class="btn btn-gold btn-sm" type="submit" style="align-self:flex-end">${UI.icons.plus} Add Preferred Customer</button>
          <span class="field-err" data-err="who" role="alert"></span>
        </form>
      </div>
      <div class="sec-head"><div><div class="eyebrow">${d.customers.length} customer${d.customers.length === 1 ? "" : "s"}</div><h2>Your Preferred Customers</h2></div></div>
      ${d.customers.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Customer</th><th>Mobile</th><th>E-mail</th><th>Since</th><th class="right">Action</th></tr></thead>
        <tbody>${d.customers.map((c) => `<tr><td class="fw800">${esc(c.name)}${c.status !== "active" ? ` <span class="pill expired">${esc(c.status)}</span>` : ""}</td>
          <td>${esc(c.phone || "–")}</td><td class="muted">${esc(c.email)}</td><td class="muted nowrap">${esc(c.since)}</td>
          <td class="right"><button class="btn btn-danger btn-sm" data-prefdel="${c.customer_id}" aria-label="Remove ${esc(c.name)}">Remove</button></td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card card-pad"><div class="empty"><div class="big">⭐</div><h3>No Preferred Customers yet</h3><p>Add customers by their registered mobile number or e-mail, or from the Customers screen.</p></div></div>`}`;
    const setErr = (k, m) => { const e = box.querySelector(`[data-err="${k}"]`); if (e) e.textContent = m || ""; };
    box.querySelector("#prefPctForm").onsubmit = async (e) => {
      e.preventDefault();
      const v = Number(box.querySelector("#prefPct").value);
      if (!(v >= 0 && v <= 50)) return setErr("pct", "Enter a percentage between 0 and 50");
      setErr("pct", "");
      try { await Api.setPreferredPct(v); toast(v ? "Preferred Customer discount set to " + pct(v) : "Preferred Customer offer switched off", "gold"); bindPreferred(root); }
      catch (er) { setErr("pct", er.message); }
    };
    box.querySelector("#prefAddForm").onsubmit = async (e) => {
      e.preventDefault();
      const v = box.querySelector("#prefWho").value.trim();
      const isMail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
      if (!isMail && !UI.isPhone(v)) return setErr("who", "Enter a valid 10-digit mobile number or e-mail address");
      setErr("who", "");
      try { const r = await Api.addPreferred({ identifier: v }); toast(r.name + " is now a Preferred Customer", "gold"); bindPreferred(root); }
      catch (er) { setErr("who", er.message); }
    };
    box.querySelectorAll("[data-prefdel]").forEach((b) => b.onclick = async () => {
      const ok = await UI.confirmDialog({ title: "Remove Preferred Customer?", danger: true, confirmText: "Remove",
        message: "This customer will get the standard offers on new orders. Orders already placed keep their discount." });
      if (!ok) return;
      try { await Api.removePreferred(+b.dataset.prefdel); toast("Removed"); bindPreferred(root); } catch (er) { toast(er.message, "err"); }
    });
  }

  // =================================================================
  // Merchant · Points & commission
  // =================================================================
  function pointsPage() {
    return page(`${head("Subscription", "Points & commission", "1 point = ₹1.00. Your subscription adds points; each completed order's commission uses points.")}
      <div id="ptsBox">${UI.skeleton(3)}</div>`);
  }
  function pointsCards(sm) {
    return `<div class="stat-grid">
      <div class="stat"><div class="ico g">🪙</div><div class="v">${pts(sm.pending_points)}</div><div class="l">Pending Points (available)</div></div>
      <div class="stat"><div class="ico y">🧾</div><div class="v">${pts(sm.order_points)}</div><div class="l">Order Points (commission)</div></div>
      <div class="stat"><div class="ico c">💳</div><div class="v">${pts(sm.subscription_points)}</div><div class="l">Subscription Points</div></div>
      <div class="stat"><div class="ico g">％</div><div class="v">${pct(sm.commission_pct)}</div><div class="l">Commission on completed orders${sm.commission_source === "override" ? " (special rate)" : ""}</div></div>
      ${sm.outstanding_commission > 0 ? `<div class="stat"><div class="ico c">⏳</div><div class="v">${pts(sm.outstanding_commission)}</div><div class="l">Outstanding commission (taken from your next subscription)</div></div>` : ""}
    </div>`;
  }
  async function bindPoints(root) {
    const box = root.querySelector("#ptsBox");
    let d;
    try { d = await Api.myPoints(); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    const sm = d.summary;
    box.innerHTML = `
      ${sm.blocked ? `<div class="alert alert-danger"><span><b>Your points are used up.</b> New orders are paused and product changes are locked. Renew your subscription to get new points.</span>
        <button class="btn btn-primary btn-sm" data-renew>Renew subscription</button></div>`
        : (sm.paid_plan && sm.pending_points < 50 ? `<div class="alert alert-warn"><span><b>Only ${pts(sm.pending_points)} points left.</b> When they reach zero, new orders pause until you renew.</span>
        <button class="btn btn-gold btn-sm" data-renew>Renew</button></div>` : "")}
      ${!sm.paid_plan ? `<div class="alert alert-info">You're on a free plan. Commission is recorded as outstanding and taken from the points of your first paid subscription.</div>` : ""}
      ${pointsCards(sm)}
      <div class="sec-head"><div><div class="eyebrow">History</div><h2>Points transactions</h2></div></div>
      ${d.entries.length ? `<div class="card table-card table-scroll"><table>
        <thead><tr><th>Date</th><th>Type</th><th>Details</th><th class="right">Points</th><th class="right">Balance</th></tr></thead>
        <tbody>${d.entries.map((e) => `<tr><td class="muted nowrap">${esc(e.created_at)}</td><td>${esc(KIND[e.kind] || e.kind)}</td>
          <td class="muted">${esc(e.note)}</td><td class="right ${e.points >= 0 ? "ledger-pos" : "ledger-neg"}">${e.points >= 0 ? "+" : "−"}${pts(Math.abs(e.points))}</td>
          <td class="right">${pts(e.balance_after)}</td></tr>`).join("")}</tbody></table></div>`
        : `<div class="card card-pad"><div class="empty"><div class="big">🪙</div><h3>No points yet</h3><p>Points are added when you subscribe or renew.</p></div></div>`}`;
    box.querySelectorAll("[data-renew]").forEach((b) => b.onclick = () => Store.go("subscription", {}));
  }

  // =================================================================
  // Reports (merchant, staff with reports.view, Super Admin)
  // =================================================================
  const rp = { month: nowMonth(), merchant: "" };
  function reportsPage() {
    return page(`${head("Reports", "Monthly sales reports", "Live figures for any month, plus the month-end reports generated automatically at 23:59 IST on the last day of each month.")}
      <div id="repBox"></div>`);
  }
  function summaryGrid(d, platform) {
    const kv = (k, v) => `<div class="kvc"><div class="k">${esc(k)}</div><div class="v">${v}</div></div>`;
    return `<div class="kv-grid">
      ${kv("Total sales (completed)", money(d.gross_sales))}
      ${kv("Orders placed", d.orders_total)}
      ${kv("Completed orders", d.orders_completed)}
      ${kv("Cancelled orders", d.orders_cancelled)}
      ${kv("In progress", d.orders_in_progress)}
      ${kv(platform ? "Commission earned" : "Commission deductions", money(d.commission))}
      ${kv("Net sales", money(d.net_sales))}
      ${kv("Discounts given", money(d.discounts))}
      ${kv("GST collected", money(d.gst))}
      ${kv("Average order value", money(d.average_order_value))}
      ${platform && d.subscriptions ? kv("Subscription revenue (excl. GST)", money(d.subscriptions.base_amount)) : ""}
      ${platform ? kv("Points allocated", pts(d.points_allocated)) : ""}
    </div>`;
  }
  function reportBody(d) {
    const platform = d.scope === "platform";
    return `${summaryGrid(d, platform)}
      ${platform && d.merchants && d.merchants.length ? `<div class="sec-head"><div><div class="eyebrow">Merchant-wise</div><h2>Sales by store</h2></div></div>
        <div class="card table-card table-scroll"><table><thead><tr><th>Store</th><th>Orders</th><th>Completed</th><th>Cancelled</th><th class="right">Sales</th><th class="right">Commission</th><th class="right">Net</th></tr></thead>
        <tbody>${d.merchants.map((m) => `<tr><td class="fw800">${esc(m.name)}</td><td>${m.orders_total}</td><td>${m.orders_completed}</td><td>${m.orders_cancelled}</td>
          <td class="right">${money(m.gross_sales)}</td><td class="right">${money(m.commission)}</td><td class="right">${money(m.net_sales)}</td></tr>`).join("")}</tbody></table></div>` : ""}
      ${!platform && d.daily && d.daily.length ? `<div class="sec-head"><div><div class="eyebrow">By day</div><h2>Completed sales</h2></div></div>
        <div class="card table-card table-scroll"><table><thead><tr><th>Date</th><th>Completed orders</th><th class="right">Sales</th></tr></thead>
        <tbody>${d.daily.map((x) => `<tr><td>${esc(x.date)}</td><td>${x.completed}</td><td class="right">${money(x.sales)}</td></tr>`).join("")}</tbody></table></div>` : ""}`;
  }
  async function bindReports(root, opts) {
    opts = opts || {};
    const box = root.querySelector("#repBox");
    if (!box) return;
    const admin = ["superadmin", "admin"].includes(role());
    const merchants = admin ? Store.get().merchants : [];
    box.innerHTML = `
      <div class="card card-pad"><form id="repForm" class="row wrap-gap center" novalidate>
        <div class="field" style="margin:0"><label for="repMonth">Month</label><input id="repMonth" type="month" value="${esc(rp.month)}" max="${nowMonth()}" required></div>
        ${admin ? `<div class="field" style="margin:0;min-width:200px"><label for="repMerchant">Scope</label><select id="repMerchant">
          <option value="">All merchants (consolidated)</option>${merchants.map((m) => `<option value="${esc(m.id)}" ${rp.merchant === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></div>` : ""}
        <button class="btn btn-primary btn-sm" type="submit" style="align-self:flex-end">Show report</button>
        ${role() === "superadmin" ? `<button class="btn btn-ghost btn-sm" type="button" id="repGen" style="align-self:flex-end">Generate month-end report</button>` : ""}
        <span class="field-err" id="repErr" role="alert"></span></form></div>
      <div id="repLive" class="mt16">${UI.skeleton(2)}</div>
      <div class="sec-head"><div><div class="eyebrow">Archive</div><h2>Generated month-end reports</h2>
        <p class="soft">Stored snapshots. View or download as CSV / PDF.</p></div></div>
      <div id="repList">${UI.skeleton(2)}</div>`;
    const live = box.querySelector("#repLive"), list = box.querySelector("#repList"), err = box.querySelector("#repErr");
    async function loadLive() {
      live.innerHTML = UI.skeleton(2);
      try {
        const d = await Api.liveReport({ month: rp.month, merchant_id: rp.merchant });
        if (!document.body.contains(live)) return;
        live.innerHTML = `<div class="row between center wrap-gap"><h3 style="margin:0">${esc(monthLabel(d.month))} · ${d.scope === "platform" ? "all merchants" : esc((d.merchant || {}).name || "")}</h3>
          <span class="muted" style="font-size:12px">Live figures · ${esc(d.timezone)}${d.generated ? " · month-end report available below" : ""}</span></div>${reportBody(d)}`;
      } catch (e) { fail(live, e); }
    }
    async function loadList() {
      try {
        const rows = await Api.generatedReports(admin ? { merchant_id: rp.merchant, scope: rp.merchant ? "merchant" : "platform" } : {});
        if (!document.body.contains(list)) return;
        list.innerHTML = rows.length ? `<div class="card table-card table-scroll"><table>
          <thead><tr><th>Month</th>${admin ? "<th>Scope</th>" : ""}<th>Sales</th><th>Completed</th><th>Commission</th><th>Generated</th><th class="right">Open</th></tr></thead>
          <tbody>${rows.map((r) => `<tr><td class="fw800">${esc(r.month_label)}</td>${admin ? `<td>${r.scope === "platform" ? "All merchants" : esc(r.merchant_name || r.merchant_id)}</td>` : ""}
            <td>${money((r.summary || {}).gross_sales || 0)}</td><td>${(r.summary || {}).orders_completed || 0}</td><td>${money((r.summary || {}).commission || 0)}</td>
            <td class="muted nowrap">${esc(r.generated_at)}${r.version > 1 ? " · v" + r.version : ""}</td>
            <td class="right nowrap"><button class="btn btn-ghost btn-sm" data-rview="${r.id}">View</button>
              <button class="btn btn-ghost btn-sm" data-rcsv="${r.id}" data-rname="${esc(r.month)}">CSV</button>
              <button class="btn btn-ghost btn-sm" data-rpdf="${r.id}" data-rname="${esc(r.month)}">PDF</button></td></tr>`).join("")}</tbody></table></div>`
          : `<div class="card card-pad"><div class="empty"><div class="big">📊</div><h3>No month-end reports yet</h3><p>The first one is generated automatically at the end of this month.</p></div></div>`;
        list.querySelectorAll("[data-rview]").forEach((b) => b.onclick = async () => {
          try {
            const r = await Api.generatedReport(+b.dataset.rview);
            modal({ title: "Sales report · " + r.month_label + (r.scope === "merchant" ? " · " + ((r.data.merchant || {}).name || "") : " · all merchants"),
              body: UI.el(`<div><p class="muted" style="font-size:12px">Generated ${esc(r.generated_at)} (${esc(r.timezone)}) · version ${r.version}</p>${reportBody(r.data)}</div>`) })
              .scrim.querySelector(".modal").classList.add("modal-wide");
          } catch (e) { toast(e.message, "err"); }
        });
        list.querySelectorAll("[data-rcsv]").forEach((b) => b.onclick = () => saveFile(Api.reportFile(+b.dataset.rcsv, "csv"), "vaasal-report-" + b.dataset.rname + ".csv"));
        list.querySelectorAll("[data-rpdf]").forEach((b) => b.onclick = () => saveFile(Api.reportFile(+b.dataset.rpdf, "pdf"), "vaasal-report-" + b.dataset.rname + ".pdf"));
      } catch (e) { fail(list, e); }
    }
    box.querySelector("#repForm").onsubmit = (e) => {
      e.preventDefault();
      const m = box.querySelector("#repMonth").value;
      if (!/^\d{4}-\d{2}$/.test(m) || m > nowMonth()) { err.textContent = "Choose a month up to the current one"; return; }
      err.textContent = "";
      rp.month = m;
      const sel = box.querySelector("#repMerchant"); if (sel) rp.merchant = sel.value;
      loadLive(); loadList();
    };
    const gen = box.querySelector("#repGen");
    if (gen) gen.onclick = async () => {
      const m = box.querySelector("#repMonth").value;
      const ok = await UI.confirmDialog({ title: "Generate month-end report?", confirmText: "Generate",
        message: `Create the stored report for <b>${esc(monthLabel(m))}</b> (all merchants + each store). A month that already has a report is not generated twice.` });
      if (!ok) return;
      try { const r = await Api.generateReports(m, false); toast(r.created ? r.created + " report(s) created" : "Reports for this month already exist", "gold"); loadList(); }
      catch (e) { toast(e.message, "err"); }
    };
    loadLive(); loadList();
  }

  // =================================================================
  // Archived orders (merchant / staff / Super Admin)
  // =================================================================
  function archivedPage() {
    return page(`${head("Orders", "Archived orders", "Completed and cancelled orders older than the retention period. They stay in your reports.")}<div id="arcBox">${UI.skeleton(3)}</div>`);
  }
  async function bindArchived(root, selector) {
    const box = root.querySelector(selector || "#arcBox");
    let rows;
    try { rows = await Api.orders({ archived: "true" }); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    box.innerHTML = rows.length ? `<div class="card table-card table-scroll"><table>
      <thead><tr><th>Order no.</th><th>Customer</th><th>Total</th><th>Status</th><th>Placed</th><th>Archived</th><th class="right">Bill</th></tr></thead>
      <tbody>${rows.map((o) => `<tr><td class="fw800 nowrap">${esc(o.order_no || o.id)}${o.purged ? ` <span class="chip" title="Details deleted under the retention policy">details deleted</span>` : ""}</td>
        <td>${esc(o.customer)}</td><td class="fw800">${money(o.total)}</td><td>${UI.statusPill(o.status, "merchant", o.delivery_method)}</td>
        <td class="muted nowrap">${esc(o.placed_at)}</td><td class="muted nowrap">${esc(o.archived_at || "")}</td>
        <td class="right">${o.purged ? `<span class="muted" style="font-size:12px">—</span>` : `<button class="btn btn-ghost btn-sm" data-inv-view="${esc(o.id)}">🧾 View</button>`}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="card card-pad"><div class="empty"><div class="big">🗄</div><h3>No archived orders</h3><p>Orders are archived automatically after the retention period set by Vaasal.</p></div></div>`;
    box.querySelectorAll("[data-inv-view]").forEach((b) => b.onclick = () => Invoice.view(b.dataset.invView));
  }

  // =================================================================
  // Merchant · Unsubscribe portal
  // =================================================================
  function unsubscribePage() {
    return page(`${head("Account", "Unsubscribe from Vaasal", "Leave the Vaasal portal. Your records are kept.")}<div id="unsBox">${UI.skeleton(2)}</div>`);
  }
  async function bindUnsubscribe(root) {
    const box = root.querySelector("#unsBox");
    let d;
    try { d = await Api.myUnsubscribe(); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    const open = d.requests.find((r) => r.status === "submitted");
    const hist = d.requests.length ? `<div class="sec-head"><div><div class="eyebrow">History</div><h2>Your requests</h2></div></div>
      <div class="card table-card table-scroll"><table><thead><tr><th>Submitted</th><th>Reason</th><th>Status</th><th>Processed</th></tr></thead>
      <tbody>${d.requests.map((r) => `<tr><td class="nowrap">${esc(r.created_at)}</td><td class="muted">${esc(r.reason || "—")}</td>
        <td><span class="pill ${r.status === "submitted" ? "inactive" : "active"}">${r.status === "submitted" ? "Submitted" : "Reactivated"}</span></td>
        <td class="muted nowrap">${esc(r.processed_at || "—")}</td></tr>`).join("")}</tbody></table></div>` : "";
    if (d.store_status === "inactive") {
      box.innerHTML = `<div class="alert alert-warn"><span><b>Your store is inactive.</b> You asked to unsubscribe${open ? " on " + esc(open.created_at) : ""}.
        Customers can't order from you. Your orders, bills, subscription records and reports remain available here. To come back, contact the Vaasal team.</span></div>${hist}`;
      return;
    }
    box.innerHTML = `<div class="danger-zone">
        <h3 style="margin-top:0">What happens when you unsubscribe</h3>
        <ul class="plain-list" style="line-height:1.7">
          <li>Your store becomes <b>Inactive</b> straight away and stops receiving new orders.</li>
          <li>Orders already in progress can still be completed.</li>
          <li>Adding products, staff or delivery partners and buying plans are locked.</li>
          <li>Your order history, bills, subscription records and reports are kept.</li>
          <li>The Vaasal team is notified. Only they can reactivate your store.</li>
        </ul>
        <div class="field mt12"><label for="unsReason">Reason (optional)</label><textarea id="unsReason" rows="3" maxlength="300" placeholder="Tell us why you're leaving"></textarea></div>
        <button class="btn btn-danger-solid" id="unsGo">Unsubscribe from Vaasal</button>
      </div>${hist}`;
    box.querySelector("#unsGo").onclick = async () => {
      const ok = await UI.confirmDialog({ title: "Unsubscribe from the Vaasal portal?", danger: true, confirmText: "Yes, unsubscribe",
        message: "Your store will become <b>Inactive</b> and stop receiving new orders immediately. Your records are kept and the Vaasal team will be notified. Do you want to continue?" });
      if (!ok) return;
      const b = box.querySelector("#unsGo");
      UI.busy(b, async () => {
        try {
          await Api.requestUnsubscribe({ reason: box.querySelector("#unsReason").value, confirm: true });
          toast("Unsubscribe request submitted. Your store is now inactive.", "gold");
          await Store.refreshMerchants();
          bindUnsubscribe(root);
        } catch (e) { toast(e.message, "err"); }
      }, "Submitting…");
    };
  }

  // =================================================================
  // Super Admin · Commission & points
  // =================================================================
  async function adminCommission(panel) {
    panel.innerHTML = `${head("Revenue", "Commission & subscription points", "Commission is charged on completed orders (items after discounts, excl. GST, delivery and fees) and taken from the merchant's points. 1 point = ₹1.00. Rate changes apply to orders placed afterwards.")}<div id="comBox">${UI.skeleton(3)}</div>`;
    const box = panel.querySelector("#comBox");
    let d;
    try { d = await Api.commission(); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    box.innerHTML = `
      <div class="stat-grid"><div class="stat"><div class="ico g">💰</div><div class="v">${money(d.commission_earned)}</div><div class="l">Commission earned (net)</div></div>
        <div class="stat"><div class="ico c">⛔</div><div class="v">${d.merchants.filter((m) => m.blocked).length}</div><div class="l">Stores paused (zero points)</div></div></div>
      <div class="sec-head"><div><div class="eyebrow">By plan</div><h2>Commission per subscription plan</h2></div></div>
      <div class="card table-card table-scroll"><table><thead><tr><th>Plan</th><th>Merchants</th><th>Default</th><th>Commission %</th><th class="right"></th></tr></thead>
        <tbody>${d.plans.map((p) => `<tr><td class="fw800">${esc(p.name)}</td><td>${p.merchants}</td><td class="muted">${pct(p.default_pct)}</td>
          <td><input type="number" min="0" max="50" step="0.01" value="${p.commission_pct}" data-prate="${esc(p.id)}" aria-label="${esc(p.name)} commission %" style="max-width:110px"></td>
          <td class="right"><button class="btn btn-primary btn-sm" data-psave="${esc(p.id)}">Save</button></td></tr>`).join("")}</tbody></table></div>
      <div class="sec-head"><div><div class="eyebrow">By merchant</div><h2>Rates, overrides and points</h2></div></div>
      <div class="card table-card table-scroll"><table><thead><tr><th>Store</th><th>Plan</th><th>Rate</th><th>Override %</th><th class="right">Points</th><th class="right">Outstanding</th><th class="right">Actions</th></tr></thead>
        <tbody>${d.merchants.map((m) => `<tr><td class="fw800">${esc(m.name)} ${m.blocked ? `<span class="pill expired">paused · 0 points</span>` : ""}<div class="muted" style="font-size:12px">${esc(m.status)}</div></td>
          <td>${esc(m.plan || "—")}</td><td>${pct(m.effective_pct)}${m.source === "override" ? ` <span class="chip">override</span>` : ""}</td>
          <td><input type="number" min="0" max="50" step="0.01" value="${m.override_pct == null ? "" : m.override_pct}" placeholder="plan rate" data-mrate="${esc(m.id)}" aria-label="${esc(m.name)} override %" style="max-width:110px"></td>
          <td class="right">${pts(m.balance)}</td><td class="right">${m.outstanding ? pts(m.outstanding) : "—"}</td>
          <td class="right nowrap"><button class="btn btn-primary btn-sm" data-msave="${esc(m.id)}">Save rate</button>
            <button class="btn btn-ghost btn-sm" data-mledger="${esc(m.id)}">Points ledger</button></td></tr>`).join("")}</tbody></table></div>
      <div class="sec-head"><div><div class="eyebrow">Audit</div><h2>Rate change history</h2></div></div>
      <div class="card card-pad"><ul class="plain-list">${d.history.map((h) => `<li><b>${h.scope === "plan" ? "Plan" : "Store"} ${esc(h.ref_id)}</b>: ${h.old_pct == null ? "default" : pct(h.old_pct)} → ${h.new_pct == null ? "plan rate" : pct(h.new_pct)}
        <span class="muted">· ${esc(h.changed_by)} · ${esc(h.changed_at)}${h.note ? " · " + esc(h.note) : ""}</span></li>`).join("") || `<li class="muted">No changes yet</li>`}</ul></div>`;
    box.querySelectorAll("[data-psave]").forEach((b) => b.onclick = async () => {
      const v = box.querySelector(`[data-prate="${b.dataset.psave}"]`).value;
      if (v === "" || !(+v >= 0 && +v <= 50)) return toast("Enter a commission between 0 and 50%", "err");
      try { await Api.setPlanCommission(b.dataset.psave, +v); toast("Plan commission saved. Applies to new orders.", "gold"); adminCommission(panel); } catch (e) { toast(e.message, "err"); }
    });
    box.querySelectorAll("[data-msave]").forEach((b) => b.onclick = async () => {
      const v = box.querySelector(`[data-mrate="${b.dataset.msave}"]`).value.trim();
      if (v !== "" && !(+v >= 0 && +v <= 50)) return toast("Enter a commission between 0 and 50%, or leave empty for the plan rate", "err");
      try { await Api.setMerchantCommission(b.dataset.msave, v === "" ? null : +v); toast(v === "" ? "Override removed" : "Override saved", "gold"); adminCommission(panel); } catch (e) { toast(e.message, "err"); }
    });
    box.querySelectorAll("[data-mledger]").forEach((b) => b.onclick = () => ledgerModal(b.dataset.mledger, () => adminCommission(panel)));
  }
  async function ledgerModal(mid, done) {
    let d;
    try { d = await Api.pointsLedger(mid); } catch (e) { return toast(e.message, "err"); }
    const body = UI.el(`<div>${pointsCards(d.summary)}
      <form id="adjForm" class="row wrap-gap center mt16" novalidate>
        <div class="field" style="margin:0;max-width:150px"><label for="adjPts">Adjust points (+/−)</label><input id="adjPts" type="number" step="0.01" required></div>
        <div class="field grow" style="margin:0;min-width:200px"><label for="adjWhy">Reason (audited)</label><input id="adjWhy" maxlength="200" required></div>
        <button class="btn btn-gold btn-sm" type="submit" style="align-self:flex-end">Apply</button></form>
      <div class="table-scroll mt16" style="max-height:340px;overflow:auto"><table><thead><tr><th>Date</th><th>Type</th><th>Details</th><th class="right">Points</th><th class="right">Balance</th></tr></thead>
        <tbody>${d.entries.map((e) => `<tr><td class="muted nowrap">${esc(e.created_at)}</td><td>${esc(KIND[e.kind] || e.kind)}</td><td class="muted">${esc(e.note)}</td>
          <td class="right ${e.points >= 0 ? "ledger-pos" : "ledger-neg"}">${e.points >= 0 ? "+" : "−"}${pts(Math.abs(e.points))}</td><td class="right">${pts(e.balance_after)}</td></tr>`).join("")}</tbody></table></div></div>`);
    const m = modal({ title: "Points · " + d.merchant.name, body });
    m.scrim.querySelector(".modal").classList.add("modal-wide");
    body.querySelector("#adjForm").onsubmit = async (e) => {
      e.preventDefault();
      const v = +body.querySelector("#adjPts").value, why = body.querySelector("#adjWhy").value.trim();
      if (!v) return toast("Enter the number of points", "err");
      if (why.length < 5) return toast("Give a reason (at least 5 characters)", "err");
      const ok = await UI.confirmDialog({ title: "Adjust points?", confirmText: "Apply", message: `${v > 0 ? "Add" : "Remove"} <b>${pts(Math.abs(v))}</b> points for ${esc(d.merchant.name)}? This is permanent and recorded in the ledger.` });
      if (!ok) return;
      try { await Api.adjustPoints(mid, v, why); toast("Points adjusted", "gold"); m.close(); if (done) done(); } catch (er) { toast(er.message, "err"); }
    };
  }

  // =================================================================
  // Super Admin · Unsubscribe requests
  // =================================================================
  async function adminUnsubscribe(panel) {
    panel.innerHTML = `${head("Merchants", "Unsubscribe requests", "Stores that asked to leave the portal. They are inactive and receive no new orders; their records are kept.")}<div id="uqBox">${UI.skeleton(2)}</div>`;
    const box = panel.querySelector("#uqBox");
    let rows;
    try { rows = await Api.unsubscribeRequests({}); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    box.innerHTML = rows.length ? `<div class="card table-card table-scroll"><table>
      <thead><tr><th>Store</th><th>Requested by</th><th>Reason</th><th>Submitted</th><th>Status</th><th class="right">Action</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td class="fw800">${esc(r.merchant_name)}<div class="muted" style="font-size:12px">now ${esc(r.merchant_status)}</div></td>
        <td class="muted">${esc(r.requested_by)}</td><td>${esc(r.reason || "—")}</td><td class="muted nowrap">${esc(r.created_at)}</td>
        <td><span class="pill ${r.status === "submitted" ? "inactive" : "active"}">${r.status === "submitted" ? "Submitted (inactive)" : "Reactivated"}</span>
          ${r.processed_at ? `<div class="muted" style="font-size:12px">${esc(r.processed_by)} · ${esc(r.processed_at)}</div>` : ""}</td>
        <td class="right">${r.status === "submitted" && role() === "superadmin" ? `<button class="btn btn-gold btn-sm" data-react="${r.id}">Reactivate</button>` : ""}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="card card-pad"><div class="empty"><div class="big">📭</div><h3>No unsubscribe requests</h3></div></div>`;
    box.querySelectorAll("[data-react]").forEach((b) => b.onclick = async () => {
      const ok = await UI.confirmDialog({ title: "Reactivate this store?", confirmText: "Reactivate", message: "The store returns to its previous subscription status and can receive orders again." });
      if (!ok) return;
      try { await Api.reactivateMerchant(+b.dataset.react, ""); toast("Store reactivated", "gold"); await Store.refreshMerchants(); adminUnsubscribe(panel); } catch (e) { toast(e.message, "err"); }
    });
  }

  // =================================================================
  // Super Admin · Data retention (+ archived orders + scheduled jobs)
  // =================================================================
  async function adminRetention(panel) {
    panel.innerHTML = `${head("Data", "Order archival & retention", "Closed orders older than the retention period leave the active order lists. Financial, commission and audit records are never deleted.")}
      <div id="retBox">${UI.skeleton(3)}</div>
      <div class="sec-head"><div><div class="eyebrow">Automation</div><h2>Scheduled jobs</h2></div></div><div id="jobBox">${UI.skeleton(2)}</div>
      <div class="sec-head"><div><div class="eyebrow">Orders</div><h2>Archived orders</h2></div></div><div id="arcAdmin">${UI.skeleton(2)}</div>`;
    const box = panel.querySelector("#retBox");
    let d;
    try { d = await Api.retention(); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    const s = d.settings;
    box.innerHTML = `<div class="card card-pad"><form id="retForm" novalidate>
        <label class="save-addr"><input type="checkbox" id="retArc" ${s.archive_enabled ? "checked" : ""}> Archive closed orders automatically</label>
        <div class="field mt8" style="max-width:260px"><label for="retArcM">Keep in the active order list for (months)</label>
          <input id="retArcM" type="number" min="1" max="240" value="${s.archive_after_months}" required></div>
        <div class="danger-zone mt12">
          <label class="save-addr"><input type="checkbox" id="retDel" ${s.delete_enabled ? "checked" : ""}> <b>Permanently delete order details</b> after</label>
          <div class="field mt8" style="max-width:260px"><label for="retDelM">Months (must be more than the archive period)</label>
            <input id="retDelM" type="number" min="2" max="240" value="${s.delete_after_months}"></div>
          <p class="muted" style="font-size:12.5px">Deletes item lines, delivery address, phone numbers and the customer's name / e-mail of old archived orders.
            Order numbers, dates, status, all amounts, payments, commission, points and audit history are kept. <b>This can't be undone.</b></p>
          <div class="field ${s.delete_enabled ? "hidden" : ""}" id="retConfWrap" style="max-width:320px"><label for="retConf">Type <b>${esc(s.confirm_text)}</b> to enable permanent deletion</label>
            <input id="retConf" autocomplete="off"></div>
        </div>
        <div class="row wrap-gap mt12"><button class="btn btn-primary" type="submit">Save retention settings</button>
          <button class="btn btn-ghost" type="button" id="retRun">Run now</button><span class="field-err" id="retErr" role="alert"></span></div>
      </form></div>
      <div class="stat-grid mt16"><div class="stat"><div class="ico y">🗄</div><div class="v">${d.archived_orders}</div><div class="l">Archived orders</div></div>
        <div class="stat"><div class="ico c">🧹</div><div class="v">${d.purged_orders}</div><div class="l">Orders with details deleted</div></div></div>
      <div class="card card-pad mt16"><h4 style="margin-top:0">Recent runs</h4><ul class="plain-list">${d.runs.map((r) => `<li><b>${esc(r.run_at)}</b> · ${esc(r.trigger)} · archived ${r.archived_count}, details deleted ${r.purged_count}
        <span class="muted">· ${esc(r.by)}</span></li>`).join("") || `<li class="muted">No runs yet</li>`}</ul></div>`;
    const err = box.querySelector("#retErr");
    box.querySelector("#retDel").onchange = (e) => box.querySelector("#retConfWrap").classList.toggle("hidden", !e.target.checked || s.delete_enabled);
    box.querySelector("#retForm").onsubmit = async (e) => {
      e.preventDefault();
      const body = { archive_enabled: box.querySelector("#retArc").checked, archive_after_months: +box.querySelector("#retArcM").value,
        delete_enabled: box.querySelector("#retDel").checked, delete_after_months: +box.querySelector("#retDelM").value,
        confirm_text: (box.querySelector("#retConf") || { value: "" }).value.trim() };
      if (!(body.archive_after_months >= 1 && body.archive_after_months <= 240)) { err.textContent = "Archive period: 1 to 240 months"; return; }
      if (body.delete_enabled && !(body.delete_after_months > body.archive_after_months)) { err.textContent = "Deletion must come after archival"; return; }
      if (body.delete_enabled && !s.delete_enabled) {
        if (body.confirm_text !== s.confirm_text) { err.textContent = "Type " + s.confirm_text + " to confirm permanent deletion"; return; }
        const ok = await UI.confirmDialog({ title: "Enable permanent deletion?", danger: true, confirmText: "Enable deletion",
          message: `Order details older than <b>${body.delete_after_months} months</b> will be <b>permanently deleted</b> by the daily job. Financial and audit records are kept. Continue?` });
        if (!ok) return;
      }
      err.textContent = "";
      try { await Api.saveRetention(body); toast("Retention settings saved", "gold"); adminRetention(panel); } catch (er) { err.textContent = er.message; }
    };
    box.querySelector("#retRun").onclick = async () => {
      const ok = await UI.confirmDialog({ title: "Run retention now?", confirmText: "Run now", message: "Archive (and, if enabled, delete) eligible orders now instead of waiting for the daily job." });
      if (!ok) return;
      try { const r = await Api.runRetention(); toast("Archived " + (r.archived_count || 0) + ", details deleted " + (r.purged_count || 0), "gold"); adminRetention(panel); } catch (er) { toast(er.message, "err"); }
    };
    if (role() === "superadmin") jobsBox(panel.querySelector("#jobBox")); else panel.querySelector("#jobBox").innerHTML = "";
    bindArchived(panel, "#arcAdmin");
  }
  async function jobsBox(box) {
    let j;
    try { j = await Api.jobs(); } catch (e) { return fail(box, e); }
    if (!document.body.contains(box)) return;
    box.innerHTML = `<div class="card card-pad"><p class="muted" style="font-size:12.5px;margin-top:0">Scheduler ${j.enabled ? "running" : "<b>off</b>"} · every ${j.interval_seconds}s · ${esc(j.timezone)} · now ${esc(j.now)}${j.last_error ? ` · <span class="field-err">last error: ${esc(j.last_error)}</span>` : ""}</p>
      <table><thead><tr><th>Job</th><th>When</th><th>Next</th><th class="right"></th></tr></thead><tbody>${j.schedule.map((s) => `<tr><td class="fw800">${esc(s.job)}</td><td>${esc(s.when)}</td><td class="muted">${esc(s.next || "")}</td>
        <td class="right"><button class="btn btn-ghost btn-sm" data-job="${esc(s.job)}">Run now</button></td></tr>`).join("")}</tbody></table>
      <h4>Recent runs</h4><ul class="plain-list" style="max-height:220px;overflow:auto">${j.runs.map((r) => `<li><b>${esc(r.job)}</b> · ${esc(r.status)} · ${esc(r.started_at)} <span class="muted">${esc(r.detail || "")}</span></li>`).join("") || `<li class="muted">No runs yet</li>`}</ul></div>`;
    box.querySelectorAll("[data-job]").forEach((b) => b.onclick = () => UI.busy(b, async () => {
      try { await Api.runJob(b.dataset.job); toast("Job finished", "gold"); jobsBox(box); } catch (e) { toast(e.message, "err"); }
    }, "Running…"));
  }

  return {
    merchant: {
      preferred: { render: preferredPage, bind: bindPreferred },
      points: { render: pointsPage, bind: bindPoints },
      reports: { render: reportsPage, bind: bindReports },
      archived: { render: archivedPage, bind: (root) => bindArchived(root) },
      unsubscribe: { render: unsubscribePage, bind: bindUnsubscribe },
    },
    admin: { commission: adminCommission, unsubscribe: adminUnsubscribe, retention: adminRetention,
      reports: (panel) => {
        panel.innerHTML = head("Reports", "Monthly sales reports", "Consolidated month-wise sales across all merchants, or one store. Month-end reports are generated automatically at 23:59 IST on the last day of each month.") + `<div id="repBox"></div>`;
        bindReports(panel);
      } },
    pts, pct,
  };
})();
