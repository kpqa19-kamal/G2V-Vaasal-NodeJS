/* ============================================================
   VAASAL — Delivery partner view
   Accept confirmed orders in your service area, update delivery
   status, manage your service PIN codes.
   ============================================================ */

window.RiderView = (function () {
  const { icons, money, toast, escapeHtml: esc, statusPill } = UI;

  function activeRider() {
    const s = Store.get();
    return Store.riderById(s.auth && s.auth.riderId) || s.riders[0];
  }

  function trackerMini(o) {
    const idx = { confirmed: 0, packing: 1, out: 2, delivered: 3 }[o.status] || 0;
    const labels = ["Confirmed", "Processing", "On the way", "Delivered"];
    return `<div class="tracker" style="margin:4px 0">${labels.map((lbl, i) => `
      <div class="node"><div class="dot ${i <= idx ? "done" : ""}" style="width:20px;height:20px;font-size:11px" title="${lbl}">${i < idx ? "✓" : i + 1}</div></div>
      ${i < 3 ? `<div class="bar ${i < idx ? "done" : ""}" style="margin-bottom:0"></div>` : ""}`).join("")}</div>`;
  }

  function orderCard(o, mode) {
    const merch = Store.merchantById(o.merchantId);
    const done = o.status === "delivered";
    const nextLabel = o.status === "packing" ? "Mark on the way" : o.status === "out" ? "Mark delivered" : "";
    const action = mode === "available"
      ? `<button class="btn btn-gold btn-sm btn-block" data-accept="${esc(o.id)}">${icons.bolt} Accept order</button>`
      : done ? `<span class="pill delivered" style="justify-content:center">Delivered ✓</span>`
        : o.status === "cancelled" ? `<span class="pill cancelled">Cancelled</span>`
          : nextLabel ? `<button class="btn btn-primary btn-sm btn-block" data-advance="${esc(o.id)}">${icons.truck} ${nextLabel}</button>` : "";
    return `
      <div class="card card-pad" style="margin-bottom:14px">
        <div class="row between center wrap-gap">
          <div><div class="fw800 order-no" style="font-size:15px">${esc(o.orderNo)} ${statusPill(o.status, "merchant")}</div>
            <div class="muted" style="font-size:13px">${esc(o.customer)} · ${o.items} items · ${money(o.total)}${o.paymentMethod === "cod" && !done ? " · <b>Collect cash</b>" : ""}</div></div>
          <div class="right muted" style="font-size:12px">${esc(o.placedAt)}</div></div>
        <div class="row" style="gap:18px;margin-top:10px;flex-wrap:wrap">
          <div style="font-size:13px"><span class="muted">Pickup</span><br><b>${merch ? esc(merch.name) : "—"}</b><br><span class="muted">${merch ? esc(merch.address || merch.area) : ""}</span></div>
          <div style="font-size:13px"><span class="muted">Drop · PIN ${esc(o.pincode || "-")}</span><br><b>${esc(o.area || "—")}</b><br><span class="muted">${esc(o.address || "")}</span></div>
          ${o.phone ? `<div style="font-size:13px"><span class="muted">Contact</span><br><a href="tel:${esc(o.phone.replace(/\s/g, ""))}"><b>${esc(o.phone)}</b></a></div>` : ""}</div>
        ${mode !== "available" ? trackerMini(o) : ""}
        <div class="mt8">${action}</div>
      </div>`;
  }

  function render() {
    const r = activeRider();
    if (!r) return `<section class="page"><div class="wrap"><div class="card card-pad"><div class="empty"><div class="big">🛵</div><h3>No delivery profile</h3><p>This account isn't linked to a delivery profile yet.</p></div></div></div></section>`;
    const mine = Store.ordersByRider(r.id);
    const active = mine.filter((o) => !["delivered", "cancelled"].includes(o.status));
    const delivered = mine.filter((o) => o.status === "delivered");
    const available = Store.availableOrders();
    const earnings = delivered.reduce((a, o) => a + Math.round(o.total * 0.08) + 15, 0);

    return `
      <section class="page"><div class="wrap">
        <div class="row between center wrap-gap">
          <div class="row center" style="gap:14px">
            <span class="avatar" style="width:52px;height:52px;border-radius:16px;background:var(--green-700);color:#fff;display:grid;place-items:center;font-weight:800;font-size:22px">${esc(r.name[0])}</span>
            <div><div class="eyebrow">Delivery Partner</div>
              <h2 class="page-title" style="margin:0">${esc(r.name)}</h2>
              <p class="soft">${esc(r.vehicle || "Vehicle not set")} · Base PIN ${esc(r.pincode || "-")} · ⭐ ${r.rating}</p></div></div>
          <label class="online-toggle"><input type="checkbox" id="onlineToggle" ${r.online ? "checked" : ""}><span class="track"></span>
            <span class="online-label">${r.online ? "Online" : "Offline"}</span></label>
        </div>

        <div class="card card-pad mt16"><div class="row between center wrap-gap">
          <div><div class="eyebrow">Your service area</div>
            <div class="chips mt8">${(r.servicePincodes.length ? r.servicePincodes : [r.pincode || "Not set"]).map((p) => `<span class="chip">${esc(p)}</span>`).join("")}</div></div>
          <button class="btn btn-ghost btn-sm" id="editArea">Edit service area</button></div></div>

        <div class="stat-grid mt24">
          <div class="stat"><div class="ico g">🚚</div><div class="v">${active.length}</div><div class="l">Active deliveries</div></div>
          <div class="stat"><div class="ico y">✅</div><div class="v">${delivered.length}</div><div class="l">Completed</div></div>
          <div class="stat"><div class="ico c">📍</div><div class="v">${available.length}</div><div class="l">Available in your area</div></div>
          <div class="stat"><div class="ico g">💰</div><div class="v">${money(earnings)}</div><div class="l">Earnings (est.)</div></div>
        </div>

        ${!r.online ? `<div class="alert alert-danger mt24"><b>You're offline.</b> Go online to accept new delivery orders.</div>` : ""}

        <div class="sec-head"><div><div class="eyebrow">Your queue</div><h2>Active deliveries</h2></div></div>
        ${active.length ? active.map((o) => orderCard(o, "active")).join("") :
          `<div class="card card-pad"><div class="empty"><div class="big">🛵</div><h3>No active deliveries</h3><p>Accept an order below to get moving.</p></div></div>`}

        <div class="sec-head"><div><div class="eyebrow">Up for grabs</div><h2>Available orders</h2>
          <p class="soft">Store-confirmed orders for PIN codes you serve.</p></div></div>
        ${r.online ? (available.length ? available.map((o) => orderCard(o, "available")).join("") :
          `<div class="card card-pad"><div class="empty"><div class="big">🎉</div><h3>All caught up</h3><p>No unassigned orders in your area right now.</p></div></div>`)
          : `<div class="card card-pad"><div class="empty"><div class="big">💤</div><h3>You're offline</h3><p>Go online to see available orders.</p></div></div>`}

        ${delivered.length ? `<div class="sec-head"><div><div class="eyebrow">History</div><h2>Completed</h2></div></div>${delivered.map((o) => orderCard(o, "active")).join("")}` : ""}
      </div></section>`;
  }

  function areaModal() {
    const r = activeRider();
    const form = UI.el(`<form novalidate>
      <div class="field"><label for="raPin">Base PIN code</label><input id="raPin" inputmode="numeric" maxlength="6" value="${esc(r.pincode || "")}"><div class="field-err" data-err="pin"></div></div>
      <div class="field"><label for="raSvc">PIN codes you serve</label><input id="raSvc" value="${esc(r.servicePincodes.join(", "))}" placeholder="600042, 600020"><div class="field-hint">Comma-separated. You only see orders delivering to these PIN codes.</div><div class="field-err" data-err="svc"></div></div>
      <div class="field"><label for="raVeh">Vehicle</label><input id="raVeh" value="${esc(r.vehicle || "")}"></div></form>`);
    const foot = UI.el(`<div style="display:flex;gap:10px"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-save>${icons.check} Save</button></div>`);
    const mod = UI.modal({ title: "Service area", body: form, footer: foot });
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => {
      const pin = form.querySelector("#raPin").value.trim();
      const svc = form.querySelector("#raSvc").value.split(/[\s,]+/).filter(Boolean);
      let bad = false;
      form.querySelector('[data-err="pin"]').textContent = UI.isPin(pin) ? "" : (bad = true, "Enter a valid 6-digit PIN code");
      form.querySelector('[data-err="svc"]').textContent = svc.every(UI.isPin) ? "" : (bad = true, "Each PIN must be 6 digits");
      if (bad) return;
      UI.busy(ev.currentTarget, async () => {
        try { await Store.updateRiderProfile({ pincode: pin, service_pincodes: svc, vehicle: form.querySelector("#raVeh").value.trim() }); toast("Service area updated", "gold"); mod.close(); }
        catch (e) { toast(e.message || "Could not save", "err"); }
      }, "Saving…");
    };
  }

  function bind(root) {
    const r = activeRider();
    if (!r) return;
    const onl = root.querySelector("#onlineToggle");
    if (onl) onl.onchange = async () => { try { await Store.toggleRiderOnline(r.id); } catch (e) { toast(e.message, "err"); } };
    const ea = root.querySelector("#editArea"); if (ea) ea.onclick = areaModal;
    root.querySelectorAll("[data-accept]").forEach((b) => b.onclick = () => UI.busy(b, async () => {
      try { await Store.assignOrder(b.dataset.accept, r.id); toast("Order accepted · now processing", "gold"); }
      catch (e) { toast(e.message || "Could not accept the order", "err"); Store.refreshOrders(); }
    }, "Accepting…"));
    root.querySelectorAll("[data-advance]").forEach((b) => b.onclick = () => UI.busy(b, async () => {
      try { await Store.advanceOrder(b.dataset.advance); toast("Status updated"); }
      catch (e) { toast(e.message || "Could not update", "err"); }
    }, "Updating…"));
  }

  return { render, bind };
})();
