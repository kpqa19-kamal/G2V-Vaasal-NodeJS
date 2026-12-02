/* ============================================================
   VAASAL — Merchant subscription page
   Current plan · plan comparison (monthly / 3-month, GST shown separately)
   · Terms & Conditions · upgrade/renew payment · history & invoices.

   Every amount shown here comes from the server (plan.pricing and the
   checkout record). The page never calculates prices itself.
   ============================================================ */

window.SubscriptionView = (function () {
  const { icons, money, toast, escapeHtml: esc } = UI;
  let loadedFor = null, lastLoad = 0;
  let cycle = "monthly";                 // monthly | quarterly (display + purchase choice)

  const RENEWAL = {
    active: ["active", "Active"], expiring_soon: ["pending", "Expiring soon"],
    expired: ["expired", "Expired"], pending: ["pending", "Pending"],
  };
  const payPill = (st) => `<span class="pill ${st === "paid" ? "active" : st === "failed" ? "expired" : "pending"}" style="text-transform:capitalize">${st === "verifying" ? "Awaiting verification" : esc(st)}</span>`;
  const num = (v) => (typeof v === "number" ? v.toLocaleString("en-IN") : "Unlimited");
  const pctText = (v) => (Number(v) % 1 ? Number(v).toFixed(2) : String(Number(v))) + "%";
  const quoteOf = (pl, c) => pl.pricing[pl.isFree ? "trial" : c] || {};

  function meter(label, used, lim) {
    const pct = lim ? Math.min(100, Math.round(used / lim * 100)) : 0;
    return `<div class="meter"><div class="row between" style="font-size:13px"><span>${label}</span>
      <b>${used.toLocaleString("en-IN")}${lim ? " / " + lim.toLocaleString("en-IN") : " (unlimited)"}</b></div>
      <div class="meter-bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span class="${pct >= 90 ? "hot" : ""}" style="width:${lim ? pct : 6}%"></span></div></div>`;
  }

  // ---- GST lines (subscription payments only): CGST + SGST within the state, IGST across states.
  // Works for quotes, stored payments and invoices (same field names). Older payments with no
  // split show a single GST line. ----
  function taxLines(q) {
    const pct = (v) => pctText(v);
    if (q.tax_type === "intra") return [[`CGST ${pct(q.cgst_pct)}`, money(q.cgst_amount)], [`SGST ${pct(q.sgst_pct)}`, money(q.sgst_amount)], ["Total GST", money(q.gst_amount)]];
    if (q.tax_type === "inter") return [[`IGST ${pct(q.igst_pct)}`, money(q.igst_amount)], ["Total GST", money(q.gst_amount)]];
    return [[`GST ${pct(q.gst_pct)}`, money(q.gst_amount)]];
  }
  const taxShort = (h) => h.tax_type === "intra" ? `CGST ${money(h.cgst_amount)} + SGST ${money(h.sgst_amount)}`
    : h.tax_type === "inter" ? `IGST ${money(h.igst_amount)}` : (h.gst_amount != null ? `GST ${money(h.gst_amount)}` : "");
  // ---- price block: the plan page shows ONE price, GST included. The GST breakdown is shown
  // when the merchant pays (and on the invoice), never on the plan cards. Server numbers only. ----
  function priceBlock(pl, c) {
    const q = quoteOf(pl, c);
    if (pl.isFree) return `<div class="pr">Free<small> / ${pl.durationDays}-day trial</small></div>`;
    return `<div class="pr">${money(q.base_amount)}<small> / ${c === "quarterly" ? "3 months" : "month"}</small></div>
      <div class="price-lines"><span>+ GST${q.discount_amount ? ` · after ${pctText(q.discount_pct)} discount` : ""}</span></div>`;
  }

  function planAction(pl, cur, sub) {
    const live = sub && sub.renewal_status !== "expired";
    if (cur && pl.id === cur.id) {
      return live && sub.days_left > 7
        ? `<button class="btn btn-ghost btn-block" data-renew="${pl.id}">Extend / renew</button>`
        : `<button class="btn btn-gold btn-block" data-renew="${pl.id}">Renew plan</button>`;
    }
    if (pl.isFree) {
      return sub && sub.used_free
        ? `<button class="btn btn-ghost btn-block" disabled>Trial used</button>`
        : (cur && !cur.isFree ? `<button class="btn btn-ghost btn-block" disabled>Trial for new stores</button>`
          : `<button class="btn btn-outline btn-block" data-choose="${pl.id}">Start free trial</button>`);
    }
    if (live && cur && pl.price < cur.price) {
      return `<button class="btn btn-ghost btn-block" disabled>Available after expiry</button>`;
    }
    return `<button class="btn ${pl.featured ? "btn-gold" : "btn-primary"} btn-block" data-choose="${pl.id}">${cur && pl.price > cur.price ? "Upgrade plan" : "Choose plan"}</button>`;
  }

  function termsBanner(sub) {
    const t = sub.terms || {};
    if (!t.needs_acceptance) return "";
    return `<div class="alert alert-warn terms-banner"><span><b>Merchant Terms &amp; Conditions${t.current_version ? " (version " + esc(t.current_version) + ")" : ""}</b>
      ${t.accepted_version ? "have been updated" : "have not been accepted yet"}. You need to accept them before buying or renewing a plan.</span>
      <button class="btn btn-gold btn-sm" id="reviewTerms">Review &amp; accept</button></div>`;
  }

  function render() {
    const s = Store.get();
    const m = Store.myMerchant();
    const sub = s.sub;
    if (!sub) return `<section class="page"><div class="wrap">${UI.skeleton(4)}</div></section>`;
    const cur = Store.planById(sub.plan_id);
    const [rcls, rtxt] = RENEWAL[sub.renewal_status] || RENEWAL.active;
    const plans = s.plans.slice().sort((a, b) => (a.sortOrder - b.sortOrder) || (a.price - b.price));
    const expired = sub.renewal_status === "expired";
    const maxDisc = Math.max(0, ...plans.filter((p) => !p.isFree).map((p) => p.discountPct || 0));
    const u = sub.usage || {};

    const current = `
      <div class="card card-pad sub-current ${expired ? "is-expired" : ""}">
        <div class="row between wrap-gap">
          <div><div class="eyebrow">Your current plan</div>
            <div class="sub-name">${cur ? esc(cur.name) : "No plan"} <span class="pill ${rcls}" style="vertical-align:middle">${rtxt}</span></div>
            <div class="soft">${cur ? (cur.isFree ? "Free trial" : `${money(cur.pricing.monthly ? cur.pricing.monthly.base_amount : cur.price)} / month + GST`) : "Choose a plan below to start selling."}</div></div>
          <div class="sub-dates">
            <div><span class="muted">Started</span><b>${esc(sub.start_date || "—")}</b></div>
            <div><span class="muted">${expired ? "Expired on" : "Expires on"}</span><b>${esc(sub.expiry_date || "—")}</b></div>
            <div><span class="muted">${expired ? "Status" : "Days left"}</span><b>${expired ? "Renew to continue" : (sub.days_left != null ? sub.days_left + " day" + (sub.days_left === 1 ? "" : "s") : "—")}</b></div>
          </div></div>
        ${expired ? `<div class="alert alert-danger" style="margin:14px 0 0"><span>${sub.expiry_reason === "orders"
            ? `<b>Your plan ended early: its ${sub.orders_limit ? sub.orders_limit.toLocaleString("en-IN") + "-order " : ""}limit was reached</b> (${sub.days_left > 0 ? sub.days_left + " day" + (sub.days_left === 1 ? "" : "s") + " of validity were still left" : "validity had run out too"}).`
            : sub.expiry_reason === "duration" ? `<b>Your plan reached the end of its validity.</b>` : `<b>Your plan has expired.</b>`}
            Customers can't place new orders and product editing is locked until you renew. Existing orders can still be processed.</span></div>`
          : sub.renewal_status === "expiring_soon" ? `<div class="alert alert-warn" style="margin:14px 0 0">Renew soon to avoid interruption. Renewing before expiry adds time on top of your current plan.</div>` : ""}
        <div class="rule-note">⏱ <b>How limits work:</b> a plan ends at <b>whichever comes first</b>: its validity date${sub.expiry_date ? " (" + esc(sub.expiry_date) + ")" : ""} or its total order limit${sub.orders_limit ? " (" + sub.orders_limit.toLocaleString("en-IN") + " orders)" : ""}. The monthly order limit pauses new orders until the next month. Renewing starts a fresh quota.</div>
        <div class="meters">
          ${meter("Products", u.products || 0, u.products_limit)}
          ${meter("Orders this month", u.month_orders_used || 0, u.month_orders_limit)}
          ${meter("Total orders in this plan term", u.orders_used || 0, u.orders_limit)}
          ${meter("Active delivery zones", u.zones_used || 0, u.zones_limit)}
        </div>
        ${u.zones_limit != null && u.zones_used > u.zones_limit ? `<div class="alert alert-warn" style="margin:12px 0 0">You have ${u.zones_used} active delivery zones but your plan allows ${u.zones_limit}. Your existing zones keep working, but you can't add more until you deactivate some or upgrade.</div>` : ""}
        ${u.max_order_value != null ? `<div class="muted" style="font-size:13px;margin-top:10px">Largest single order accepted: <b>${money(u.max_order_value)}</b></div>` : ""}
        <div class="terms-line">Terms &amp; Conditions: ${sub.terms && sub.terms.accepted_version
          ? `accepted (version ${esc(sub.terms.accepted_version)})${sub.terms.needs_acceptance ? ` · <b>version ${esc(sub.terms.current_version)} needs your acceptance</b>` : ""}`
          : "<b>not accepted yet</b>"} · <a href="#" id="viewTerms" class="auth-link">View</a></div>
      </div>`;

    const cards = plans.map((pl) => {
      const isCur = cur && pl.id === cur.id;
      return `<div class="plan ${pl.featured ? "featured" : ""} ${isCur ? "is-current" : ""}">
        ${pl.featured ? `<div class="ribbon">Popular</div>` : ""}
        ${isCur ? `<div class="current-tag">Current plan</div>` : ""}
        <h3>${esc(pl.name)}</h3><div class="muted" style="font-size:13px">${esc(pl.tagline || "")}</div>
        ${priceBlock(pl, cycle)}
        <ul>${pl.features.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>
        ${pl.limitations.length ? `<ul class="limits">${pl.limitations.map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : ""}
        <div style="margin-top:auto">${planAction(pl, cur, sub)}</div></div>`;
    }).join("");

    const yn = (v) => (v ? `<span class="yes">✓</span>` : `<span class="no">—</span>`);
    const row = (label, fn) => `<tr><td>${label}</td>${plans.map((p) => `<td>${fn(p)}</td>`).join("")}</tr>`;
    const compare = `<div class="card table-card table-scroll"><table class="compare">
      <thead><tr><th></th>${plans.map((p) => `<th class="${cur && p.id === cur.id ? "cur" : ""}">${esc(p.name)}</th>`).join("")}</tr></thead><tbody>
      ${row("<b>Monthly price</b> <span class='muted'>(+ GST)</span>", (p) => (p.isFree ? "Free" : `<b>${money(p.pricing.monthly.base_amount)}</b>`))}
      ${row("<b>3-month price</b> <span class='muted'>(+ GST)</span>", (p) => (p.isFree ? "Free" : `<b>${money(p.pricing.quarterly.base_amount)}</b> <span class="muted">(save ${pctText(p.pricing.quarterly.discount_pct)})</span>`))}
      ${row("Products", (p) => num(p.limits.products))}
      ${row("Orders per month", (p) => num(p.limits.orders_month))}
      ${row("Total orders (per plan term)", (p) => num(p.limits.orders))}
      ${row("Staff", (p) => num(p.limits.staff))}
      ${row("Branches", (p) => num(p.limits.branches))}
      ${row("Delivery zones", (p) => num(p.limits.zones))}
      ${row("Maximum order value", (p) => (typeof p.limits.max_order_value === "number" ? money(p.limits.max_order_value) : "Unlimited"))}
      ${row("Order status notifications", (p) => (p.permissions.status_notifications ? "Every step" : "<span class='muted'>Confirmed / cancelled only</span>"))}
      ${row("Order export (CSV)", (p) => yn(p.permissions.export_reports))}
      ${row("Priority store listing", (p) => yn(p.permissions.priority_listing))}
      </tbody></table></div>
      <p class="muted" style="font-size:12px;margin-top:8px">Staff and branch limits are part of your plan; delivery zones, products, orders and order value are enforced today.</p>`;

    const hist = s.subHistory.length ? `<div class="card table-card table-scroll"><table>
      <thead><tr><th>Date</th><th>Plan</th><th>Billing</th><th>Total paid (incl. GST)</th><th>Method</th><th>Validity</th><th>Status</th><th></th></tr></thead>
      <tbody>${s.subHistory.map((h) => {
        return `<tr><td class="nowrap">${esc(h.created_at)}</td><td class="fw800">${esc(h.plan_name)}${h.plan_version ? `<div class="muted" style="font-size:11px;font-weight:500">v${h.plan_version}</div>` : ""}</td>
        <td>${h.billing_cycle === "quarterly" ? "3 months" : h.billing_cycle === "trial" ? "Trial" : "Monthly"}</td>
        <td class="fw800">${money(h.final_amount != null ? h.final_amount : h.amount)}${taxShort(h) ? `<div class="muted" style="font-size:11px;font-weight:500">Base ${money(h.base_amount)} · ${taxShort(h)}</div>` : ""}</td>
        <td class="muted" style="text-transform:uppercase">${esc(h.method || "—")}<div style="font-size:11px;text-transform:none">${esc(h.txn_ref || "")}</div></td>
        <td class="muted nowrap">${h.start_date ? esc(h.start_date) + " → " + esc(h.end_date) : "—"}</td>
        <td>${payPill(h.status)}${h.failure_reason ? `<div class="muted" style="font-size:11px">${esc(h.failure_reason)}</div>` : ""}</td>
        <td class="right">${h.invoice_no ? `<button class="btn btn-ghost btn-sm" data-invoice="${esc(h.id)}">Invoice</button>` : ""}</td></tr>`;
      }).join("")}</tbody></table></div>`
      : `<div class="card card-pad"><div class="empty"><div class="big">🧾</div><h3>No payments yet</h3><p>Your subscription payments will be listed here.</p></div></div>`;

    return `<section class="page"><div class="wrap">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Billing</div><h2>Subscription</h2>
        <p class="soft">${m ? esc(m.name) : ""} · compare plans, upgrade or renew.</p></div></div>
      ${termsBanner(sub)}
      ${s.subHistory.some((h) => h.status === "verifying") ? `<div class="alert alert-info" style="margin-bottom:14px"><span><b>Payment awaiting verification.</b> We've received your UPI reference and will activate your plan as soon as G2V-Vaasal confirms the money. You'll get a notification.</span></div>` : ""}
      ${current}
      <div class="sec-head"><div><div class="eyebrow">Plans</div><h2>Choose what fits your store</h2></div>
        <div class="segmented" id="cycleSw" role="group" aria-label="Billing period">
          <button data-cycle="monthly" class="${cycle === "monthly" ? "active" : ""}" aria-pressed="${cycle === "monthly"}">Monthly</button>
          <button data-cycle="quarterly" class="${cycle === "quarterly" ? "active" : ""}" aria-pressed="${cycle === "quarterly"}">3 months${maxDisc ? ` · save ${pctText(maxDisc)}` : ""}</button></div></div>
      <div class="plan-grid plan-grid-4">${cards}</div>
      <p class="muted" style="font-size:12px;margin-top:10px">Prices shown are base prices; GST is added extra. The 3-month plan includes a ${maxDisc ? pctText(maxDisc) + " " : ""}discount. GST is added at payment, where you'll see the full breakdown, and on your invoice.</p>
      <div class="sec-head"><div><div class="eyebrow">Compare</div><h2>Plan comparison</h2></div></div>
      ${compare}
      <div class="sec-head"><div><div class="eyebrow">Payments</div><h2>Subscription history</h2></div></div>
      ${hist}
    </div></section>`;
  }

  // ---- purchase flow ----
  function summaryRows(q) {
    const rows = [];
    rows.push([`Plan price (${q.months} month${q.months === 1 ? "" : "s"})`, money(q.gross_amount != null ? q.gross_amount : q.base_amount)]);
    if (q.discount_amount) rows.push([`Discount ${pctText(q.discount_pct)}`, "− " + money(q.discount_amount)]);
    rows.push(["Subscription base amount", money(q.base_amount)]);
    taxLines(q).forEach((r) => rows.push(r));
    if (Math.abs(q.rounding_adjustment || 0) >= 0.005) rows.push(["Round-off", (q.rounding_adjustment < 0 ? "− " : "+ ") + money(Math.abs(q.rounding_adjustment))]);
    return rows.map(([k, v]) => `<div class="sum-row"><span>${k}</span><b>${v}</b></div>`).join("");
  }

  async function startPurchase(planId) {
    const pl = Store.planById(planId);
    const sub = Store.get().sub || {};
    const t = sub.terms || {};
    let chosen = pl.isFree ? "trial" : cycle;
    const body = UI.el(`<div>
      <div class="fw800" style="font-size:17px">${esc(pl.name)} plan <span class="muted" style="font-weight:500;font-size:12px">v${pl.version}</span></div>
      ${pl.isFree ? "" : `<div class="segmented mt12" id="buyCycle" role="group" aria-label="Billing period">
        <button type="button" data-c="monthly" class="${chosen === "monthly" ? "active" : ""}">Monthly</button>
        <button type="button" data-c="quarterly" class="${chosen === "quarterly" ? "active" : ""}">3 months</button></div>`}
      <div class="card card-pad mt12" id="buySummary" style="background:var(--green-50);border-color:var(--green-100)"></div>
      <label class="save-addr terms-check mt12"><input type="checkbox" id="buyTerms" ${t.needs_acceptance ? "" : "checked disabled"}>
        <span>I have read and accept the <a href="#" id="buyViewTerms" class="auth-link">Merchant Terms &amp; Conditions</a>${t.current_version ? " (version " + esc(t.current_version) + ")" : ""}.</span></label>
      <div class="field-err" id="buyErr" role="alert"></div></div>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-go>${pl.isFree ? "Start free trial" : "Continue to payment"}</button></div>`);
    const mod = UI.modal({ title: "Confirm your plan", body, footer: foot });
    const draw = () => {
      const q = pl.pricing[chosen] || {};
      body.querySelector("#buySummary").innerHTML = pl.isFree
        ? `<div class="sum-row"><span>${pl.durationDays}-day free trial</span><b>Free</b></div>`
        : `${summaryRows(q)}<div class="sum-row total"><span>Amount payable</span><b>${money(q.final_amount)}</b></div>
           <div class="muted" style="font-size:12px;margin-top:6px">Valid for ${q.days} days. The final amount is confirmed by our server at checkout.</div>`;
    };
    draw();
    const cs = body.querySelector("#buyCycle");
    if (cs) cs.onclick = (e) => {
      const b = e.target.closest("[data-c]"); if (!b) return;
      chosen = b.dataset.c; cycle = chosen;
      cs.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x === b)); draw();
    };
    body.querySelector("#buyViewTerms").onclick = (e) => { e.preventDefault(); TermsUI.show({}); };
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-go]").onclick = (ev) => UI.busy(ev.currentTarget, async () => {
      const err = body.querySelector("#buyErr"); err.textContent = "";
      const ticked = body.querySelector("#buyTerms").checked;
      if (t.needs_acceptance && !ticked) { err.textContent = "Please accept the Terms & Conditions to continue."; return; }
      let rec;
      try { rec = await Api.subscriptionCheckout(planId, pl.isFree ? "monthly" : chosen, { accepted: ticked, version: t.current_version }); }
      catch (e) { err.textContent = e.message || "Could not start checkout"; Store.loadSubscription().catch(() => {}); return; }
      mod.close();
      if (rec.status === "paid") {            // free plan: activated immediately
        toast(pl.name + " plan activated", "gold");
        await Store.loadSubscription();
        return;
      }
      payModal(pl, rec);
    }, "Starting…");
  }

  function payModal(pl, rec) {
    const total = rec.final_amount != null ? rec.final_amount : rec.amount;
    const body = UI.el(`<div>
      <div class="card card-pad" style="background:var(--green-50);border-color:var(--green-100)">
        <div class="fw800" style="margin-bottom:6px">${esc(rec.plan_name || pl.name)} plan · ${rec.billing_cycle === "quarterly" ? "3 months" : "1 month"}</div>
        <div class="gst-breakdown" aria-label="Payment breakdown">${summaryRows(rec)}
          <div class="sum-row total"><span>Total payable (incl. GST)</span><b>${money(total)}</b></div></div></div>
      <div class="alert alert-info mt12" id="payTestNote" style="font-size:12px">Test payment gateway: no real money is charged. Use any valid-format UPI ID (e.g. <code>store@okbank</code>) or the test card <code>4242 4242 4242 4242</code>. Card <code>4000 0000 0000 0002</code> simulates a decline.</div>
      <div class="pay-tabs mt12" role="tablist" id="payTabs">
        <button type="button" class="active" data-m="upi" role="tab">UPI</button><button type="button" data-m="card" role="tab">Card</button><button type="button" data-m="netbanking" role="tab">Net banking</button></div>
      <div id="payFields" class="mt12"></div><div class="field-err" id="payErr" role="alert"></div></div>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-pay>Pay ${money(total)}</button></div>`);
    const mod = UI.modal({ title: "Pay for subscription", body, footer: foot });
    let method = "upi", info = null;
    const payBtn = foot.querySelector("[data-pay]");
    const fields = () => {
      const isT = method === "upi_transfer";
      body.querySelector("#payTestNote").classList.toggle("hidden", isT);
      payBtn.textContent = isT ? "I've paid · Submit reference" : "Pay " + money(total);
      body.querySelector("#payFields").innerHTML = isT ? transferHtml(info, total)
        : method === "upi"
        ? `<div class="field"><label for="payUpi">UPI ID</label><input id="payUpi" placeholder="name@bank" autocomplete="off"></div>`
        : method === "card"
          ? `<div class="field"><label for="payCard">Card number</label><input id="payCard" inputmode="numeric" placeholder="4242 4242 4242 4242" maxlength="23" autocomplete="off"></div>`
          : `<p class="muted" style="font-size:13px">You'll be redirected to your bank in a live setup. In test mode, continue to simulate a successful payment.</p>`;
      const cp = body.querySelector("[data-copyupi]");
      if (cp) cp.onclick = async () => { try { await navigator.clipboard.writeText(info.upi_id); toast("UPI ID copied"); } catch (e) { toast(info.upi_id); } };
    };
    fields();
    const tabs = body.querySelector("#payTabs");
    const select = (m) => {
      method = m;
      tabs.querySelectorAll("button").forEach((x) => x.classList.toggle("active", x.dataset.m === m));
      body.querySelector("#payErr").textContent = ""; fields();
    };
    tabs.onclick = (e) => { const b = e.target.closest("[data-m]"); if (b) select(b.dataset.m); };
    // If Admin has set a UPI ID / QR, offer a real "send money" option first.
    Api.subscriptionUpiInfo(rec.id).then((i) => {
      if (!i || !i.configured || !document.body.contains(body)) return;
      info = i;
      tabs.insertAdjacentHTML("afterbegin", `<button type="button" data-m="upi_transfer" role="tab">Pay to G2V-Vaasal</button>`);
      select("upi_transfer");
    }).catch(() => {});
    foot.querySelector("[data-cancel]").onclick = mod.close;
    payBtn.onclick = (ev) => UI.busy(ev.currentTarget, async () => {
      const errEl = body.querySelector("#payErr"); errEl.textContent = "";
      if (method === "upi_transfer") {
        const utr = ((body.querySelector("#payUtr") || {}).value || "").trim();
        if (!/^[A-Za-z0-9]{10,22}$/.test(utr)) { errEl.textContent = "Enter the UPI reference / UTR number from your payment app (10-22 letters or digits)."; return; }
        try {
          await Api.subscriptionPay(rec.id, { method: "upi_transfer", utr });
          mod.close();
          toast("Reference received. Your plan starts once the payment is verified.", "gold");
          await Store.loadSubscription();
        } catch (e) { errEl.textContent = e.message || "Could not submit the reference"; }
        return;
      }
      const upi = (body.querySelector("#payUpi") || {}).value || "";
      const card = (body.querySelector("#payCard") || {}).value || "";
      if (method === "upi" && !/^[A-Za-z0-9.\-_]{2,}@[A-Za-z][A-Za-z0-9.]+$/.test(upi.trim())) { errEl.textContent = "Enter a valid UPI ID, e.g. name@bank"; return; }
      if (method === "card" && card.replace(/\D/g, "").length < 12) { errEl.textContent = "Enter a valid card number"; return; }
      try {
        await Api.subscriptionPay(rec.id, { method, upi_id: upi.trim(), card_number: card });
        mod.close();
        toast(pl.name + " plan is active", "gold");
        await Store.loadSubscription();
      } catch (e) {
        errEl.textContent = e.message || "Payment failed";
        Store.loadSubscription().catch(() => {});
      }
    }, "Processing…");
  }

  // "Send money to G2V-Vaasal": QR with the exact amount, UPI ID, deep link, then the merchant's UPI reference.
  function transferHtml(info, total) {
    if (!info) return `<div class="muted">Loading payment details…</div>`;
    const qr = info.qr_data_uri || info.qr_url;
    return `<div class="upi-pay">
      ${qr ? `<div class="qr-box"><img src="${esc(qr)}" alt="Scan this QR code with any UPI app to pay ${esc(money(total))}"></div>
        <div class="muted" style="font-size:12px;text-align:center">${info.qr_data_uri ? "Scan with any UPI app. The amount is filled in for you." : "Scan with any UPI app and enter " + esc(money(total)) + "."}</div>` : ""}
      <div style="text-align:center">Send exactly <b>${money(total)}</b>${info.payee_name ? " to <b>" + esc(info.payee_name) + "</b>" : ""}</div>
      ${info.upi_id ? `<div class="upi-id-row"><code>${esc(info.upi_id)}</code><button type="button" class="btn btn-ghost btn-sm" data-copyupi>Copy UPI ID</button>
        ${info.upi_link ? `<a class="btn btn-outline btn-sm" href="${esc(info.upi_link)}">Open UPI app</a>` : ""}</div>` : ""}
      ${info.note ? `<div class="alert alert-info" style="font-size:12px">${esc(info.note)}</div>` : ""}
      <div class="field"><label for="payUtr">UPI reference number (UTR)</label><input id="payUtr" inputmode="text" maxlength="22" autocomplete="off" placeholder="e.g. 412345678901">
        <div class="field-hint">After paying, copy the transaction / UTR number from your payment app. Your plan starts once G2V-Vaasal confirms the money.</div></div></div>`;
  }

  // ---- invoice (rendered from the values stored with the payment) ----
  async function showInvoice(id) {
    let inv;
    try { inv = await Api.subscriptionInvoice(id); }
    catch (e) { return toast(e.message || "Could not load the invoice", "err"); }
    const row = (k, v, cls) => `<div class="sum-row ${cls || ""}"><span>${k}</span><b>${v}</b></div>`;
    const body = UI.el(`<div class="sub-invoice">
      <div class="row between wrap-gap"><div><div class="fw800" style="font-size:18px">${esc(inv.seller.name)}</div><div class="muted" style="font-size:12px">${esc(inv.seller.tagline)}</div></div>
        <div style="text-align:right"><div class="fw800">TAX INVOICE</div><div class="muted" style="font-size:12px">${esc(inv.invoice_no)} · ${esc(inv.date)}</div></div></div>
      ${inv.place_of_supply ? `<div class="muted" style="font-size:12px;margin-top:8px">Place of supply: ${esc(inv.place_of_supply)} · Supplier state: ${esc(inv.supplier_state || "–")} · ${inv.tax_type === "inter" ? "IGST (inter-state)" : "CGST + SGST (intra-state)"}</div>` : ""}
      <div class="mt16"><div class="eyebrow">Billed to</div><div class="fw800">${esc(inv.merchant.name)}</div>
        <div class="muted" style="font-size:13px">${esc(inv.merchant.address || "")}${inv.merchant.gstin ? "<br>GSTIN: " + esc(inv.merchant.gstin) : ""}</div></div>
      <div class="card card-pad mt16">
        ${row(esc(inv.plan_name) + " plan · " + (inv.billing_cycle === "quarterly" ? "3 months" : inv.billing_cycle === "trial" ? "trial" : "1 month") + (inv.plan_version ? " (v" + inv.plan_version + ")" : ""), money(inv.gross_amount))}
        ${inv.discount_amount ? row("Discount " + pctText(inv.discount_pct), "− " + money(inv.discount_amount)) : ""}
        ${row("Subscription base amount", money(inv.base_amount))}
        ${taxLines(inv).map(([k, v]) => row(k, v)).join("")}
        ${Math.abs(inv.rounding_adjustment || 0) >= 0.005 ? row("Round-off", (inv.rounding_adjustment < 0 ? "− " : "+ ") + money(Math.abs(inv.rounding_adjustment))) : ""}
        ${row("Total paid", money(inv.final_amount), "total")}</div>
      <div class="muted" style="font-size:12px;margin-top:10px">Validity ${esc(inv.period.start || "—")} → ${esc(inv.period.end || "—")} · ${esc((inv.method || "").toUpperCase())} ${esc(inv.txn_ref || "")}${inv.terms_version ? " · Terms v" + esc(inv.terms_version) + " accepted" : ""}<br>
        These are the amounts charged at the time of purchase; later price or GST changes do not affect this invoice.</div></div>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-close>Close</button>
      <button class="btn btn-primary" data-pdf>${icons.download || ""} Download PDF</button></div>`);
    const mod = UI.modal({ title: "Subscription invoice", body, footer: foot });
    foot.querySelector("[data-close]").onclick = mod.close;
    foot.querySelector("[data-pdf]").onclick = (ev) => UI.busy(ev.currentTarget, async () => {
      try { UI.download(await Api.subscriptionInvoicePdf(id), inv.invoice_no + ".pdf"); }
      catch (e) { toast(e.message || "Could not download the invoice", "err"); }
    }, "Preparing…");
  }

  function bind(root) {
    const uid = Store.get().auth && Store.get().auth.email;
    if (loadedFor !== uid || !Store.get().sub || Date.now() - lastLoad > 15000) {
      loadedFor = uid; lastLoad = Date.now();
      Store.loadSubscription().catch((e) => toast(e.message || "Could not load subscription", "err"));
    }
    root.querySelectorAll("[data-choose],[data-renew]").forEach((b) => b.onclick = () => startPurchase(b.dataset.choose || b.dataset.renew));
    const sw = root.querySelector("#cycleSw");
    if (sw) sw.onclick = (e) => { const b = e.target.closest("[data-cycle]"); if (b && b.dataset.cycle !== cycle) { cycle = b.dataset.cycle; Store.set({}); } };
    const rv = root.querySelector("#reviewTerms");
    if (rv) rv.onclick = () => TermsUI.show({ acceptable: true, onAccept: () => Store.loadSubscription() });
    const vt = root.querySelector("#viewTerms");
    if (vt) vt.onclick = (e) => { e.preventDefault(); const t = (Store.get().sub || {}).terms || {}; TermsUI.show({ acceptable: !!t.needs_acceptance, onAccept: () => Store.loadSubscription() }); };
    root.querySelectorAll("[data-invoice]").forEach((b) => b.onclick = () => showInvoice(b.dataset.invoice));
  }

  return { render, bind };
})();
