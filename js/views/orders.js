/* ============================================================
   VAASAL — Shared order screens (merchant + customer)
   OrdersPage  : clickable status widgets + filtered order list
   OrderDetail : complete order view, status actions, invoice
   Deep links  : #/orders?status=confirmed   #/order/<orderNo>
   ============================================================ */

window.OrdersPage = (function () {
  const { icons, money, toast, escapeHtml: esc, statusPill, orderWidgets, countOrders } = UI;
  let q = "", pin = "", mineIds = null;      // mineIds: Set of order ids assigned to the signed-in staff member (null = all)
  // Date filter: the server filters by placed date (GET /api/orders?date_from=&date_to=)
  let dFrom = "", dTo = "", dateRows = null, dateErr = "", dateSeq = 0;
  const base = () => (dateRows || Store.get().orders);
  const iso = (d) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");

  const role = () => Store.get().auth.role;

  function filtered() {
    const s = Store.get();
    const st = (s.params && s.params.status) || "";
    let list = base().slice();
    if (st && st !== "all") list = list.filter((o) => o.status === st);
    if (pin) list = list.filter((o) => (o.pincode || "").startsWith(pin));
    if (mineIds) list = list.filter((o) => mineIds.has(o.id));
    const t = q.trim().toLowerCase();
    if (t) list = list.filter((o) => [o.orderNo, o.id, o.customer, o.phone].join(" ").toLowerCase().includes(t));
    return list;
  }

  function title(st) {
    if (!st || st === "all") return "All orders";
    return UI.statusLabel(st, role()) + " orders";
  }

  function rowsMerchant(list) {
    if (!list.length) return `<div class="empty"><div class="big">🧾</div><h3>No orders here</h3><p>Orders matching this filter will appear here.</p></div>`;
    return `<div class="card table-card table-scroll"><table>
      <thead><tr><th>Order no.</th><th>Customer</th><th>PIN</th><th>Items</th><th>Total</th><th>Payment</th><th>Status</th><th>Staff</th><th>Placed</th><th></th></tr></thead>
      <tbody>${list.map((o) => `
        <tr class="row-link" data-open="${esc(o.id)}" tabindex="0">
          <td class="fw800 nowrap">${esc(o.orderNo)}${o.deliveryMethod === "pickup" ? ` <span class="chip">🏬 Pickup</span>` : ""}</td>
          <td>${esc(o.customer)}<div class="muted" style="font-size:12px">${esc(o.phone)}</div></td>
          <td class="muted">${esc(o.pincode || "-")}</td>
          <td>${o.items}</td><td class="fw800">${money(o.total)}</td>
          <td><span class="muted" style="font-size:12px">${esc(o.payment)}</span><div>${payPill(o)}</div></td>
          <td>${statusPill(o.status, "merchant", o.deliveryMethod)}</td>
          <td class="muted">${o.staffName ? "👤 " + esc(o.staffName) : "–"}</td>
          <td class="muted nowrap">${esc(o.placedAt)}</td>
          <td class="right"><button class="btn btn-ghost btn-sm" data-open="${esc(o.id)}">View</button></td>
        </tr>`).join("")}</tbody></table></div>`;
  }
  function payPill(o) {
    const map = { paid: "active", cod: "pending", pending: "pending", failed: "expired", cancelled: "cancelled" };
    const label = { paid: "Paid", cod: "Pay on delivery", pending: "Payment pending", failed: "Failed", cancelled: "Cancelled" };
    return `<span class="pill ${map[o.paymentStatus] || "pending"}" style="font-size:11px">${label[o.paymentStatus] || o.paymentStatus}</span>`;
  }

  function cardsCustomer(list) {
    if (!list.length) {
      return `<div class="card card-pad"><div class="empty"><div class="big">📦</div><h3>No orders here</h3>
        <p>Orders with this status will appear here.</p>
        <button class="btn btn-primary mt16" data-backshop>${icons.cart} Browse groceries</button></div></div>`;
    }
    return list.map((o) => {
      const m = Store.merchantById(o.merchantId);
      return `<div class="card card-pad order-card" style="margin-bottom:14px" data-open="${esc(o.id)}" tabindex="0" role="link" aria-label="Open order ${esc(o.orderNo)}">
        <div class="row between center wrap-gap">
          <div>
            <div class="fw800 order-no">${esc(o.orderNo)} ${statusPill(o.status, "customer", o.deliveryMethod)}${o.deliveryMethod === "pickup" ? ` <span class="chip">🏬 Store pickup</span>` : ""}</div>
            <div class="muted" style="font-size:13px">${esc(o.placedAt)} · ${m ? esc(m.name) : ""} · ${o.items} item${o.items === 1 ? "" : "s"}</div>
          </div>
          <div class="right"><div class="price">${money(o.total)}</div>
            <span class="muted" style="font-size:12px">${esc(o.payment)}</span></div>
        </div>
        ${OrderDetail.tracker(o, "customer", true)}
        <div class="row wrap-gap mt8">
          <button class="btn btn-primary btn-sm" data-open="${esc(o.id)}">View details</button>
          <button class="btn btn-gold btn-sm" data-reorder="${esc(o.id)}">${icons.cart} Reorder</button>
        </div></div>`;
    }).join("");
  }

  function render() {
    const s = Store.get();
    const r = role();
    const st = (s.params && s.params.status) || "";
    const counts = countOrders(base());
    const list = filtered();
    const merchantTools = (r === "merchant" || r === "staff") ? `
      <input id="ordPin" inputmode="numeric" maxlength="6" placeholder="Filter by PIN" value="${esc(pin)}" aria-label="Filter by delivery PIN code">
      ${r === "staff" ? `<label class="chip chip-btn ${mineIds ? "on" : ""}" style="cursor:pointer"><input type="checkbox" id="ordMine" ${mineIds ? "checked" : ""} style="margin-right:6px">Assigned to me</label>` : ""}` : "";
    return `<section class="page"><div class="wrap">
      <div class="row between center wrap-gap">
        <div><div class="eyebrow">${(r === "merchant" || r === "staff") ? "Order management" : "My account"}</div>
          <h2 class="page-title">${(r === "merchant" || r === "staff") ? "Orders" : "My Orders"}</h2>
          <p class="soft">${(r === "merchant" || r === "staff") ? "Tap a count to see those orders." : "Track deliveries, view bills and reorder in one tap."}</p></div>
        ${r === "customer" ? `<button class="btn btn-ghost" data-backshop>${icons.cart} Back to shop</button>` : ""}
      </div>
      ${orderWidgets(counts, r, st || "all")}
      <div class="sec-head" style="margin-top:26px">
        <div><div class="eyebrow">${list.length} result${list.length === 1 ? "" : "s"}</div><h2 id="ordTitle">${esc(title(st))}</h2></div>
        <div class="filter-bar">
          <div class="searchbar" style="max-width:260px">${icons.search}
            <input id="ordSearch" placeholder="Search order no. or name" value="${esc(q)}" aria-label="Search orders"></div>
          ${merchantTools}
          ${st ? `<button class="btn btn-ghost btn-sm" data-clearfilter>Clear filter ✕</button>` : ""}
        </div>
      </div>
      <div class="date-filter" role="group" aria-label="Filter orders by date">
        <label>From <input type="date" id="dFrom" value="${esc(dFrom)}" max="${esc(dTo || iso(new Date()))}"></label>
        <label>To <input type="date" id="dTo" value="${esc(dTo)}" min="${esc(dFrom)}" max="${iso(new Date())}"></label>
        <span class="date-quick"><button type="button" class="chip chip-btn" data-dq="0">Today</button><button type="button" class="chip chip-btn" data-dq="7">7 days</button><button type="button" class="chip chip-btn" data-dq="30">30 days</button>
          ${dFrom || dTo ? `<button type="button" class="chip chip-btn on" data-dq="clear">Clear dates ✕</button>` : ""}</span>
        <span class="field-err" id="dateErr" role="alert">${esc(dateErr)}</span>
      </div>
      <div id="ordList">${(r === "merchant" || r === "staff") ? rowsMerchant(list) : cardsCustomer(list)}</div>
    </div></section>`;
  }

  function bindList(root) {
    root.querySelectorAll("[data-open]").forEach((el) => {
      const open = (e) => { if (e.target.closest("[data-reorder]")) return; Store.go("order", { id: el.dataset.open }); };
      el.onclick = open;
      el.onkeydown = (e) => { if (e.key === "Enter") open(e); };
    });
    root.querySelectorAll("[data-reorder]").forEach((b) => b.onclick = async (e) => {
      e.stopPropagation();
      const n = await Store.reorder(b.dataset.reorder);
      if (n > 0) { toast(n + " item" + (n === 1 ? "" : "s") + " added to cart", "gold"); CustomerView.openCart(); }
      else toast("Those items are no longer available", "err");
    });
    root.querySelectorAll("[data-backshop]").forEach((b) => b.onclick = () => Store.go("shop"));
  }

  function bind(root) {
    root.querySelectorAll("[data-widget]").forEach((w) => w.onclick = () => {
      const k = w.dataset.widget;
      Store.go("orders", k === "all" ? {} : { status: k });
    });
    const cf = root.querySelector("[data-clearfilter]");
    if (cf) cf.onclick = () => Store.go("orders", {});
    const refresh = () => {
      const list = filtered();
      const box = root.querySelector("#ordList");
      box.innerHTML = (role() === "merchant" || role() === "staff") ? rowsMerchant(list) : cardsCustomer(list);
      bindList(box);
    };
    const si = root.querySelector("#ordSearch");
    if (si) si.oninput = (e) => { q = e.target.value; refresh(); };
    const applyDates = async () => {
      dateErr = "";
      if (dFrom && dTo && dFrom > dTo) { dateErr = "“From” date can't be after “To” date"; dateRows = null; return Store.set({}); }
      if (!dFrom && !dTo) { dateRows = null; return Store.set({}); }
      const my = ++dateSeq;
      try {
        const rows = await Api.orders({ date_from: dFrom, date_to: dTo, limit: 1000 });
        if (my !== dateSeq) return;
        dateRows = rows.map(Store.normOrder);
      } catch (e) { dateErr = e.message || "Could not filter by date"; dateRows = null; }
      Store.set({});
    };
    const df = root.querySelector("#dFrom"), dt = root.querySelector("#dTo");
    if (df) df.onchange = () => { dFrom = df.value; applyDates(); };
    if (dt) dt.onchange = () => { dTo = dt.value; applyDates(); };
    root.querySelectorAll("[data-dq]").forEach((b) => b.onclick = () => {
      if (b.dataset.dq === "clear") { dFrom = dTo = ""; }
      else { const n = +b.dataset.dq, d = new Date(); dTo = iso(d); d.setDate(d.getDate() - n); dFrom = iso(d); }
      applyDates();
    });
    const mine = root.querySelector("#ordMine");
    if (mine) mine.onchange = async () => {
      if (!mine.checked) { mineIds = null; return Store.set({}); }
      try { mineIds = new Set((await Api.orders({ mine: 1 })).map((o) => o.id)); }
      catch (e) { mineIds = null; toast(e.message || "Could not load your orders", "err"); }
      Store.set({});
    };
    const pi = root.querySelector("#ordPin");
    if (pi) pi.oninput = (e) => { pin = e.target.value.replace(/\D/g, "").slice(0, 6); e.target.value = pin; refresh(); };
    bindList(root);
  }

  return { render, bind };
})();


window.OrderDetail = (function () {
  const { icons, money, toast, escapeHtml: esc, statusPill } = UI;
  let loading = {};

  const FLOW = ["placed", "confirmed", "packing", "out", "delivered"];

  // Progress tracker. `mini` = compact version used in list cards.
  function tracker(o, role, mini) {
    if (o.status === "cancelled") {
      return `<div class="cancel-note">✖ Order cancelled${o.cancelReason ? " — " + esc(o.cancelReason) : ""}</div>`;
    }
    const idx = Math.max(0, FLOW.indexOf(o.status === "pending" ? "placed" : o.status));
    return `<div class="tracker ${mini ? "mini" : ""}">${FLOW.map((k, i) => `
      <div class="node"><div class="dot ${i <= idx ? "done" : ""}">${i < idx ? "✓" : i + 1}</div>
        <div class="lbl ${i <= idx ? "done" : ""}">${esc(UI.statusLabel(k, role, o.deliveryMethod))}</div></div>
      ${i < FLOW.length - 1 ? `<div class="bar ${i < idx ? "done" : ""}"></div>` : ""}`).join("")}</div>
      ${o.status === "pending" ? `<div class="muted" style="font-size:12px;margin-top:4px">⏳ The store has put this order on hold (pending).</div>` : ""}`;
  }

  function upiLink(o, m) {
    if (!m || !m.upiId) return "";
    const p = new URLSearchParams({ pa: m.upiId, pn: m.name, am: String(o.total), cu: "INR", tn: o.orderNo });
    return "upi://pay?" + p.toString();
  }

  function render() {
    const s = Store.get();
    const r = s.auth.role;
    const id = s.params && s.params.id;
    const o = Store.orderById(id);
    const back = `<a class="back-link" href="#/orders" data-back>← ${(r === "admin" || r === "superadmin") ? "All platform orders" : (r === "merchant" || r === "staff") ? "All orders" : "My orders"}</a>`;
    if (!o) {
      return `<section class="page"><div class="wrap">${back}
        <div class="card card-pad mt16" id="orderLoading">${UI.skeleton(4)}</div></div></section>`;
    }
    const m = Store.merchantById(o.merchantId);
    const lines = (o.lines || []).map((l, i) => {
      const tax = l.tax_pct ? `${l.tax_pct}%` : "–";
      return `<tr><td>${i + 1}</td>
        <td><b>${esc(l.base_name || l.name)}</b>${l.unit ? ` <span class="muted">(${esc(l.unit)})</span>` : ""}
          ${l.ta ? `<div class="tamil muted" style="font-size:12px">${esc(l.ta)}</div>` : ""}</td>
        <td class="n">${l.qty}</td><td class="n">${money(l.price)}</td><td class="n">${tax}</td>
        <td class="n fw800">${money(l.price * l.qty)}</td></tr>`;
    }).join("");

    // payment block
    const link = upiLink(o, m);
    const needsPay = r === "customer" && !["cod", "qr"].includes(o.paymentMethod) && o.paymentStatus === "pending" && o.status !== "cancelled";
    const qrSent = o.paymentMethod === "qr" && o.paymentStatus === "pending" && o.status !== "cancelled";
    const payBlock = `
      <div class="detail-card"><h4>Payment</h4>
        <div>${esc(o.payment)}</div>
        <div class="mt8">${OrdersPageBadge(o)}</div>
        ${o.paymentRef ? `<div class="muted" style="font-size:12px">${o.paymentMethod === "qr" ? "UPI reference" : "Ref"}: ${esc(o.paymentRef)}</div>` : ""}
        ${qrSent ? `<div class="alert alert-info mt8" style="font-size:12px">${r === "merchant" ? "The customer paid by scanning your QR. Check this reference in your UPI app, then mark the payment received." : "Payment sent by QR scan. The store will confirm it once it sees the money."}</div>` : ""}
        ${needsPay && m ? `<div class="upi-box mt12">
            <div style="font-size:13px">Pay <b>${money(o.total)}</b> to <b>${esc(m.upiId)}</b></div>
            ${link ? `<a class="btn btn-primary btn-sm mt8" href="${esc(link)}">Open UPI app to pay</a>` : ""}
            <button class="btn btn-ghost btn-sm mt8" data-copyupi="${esc(m.upiId)}">Copy UPI ID</button>
            <div id="orderQr" class="mt12"></div>
            <div class="muted" style="font-size:11px;margin-top:6px">The store marks the order paid once the payment is received.</div></div>` : ""}
        ${r === "merchant" && o.paymentMethod !== "cod" && o.status !== "cancelled" ? `
          <button class="btn ${o.paymentStatus === "paid" ? "btn-ghost" : "btn-gold"} btn-sm mt12" data-paytoggle="${o.paymentStatus === "paid" ? "pending" : "paid"}">
            ${o.paymentStatus === "paid" ? "Mark as unpaid" : "Mark payment received"}</button>` : ""}
      </div>`;

    // merchant action buttons (staff with "Manage orders": same, without cancelling)
    const canManage = r === "merchant" || (r === "staff" && Store.can("orders.manage"));
    let actions = "";
    if (canManage) {
      const next = (UI.NEXT[o.status] || []).filter((n) => r === "merchant" || n !== "cancelled");
      actions = next.length ? `<div class="detail-card"><h4>Update status</h4><div class="row wrap-gap">${next.map((n) => {
        const pk = o.deliveryMethod === "pickup";
        const lbl = { confirmed: "Confirm order", pending: "Mark pending", packing: "Start processing", out: pk ? "Mark ready for pickup" : "Dispatch (out for delivery)", delivered: pk ? "Mark picked up" : "Mark completed", cancelled: "Cancel order" }[n];
        return `<button class="btn ${n === "cancelled" ? "btn-danger" : n === "pending" ? "btn-ghost" : "btn-primary"} btn-sm" data-setstatus="${n}">${lbl}</button>`;
      }).join("")}</div></div>` : "";
    } else if (r === "customer") {
      if (["placed", "pending"].includes(o.status)) {
        actions = `<div class="detail-card"><h4>Need to change something?</h4>
          <p class="muted" style="font-size:13px;margin-bottom:10px">You can cancel until the store confirms your order.</p>
          <button class="btn btn-danger btn-sm" data-setstatus="cancelled">Cancel order</button></div>`;
      }
    }

    const staffOpen = ["confirmed", "packing", "out"].includes(o.status);
    const staffBlock = r === "merchant" && (staffOpen || o.staffName) ? `
      <div class="detail-card"><h4>Store staff</h4>
        ${o.staffName ? `<div class="mb8">👤 <b>${esc(o.staffName)}</b></div>` : `<div class="muted mb8">Not assigned yet</div>`}
        ${staffOpen ? `<div class="row" style="gap:8px"><select id="staffSel" aria-label="Choose staff member" style="flex:1"><option>Loading staff…</option></select>
          <button class="btn btn-ghost btn-sm" data-assignstaff>Assign</button>${o.staffName ? `<button class="btn btn-ghost btn-sm" data-unstaff>Remove</button>` : ""}</div>
        <div class="muted" style="font-size:11px;margin-top:6px">Available after the order is confirmed. The staff member is notified.</div>` : ""}
      </div>` : (o.staffName && r === "staff" ? `<div class="detail-card"><h4>Store staff</h4>👤 ${esc(o.staffName)}</div>` : "");
    const riderBlock = canManage && !["cancelled", "delivered"].includes(o.status) && o.deliveryMethod !== "pickup" ? `
      <div class="detail-card"><h4>Delivery partner</h4>
        ${o.assignedTo ? `<div class="mb8">🛵 <b>${esc((Store.riderById(o.assignedTo) || {}).name || o.assignedTo)}</b></div>` : `<div class="muted mb8">Not assigned yet</div>`}
        <div class="row" style="gap:8px"><select id="riderSel" aria-label="Choose delivery partner" style="flex:1"><option>Loading partners…</option></select>
          <button class="btn btn-ghost btn-sm" data-assign>Assign</button></div>
        <div class="muted" style="font-size:11px;margin-top:6px">Only partners who serve PIN ${esc(o.pincode || "-")}, nearest first.</div>
      </div>` : (o.assignedTo && r !== "rider" ? `<div class="detail-card"><h4>Delivery partner</h4>🛵 ${esc((Store.riderById(o.assignedTo) || {}).name || "Assigned")}</div>` : "");

    return `<section class="page"><div class="wrap">
      ${back}
      <div class="row between center wrap-gap mt12">
        <div><div class="eyebrow">${(r === "merchant" || r === "staff") ? "Order details" : "Your order"}</div>
          <h2 class="page-title order-no">${esc(o.orderNo)}</h2>
          <div class="muted">Placed ${esc(o.placedAt)} ${m && r !== "merchant" && r !== "staff" ? "· " + esc(m.name) : ""}</div></div>
        <div style="font-size:15px">${statusPill(o.status, r, o.deliveryMethod)}</div>
      </div>
      <div class="card card-pad mt16">${tracker(o, r)}</div>

      <div class="detail-grid mt16">
        <div class="detail-main">
          <div class="card table-card table-scroll"><table class="items-table">
            <thead><tr><th>#</th><th>Product</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Tax</th><th class="n">Amount</th></tr></thead>
            <tbody>${lines || `<tr><td colspan="6" class="muted">No line items recorded for this order.</td></tr>`}</tbody></table></div>
          <div class="card card-pad mt16 totals">
            <div class="summary-row"><span>Subtotal</span><span>${money(o.subtotal)}</span></div>
            ${o.discount ? `<div class="summary-row discount"><span>Discount${o.coupon ? " (" + esc(o.coupon) + ")" : ""}</span><span>− ${money(o.discount)}</span></div>` : ""}
            ${o.preferredDiscount ? `<div class="summary-row discount preferred"><span>⭐ Preferred Customer (${CRViews.pct(o.preferredPct)})</span><span>− ${money(o.preferredDiscount)}</span></div>` : ""}
            ${o.tax ? `<div class="summary-row"><span>Taxes (GST)</span><span>${money(o.tax)}</span></div>` : ""}
            <div class="summary-row"><span>${o.deliveryMethod === "pickup" ? "Store pickup" : "Delivery charges"}</span><span>${o.delivery ? money(o.delivery) : (o.deliveryMethod === "pickup" ? "No charge" : "FREE")}</span></div>
            ${o.convenience ? `<div class="summary-row"><span>Convenience fee</span><span>${money(o.convenience)}</span></div>` : ""}
            <div class="summary-row total"><span>Total bill</span><span>${money(o.total)}</span></div>
          </div>
        </div>
        <div class="detail-side">
          <div class="detail-card"><h4>Customer</h4>
            <b>${esc(o.customer)}</b>
            <div class="muted" style="font-size:13px">📱 <a href="tel:${esc((o.customerPhone || o.phone || "").replace(/\s/g, ""))}">${esc(o.customerPhone || o.phone)}</a></div>
            ${o.customerEmail ? `<div class="muted" style="font-size:13px">✉️ ${esc(o.customerEmail)}</div>` : ""}
            <div class="eyebrow" style="margin-top:12px">${o.deliveryMethod === "pickup" ? "Store pickup" : "Delivery address"}</div>
            ${o.deliveryMethod === "pickup" ? `<div>🏬 ${esc(o.address.replace(/^Store pickup: /, ""))}${o.pincode ? " – " + esc(o.pincode) : ""}</div><div class="chip mt8">Customer collects from the store</div>` : `
            <div>${esc(o.address)}${o.landmark ? " (" + esc(o.landmark) + ")" : ""}</div>
            <div class="muted" style="font-size:13px">${[o.area, o.city, o.state].filter(Boolean).map(esc).join(", ")}${o.pincode ? " – PIN " + esc(o.pincode) : ""}</div>
            ${o.phone && o.phone !== o.customerPhone ? `<div class="muted" style="font-size:13px">Delivery contact: ${esc(o.phone)}</div>` : ""}`}</div>
          ${payBlock}
          ${r === "merchant" || r === "superadmin" ? `<div class="detail-card" id="commCard"><h4>Commission</h4><div class="muted" style="font-size:13px">Loading…</div></div>` : ""}
          ${staffBlock}
          ${riderBlock}
          ${actions}
          ${r === "superadmin" ? adminStatusCard(o) : ""}
          <div class="detail-card"><h4>Invoice</h4>${Invoice.actions(o)}</div>
          ${r === "customer" ? `<button class="btn btn-gold btn-block" data-reorder="${esc(o.id)}">${icons.cart} Reorder these items</button>` : ""}
        </div>
      </div>
      <div class="card card-pad mt16" id="orderHistoryCard">
        <div class="row between wrap-gap"><div><div class="eyebrow">Audit trail</div><h3 style="margin:0">Status history</h3></div></div>
        <div id="orderHistory" class="mt12" aria-live="polite">${UI.skeleton(1)}</div>
      </div>
    </div></section>`;
  }

  // Admin override: any status, reason required, everything is written to the audit history.
  function adminStatusCard(o) {
    const opts = Object.keys(UI.STATUS).map((k) => `<option value="${k}" ${k === o.status ? "selected" : ""}>${esc(UI.statusLabel(k, "merchant", o.deliveryMethod))}</option>`).join("");
    return `<div class="detail-card admin-status"><h4>Admin: edit order status</h4>
      <p class="muted" style="font-size:12px;margin-bottom:10px">Overrides the normal flow. Your name, the time and the reason are saved in the audit history.</p>
      <div class="field"><label for="adminStatusSel">New status</label><select id="adminStatusSel">${opts}</select></div>
      <div class="field"><label for="adminStatusReason">Reason (required)</label><textarea id="adminStatusReason" rows="2" maxlength="300" placeholder="e.g. Customer called to cancel; wrong item dispatched"></textarea>
        <div class="field-err" id="adminStatusErr" role="alert"></div></div>
      <label class="save-addr"><input type="checkbox" id="adminStatusNotify" checked> Notify the customer and the store</label>
      <button class="btn btn-primary btn-sm btn-block mt8" data-adminstatus>Save status change</button></div>`;
  }

  const ROLE_ICON = { admin: "🛡", merchant: "🏪", rider: "🛵", customer: "👤", system: "⚙" };
  function historyHtml(rows) {
    if (!rows.length) return `<div class="muted">No status changes recorded yet.</div>`;
    return `<ol class="history">${rows.slice().reverse().map((h) => `
      <li class="${h.admin_override ? "override" : ""}">
        <div class="h-main"><b>${h.from_label ? esc(h.from_label) + " → " : ""}${esc(h.to_label)}</b>
          ${h.admin_override ? `<span class="chip chip-warn">Admin override</span>` : ""}
          ${h.kind === "created" ? `<span class="chip">Created</span>` : ""}</div>
        <div class="h-meta">${ROLE_ICON[h.changed_by_role] || "•"} ${esc(h.changed_by)} · ${esc(h.changed_at)}${h.ip ? " · IP " + esc(h.ip) : ""}</div>
        ${h.reason ? `<div class="h-reason">“${esc(h.reason)}”</div>` : ""}
      </li>`).join("")}</ol>`;
  }
  async function loadHistory(root, id) {
    const box = root.querySelector("#orderHistory");
    if (!box) return;
    try { const rows = await Api.orderHistory(id); if (document.body.contains(box)) box.innerHTML = historyHtml(rows); }
    catch (e) { if (document.body.contains(box)) box.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
  }
  function OrdersPageBadge(o) {
    const map = { paid: "active", cod: "pending", pending: "pending", failed: "expired", cancelled: "cancelled" };
    const label = { paid: "Paid", cod: "Pay on delivery", pending: "Payment pending", failed: "Failed", cancelled: "Cancelled" };
    return `<span class="pill ${map[o.paymentStatus] || "pending"}">${label[o.paymentStatus] || o.paymentStatus}</span>`;
  }

  async function bind(root) {
    const s = Store.get();
    const r = s.auth.role;
    const id = s.params && s.params.id;
    const o = Store.orderById(id);
    const back = root.querySelector("[data-back]");
    if (back) back.onclick = (e) => {
      e.preventDefault();
      if ((r === "admin" || r === "superadmin")) return Store.go("dashboard", { tab: "orders" });
      Store.go("orders", (s.params && s.params.from) ? { status: s.params.from } : {});
    };

    if (!o) {
      if (!loading[id]) {
        loading[id] = true;
        Store.fetchOrder(id).catch((e) => {
          const box = root.querySelector("#orderLoading");
          if (box) box.innerHTML = `<div class="empty"><div class="big">🔍</div><h3>Order not found</h3><p>${esc(e.message || "")}</p></div>`;
        }).finally(() => { delete loading[id]; });
      }
      return;
    }

    Invoice.bind(root);
    loadHistory(root, o.id);
    const cc = root.querySelector("#commCard");
    if (cc) Api.orderCommission(o.id).then((c) => {
      if (!document.body.contains(cc)) return;
      cc.innerHTML = `<h4>Commission</h4>${!c.applies ? `<div class="muted" style="font-size:13px">No commission (order placed before commission started).</div>` : `
        <div class="kv"><span>Rate (fixed when placed)</span><b>${CRViews.pct(c.pct)}</b></div>
        <div class="kv"><span>On items after discounts</span><b>${money(c.eligible_amount)}</b></div>
        <div class="kv"><span>${c.status === "charged" ? "Charged" : c.status === "reversed" ? "Reversed" : "On completion"}</span><b>${money(c.status === "pending" ? c.estimated : c.charged)}</b></div>
        ${c.status === "charged" ? `<div class="muted" style="font-size:12px">${CRViews.pts(c.points_deducted)} points deducted${c.outstanding ? " · " + CRViews.pts(c.outstanding) + " outstanding" : ""}</div>` : ""}
        ${c.status === "pending" ? `<div class="muted" style="font-size:12px">Charged in points when the order is completed.</div>` : ""}`}`;
    }).catch(() => { if (document.body.contains(cc)) cc.remove(); });
    const qrBox = root.querySelector("#orderQr");
    if (qrBox) Api.orderPayInfo(o.id).then((i) => {
      if (!i.configured || !document.body.contains(qrBox)) return;
      const img = i.qr_data_uri || i.qr_url;
      qrBox.innerHTML = (img ? `<div class="qr-box"><img src="${esc(img)}" alt="Scan with any UPI app to pay ${esc(money(o.total))}"></div>
        <div class="muted" style="font-size:12px;text-align:center">${i.qr_data_uri ? "Scan with any UPI app. The amount is filled in." : "Scan with any UPI app and pay " + esc(money(o.total)) + "."}</div>` : "")
        + (i.note ? `<div class="alert alert-info" style="font-size:12px;margin-top:8px">${esc(i.note)}</div>` : "");
    }).catch(() => {});
    const as = root.querySelector("[data-adminstatus]");
    if (as) as.onclick = () => {
      const st = root.querySelector("#adminStatusSel").value, reason = root.querySelector("#adminStatusReason").value.trim();
      const err = root.querySelector("#adminStatusErr"); err.textContent = "";
      if (st === o.status) { err.textContent = "Choose a different status."; return; }
      if (reason.length < 5) { err.textContent = "Please give a reason (at least 5 characters)."; return; }
      UI.busy(as, async () => {
        try {
          await Store.adminSetOrderStatus(o.id, st, reason, root.querySelector("#adminStatusNotify").checked);
          toast("Status changed to " + UI.statusLabel(st, "merchant", o.deliveryMethod).toLowerCase(), "gold");
        } catch (e) { err.textContent = e.message || "Could not update the order"; }
      }, "Saving…");
    };
    root.querySelectorAll("[data-copyupi]").forEach((b) => b.onclick = async () => {
      try { await navigator.clipboard.writeText(b.dataset.copyupi); toast("UPI ID copied"); } catch (e) { toast(b.dataset.copyupi); }
    });
    root.querySelectorAll("[data-setstatus]").forEach((b) => b.onclick = async () => {
      const st = b.dataset.setstatus;
      if (st === "cancelled") {
        const ok = await UI.confirmDialog({ title: "Cancel this order?", danger: true, confirmText: "Yes, cancel order",
          message: `Order <b>${esc(o.orderNo)}</b> will be cancelled and stock restored. ${r === "merchant" ? "The customer will be notified." : ""} This can't be undone.` });
        if (!ok) return;
      }
      UI.busy(b, async () => {
        try { await Store.setOrderStatus(o.id, st); toast("Order " + UI.statusLabel(st, r, o.deliveryMethod).toLowerCase(), st === "cancelled" ? undefined : "gold"); loadHistory(root, o.id); }
        catch (e) { toast(e.message || "Could not update the order", "err"); }
      }, "Updating…");
    });
    const pt = root.querySelector("[data-paytoggle]");
    if (pt) pt.onclick = () => UI.busy(pt, async () => {
      try { await Store.setPayment(o.id, pt.dataset.paytoggle); toast("Payment status updated", "gold"); }
      catch (e) { toast(e.message || "Could not update payment", "err"); }
    });
    const ro = root.querySelector("[data-reorder]");
    if (ro) ro.onclick = async () => {
      const n = await Store.reorder(o.id);
      if (n > 0) { toast("Items added to cart", "gold"); CustomerView.openCart(); } else toast("Those items are no longer available", "err");
    };

    // merchant: store staff assignment (after confirmation)
    const ssel = root.querySelector("#staffSel");
    if (ssel) {
      try {
        const res = await Api.myStaff();
        const list = (res.staff || []).filter((x) => (x.status || "active") === "active");
        if (!document.body.contains(ssel)) return;
        ssel.innerHTML = list.length
          ? list.map((x) => `<option value="${x.id}" ${x.id === o.staffId ? "selected" : ""}>${esc(x.name)}</option>`).join("")
          : `<option value="">No active staff. Add staff under Staff.</option>`;
        ssel.disabled = !list.length;
      } catch (e) { ssel.innerHTML = `<option value="">Could not load staff</option>`; }
      const sb = root.querySelector("[data-assignstaff]");
      if (sb) sb.onclick = () => {
        if (!ssel.value) return toast("Choose a staff member", "err");
        UI.busy(sb, async () => {
          try { await Store.assignStaff(o.id, +ssel.value); toast("Staff assigned", "gold"); }
          catch (e) { toast(e.message || "Could not assign staff", "err"); }
        }, "Assigning…");
      };
      const ub = root.querySelector("[data-unstaff]");
      if (ub) ub.onclick = () => UI.busy(ub, async () => {
        try { await Store.assignStaff(o.id, null); toast("Staff removed"); }
        catch (e) { toast(e.message || "Could not remove staff", "err"); }
      }, "Removing…");
    }
    // merchant: delivery partner assignment
    const sel = root.querySelector("#riderSel");
    if (sel) {
      try {
        const riders = await Api.orderRiders(o.id);
        if (!document.body.contains(sel)) return;
        sel.innerHTML = riders.length
          ? riders.map((x) => `<option value="${esc(x.id)}" ${x.id === o.assignedTo ? "selected" : ""}>${esc(x.name)} · ${x.online ? "online" : "offline"}${x.distance_km != null ? " · " + x.distance_km + " km" : ""}</option>`).join("")
          : `<option value="">No partner serves this PIN</option>`;
        sel.disabled = !riders.length;
      } catch (e) { sel.innerHTML = `<option value="">Could not load partners</option>`; }
      const ab = root.querySelector("[data-assign]");
      if (ab) ab.onclick = () => {
        if (!sel.value) return toast("Choose a delivery partner", "err");
        UI.busy(ab, async () => {
          try { await Store.assignOrder(o.id, sel.value); toast("Delivery partner assigned", "gold"); }
          catch (e) { toast(e.message || "Could not assign", "err"); }
        }, "Assigning…");
      };
    }
  }

  return { render, bind, tracker };
})();
