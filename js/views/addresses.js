/* ============================================================
   VAASAL — Customer address management (required before browsing)
   * "addaddress": full-page add / edit form with a live PIN-code check against REAL merchant coverage
   * "addresses":   saved addresses (Home / Office / Other): select for delivery, edit, delete, set default
   Customers with no address land on the add page right after login; products are only shown for the
   selected address' PIN code (see Store.resolveAddress / guardView). All checks are repeated on the server.
   ============================================================ */

window.AddressView = (function () {
  const { icons, toast, escapeHtml: esc } = UI;
  const LABELS = ["Home", "Office", "Other"];
  const pinCache = new Map();                         // pin -> {t, data}
  async function checkPin(pin) {
    const hit = pinCache.get(pin);
    if (hit && Date.now() - hit.t < 30000) return hit.data;
    const data = await Api.pinService(pin);
    pinCache.set(pin, { t: Date.now(), data });
    return data;
  }
  const canonical = (l) => (l === "Work" ? "Office" : LABELS.includes(l) ? l : "Other");

  // ------------------------------------------------------------------ add / edit page
  function renderForm() {
    const s = Store.get(), p = s.params || {};
    const a = p.id ? Store.addressById(+p.id) : null;
    const first = !s.addresses.length;
    const v = (k, d) => esc(a ? a[k] || "" : d || "");
    return `<section class="page"><div class="wrap addr-page">
      ${first ? `<div class="alert alert-info" style="margin-top:0"><span><b>Welcome, ${esc(s.auth.name)}!</b> Add your delivery address first. We only show stores that deliver to your PIN code.</span></div>`
        : `<button type="button" class="back-link" id="adBack">← Back</button>`}
      <div class="sec-head" style="margin-top:6px"><div><div class="eyebrow">Delivery address</div><h2>${a ? "Edit address" : first ? "Add your delivery address" : "Add a new address"}</h2></div></div>
      <form class="card card-pad" id="adForm" novalidate>
        <div class="field"><label>Save as</label><div class="seg-choice" role="radiogroup" aria-label="Address type">
          ${LABELS.map((l) => `<label class="seg-opt"><input type="radio" name="label" value="${l}" ${canonical(a ? a.label : "Home") === l ? "checked" : ""}><span>${l === "Home" ? "🏠" : l === "Office" ? "🏢" : "📍"} ${l}</span></label>`).join("")}</div></div>
        <div class="settings-grid2">
          <div class="field"><label for="adName">Recipient name</label><input id="adName" value="${v("name", s.auth.name)}" maxlength="80" autocomplete="name"><div class="field-err" data-err="name"></div></div>
          <div class="field"><label for="adPhone">Mobile for delivery</label><input id="adPhone" value="${v("phone", s.auth.phone)}" inputmode="tel" autocomplete="tel"><div class="field-err" data-err="phone"></div></div>
          <div class="field"><label for="adPin">PIN code</label><input id="adPin" inputmode="numeric" maxlength="6" autocomplete="postal-code" value="${v("pincode")}" aria-describedby="pinMsg"><div class="field-err" data-err="pin"></div></div>
          <div class="field"><label for="adArea">Area / locality</label><input id="adArea" value="${v("area")}" maxlength="80" autocomplete="address-level3"><div class="field-err" data-err="area"></div></div>
        </div>
        <div id="pinMsg" class="svc-banner" role="status" aria-live="polite"></div>
        <div class="field"><label for="adLine">Street address (door no, street)</label><textarea id="adLine" rows="2" maxlength="200" autocomplete="street-address">${v("line1")}</textarea><div class="field-err" data-err="line"></div></div>
        <div class="settings-grid2">
          <div class="field"><label for="adLandmark">Landmark <span class="muted">(optional)</span></label><input id="adLandmark" value="${v("landmark")}" maxlength="80"></div>
          <div class="field"><label for="adCity">City</label><input id="adCity" value="${v("city")}" maxlength="60" autocomplete="address-level2"></div>
          <div class="field"><label for="adState">State</label><input id="adState" value="${v("state")}" maxlength="60" autocomplete="address-level1"></div>
        </div>
        <label class="check-inline"><input type="checkbox" id="adDef" ${(a && a.isDefault) || first ? "checked" : ""} ${first ? "disabled" : ""}> Make this my default address</label>
        <div class="settings-actions">${first ? "" : `<button type="button" class="btn btn-ghost" id="adCancel">Cancel</button>`}
          <button type="submit" class="btn btn-primary" id="adSave" disabled>${icons.check} ${a ? "Save changes" : first ? "Save & start shopping" : "Save address"}</button></div>
      </form></div></section>`;
  }
  function bindForm(root) {
    const s = Store.get(), p = s.params || {};
    const a = p.id ? Store.addressById(+p.id) : null;
    const back = () => Store.go(p.return || (s.addresses.length ? "addresses" : "addaddress"), {});
    const $ = (id) => root.querySelector(id);
    const err = (k, m) => { const e = root.querySelector(`[data-err="${k}"]`); if (e) e.textContent = m || ""; };
    ["#adBack", "#adCancel"].forEach((id) => { const b = $(id); if (b) b.onclick = back; });
    let ok = false, seq = 0;
    const msg = $("#pinMsg"), save = $("#adSave");
    const set = (good, text, cls) => { ok = good; msg.className = "svc-banner " + (cls || ""); msg.textContent = text; save.disabled = !good; };
    async function runCheck() {
      const pin = $("#adPin").value = $("#adPin").value.replace(/\D/g, "").slice(0, 6);
      err("pin", "");
      const my = ++seq;
      if (pin.length < 6) { set(false, pin ? "Enter all 6 digits of your PIN code" : "", ""); return; }      // never leave a stale message behind
      set(false, "Checking stores for PIN " + pin + "…", "");
      try {
        const r = await checkPin(pin);
        if (my !== seq) return;
        if (!r.valid) return set(false, r.message, "bad");
        if (r.serviceable) {
          if (!$("#adArea").value && r.area) $("#adArea").value = r.area;
          if (!$("#adCity").value && r.city) $("#adCity").value = r.city;
          if (!$("#adState").value && r.state) $("#adState").value = r.state;
          set(true, "✓ " + r.message + (r.merchants.length ? " (" + r.merchants.slice(0, 3).map((m) => m.name).join(", ") + (r.merchants.length > 3 ? "…" : "") + ")" : ""), "good");
        } else set(false, "✖ " + r.message, "bad");                                       // genuinely no merchant coverage
      } catch (e) { if (my === seq) set(false, e.message || "Could not check this PIN code", "bad"); }
    }
    $("#adPin").oninput = UI.debounce(runCheck, 250);
    if ($("#adPin").value) runCheck();
    $("#adForm").onsubmit = (ev) => {
      ev.preventDefault();
      const phone = $("#adPhone").value.trim(), line = $("#adLine").value.trim(), pin = $("#adPin").value.trim(), name = $("#adName").value.trim();
      let bad = false;
      const chk = (k, c, m) => { err(k, c ? "" : m); if (!c) bad = true; };
      chk("name", name.length >= 2, "Enter the recipient's name");
      chk("phone", UI.isPhone(phone), "Enter a valid 10-digit mobile number");
      chk("line", line.length >= 5, "Enter a complete address (door no, street)");
      chk("pin", UI.isPin(pin), "Enter a valid 6-digit PIN code");
      if (bad || !ok) return;
      UI.busy(save, async () => {
        try {
          const saved = await Store.saveAddress(a ? a.id : null, {
            label: (root.querySelector("input[name=label]:checked") || {}).value || "Home", name, phone, line1: line, area: $("#adArea").value.trim(),
            city: $("#adCity").value.trim(), state: $("#adState").value.trim(), landmark: $("#adLandmark").value.trim(), pincode: pin,
            isDefault: $("#adDef").checked || !Store.get().addresses.length, lat: a && a.pincode === pin ? a.lat : null, lng: a && a.pincode === pin ? a.lng : null });
          pinCache.clear();
          toast("Address saved", "gold");
          if (p.return === "checkout") { CustomerView.useAddressForCheckout(saved.id); return Store.go("checkout"); }
          if (!a || saved.id === Store.get().selectedAddressId) await Store.selectAddress(saved.id);   // new address: browse for it
          Store.go(Store.get().addressReady ? "shop" : "addresses", {});
        } catch (e) {
          if (e.fields) Object.entries(e.fields).forEach(([k, v]) => err(k === "line1" ? "line" : k === "pincode" ? "pin" : k, v));
          toast(e.message || "Could not save the address", "err");
        }
      }, "Saving…");
    };
  }

  // ------------------------------------------------------------------ saved addresses page
  function renderList() {
    const s = Store.get();
    const chk = s.addrCheck;
    return `<section class="page"><div class="wrap addr-page">
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">${s.auth && s.auth.name ? "Welcome, " + esc(s.auth.name.split(" ")[0]) : "My Account"}</div><h2>Delivery Address</h2>
        <p class="soft">Choose where we should deliver. You'll see the stores and products available at that address, and it is used for checkout.</p></div>
        <button class="btn btn-primary btn-sm" id="addNew">${icons.plus} Add new address</button></div>
      ${!s.addressReady ? `<div class="alert alert-warn"><span><b>${s.addresses.length ? "Select a delivery address to continue." : "Add a delivery address to continue."}</b>
        ${chk && chk.message && s.selectedAddressId ? esc(chk.message) : ""}</span></div>` : ""}
      <div class="addr-grid" id="addrGrid">${s.addresses.map(card).join("") || UI.empty("📍", "No saved addresses", "Add your first delivery address.")}</div>
      ${s.addressReady ? `<div class="settings-actions"><button class="btn btn-primary" id="goShop">Continue with ${esc((Store.selectedAddress() || {}).label ? canonical(Store.selectedAddress().label) : "this")} address →</button></div>` : ""}
    </div></section>`;
  }
  function card(a) {
    const s = Store.get(), sel = a.id === s.selectedAddressId;
    return `<article class="card card-pad addr-tile ${sel ? "is-selected" : ""}" data-aid="${a.id}">
      <div class="row between center"><b>${a.label === "Office" || a.label === "Work" ? "🏢" : a.label === "Home" ? "🏠" : "📍"} ${esc(canonical(a.label))}</b>
        <span class="chips">${a.isDefault ? `<span class="chip">Default</span>` : ""}${sel ? `<span class="chip chip-ok">Delivering here</span>` : ""}</span></div>
      <div class="fw800 mt8">${esc(a.name)}${a.phone ? ` <span class="muted" style="font-weight:500">· ${esc(a.phone)}</span>` : ""}</div>
      <div class="soft">${esc(a.line1)}${a.landmark ? " (" + esc(a.landmark) + ")" : ""}</div>
      <div class="muted" style="font-size:13px">${[a.area, a.city, a.state].filter(Boolean).map(esc).join(", ")} – ${esc(a.pincode)}</div>
      <div class="svc-chip muted" data-svc="${esc(a.pincode)}" style="font-size:12px;margin-top:6px">Checking stores…</div>
      <div class="addr-btns">
        <button class="btn ${sel ? "btn-ghost" : "btn-primary"} btn-sm" data-use="${a.id}" ${sel ? "disabled" : ""}>${sel ? "Selected" : "Deliver here"}</button>
        <button class="btn btn-ghost btn-sm" data-edit="${a.id}">${icons.edit} Edit</button>
        ${a.isDefault ? "" : `<button class="btn btn-ghost btn-sm" data-def="${a.id}">Set default</button>`}
        <button class="btn btn-danger btn-sm" data-del="${a.id}" aria-label="Delete address">${icons.trash}</button></div></article>`;
  }
  function bindList(root) {
    const s = Store.get();
    const go = (v, prm) => Store.go(v, prm || {});
    root.querySelector("#addNew").onclick = () => go("addaddress", {});
    const cont = root.querySelector("#goShop"); if (cont) cont.onclick = () => go("shop");
    // coverage chip per address (cached, one request per distinct PIN)
    [...new Set([...root.querySelectorAll("[data-svc]")].map((e) => e.dataset.svc))].forEach(async (pin) => {
      let r; try { r = await checkPin(pin); } catch (e) { r = null; }
      root.querySelectorAll(`[data-svc="${pin}"]`).forEach((el) => {
        if (!r) { el.textContent = ""; return; }
        el.className = "svc-chip " + (r.serviceable ? "good-text" : "bad-text"); el.textContent = r.serviceable ? "✓ " + r.message : "✖ " + r.message;
        const b = el.closest(".addr-tile").querySelector("[data-use]"); if (b && !r.serviceable) { b.disabled = true; b.textContent = "Not serviceable"; }
      });
    });
    root.querySelector("#addrGrid").onclick = async (e) => {
      const use = e.target.closest("[data-use]"), ed = e.target.closest("[data-edit]"), df = e.target.closest("[data-def]"), del = e.target.closest("[data-del]");
      if (use && !use.disabled) {
        UI.busy(use, async () => {
          const chk = await Store.selectAddress(+use.dataset.use);
          if (chk && chk.serviceable) { toast("Delivering to this address. Showing stores near it.", "gold"); go("shop"); }
          else toast((chk && chk.message) || "No merchants are available for this PIN code", "err");
        }, "Checking…");
      }
      if (ed) go("addaddress", { id: ed.dataset.edit });
      if (df) { try { await Store.makeDefaultAddress(+df.dataset.def); toast("Default address updated", "gold"); } catch (er) { toast(er.message, "err"); } }
      if (del) {
        const a = Store.addressById(+del.dataset.del);
        if (await UI.confirmDialog({ title: "Delete address?", danger: true, confirmText: "Delete", message: `Delete the <b>${esc(a.label)}</b> address (${esc(a.line1)})?${Store.get().addresses.length === 1 ? " You will need to add another address to keep shopping." : ""}` })) {
          try { await Store.removeAddress(a.id); pinCache.clear(); toast("Address deleted"); } catch (er) { toast(er.message || "Could not delete", "err"); }
        }
      }
    };
  }

  const renderFor = (view) => (view === "addaddress" ? renderForm() : renderList());
  const bindFor = (view, root) => (view === "addaddress" ? bindForm(root) : bindList(root));
  return { renderFor, bindFor, checkPin };
})();
