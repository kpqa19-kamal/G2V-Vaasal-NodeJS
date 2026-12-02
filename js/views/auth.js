/* ============================================================
   VAASAL — Auth view (sign in / OTP / register)
   Four login categories: Customer (default), Merchant, Delivery Partner, Admin.
   Public registration exists for Customers and Merchants only. Delivery Partners
   and Staff are registered by their Merchant; Admin accounts by the Super Admin
   (the Register link of those categories explains this instead of showing a form).
   OTP: with no SMS provider the server returns the code (dev only).
   ============================================================ */

window.AuthView = (function () {
  const { icons, escapeHtml: esc, toast } = UI;

  let mode = "login";          // login | otp | signup | forgot
  let role = "customer";       // customer | merchant | rider | admin  (Customer is the default category)
  let prefillEmail = "";
  // Forgot username / password wizard
  let fg = { purpose: "password", stage: "request", identifier: "", usernames: [], token: "" };
  let otpStage = "request";
  let otpPhone = "";
  let busy = false;

  const roleMeta = {
    customer: { label: "Customer", icon: icons.user, tag: "Shop fresh groceries", hint: "", register: "New customer?", registerCta: "Register" },
    merchant: { label: "Merchant", icon: icons.store, tag: "Manage your store",
      hint: "Store owners and store staff sign in here.", register: "New merchant?", registerCta: "Register your store" },
    rider:    { label: "Delivery Partner", icon: icons.truck, tag: "Deliver orders & earn",
      hint: "Use the login your merchant created for you.", register: "Want to deliver?", registerCta: "Register" },
    admin:    { label: "Admin", icon: icons.shield, tag: "Run the platform",
      hint: "Super Admin and Admin accounts sign in here.", register: "Need an admin account?", registerCta: "Register" },
  };
  const ROLES = ["customer", "merchant", "rider", "admin"];
  const OTP_ROLES = ["customer", "merchant", "rider"];       // admins always use their password
  const PUBLIC_REGISTER = ["customer", "merchant"];

  // Deep links: #/login/<role> and #/register/<role> (shareable, and the browser Back button works)
  function applyHash() {
    const m = /^#\/(login|register)\/(customer|merchant|rider|admin)\/?$/.exec(location.hash || "");
    if (!m) return false;
    role = m[2]; mode = m[1] === "register" ? "signup" : "login"; otpStage = "request";
    return true;
  }
  function navigate(kind, r) {
    role = r; mode = kind === "register" ? "signup" : "login"; otpStage = "request";
    history.pushState(null, "", "#/" + kind + "/" + r);
    rerender();
  }
  function onHashChange() {
    if (Store.get().auth) return;
    if (applyHash()) rerender();
  }
  window.addEventListener("hashchange", onHashChange);
  window.addEventListener("popstate", onHashChange);

  function render() {
    applyHash();
    const meta = roleMeta[role];
    return `
      <section class="auth-wrap">
        <aside class="auth-brand">
          <div class="auth-brand-inner">
            <div class="logo-card"><div class="logo-lockup" role="img" aria-label="Vaasal. Grocery to Vaasal, G2V">
              <span class="lk-mark">${icons.logo}</span>
              <div class="lk-text">
                <div class="lk-word">Vaasal</div>
                <div class="lk-ta tamil">மளிகை உங்கள் வாசலுக்கு</div>
                <div class="lk-tag">GROCERY TO VAASAL</div>
              </div>
            </div></div>
            <h1 class="auth-h1">Groceries from stores<br>near your <span class="hl">வாசல்</span></h1>
            <p class="auth-sub">Shop from trusted neighbourhood stores, manage your mart, deliver orders, or run the Vaasal platform.</p>
            <ul class="auth-feats">
              <li>${icons.check} Stores matched to your PIN code</li>
              <li>${icons.check} Free delivery on bigger baskets</li>
              <li>${icons.check} Pay on delivery, card or UPI</li>
            </ul>
          </div>
        </aside>

        <div class="auth-form-panel">
          <div class="auth-card">
            <div class="logo-lockup compact" role="img" aria-label="Vaasal">
              <span class="lk-mark">${icons.logo}</span>
              <div class="lk-text"><div class="lk-word">Vaasal</div><div class="lk-ta tamil">மளிகை உங்கள் வாசலுக்கு</div></div>
            </div>
            <div class="auth-cat-label" id="authCatLabel">I am a</div>
            <div class="role-switch auth-role role-grid" id="authRole" role="tablist" aria-labelledby="authCatLabel">
              ${ROLES.map((r) => `
                <button type="button" class="${r === role ? "active" : ""}" data-arole="${r}" role="tab" aria-selected="${r === role}" tabindex="${r === role ? 0 : -1}">
                  ${roleMeta[r].icon}<span class="rl">${roleMeta[r].label}</span></button>`).join("")}
            </div>
            ${mode === "forgot" ? forgotPanel(meta) : mode === "otp" ? otpPanel(meta) : mode === "signup" ? signupPanel(meta) : passwordPanel(meta)}
            ${mode === "signup" || mode === "forgot" ? `<button type="button" class="btn btn-ghost btn-block mt12" id="goLogin">← Back to ${meta.label} sign in</button>` : ""}
          </div>
        </div>
      </section>`;
  }

  const field = (id, label, extra, hint) => `
    <div class="field"><label for="${id}">${label}</label>${extra}
      ${hint ? `<div class="field-hint">${hint}</div>` : ""}<div class="field-err" data-err="${id}"></div></div>`;

  function passwordPanel(meta) {
    return `
      <h2 class="auth-title">${meta.label} Login</h2>
      <p class="muted" style="margin-bottom:${meta.hint ? 6 : 18}px">${meta.tag}</p>
      ${meta.hint ? `<p class="muted auth-hint">${meta.hint}</p>` : ""}
      <form id="authForm" novalidate>
        ${field("identifier", "Mobile Number / Email Address", `<input id="identifier" name="identifier" type="text" autocomplete="username" inputmode="email" autocapitalize="none" spellcheck="false" placeholder="Enter your registered mobile number or email address" value="${esc(prefillEmail)}" required>`)}
        ${field("password", "Password", `<div class="pw-wrap"><input id="password" name="password" type="password" autocomplete="current-password" required>
          <button type="button" class="pw-toggle" id="pwToggle" aria-label="Show password" aria-pressed="false">Show</button></div>`)}
        <label class="check-inline remember-row"><input type="checkbox" id="remember" name="remember" value="1"> Remember me on this device</label>
        <div class="forgot-row"><a href="#" class="auth-link" data-forgot="username">Forgot Username?</a>
          <a href="#" class="auth-link" data-forgot="password">Forgot Password?</a></div>
        <button class="btn btn-primary btn-block mt8" type="submit">Login as ${meta.label}</button>
      </form>
      ${OTP_ROLES.includes(role) ? `<div class="auth-alt"><a href="#" id="useOtp" class="auth-link">Sign in with a one-time code (OTP) instead</a></div>` : ""}
      <div class="auth-register">${meta.register} <a href="#/register/${role}" class="auth-link" data-register="${role}">${meta.registerCta}</a></div>`;
  }

  // ---------- Forgot username / password ----------
  function forgotPanel(meta) {
    const isPw = fg.purpose === "password";
    const title = isPw ? "Forgot password?" : "Forgot username?";
    if (fg.stage === "request") {
      return `
        <h2 class="auth-title">${title}</h2>
        <p class="muted" style="margin-bottom:18px">Enter the email address or mobile number registered with your account. We'll send a 6-digit code to verify it's you.</p>
        <form id="forgotReqForm" novalidate>
          ${field("fgid", "Registered email or mobile number", `<input id="fgid" name="identifier" autocomplete="username" inputmode="email" placeholder="you@example.com or 98765 43210" value="${esc(fg.identifier)}" required>`)}
          <button class="btn btn-primary btn-block mt8" type="submit">${icons.bolt} Send verification code</button>
        </form>`;
    }
    if (fg.stage === "verify") {
      return `
        <h2 class="auth-title">Enter the code</h2>
        <p class="muted" style="margin-bottom:18px">Sent to <b>${esc(fg.identifier)}</b></p>
        <form id="forgotVerForm" novalidate>
          ${field("fgcode", "6-digit code", `<input id="fgcode" name="code" inputmode="numeric" pattern="[0-9]*" maxlength="6" class="otp-input" placeholder="••••••" autocomplete="one-time-code" required>`)}
          <button class="btn btn-primary btn-block mt8" type="submit">${icons.check} Verify</button>
        </form>
        <div class="row between mt12" style="font-size:13px">
          <a href="#" id="fgResend" class="auth-link">Resend code</a><a href="#" id="fgChange" class="auth-link">Change ${/@/.test(fg.identifier) ? "email" : "number"}</a></div>`;
    }
    if (fg.stage === "username") {
      return `
        <h2 class="auth-title">Your username</h2>
        <p class="muted" style="margin-bottom:14px">Verified. Your username is your registered email address${fg.usernames.length > 1 ? "es" : ""}:</p>
        <ul class="found-users">${fg.usernames.map((u) => `<li><code>${esc(u)}</code>
          <button type="button" class="btn btn-outline btn-sm" data-useuser="${esc(u)}">Use to sign in</button></li>`).join("")}</ul>`;
    }
    return `
      <h2 class="auth-title">Create a new password</h2>
      <p class="muted" style="margin-bottom:18px">Verified. Choose a new password for your account.</p>
      <form id="forgotResetForm" novalidate>
        ${field("fgpw", "New password", `<input id="fgpw" name="password" type="password" minlength="8" autocomplete="new-password" required>`, "At least 8 characters with a letter and a number")}
        ${field("fgpw2", "Confirm new password", `<input id="fgpw2" name="password2" type="password" autocomplete="new-password" required>`)}
        <button class="btn btn-primary btn-block mt8" type="submit">${icons.check} Save new password</button>
      </form>`;
  }

  // Delivery Partners and Admins cannot self-register: explain who can create their account.
  function restrictedPanel(meta) {
    const rider = role === "rider";
    return `
      <h2 class="auth-title">${meta.label} registration</h2>
      <div class="alert alert-info restricted-note" role="note">
        <span>${rider
          ? "<b>Delivery Partners can only be registered by an authorised Merchant.</b> Ask the store you deliver for to create your account (Merchant console → Delivery → Register delivery partner). They will give you a login to use here."
          : "<b>Admin accounts can only be created by the Super Admin.</b> If you need administrator access, ask your Super Admin to create an account for you and grant the permissions you need."}</span>
      </div>
      <p class="muted" style="margin:14px 0 4px;font-size:13px">${rider
        ? "Staff members are also registered by their Merchant. Customers and Merchants can register publicly."
        : "Customers and Merchants can register publicly. Staff and Delivery Partners are registered by their Merchant."}</p>
      <div class="row wrap-gap mt12">
        ${PUBLIC_REGISTER.map((r) => `<a class="btn btn-outline btn-sm" href="#/register/${r}" data-register="${r}">Register as ${roleMeta[r].label}</a>`).join("")}
      </div>`;
  }

  function signupPanel(meta) {
    if (!PUBLIC_REGISTER.includes(role)) return restrictedPanel(meta);
    const common = `
      ${field("name", role === "merchant" ? "Owner name" : "Full name", `<input id="name" name="name" autocomplete="name" required>`)}
      ${role === "merchant" ? field("store_name", "Store name", `<input id="store_name" name="store_name" required>`) : ""}
      ${role === "merchant" ? field("short_code", "Store short code (optional)", `<input id="short_code" name="short_code" maxlength="6" style="text-transform:uppercase" placeholder="e.g. SGPS">`, "2-6 letters/digits. Used in order numbers like VAASAL_<b>SGPS</b>_07112026_0001. Auto-generated if empty.") : ""}
      ${field("email", "Email", `<input id="email" name="email" type="email" autocomplete="email" required>`)}
      ${field("phone", "Mobile number", `<input id="phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="98765 43210" required>`)}
      ${role === "rider" ? field("vehicle", "Vehicle (optional)", `<input id="vehicle" name="vehicle" placeholder="Bike · TN 09 AB 1234">`) : ""}
      ${role !== "rider" ? field("address", role === "merchant" ? "Business address" : "Delivery address", `<textarea id="address" name="address" rows="2" placeholder="Door no, street" required></textarea>`) : ""}
      <div class="field-row">
        ${field("pincode", role === "rider" ? "Base PIN code" : "PIN code", `<input id="pincode" name="pincode" inputmode="numeric" maxlength="6" autocomplete="postal-code" required>`, `<span id="pinHint"></span>`)}
        ${role !== "rider" ? field("area", "Area (optional)", `<input id="area" name="area">`) : ""}
      </div>
      ${field("password", "Password", `<input id="password" name="password" type="password" minlength="8" autocomplete="new-password" required>`, "At least 8 characters with a letter and a number")}
      ${role === "merchant" ? `<div class="field"><label class="save-addr terms-check"><input type="checkbox" id="accept_terms" name="accept_terms" value="1">
        <span>I have read and accept the <a href="#" id="viewTerms" class="auth-link">Merchant Terms &amp; Conditions</a>.</span></label>
        <div class="field-err" data-err="accept_terms"></div></div>` : ""}`;
    return `
      <h2 class="auth-title">${role === "customer" ? "New Customer Registration" : "Merchant Registration"}</h2>
      <p class="muted" style="margin-bottom:18px">${meta.tag}</p>
      <form id="authForm" novalidate>${common}
        <button class="btn btn-primary btn-block mt8" type="submit">Create ${meta.label.toLowerCase()} account</button>
      </form>`;
  }

  function otpPanel(meta) {
    if (otpStage === "request") {
      return `
        <h2 class="auth-title">Login with OTP</h2>
        <p class="muted" style="margin-bottom:18px">We'll send a 6-digit code to your registered mobile · <b>${meta.label}</b></p>
        <form id="otpRequestForm" novalidate>
          ${field("otpphone", "Mobile number", `<input id="otpphone" name="phone" type="tel" inputmode="tel" placeholder="98765 43210" required>`)}
          <button class="btn btn-primary btn-block mt8" type="submit">${icons.bolt} Send OTP</button>
        </form>
        <div class="auth-alt"><a href="#" id="usePwd" class="auth-link">Use my password instead</a></div>`;
    }
    return `
      <h2 class="auth-title">Enter the code</h2>
      <p class="muted" style="margin-bottom:18px">Sent to <b>${esc(otpPhone)}</b></p>
      <form id="otpVerifyForm" novalidate>
        ${field("otpcode", "6-digit code", `<input id="otpcode" name="code" inputmode="numeric" pattern="[0-9]*" maxlength="6" class="otp-input" placeholder="••••••" autocomplete="one-time-code" required>`)}
        <button class="btn btn-primary btn-block mt8" type="submit">${icons.check} Verify &amp; sign in</button>
      </form>
      <div class="row between mt12" style="font-size:13px">
        <a href="#" id="otpResend" class="auth-link">Resend code</a><a href="#" id="otpChange" class="auth-link">Change number</a></div>
      <div class="auth-alt"><a href="#" id="usePwd" class="auth-link">Use my password instead</a></div>`;
  }

  // ---------- helpers ----------
  function setErr(root, id, msg) { const e = root.querySelector(`[data-err="${id}"]`); if (e) e.textContent = msg || ""; }
  function setBusy(d) {
    busy = d;
    const main = document.getElementById("main");
    if (!main) return;
    main.querySelectorAll("button[type=submit]").forEach((b) => { b.disabled = d; b.classList.toggle("is-busy", d); });
  }

  async function finishAuth(res) {
    Api.setToken(res.token);
    if (/^#\/(login|register)\//.test(location.hash)) history.replaceState(null, "", location.pathname);
    const auth = {
      role: res.role, name: res.name, email: res.email, merchantId: res.merchant_id, riderId: res.rider_id,
      address: res.address || "", area: res.area || "", phone: res.phone || "",
      favoriteShop: res.favorite_shop || null, pincode: res.pincode || "", lat: res.lat, lng: res.lng,
      permissions: res.permissions || [], roleLabel: res.role_label || "", storeName: res.store_name || "",
    };
    await Store.login(auth);
    toast(`Signed in as ${auth.name}`, "gold");
  }

  // Same rules as the server: an e-mail, or a 10-digit Indian mobile (optionally +91 / 91 / 0 prefix)
  function idProblem(raw) {
    const v = String(raw || "").trim();
    if (!v) return "Enter your registered mobile number or email address";
    if (v.includes("@")) return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? "" : "Enter a valid email address";
    if (/[A-Za-z]/.test(v) || /[^\d\s+\-()]/.test(v)) return "Enter a valid mobile number or email address";
    let d = v.replace(/\D/g, "");
    if (d.length === 12 && d.startsWith("91")) d = d.slice(2); else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
    return /^[6-9]\d{9}$/.test(d) ? "" : "Enter a valid 10-digit mobile number";
  }
  function validate(root, data) {
    let ok = true;
    const bad = (id, msg) => { setErr(root, id, msg); ok = false; };
    ["name", "store_name", "email", "identifier", "phone", "address", "pincode", "password", "accept_terms"].forEach((k) => setErr(root, k, ""));
    if (mode === "login") {
      const why = idProblem(data.identifier);       // one box: a registered mobile number OR an email address
      if (why) bad("identifier", why);
      if (!data.password) bad("password", "Enter your password");
      return ok;
    }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test((data.email || "").trim())) bad("email", "Enter a valid email address");
    if ((data.name || "").trim().length < 2) bad("name", "Enter your full name");
    if (role === "merchant" && (data.store_name || "").trim().length < 3) bad("store_name", "Enter your store name");
    if (role === "merchant" && data.short_code && !/^[A-Za-z0-9]{2,6}$/.test(data.short_code.trim())) bad("short_code", "Use 2-6 letters or digits");
    if (!UI.isPhone(data.phone)) bad("phone", "Enter a valid 10-digit mobile number");
    if (role !== "rider" && (data.address || "").trim().length < 5) bad("address", "Enter a complete address (door no, street)");
    if (!UI.isPin(data.pincode)) bad("pincode", "Enter a valid 6-digit PIN code");
    if (!/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(data.password || "")) bad("password", "Use at least 8 characters with a letter and a number");
    if (role === "merchant" && !data.accept_terms) bad("accept_terms", "Please accept the Terms & Conditions to register");
    return ok;
  }

  async function submit(root, data) {
    if (busy) return;
    if (!validate(root, data)) return;
    setBusy(true);
    try {
      const email = (data.email || "").trim().toLowerCase();
      // merchants accept the CURRENT Terms & Conditions version; the server records it
      const terms = mode === "signup" && role === "merchant" ? await TermsUI.current(true) : null;
      const res = mode === "signup"
        ? await Api.signup({ email, password: data.password, name: data.name.trim(), role, phone: data.phone, address: data.address || "",
            area: data.area || "", pincode: data.pincode || "", store_name: data.store_name || "", short_code: (data.short_code || "").toUpperCase(),
            vehicle: data.vehicle || "", accept_terms: !!data.accept_terms, terms_version: terms ? terms.version : "" })
        : await Api.login({ identifier: (data.identifier || "").trim(), password: data.password, role, remember: !!data.remember });
      await finishAuth(res);
    } catch (err) {
      if (err.fields) Object.entries(err.fields).forEach(([k, v]) => setErr(root, k === "store_name" ? "store_name" : k, v));
      toast((err && err.message) || "Sign in failed", "err");
    } finally { setBusy(false); }
  }

  async function requestOtp(root, phone) {
    if (busy) return;
    if (!UI.isPhone(phone)) { setErr(root, "otpphone", "Enter a valid 10-digit mobile number"); return; }
    setBusy(true);
    try {
      const res = await Api.otpRequest({ phone: String(phone).trim() });
      otpPhone = res.phone; otpStage = "verify";
      rerender();
      if (res.demo_code) {
        toast("Test OTP: " + res.demo_code, "gold");
        const input = document.querySelector(".otp-input"); if (input) input.value = res.demo_code;
      } else toast("If an account exists for this number, a code was sent.");
    } catch (err) { toast((err && err.message) || "Could not send code", "err"); }
    finally { setBusy(false); }
  }

  async function verifyOtp(root, code) {
    if (busy) return;
    if (!/^\d{6}$/.test(String(code).trim())) { setErr(root, "otpcode", "Enter the 6-digit code"); return; }
    setBusy(true);
    try { await finishAuth(await Api.otpVerify({ phone: otpPhone, code: String(code).trim(), role })); }
    catch (err) { toast((err && err.message) || "Invalid or expired code", "err"); }
    finally { setBusy(false); }
  }

  function bind(root) {
    const roleTabs = root.querySelector("#authRole");
    if (roleTabs) {
      roleTabs.onclick = (e) => {
        const b = e.target.closest("[data-arole]"); if (!b) return;
        prefillEmail = "";
        // switching category keeps you on the same page type (sign in / register) for the new category
        navigate(mode === "signup" ? "register" : "login", b.dataset.arole);
      };
      roleTabs.onkeydown = (e) => {                      // arrow keys move between the four categories
        if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
        const i = ROLES.indexOf(role) + (e.key === "ArrowRight" ? 1 : -1);
        navigate(mode === "signup" ? "register" : "login", ROLES[(i + ROLES.length) % ROLES.length]);
        const nb = document.querySelector("#authRole .active"); if (nb) nb.focus();
      };
    }
    root.querySelectorAll("[data-register]").forEach((a) => a.onclick = (e) => { e.preventDefault(); prefillEmail = ""; navigate("register", a.dataset.register); });
    root.querySelectorAll("[data-forgot]").forEach((a) => a.onclick = (e) => {
      e.preventDefault();
      fg = { purpose: a.dataset.forgot, stage: "request", identifier: "", usernames: [], token: "" };
      mode = "forgot"; rerender();
    });
    bindForgot(root);
    const uo = root.querySelector("#useOtp"); if (uo) uo.onclick = (e) => { e.preventDefault(); mode = "otp"; otpStage = "request"; rerender(); };
    const up = root.querySelector("#usePwd"); if (up) up.onclick = (e) => { e.preventDefault(); mode = "login"; rerender(); };
    const gl = root.querySelector("#goLogin"); if (gl) gl.onclick = () => navigate("login", role);
    const form = root.querySelector("#authForm");
    if (form) {
      form.onsubmit = (e) => { e.preventDefault(); submit(root, Object.fromEntries(new FormData(form).entries())); };
      const pin = form.querySelector("#pincode");
      if (pin) pin.oninput = UI.debounce(async () => {
        pin.value = pin.value.replace(/\D/g, "").slice(0, 6);
        const hint = form.querySelector("#pinHint");
        if (pin.value.length === 6) {
          try {
            const r = await Api.pincode(pin.value);
            if (hint) hint.textContent = r.known ? `${r.area}, ${r.city}` : "";
            const area = form.querySelector("#area"); if (area && !area.value && r.known) area.value = r.area;
          } catch (er) {}
        } else if (hint) hint.textContent = "";
      }, 250);
    }
    const vt = root.querySelector("#viewTerms"); if (vt) vt.onclick = (e) => { e.preventDefault(); TermsUI.show({}); };
    const reqForm = root.querySelector("#otpRequestForm");
    if (reqForm) reqForm.onsubmit = (e) => { e.preventDefault(); requestOtp(root, new FormData(reqForm).get("phone")); };
    const verForm = root.querySelector("#otpVerifyForm");
    if (verForm) verForm.onsubmit = (e) => { e.preventDefault(); verifyOtp(root, new FormData(verForm).get("code")); };
    const resend = root.querySelector("#otpResend"); if (resend) resend.onclick = (e) => { e.preventDefault(); requestOtp(root, otpPhone); };
    const change = root.querySelector("#otpChange"); if (change) change.onclick = (e) => { e.preventDefault(); otpStage = "request"; rerender(); };
    const pwt = root.querySelector("#pwToggle");
    if (pwt) pwt.onclick = () => {
      const f = root.querySelector("#password"), show = f.type === "password";
      f.type = show ? "text" : "password"; pwt.textContent = show ? "Hide" : "Show";
      pwt.setAttribute("aria-label", show ? "Hide password" : "Show password"); pwt.setAttribute("aria-pressed", show);
    };
    const first = root.querySelector("form input:not([type=hidden])"); if (first && window.innerWidth > 860) first.focus();
  }

  // ---------- Forgot username / password handlers ----------
  async function fgSend(root, identifier) {
    if (busy) return;
    const id = String(identifier || "").trim();
    const okEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(id);
    if (!okEmail && !UI.isPhone(id)) { setErr(root, "fgid", "Enter your registered email or 10-digit mobile number"); return; }
    setBusy(true);
    try {
      const res = await Api.forgotRequest({ identifier: id, purpose: fg.purpose });
      fg.identifier = id; fg.stage = "verify";
      rerender();
      if (res.demo_code) {
        toast("Test code: " + res.demo_code, "gold");
        const input = document.querySelector(".otp-input"); if (input) input.value = res.demo_code;
      } else toast(res.message || "If an account exists, a code was sent.");
    } catch (err) {
      setErr(root, "fgid", (err && err.message) || "Could not send the code");
    } finally { setBusy(false); }
  }

  async function fgVerify(root, code) {
    if (busy) return;
    if (!/^\d{6}$/.test(String(code).trim())) { setErr(root, "fgcode", "Enter the 6-digit code"); return; }
    setBusy(true);
    try {
      const res = await Api.forgotVerify({ identifier: fg.identifier, purpose: fg.purpose, code: String(code).trim() });
      if (fg.purpose === "username") { fg.usernames = res.usernames || []; fg.stage = "username"; }
      else { fg.token = res.reset_token; fg.stage = "newpass"; }
      rerender();
    } catch (err) {
      setErr(root, "fgcode", (err && err.message) || "Invalid or expired code");
    } finally { setBusy(false); }
  }

  async function fgReset(root, data) {
    if (busy) return;
    setErr(root, "fgpw", ""); setErr(root, "fgpw2", "");
    if (!/^(?=.*[A-Za-z])(?=.*\d).{8,}$/.test(data.password || "")) return setErr(root, "fgpw", "Use at least 8 characters with a letter and a number");
    if (data.password !== data.password2) return setErr(root, "fgpw2", "Passwords do not match");
    setBusy(true);
    try {
      await Api.forgotReset({ reset_token: fg.token, new_password: data.password });
      toast("Password updated. Please sign in with your new password.", "gold");
      fg = { purpose: "password", stage: "request", identifier: "", usernames: [], token: "" };
      mode = "login"; rerender();
    } catch (err) {
      toast((err && err.message) || "Could not reset the password", "err");
      if (err && err.status === 401) { fg.stage = "request"; rerender(); }
    } finally { setBusy(false); }
  }

  function bindForgot(root) {
    const req = root.querySelector("#forgotReqForm");
    if (req) req.onsubmit = (e) => { e.preventDefault(); fgSend(root, new FormData(req).get("identifier")); };
    const ver = root.querySelector("#forgotVerForm");
    if (ver) ver.onsubmit = (e) => { e.preventDefault(); fgVerify(root, new FormData(ver).get("code")); };
    const rst = root.querySelector("#forgotResetForm");
    if (rst) rst.onsubmit = (e) => { e.preventDefault(); fgReset(root, Object.fromEntries(new FormData(rst).entries())); };
    const rs = root.querySelector("#fgResend"); if (rs) rs.onclick = (e) => { e.preventDefault(); fgSend(root, fg.identifier); };
    const ch = root.querySelector("#fgChange"); if (ch) ch.onclick = (e) => { e.preventDefault(); fg.stage = "request"; rerender(); };
    root.querySelectorAll("[data-useuser]").forEach((b) => b.onclick = () => { prefillEmail = b.dataset.useuser; mode = "login"; rerender(); });
  }

  function rerender() {
    const main = document.getElementById("main");
    if (!main) return;
    main.innerHTML = render();
    bind(main);
  }

  return { render, bind };
})();
