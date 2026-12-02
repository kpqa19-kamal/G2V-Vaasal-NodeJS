/* ============================================================
   VAASAL — Merchant Terms & Conditions viewer / acceptance
   Used at merchant registration, before buying a plan, and from the
   dashboard when a newer version is published.
   ============================================================ */

window.TermsUI = (function () {
  const { escapeHtml: esc, toast } = UI;
  let cache = null;

  async function current(force) {
    if (!cache || force) cache = await Api.termsCurrent();
    return cache;
  }

  /** Read-only (or acceptable) dialog. `onAccept(version)` runs after the server records acceptance. */
  async function show(opts) {
    opts = opts || {};
    let t;
    try { t = await current(true); }
    catch (e) { return toast(e.message || "Could not load the Terms & Conditions", "err"); }
    const body = UI.el(`<div>
      <div class="muted" style="font-size:12px;margin-bottom:10px">Version ${esc(t.version)} · published ${esc(t.published_at || "")}</div>
      <div class="terms-body" tabindex="0" role="document" aria-label="${esc(t.title)}">${esc(t.body)}</div></div>`);
    const foot = UI.el(opts.acceptable
      ? `<div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:flex-end"><button class="btn btn-ghost" data-close>Not now</button>
         <button class="btn btn-primary" data-accept>${UI.icons.check} I accept these Terms &amp; Conditions</button></div>`
      : `<div style="display:flex;justify-content:flex-end"><button class="btn btn-primary" data-close>Close</button></div>`);
    const mod = UI.modal({ title: esc(t.title), body, footer: foot });
    mod.scrim.querySelector(".modal").classList.add("modal-wide");
    foot.querySelector("[data-close]").onclick = mod.close;
    const acc = foot.querySelector("[data-accept]");
    if (acc) acc.onclick = (ev) => UI.busy(ev.currentTarget, async () => {
      try {
        await Api.termsAccept(t.version);
        mod.close();
        toast("Terms & Conditions accepted", "gold");
        if (opts.onAccept) await opts.onAccept(t.version);
      } catch (e) { toast(e.message || "Could not record your acceptance", "err"); }
    }, "Saving…");
    return t;
  }

  return { current, show };
})();
