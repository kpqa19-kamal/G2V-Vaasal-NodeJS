/* ============================================================
   VAASAL — Master Product Catalogue UI (shared)
   * Admin / Super Admin: browse, search, filter, add, edit, delete master products;
     manage categories and subcategories.
   * Merchant: "Import from Master Catalogue" (search, multi-select, bulk import,
     set own price + stock). Master records are read-only for merchants.
   Every action is also enforced by the server; the UI only hides what a role cannot do.
   ============================================================ */

window.CatalogUI = (function () {
  const { icons, money, modal, toast, escapeHtml: esc } = UI;

  const cats = () => Store.categories();
  const catById = (id) => cats().find((c) => c.id === +id);
  const catOptions = (sel, allLabel) =>
    (allLabel ? `<option value="">${esc(allLabel)}</option>` : "") +
    cats().map((c) => `<option value="${c.id}" ${+sel === c.id ? "selected" : ""}>${esc(c.emoji || "")} ${esc(c.name)}${c.active === false ? " (inactive)" : ""}</option>`).join("");
  const subOptions = (catId, sel, allLabel) => {
    const c = catById(catId);
    return (allLabel ? `<option value="">${esc(allLabel)}</option>` : "") +
      (c ? c.subcategories : []).map((s) => `<option value="${s.id}" ${+sel === s.id ? "selected" : ""}>${esc(s.name)}</option>`).join("");
  };
  const thumb = (mp, cls) => mp.image_url
    ? `<img class="${cls || "pimg-s"}" src="${esc(mp.image_url)}" alt="${esc(mp.name)}" loading="lazy">`
    : `<span class="${cls ? cls + "-emoji" : "pimg-s-emoji"}" aria-hidden="true">${esc(mp.emoji || "🛒")}</span>`;
  const setErr = (root, k, msg) => { const e = root.querySelector(`[data-err="${k}"]`); if (e) e.textContent = msg || ""; };

  // ===================================================================
  // Master catalogue panel (Admin / Super Admin)
  // ===================================================================
  const mc = { q: "", cat: "", sub: "", brand: "", sort: "name", inactive: false, page: 1, meta: null, items: [] };

  function masterPanel() {
    const manage = Store.can("catalog.manage");
    return `
      <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Central catalogue</div><h2>Master Product Catalogue</h2>
        <p class="soft">Products merchants can import into their own store. Merchants set their own price and stock and can never edit these records.</p></div>
        ${manage ? `<button class="btn btn-primary btn-sm" id="mcAdd">${icons.plus} Add master product</button>` : ""}</div>
      <div class="prod-tools">
        <div class="searchbar prod-search">${icons.search}
          <input id="mcSearch" type="search" placeholder="Search name, Tamil name, brand, SKU…" value="${esc(mc.q)}" aria-label="Search master products" autocomplete="off"></div>
        <select id="mcCat" aria-label="Filter by category">${catOptions(mc.cat, "All categories")}</select>
        <select id="mcSub" aria-label="Filter by subcategory">${subOptions(mc.cat, mc.sub, "All subcategories")}</select>
        <select id="mcBrand" aria-label="Filter by brand"><option value="">All brands</option></select>
        <select id="mcSort" aria-label="Sort by">${SORTS.map(([v, l]) => `<option value="${v}" ${mc.sort === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        <label class="check-inline"><input type="checkbox" id="mcInactive" ${mc.inactive ? "checked" : ""}> Show inactive</label>
        ${ProductList.toggle()}
      </div>
      <div id="mcBody" aria-live="polite">${UI.skeleton(4)}</div>`;
  }

  async function loadMaster(root) {
    const box = root.querySelector("#mcBody");
    if (!box) return;
    try {
      const r = await Api.masterProducts({ q: mc.q, category_id: mc.cat, subcategory_id: mc.sub, brand: mc.brand, sort: mc.sort,
        include_inactive: mc.inactive ? "true" : "", page: mc.page, page_size: 15 });
      if (!document.body.contains(box)) return;
      mc.meta = r; mc.items = r.items; mc.page = r.page;
      box.innerHTML = masterTable(r);
    } catch (e) { box.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
  }

  function masterTable(r) {
    const manage = Store.can("catalog.manage");
    if (!r.items.length) return UI.empty("📚", "No master products found", "Try a different search or filter" + (manage ? ", or add a new master product." : "."));
    if (ProductList.mode() === "grid") {
      return ProductList.container("", r.items.map((p) => ProductList.card({
        id: p.id, image: p.image_url, emoji: p.emoji, name: p.name, sub: p.ta, brand: p.brand, desc: p.description, out: !p.active, badge: p.active ? "" : "Inactive",
        meta: `<code>${esc(p.sku)}</code> · ${esc(p.category_name || "–")}${p.subcategory ? " › " + esc(p.subcategory) : ""} · ${esc(p.unit)}${p.tax_pct ? " · GST " + p.tax_pct + "%" : ""}`,
        price: p.suggested_price ? `<span class="muted">Suggested ${money(p.suggested_price)}</span>` : "",
        action: manage ? `<div class="pi-actions"><button class="btn btn-ghost btn-sm" data-mcedit="${p.id}" aria-label="Edit ${esc(p.name)}">${icons.edit} <span class="hide-sm">Edit</span></button>
          <button class="btn btn-danger btn-sm" data-mcdel="${p.id}" aria-label="Delete ${esc(p.name)}">${icons.trash}</button></div>` : "" })).join("")) + UI.pager(r);
    }
    return `<div class="card table-card table-scroll"><table class="table-stack">
      <thead><tr><th>Image</th><th>SKU</th><th>Product</th><th>Brand</th><th>Category</th><th>Unit</th><th>Tax</th><th>Status</th>${manage ? `<th class="right">Actions</th>` : ""}</tr></thead>
      <tbody>${r.items.map((p) => `<tr>
        <td data-label="Image"><span class="pthumb">${thumb(p)}</span></td>
        <td data-label="SKU" class="nowrap"><code>${esc(p.sku)}</code></td>
        <td data-label="Product" class="fw800">${esc(p.name)}<div class="tamil muted" style="font-weight:500">${esc(p.ta)}</div></td>
        <td data-label="Brand">${esc(p.brand || "–")}</td>
        <td data-label="Category">${esc(p.category_name || "–")}${p.subcategory ? `<div class="muted" style="font-size:12px">${esc(p.subcategory)}</div>` : ""}</td>
        <td data-label="Unit">${esc(p.unit)}</td>
        <td data-label="Tax">${p.tax_pct ? p.tax_pct + "%" : "–"}</td>
        <td data-label="Status"><span class="pill ${p.active ? "active" : "expired"}">${p.active ? "Active" : "Inactive"}</span></td>
        ${manage ? `<td data-label="Actions" class="right nowrap">
          <button class="btn btn-ghost btn-sm" data-mcedit="${p.id}" aria-label="Edit ${esc(p.name)}">${icons.edit}</button>
          <button class="btn btn-danger btn-sm" data-mcdel="${p.id}" aria-label="Delete ${esc(p.name)}">${icons.trash}</button></td>` : ""}
      </tr>`).join("")}</tbody></table></div>${UI.pager(r)}`;
  }

  function bindMaster(root) {
    const reload = () => loadMaster(root);
    const search = root.querySelector("#mcSearch");
    if (search) search.oninput = UI.debounce(() => { mc.q = search.value.trim(); mc.page = 1; reload(); }, 300);
    const catSel = root.querySelector("#mcCat"), subSel = root.querySelector("#mcSub"), brandSel = root.querySelector("#mcBrand");
    if (catSel) catSel.onchange = () => {
      mc.cat = catSel.value; mc.sub = ""; mc.page = 1;
      subSel.innerHTML = subOptions(mc.cat, "", "All subcategories"); reload();
    };
    if (subSel) subSel.onchange = () => { mc.sub = subSel.value; mc.page = 1; reload(); };
    if (brandSel) {
      Api.masterBrands().then((bs) => {
        brandSel.innerHTML = `<option value="">All brands</option>` + bs.map((b) => `<option ${b === mc.brand ? "selected" : ""}>${esc(b)}</option>`).join("");
      }).catch(() => {});
      brandSel.onchange = () => { mc.brand = brandSel.value; mc.page = 1; reload(); };
    }
    const sortSel = root.querySelector("#mcSort");
    if (sortSel) sortSel.onchange = () => { mc.sort = sortSel.value; mc.page = 1; reload(); };
    ProductList.bindToggle(root, () => { const b = root.querySelector("#mcBody"); if (b && mc.meta) b.innerHTML = masterTable(mc.meta); });   // redraw from the loaded page: no new request
    const ina = root.querySelector("#mcInactive");
    if (ina) ina.onchange = () => { mc.inactive = ina.checked; mc.page = 1; reload(); };
    const add = root.querySelector("#mcAdd");
    if (add) add.onclick = () => masterForm(null, reload);
    const body = root.querySelector("#mcBody");
    if (body) body.onclick = async (e) => {
      const pg = e.target.closest("[data-page]"), ed = e.target.closest("[data-mcedit]"), del = e.target.closest("[data-mcdel]");
      if (pg && !pg.disabled) { mc.page = +pg.dataset.page; reload(); }
      if (ed) masterForm(mc.items.find((x) => x.id === +ed.dataset.mcedit), reload);
      if (del) {
        const p = mc.items.find((x) => x.id === +del.dataset.mcdel);
        const ok = await UI.confirmDialog({ title: "Delete master product?", danger: true, confirmText: "Delete",
          message: `Delete <b>${esc(p.name)}</b> (${esc(p.sku)}) from the Master Catalogue? Merchants who already imported it keep their own copy; only the link is removed.` });
        if (!ok) return;
        try {
          const r = await Api.deleteMasterProduct(p.id);
          toast(r.detached_store_products ? `Deleted. ${r.detached_store_products} store copy(ies) kept.` : "Master product deleted");
          reload();
        } catch (er) { toast(er.message || "Could not delete", "err"); }
      }
    };
    reload();
  }

  // ---------------------------------------------------------------- master product form
  function masterForm(p, onSaved) {
    let imageUrl = p ? p.image_url : "";
    const form = UI.el(`<form novalidate class="form-grid">
      <div class="field"><label for="mfName">Product name (English)</label>
        <input id="mfName" name="name" maxlength="80" value="${p ? esc(p.name) : ""}" required autocomplete="off"><div class="field-err" data-err="name"></div></div>
      <div class="field"><label for="mfTa">Tamil name <span class="muted" style="font-weight:500">(auto-filled if empty)</span></label>
        <div class="row" style="gap:8px"><input id="mfTa" name="ta" class="tamil" style="flex:1" maxlength="120" value="${p ? esc(p.ta) : ""}">
          <button type="button" class="btn btn-ghost btn-sm" id="mfTr">↻ Translate</button></div><div class="field-err" data-err="ta"></div></div>
      <div class="field-row">
        <div class="field"><label for="mfSku">SKU / product code</label><input id="mfSku" name="sku" maxlength="30" value="${p ? esc(p.sku) : ""}" placeholder="Auto-generated if empty" style="text-transform:uppercase">
          <div class="field-err" data-err="sku"></div></div>
        <div class="field"><label for="mfBrand">Brand</label><input id="mfBrand" name="brand" maxlength="60" value="${p ? esc(p.brand) : ""}"><div class="field-err" data-err="brand"></div></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="mfCat">Category</label><select id="mfCat" name="category_id" required>${catOptions(p ? p.category_id : (cats()[0] || {}).id)}</select>
          <div class="field-err" data-err="category_id"></div></div>
        <div class="field"><label for="mfSub">Subcategory</label><select id="mfSub" name="subcategory_id"></select></div>
      </div>
      <div class="field-row">
        <div class="field"><label for="mfUnit">Unit of measurement</label><input id="mfUnit" name="unit" maxlength="20" placeholder="e.g. 1 kg, 500 ml, 1 pc" value="${p ? esc(p.unit) : ""}" required>
          <div class="field-err" data-err="unit"></div></div>
        <div class="field"><label for="mfTax">Tax (GST %) on this item</label><select id="mfTax" name="tax_pct">
          ${[0, 5, 12, 18, 28].map((t) => `<option value="${t}" ${p && p.tax_pct === t ? "selected" : ""}>${t === 0 ? "No tax" : t + "%"}</option>`).join("")}</select>
          <div class="field-hint">Applied to the merchant's customer orders. Not related to subscription GST.</div></div>
      </div>
      <div class="field"><label for="mfDesc">Description</label><textarea id="mfDesc" name="description" rows="3" maxlength="1000">${p ? esc(p.description) : ""}</textarea>
        <div class="field-err" data-err="description"></div></div>
      <div class="field-row">
        <div class="field"><label for="mfPrice">Suggested price (₹, optional)</label><input id="mfPrice" name="suggested_price" type="number" min="1" step="1" value="${p && p.suggested_price ? p.suggested_price : ""}">
          <div class="field-hint">A hint shown to merchants. They set their own price.</div><div class="field-err" data-err="suggested_price"></div></div>
        <div class="field"><label for="mfEmoji">Emoji / icon</label><input id="mfEmoji" name="emoji" maxlength="4" value="${p ? esc(p.emoji) : "🛒"}"></div>
      </div>
      <div class="field"><label for="mfKw">Search keywords</label><input id="mfKw" name="keywords" value="${p ? esc(p.keywords) : ""}" placeholder="aliases, use-cases"></div>
      <div class="field"><label>Product image</label>
        <div class="row center" style="gap:12px"><div class="img-prev" id="mfPrev"></div>
          <div><input type="file" id="mfFile" accept="image/png,image/jpeg,image/webp" aria-label="Upload product image">
            <button type="button" class="btn btn-ghost btn-sm hidden" id="mfImgRm">Remove image</button></div></div></div>
      <label class="check-inline"><input type="checkbox" name="active" ${!p || p.active ? "checked" : ""}> Active (visible to merchants)</label>
    </form>`);
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-cancel>Cancel</button>
      <button class="btn btn-primary" data-save>${icons.check} ${p ? "Save changes" : "Add product"}</button></div>`);
    const mod = modal({ title: p ? "Edit master product" : "Add master product", body: form, footer: foot });
    const $ = (q) => form.querySelector(q);
    const fillSubs = (sel) => { $("#mfSub").innerHTML = subOptions($("#mfCat").value, sel, "None"); };
    fillSubs(p ? p.subcategory_id : "");
    $("#mfCat").onchange = () => fillSubs("");
    const prev = () => {
      $("#mfPrev").innerHTML = imageUrl ? `<img src="${esc(imageUrl)}" alt="Preview">` : `<span>${esc($("#mfEmoji").value || "🛒")}</span>`;
      $("#mfImgRm").classList.toggle("hidden", !imageUrl);
    };
    prev(); $("#mfEmoji").oninput = prev;
    $("#mfFile").onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try { const r = await Api.upload({ kind: "product", data_url: await UI.readImage(f, 800) }); imageUrl = r.url; prev(); }
      catch (err) { toast(err.message || "Image upload failed", "err"); }
      e.target.value = "";
    };
    $("#mfImgRm").onclick = () => { imageUrl = ""; prev(); };
    $("#mfTr").onclick = async () => {
      const t = $("#mfName").value.trim(); if (t.length < 2) return setErr(form, "name", "Enter the English name first");
      try { $("#mfTa").value = (await Api.translate(t)).tamil; setErr(form, "ta", ""); } catch (e) { toast(e.message || "Could not translate", "err"); }
    };
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-save]").onclick = (ev) => {
      const fd = new FormData(form);
      const name = (fd.get("name") || "").trim(), unit = (fd.get("unit") || "").trim();
      ["name", "unit", "category_id"].forEach((k) => setErr(form, k, ""));
      let bad = false;
      if (name.length < 2) { setErr(form, "name", "Enter the product name (2 to 80 characters)"); bad = true; }
      if (!unit) { setErr(form, "unit", "Enter the unit of measurement"); bad = true; }
      if (!fd.get("category_id")) { setErr(form, "category_id", "Choose a category"); bad = true; }
      if (bad) return;
      const body = {
        name, ta: (fd.get("ta") || "").trim(), sku: (fd.get("sku") || "").trim().toUpperCase(), brand: (fd.get("brand") || "").trim(),
        description: (fd.get("description") || "").trim(), category_id: +fd.get("category_id"),
        subcategory_id: fd.get("subcategory_id") ? +fd.get("subcategory_id") : null, unit, tax_pct: +fd.get("tax_pct"),
        image_url: imageUrl, emoji: fd.get("emoji") || "🛒", keywords: (fd.get("keywords") || "").trim(),
        suggested_price: fd.get("suggested_price") ? +fd.get("suggested_price") : null, active: !!fd.get("active"),
      };
      UI.busy(ev.currentTarget, async () => {
        try {
          if (p) await Api.updateMasterProduct(p.id, body); else await Api.createMasterProduct(body);
          toast(p ? "Master product updated" : "Master product added", "gold");
          mod.close(); if (onSaved) onSaved();
        } catch (err) {
          if (err.fields) Object.entries(err.fields).forEach(([k, v]) => setErr(form, k, v));
          toast(err.message || "Could not save", "err");
        }
      }, "Saving…");
    };
  }

  // ===================================================================
  // Categories & subcategories panel
  // ===================================================================
  async function categoriesPanel(root) {
    const manage = Store.can("categories.manage");
    let list = [];
    const draw = () => {
      root.innerHTML = `
        <div class="sec-head" style="margin-top:0"><div><div class="eyebrow">Taxonomy</div><h2>Categories &amp; subcategories</h2>
          <p class="soft">Used by the shop, merchant products and the Master Catalogue.</p></div>
          ${manage ? `<button class="btn btn-primary btn-sm" id="catAdd">${icons.plus} Add category</button>` : ""}</div>
        ${list.length ? `<div class="cat-grid">${list.map((c) => `
          <article class="card card-pad cat-card ${c.active ? "" : "is-off"}">
            <div class="row between center"><div class="fw800">${esc(c.emoji)} ${esc(c.name)} ${c.ta ? `<span class="tamil muted">· ${esc(c.ta)}</span>` : ""}</div>
              ${manage ? `<div class="nowrap"><button class="btn btn-ghost btn-sm" data-cedit="${c.id}" aria-label="Edit ${esc(c.name)}">${icons.edit}</button>
                <button class="btn btn-danger btn-sm" data-cdel="${c.id}" aria-label="Delete ${esc(c.name)}">${icons.trash}</button></div>` : ""}</div>
            <div class="muted" style="font-size:12px">${esc(c.code)} · ${c.active ? "Active" : "Inactive"}</div>
            <div class="chips mt8">${c.subcategories.map((s) => `<span class="chip ${s.active ? "" : "chip-off"}">${esc(s.name)}
              ${manage ? `<button class="chip-x" data-sedit="${s.id}" aria-label="Edit ${esc(s.name)}">✎</button><button class="chip-x" data-sdel="${s.id}" aria-label="Delete ${esc(s.name)}">×</button>` : ""}</span>`).join("") || `<span class="muted" style="font-size:12px">No subcategories</span>`}</div>
            ${manage ? `<button class="btn btn-ghost btn-sm mt12" data-sadd="${c.id}">${icons.plus} Subcategory</button>` : ""}
          </article>`).join("")}</div>` : UI.empty("🗂️", "No categories yet", "")}`;
      bindCats();
    };
    const reload = async () => { list = await Api.categories({ include_inactive: "true" }); await Store.refreshCategories(); draw(); };
    const nameDialog = ({ title, fields, onSave }) => {
      const form = UI.el(`<form novalidate>${fields.map((f) => `
        <div class="field"><label for="nd_${f.name}">${f.label}</label>
          ${f.type === "check" ? `<label class="check-inline"><input type="checkbox" id="nd_${f.name}" name="${f.name}" ${f.value ? "checked" : ""}> ${f.text}</label>`
            : `<input id="nd_${f.name}" name="${f.name}" value="${esc(f.value || "")}" maxlength="${f.max || 60}" ${f.required ? "required" : ""}>`}
          <div class="field-err" data-err="${f.name}"></div></div>`).join("")}</form>`);
      const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-primary" data-save>Save</button></div>`);
      const mod = modal({ title, body: form, footer: foot });
      foot.querySelector("[data-cancel]").onclick = mod.close;
      foot.querySelector("[data-save]").onclick = (ev) => {
        const fd = new FormData(form); const data = {};
        fields.forEach((f) => { data[f.name] = f.type === "check" ? !!fd.get(f.name) : (fd.get(f.name) || "").trim(); });
        if (data.name !== undefined && data.name.length < 2) return setErr(form, "name", "Enter at least 2 characters");
        UI.busy(ev.currentTarget, async () => {
          try { await onSave(data); mod.close(); await reload(); toast("Saved", "gold"); }
          catch (e) { if (e.fields) Object.entries(e.fields).forEach(([k, v]) => setErr(form, k, v)); toast(e.message || "Could not save", "err"); }
        }, "Saving…");
      };
    };
    function bindCats() {
      const add = root.querySelector("#catAdd");
      if (add) add.onclick = () => nameDialog({ title: "Add category", fields: [
        { name: "name", label: "Name (English)", required: true, max: 40 }, { name: "ta", label: "Tamil name", max: 60 }, { name: "emoji", label: "Emoji", value: "🛒", max: 4 }],
        onSave: (d) => Api.createCategory(d) });
      root.querySelectorAll("[data-cedit]").forEach((b) => b.onclick = () => {
        const c = list.find((x) => x.id === +b.dataset.cedit);
        nameDialog({ title: "Edit category", fields: [
          { name: "name", label: "Name (English)", value: c.name, required: true, max: 40 }, { name: "ta", label: "Tamil name", value: c.ta, max: 60 },
          { name: "emoji", label: "Emoji", value: c.emoji, max: 4 }, { name: "active", label: "Visibility", type: "check", value: c.active, text: "Active" }],
          onSave: (d) => Api.updateCategory(c.id, Object.assign({ sort_order: c.sort_order }, d)) });
      });
      root.querySelectorAll("[data-cdel]").forEach((b) => b.onclick = async () => {
        const c = list.find((x) => x.id === +b.dataset.cdel);
        if (!await UI.confirmDialog({ title: "Delete category?", danger: true, confirmText: "Delete", message: `Delete <b>${esc(c.name)}</b> and its subcategories? Categories that products use can't be deleted; deactivate them instead.` })) return;
        try { await Api.deleteCategory(c.id); toast("Category deleted"); await reload(); } catch (e) { toast(e.message || "Could not delete", "err"); }
      });
      root.querySelectorAll("[data-sadd]").forEach((b) => b.onclick = () => nameDialog({ title: "Add subcategory",
        fields: [{ name: "name", label: "Name", required: true, max: 40 }], onSave: (d) => Api.createSubcategory(+b.dataset.sadd, d) }));
      root.querySelectorAll("[data-sedit]").forEach((b) => b.onclick = () => {
        let s; list.forEach((c) => c.subcategories.forEach((x) => { if (x.id === +b.dataset.sedit) s = x; }));
        nameDialog({ title: "Edit subcategory", fields: [{ name: "name", label: "Name", value: s.name, required: true, max: 40 },
          { name: "active", label: "Visibility", type: "check", value: s.active, text: "Active" }], onSave: (d) => Api.updateSubcategory(s.id, d) });
      });
      root.querySelectorAll("[data-sdel]").forEach((b) => b.onclick = async () => {
        if (!await UI.confirmDialog({ title: "Delete subcategory?", danger: true, confirmText: "Delete", message: "Delete this subcategory?" })) return;
        try { await Api.deleteSubcategory(+b.dataset.sdel); toast("Subcategory deleted"); await reload(); } catch (e) { toast(e.message || "Could not delete", "err"); }
      });
    }
    root.innerHTML = UI.skeleton(3);
    try { await reload(); } catch (e) { root.innerHTML = `<div class="alert alert-danger">${esc(e.message)}</div>`; }
  }

  // ===================================================================
  // Merchant: add product → choose Option A (import) or Option B (individual)
  // ===================================================================
  function addProductChooser(onIndividual) {
    const body = UI.el(`<div class="choice-grid">
      <button type="button" class="choice-card" data-opt="manual">
        <span class="choice-ico">✍️</span><b>Add New Product Manually</b>
        <span class="muted">Enter a new product yourself with its name, price, unit, tax and image.</span></button>
      <button type="button" class="choice-card" data-opt="import">
        <span class="choice-ico">📚</span><b>Add Product from Master Catalogue</b>
        <span class="muted">Browse the central catalogue, import one product or many in bulk, then set your own price and stock.</span></button></div>`);
    const mod = modal({ title: "Add products", body });
    body.querySelector('[data-opt="import"]').onclick = () => { mod.close(); importModal(); };
    body.querySelector('[data-opt="manual"]').onclick = () => { mod.close(); onIndividual(); };
  }

  // ---------------------------------------------------------------- Master Catalogue (merchant)
  const SORTS = [["name", "Name A–Z"], ["name_desc", "Name Z–A"], ["sku", "SKU"], ["brand", "Brand"], ["newest", "Newest"]];
  function importModal() {
    const st = { q: "", cat: "", sub: "", brand: "", sort: "name", page: 1, meta: null, items: [] };
    const picked = new Map();              // master id -> master product (kept across pages / filters)
    const body = UI.el(`<div class="import-wrap">
      <div class="prod-tools">
        <div class="searchbar prod-search">${icons.search}<input id="imSearch" type="search" enterkeyhint="search" placeholder="Search name, SKU, brand…" aria-label="Search the Master Catalogue" autocomplete="off"></div>
        <select id="imCat" aria-label="Category">${catOptions("", "All categories")}</select>
        <select id="imSub" aria-label="Subcategory"><option value="">All subcategories</option></select>
        <select id="imBrand" aria-label="Brand"><option value="">All brands</option></select>
        <select id="imSort" aria-label="Sort by">${SORTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>
        ${ProductList.toggle()}
      </div>
      <div class="select-bar" id="imBar"></div>
      <div id="imList" aria-live="polite">${ProductList.skeleton(6)}</div>
    </div>`);
    const foot = UI.el(`<div class="modal-actions"><span class="muted" id="imCount" style="margin-right:auto"></span>
      <button class="btn btn-ghost" data-cancel>Close</button><button class="btn btn-primary" data-go disabled>Import selected</button></div>`);
    const mod = modal({ title: "Add from Master Catalogue", body, footer: foot });
    mod.scrim.querySelector(".modal").classList.add("modal-wide", "modal-tall");
    const $ = (q) => body.querySelector(q);
    const importable = () => st.items.filter((p) => !p.imported);

    function drawBar() {
      const n = picked.size, imp = importable();
      const allOn = imp.length && imp.every((p) => picked.has(p.id));
      $("#imBar").innerHTML = `<label class="check-inline"><input type="checkbox" id="imAll" ${allOn ? "checked" : ""} ${imp.length ? "" : "disabled"}> Select all on this page</label>
        <button type="button" class="link-btn" id="imNone" ${n ? "" : "disabled"}>Deselect all</button>
        ${st.meta && st.meta.total > st.items.length && st.meta.total <= 400 ? `<button type="button" class="link-btn" id="imAllMatching">Select all ${st.meta.total} matching</button>` : ""}
        <b class="sel-count">${n} selected</b>`;
      foot.querySelector("#imCount").textContent = n ? n + " selected" : "Select products or use Import on a product";
      const go = foot.querySelector("[data-go]"); go.disabled = !n; go.textContent = n ? "Import selected (" + n + ")" : "Import selected";
    }
    function item(p) {
      const sel = picked.has(p.id);
      return ProductList.card({
        id: p.id, image: p.image_url, emoji: p.emoji, name: p.name, sub: p.ta, brand: p.brand, desc: p.description,
        badge: p.imported ? "Imported" : "", out: p.imported, select: { checked: sel, disabled: p.imported },
        meta: `<code>${esc(p.sku)}</code> · ${esc(p.category_name)}${p.subcategory ? " › " + esc(p.subcategory) : ""} · ${esc(p.unit)}${p.tax_pct ? " · GST " + p.tax_pct + "%" : ""}`,
        price: p.suggested_price ? `<span class="muted">Suggested ${money(p.suggested_price)}</span>` : "",
        action: p.imported ? `<button type="button" class="btn btn-ghost btn-sm btn-block" disabled>✓ In your products</button>`
          : `<button type="button" class="btn btn-primary btn-sm btn-block" data-one="${p.id}">Import</button>` });
    }
    async function load() {
      const box = $("#imList");
      box.innerHTML = ProductList.skeleton(6);
      try {
        const r = await Api.masterProducts({ q: st.q, category_id: st.cat, subcategory_id: st.sub, brand: st.brand, sort: st.sort, page: st.page, page_size: 12 });
        st.meta = r; st.items = r.items; st.page = r.page;
        box.innerHTML = r.items.length ? ProductList.container("imGrid", r.items.map(item).join("")) + UI.pager(r)
          : UI.empty("📚", "No master products found", "Try another search or filter.");
        drawBar();
      } catch (e) { box.innerHTML = `<div class="alert alert-danger"><span>${esc(e.message)}</span><button class="btn btn-ghost btn-sm" id="imRetry">Retry</button></div>`; }
    }
    const reset = () => { st.page = 1; load(); };
    body.addEventListener("change", (e) => {
      const c = e.target.closest("[data-pick]");
      if (c) { const p = st.items.find((x) => x.id === +c.dataset.pick); if (!p) return; c.checked ? picked.set(p.id, p) : picked.delete(p.id); c.closest(".pi").classList.toggle("is-picked", c.checked); drawBar(); }
      if (e.target.id === "imAll") {
        importable().forEach((p) => e.target.checked ? picked.set(p.id, p) : picked.delete(p.id));
        body.querySelectorAll("[data-pick]:not(:disabled)").forEach((c) => { c.checked = e.target.checked; c.closest(".pi").classList.toggle("is-picked", c.checked); });
        drawBar();
      }
    });
    body.addEventListener("click", async (e) => {
      const pg = e.target.closest("[data-page]"), one = e.target.closest("[data-one]");
      if (pg && !pg.disabled) { st.page = +pg.dataset.page; load(); }
      if (one) { const p = st.items.find((x) => x.id === +one.dataset.one); if (p) singleImport(p, () => load()); }
      if (e.target.closest("#imNone")) { picked.clear(); body.querySelectorAll("[data-pick]").forEach((c) => { c.checked = false; c.closest(".pi").classList.remove("is-picked"); }); drawBar(); }
      if (e.target.closest("#imRetry")) load();
      if (e.target.closest("#imAllMatching")) {
        const btn = e.target.closest("#imAllMatching"); btn.disabled = true; btn.textContent = "Selecting…";
        try {
          for (let pgn = 1; pgn <= 4; pgn++) {
            const r = await Api.masterProducts({ q: st.q, category_id: st.cat, subcategory_id: st.sub, brand: st.brand, sort: st.sort, page: pgn, page_size: 100 });
            r.items.filter((p) => !p.imported).forEach((p) => picked.set(p.id, p));
            if (pgn >= r.pages) break;
          }
          body.querySelectorAll("[data-pick]:not(:disabled)").forEach((c) => { c.checked = true; c.closest(".pi").classList.add("is-picked"); });
          drawBar();
        } catch (er) { toast(er.message || "Could not select all", "err"); }
      }
    });
    $("#imSearch").oninput = UI.debounce((e) => { st.q = e.target.value.trim(); reset(); }, 300);
    $("#imCat").onchange = (e) => { st.cat = e.target.value; st.sub = ""; $("#imSub").innerHTML = subOptions(st.cat, "", "All subcategories"); reset(); };
    $("#imSub").onchange = (e) => { st.sub = e.target.value; reset(); };
    $("#imBrand").onchange = (e) => { st.brand = e.target.value; reset(); };
    $("#imSort").onchange = (e) => { st.sort = e.target.value; reset(); };
    Api.masterBrands().then((bs) => { $("#imBrand").innerHTML = `<option value="">All brands</option>` + bs.map((b) => `<option>${esc(b)}</option>`).join(""); }).catch(() => {});
    ProductList.bindToggle(body);                       // layout only: query, filters, selection and page stay
    foot.querySelector("[data-cancel]").onclick = mod.close;
    foot.querySelector("[data-go]").onclick = () => reviewImport([...picked.values()], (done) => { if (done) { picked.clear(); load(); } });
    drawBar(); load();
  }

  // numeric/whole-rupee validation shared by the single and bulk forms
  function readFields(root, mpId) {
    const g = (k) => root.querySelector(`[data-${k}="${mpId}"]`).value.trim();
    const price = Number(g("price")), stock = Number(g("stock")), cost = g("cost"), was = g("was");
    let err = "";
    if (!(Number.isInteger(price) && price >= 1)) err = "Enter a whole-rupee selling price (₹1 or more)";
    else if (g("stock") === "" || !(Number.isInteger(stock) && stock >= 0)) err = "Stock must be a whole number, 0 or more";
    else if (cost !== "" && !(Number.isInteger(+cost) && +cost >= 0)) err = "Purchase price must be a whole number, 0 or more";
    else if (was !== "" && !(Number.isInteger(+was) && +was > price)) err = "MRP must be a whole number above the selling price";
    const sku = g("msku");
    if (sku.length > 30) err = err || "Your SKU can be at most 30 characters";
    return { err, item: { master_id: mpId, price, stock, purchase_price: cost === "" ? null : +cost, was: was === "" ? null : +was, merchant_sku: sku } };
  }
  const fieldsHtml = (p) => `
    <div class="import-fields">
      <label>Selling price (₹)<input type="number" min="1" step="1" inputmode="numeric" data-price="${p.id}" value="${p.suggested_price || ""}" required></label>
      <label>MRP (₹) <small>optional</small><input type="number" min="0" step="1" inputmode="numeric" data-was="${p.id}"></label>
      <label>Purchase price (₹) <small>private</small><input type="number" min="0" step="1" inputmode="numeric" data-cost="${p.id}"></label>
      <label>Stock<input type="number" min="0" step="1" inputmode="numeric" data-stock="${p.id}" value="0" required></label>
      <label>Your SKU <small>optional</small><input data-msku="${p.id}" maxlength="30"></label>
    </div>`;

  // Individual import: master details are filled in and read-only; the merchant adds price, stock and own details.
  function singleImport(p, onDone) {
    const body = UI.el(`<div class="single-import">
      <div class="single-head">${ProductList.img(p.image_url, p.name, p.emoji, 240)}<div><b>${esc(p.name)}</b> <span class="tamil muted">${esc(p.ta)}</span>
        <div class="muted" style="font-size:13px">${esc(p.brand || "No brand")} · <code>${esc(p.sku)}</code> · ${esc(p.unit)}</div>
        <div class="muted" style="font-size:13px">${esc(p.category_name)}${p.subcategory ? " › " + esc(p.subcategory) : ""}${p.tax_pct ? " · GST " + p.tax_pct + "%" : " · No tax"}</div></div></div>
      ${p.description ? `<p class="pd-desc" style="margin:10px 0">${esc(p.description)}</p>` : ""}
      <div class="alert alert-info" style="font-size:13px">These details come from the Master Catalogue and can't be changed. Set your own price and stock.</div>
      ${fieldsHtml(p)}<div class="field-err" id="siErr" role="alert"></div></div>`);
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-c>Cancel</button><button class="btn btn-primary" data-s>${icons.check} Import product</button></div>`);
    const mod = modal({ title: "Import product", body, footer: foot });
    foot.querySelector("[data-c]").onclick = mod.close;
    foot.querySelector("[data-s]").onclick = (ev) => {
      const { err, item } = readFields(body, p.id);
      body.querySelector("#siErr").textContent = err;
      if (err) return;
      UI.busy(ev.currentTarget, async () => {
        try {
          const r = await Api.importMaster([item]);
          await Store.refreshProducts();
          mod.close(); resultDialog(r); if (onDone) onDone(true);
        } catch (e) { body.querySelector("#siErr").textContent = e.message || "Import failed"; }
      }, "Importing…");
    };
  }

  // Bulk import: review the selection, enter price + stock for each, confirm, then show the summary.
  function reviewImport(list, onDone) {
    const body = UI.el(`<div><p class="muted" style="margin-bottom:10px">Set the selling price and stock for each product. Details come from the Master Catalogue.</p>
      <div class="review-list">${list.map((p) => `<div class="review-item" data-rid="${p.id}"><div class="review-name"><b>${esc(p.name)}</b> <span class="muted">${esc(p.unit)} · <code>${esc(p.sku)}</code></span></div>
        ${fieldsHtml(p)}<div class="field-err" data-rerr="${p.id}"></div></div>`).join("")}</div></div>`);
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-ghost" data-c>Back</button><button class="btn btn-primary" data-s>${icons.check} Import ${list.length} product${list.length === 1 ? "" : "s"}</button></div>`);
    const mod = modal({ title: "Review &amp; import (" + list.length + ")", body, footer: foot });
    mod.scrim.querySelector(".modal").classList.add("modal-wide", "modal-tall");
    foot.querySelector("[data-c]").onclick = mod.close;
    foot.querySelector("[data-s]").onclick = async (ev) => {
      const btn = ev.currentTarget; let bad = false; const items = [];
      list.forEach((p) => {
        const { err, item } = readFields(body, p.id);
        body.querySelector(`[data-rerr="${p.id}"]`).textContent = err; if (err) bad = true; else items.push(item);
      });
      if (bad) { toast("Check the highlighted products", "err"); const f = body.querySelector(".field-err:not(:empty)"); if (f) f.scrollIntoView({ block: "center" }); return; }
      if (!await UI.confirmDialog({ title: "Import products?", confirmText: "Import " + items.length,
        message: `Import <b>${items.length}</b> product${items.length === 1 ? "" : "s"} into your store with the prices and stock you entered? Products you already have are skipped.` })) return;
      UI.busy(btn, async () => {
        try {
          const r = await Api.importMaster(items);
          await Store.refreshProducts();
          mod.close(); resultDialog(r); if (onDone) onDone(true);
        } catch (e) { toast(e.message || "Import failed", "err"); }
      }, "Importing…");
    };
  }

  function resultDialog(r) {
    const n = r.imported.length;
    const body = UI.el(`<div>
      <div class="alert ${n ? "alert-ok" : "alert-warn"}"><span><b>${n}</b> product${n === 1 ? "" : "s"} imported into your store${n ? "." : ", none were added."}</span></div>
      ${r.skipped.length ? `<h4 class="mt16">Skipped (${r.skipped.length})</h4><ul class="skip-list">${r.skipped.map((s) => `<li><b>${esc(s.name || "#" + s.master_id)}</b> · ${esc(s.reason)}</li>`).join("")}</ul>` : ""}</div>`);
    const foot = UI.el(`<div class="modal-actions"><button class="btn btn-primary" data-ok>Done</button></div>`);
    const mod = modal({ title: "Import complete", body, footer: foot });
    foot.querySelector("[data-ok]").onclick = mod.close;
    if (n) toast(n + " product" + (n === 1 ? "" : "s") + " imported", "gold");
  }

  return { masterPanel, bindMaster, categoriesPanel, addProductChooser, importModal, catOptions, subOptions };
})();
