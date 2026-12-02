/* ============================================================
   VAASAL — API client
   Talks to the FastAPI backend. Same-origin by default (the API
   serves the front-end), with a localStorage override for dev.
   ============================================================ */

window.Api = (function () {
  const BASE = (localStorage.getItem("vaasalApiBase") || "").replace(/\/$/, "");
  const TOKEN_KEY = "vaasal.token";

  function token() { return localStorage.getItem(TOKEN_KEY) || ""; }
  function setToken(t) { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); }

  // Turn any error payload (string / pydantic list / object) into a readable message.
  function messageOf(detail, fallback) {
    if (!detail) return fallback;
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail.map((d) => (d && d.msg ? String(d.msg).replace(/^Value error, /, "") : String(d))).join(". ");
    }
    return fallback;
  }

  async function raw(method, path, body) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const t = token();
    if (t) headers["Authorization"] = "Bearer " + t;
    let res;
    try {
      res = await fetch(BASE + path, {
        method, headers, body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      const err = new Error("Network error. Check your connection and try again.");
      err.status = 0; err.network = true;
      throw err;
    }
    if (res.status === 503 && res.headers.get("X-Maintenance")) {
      let m = "We are updating Vaasal. Please check back shortly.";
      try { m = (await res.clone().json()).detail || m; } catch (e) {}
      window.dispatchEvent(new CustomEvent("vaasal:maintenance", { detail: m }));
    }
    if (!res.ok) {
      let detail = res.statusText, fields = null;
      try { const j = await res.json(); detail = messageOf(j.detail, detail); fields = j.errors || null; } catch (e) {}
      const err = new Error(detail || "Request failed");
      err.status = res.status; err.fields = fields;
      // an expired/invalid session on an authenticated call → force sign-in
      if (res.status === 401 && t && !path.startsWith("/api/auth/")) window.dispatchEvent(new CustomEvent("vaasal:unauthorized"));
      throw err;
    }
    return res;
  }

  async function request(method, path, body) {
    const res = await raw(method, path, body);
    if (res.status === 204) return null;
    const ct = res.headers.get("content-type") || "";
    return ct.includes("application/json") ? res.json() : res.text();
  }

  const get = (p) => request("GET", p);
  const post = (p, b) => request("POST", p, b === undefined ? undefined : b);
  const put = (p, b) => request("PUT", p, b);
  const del = (p) => request("DELETE", p);
  const qs = (params) => {
    const e = Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== "");
    return e.length ? "?" + new URLSearchParams(e).toString() : "";
  };
  // authenticated binary download (PDF / CSV)
  async function blob(path) {
    const res = await raw("GET", path);
    return res.blob();
  }

  return {
    token, setToken,

    // auth
    login: (body) => post("/api/auth/login", body),
    signup: (body) => post("/api/auth/signup", body),
    me: () => get("/api/auth/me"),
    updateProfile: (body) => put("/api/auth/profile", body),
    otpRequest: (body) => post("/api/auth/otp/request", body),
    otpVerify: (body) => post("/api/auth/otp/verify", body),
    forgotRequest: (body) => post("/api/auth/forgot/request", body),
    forgotVerify: (body) => post("/api/auth/forgot/verify", body),
    forgotReset: (body) => post("/api/auth/forgot/reset", body),

    // central settings, users, serviceability, public config
    publicConfig: () => get("/api/config/public"),
    pinService: (pin) => get("/api/serviceability/pin/" + encodeURIComponent(pin)),
    settings: () => get("/api/superadmin/settings"),
    saveSettings: (section, b) => put("/api/superadmin/settings/" + section, b),
    testSettings: (section, to) => post("/api/superadmin/settings/" + section + "/test", { to: to || "" }),
    settingsHistory: (section) => get("/api/superadmin/settings/" + section + "/history"),
    notificationLog: () => get("/api/superadmin/notification-log"),
    saUsers: (params) => get("/api/superadmin/users" + qs(params)),
    saUser: (id) => get("/api/superadmin/users/" + id),
    saUserHistory: (id) => get("/api/superadmin/users/" + id + "/history"),
    saRegisterUser: (b) => post("/api/superadmin/users", b),
    saEditUser: (id, b) => put("/api/superadmin/users/" + id, b),
    saResetPassword: (id, b) => post("/api/superadmin/users/" + id + "/reset-password", b || {}),
    saDeleteUser: (id) => del("/api/superadmin/users/" + id),

    // product search / browsing (server-side: paginated, filtered, sorted)
    searchProducts: (params) => get("/api/products/search" + qs(params)),
    suggest: (params) => get("/api/products/suggest" + qs(params)),
    trending: (params) => get("/api/products/trending" + qs(params)),
    productDetail: (id) => get("/api/products/" + encodeURIComponent(id)),
    myProducts: (params) => get("/api/merchants/me/products" + qs(params)),

    // categories + Master Product Catalogue
    categories: (params) => get("/api/categories" + qs(params)),
    createCategory: (b) => post("/api/master/categories", b),
    updateCategory: (id, b) => put("/api/master/categories/" + id, b),
    deleteCategory: (id) => del("/api/master/categories/" + id),
    createSubcategory: (cid, b) => post("/api/master/categories/" + cid + "/subcategories", b),
    updateSubcategory: (id, b) => put("/api/master/subcategories/" + id, b),
    deleteSubcategory: (id) => del("/api/master/subcategories/" + id),
    masterProducts: (params) => get("/api/master/products" + qs(params)),
    masterBrands: () => get("/api/master/brands"),
    createMasterProduct: (b) => post("/api/master/products", b),
    updateMasterProduct: (id, b) => put("/api/master/products/" + id, b),
    deleteMasterProduct: (id) => del("/api/master/products/" + id),
    importMaster: (items) => post("/api/master/import", { items }),

    // staff (merchant) + administration (Super Admin)
    myStaff: () => get("/api/merchants/me/staff"),
    addStaff: (b) => post("/api/merchants/me/staff", b),
    updateStaff: (id, b) => put("/api/merchants/me/staff/" + id, b),
    deleteStaff: (id) => del("/api/merchants/me/staff/" + id),
    allStaff: (params) => get("/api/superadmin/staff" + qs(params)),
    addStaffAny: (b) => post("/api/superadmin/staff", b),
    updateStaffAny: (id, b) => put("/api/superadmin/staff/" + id, b),
    deleteStaffAny: (id) => del("/api/superadmin/staff/" + id),
    admins: () => get("/api/superadmin/admins"),
    addAdmin: (b) => post("/api/superadmin/admins", b),
    updateAdmin: (id, b) => put("/api/superadmin/admins/" + id, b),
    deleteAdmin: (id) => del("/api/superadmin/admins/" + id),
    users: (params) => get("/api/superadmin/users" + qs(params)),
    setUserStatus: (id, b) => post("/api/superadmin/users/" + id + "/status", b),
    roles: () => get("/api/superadmin/roles"),
    permissionCatalogue: () => get("/api/superadmin/permissions"),
    setRolePermissions: (role, permissions) => put("/api/superadmin/roles/" + role, { permissions }),
    auditLog: (params) => get("/api/superadmin/audit" + qs(params)),
    stats: () => get("/api/superadmin/stats"),
    transactions: (params) => get("/api/superadmin/transactions" + qs(params)),
    gstSettings: () => get("/api/admin/settings/gst"),
    saveGstSettings: (b) => put("/api/admin/settings/gst", b),

    // catalog / reference
    plans: () => get("/api/plans"),
    merchants: (params) => get("/api/merchants" + qs(params)),
    riders: (params) => get("/api/riders" + qs(params)),
    products: (params) => get("/api/products" + qs(params)),
    orders: (params) => get("/api/orders" + qs(params)),
    order: (id) => get("/api/orders/" + encodeURIComponent(id)),
    pincode: (pin) => get("/api/pincodes/" + pin),
    nearbyStores: (params) => get("/api/stores/nearby" + qs(params)),
    serviceability: (merchantId, params) => get("/api/stores/" + merchantId + "/serviceability" + qs(params)),
    paymentMethods: (merchantId) => get("/api/payment-methods" + qs({ merchant_id: merchantId })),
    translate: (text) => get("/api/translate" + qs({ text })),
    upload: (body) => post("/api/uploads", body),

    // addresses
    addresses: () => get("/api/addresses"),
    addAddress: (b) => post("/api/addresses", b),
    updateAddress: (id, b) => put("/api/addresses/" + id, b),
    deleteAddress: (id) => del("/api/addresses/" + id),

    // notifications
    notifications: () => get("/api/notifications"),
    readNotifications: () => post("/api/notifications/read"),

    // products
    createProduct: (b) => post("/api/products", b),
    updateProduct: (id, b) => put("/api/products/" + id, b),
    deleteProduct: (id) => del("/api/products/" + id),

    // merchants (admin) + own store
    createMerchant: (b) => post("/api/merchants", b),
    updateMerchant: (id, b) => put("/api/merchants/" + id, b),
    deleteMerchant: (id) => del("/api/merchants/" + id),
    assignPlan: (id, b) => post("/api/merchants/" + id + "/subscription", b),
    setMerchantLogin: (id, b) => post("/api/merchants/" + id + "/login", b),
    updateMyStore: (b) => put("/api/merchants/me/profile", b),
    myServiceAreas: () => get("/api/merchants/me/service-areas"),
    myCustomers: (params) => get("/api/merchants/me/customers" + qs(params)),
    adminCustomers: (params) => get("/api/admin/customers" + qs(params)),
    adminUpdateCustomer: (id, b) => put("/api/admin/customers/" + id, b),
    adminDeleteCustomer: (id) => del("/api/admin/customers/" + id),

    // plans (admin)
    createPlan: (b) => post("/api/plans", b),
    updatePlan: (id, b) => put("/api/plans/" + id, b),
    deletePlan: (id) => del("/api/plans/" + id),

    // subscriptions
    subscription: () => get("/api/subscription/current"),
    subscriptionHistory: (params) => get("/api/subscription/history" + qs(params)),
    // The client only says WHICH plan and billing cycle; the server computes every amount.
    subscriptionCheckout: (planId, cycle, terms) => post("/api/subscription/checkout", {
      plan_id: planId, billing_cycle: cycle || "monthly",
      accept_terms: !!(terms && terms.accepted), terms_version: (terms && terms.version) || "" }),
    myPaymentSettings: () => get("/api/merchants/me/payment-settings"),
    saveMyPaymentSettings: (b) => put("/api/merchants/me/payment-settings", b),
    storePayQr: (merchantId, amount) => get("/api/merchants/" + encodeURIComponent(merchantId) + "/pay-qr?amount=" + encodeURIComponent(amount)),
    orderPayInfo: (id) => get("/api/orders/" + encodeURIComponent(id) + "/pay-info"),
    subscriptionUpiInfo: (id) => get("/api/subscription/" + id + "/upi-transfer"),
    adminPaymentSettings: () => get("/api/admin/settings/payment"),
    saveAdminPaymentSettings: (b) => put("/api/admin/settings/payment", b),
    adminVerifyPayment: (id, b) => post("/api/admin/subscription/" + id + "/verify", b),
    subscriptionInvoice: (id) => get("/api/subscription/" + id + "/invoice"),
    subscriptionInvoicePdf: (id) => blob("/api/subscription/" + id + "/invoice.pdf"),
    myZones: () => get("/api/merchants/me/zones"),
    // terms & conditions
    termsCurrent: () => get("/api/terms/current"),
    termsAccept: (version) => post("/api/terms/accept", { version }),
    adminTerms: () => get("/api/admin/terms"),
    adminPublishTerms: (b) => post("/api/admin/terms", b),
    // plan administration
    planVersions: (id) => get("/api/plans/" + id + "/versions"),
    previewPricing: (b) => post("/api/admin/plans/preview", b),
    setGstAll: (b) => put("/api/admin/subscription/gst", b),
    subscriptionPay: (id, b) => post("/api/subscription/" + id + "/pay", b),

    // orders
    placeOrder: (b) => post("/api/orders", b),
    setOrderStatus: (id, status, reason) => post("/api/orders/" + encodeURIComponent(id) + "/status", { status, reason: reason || "" }),
    adminSetOrderStatus: (id, b) => put("/api/admin/orders/" + encodeURIComponent(id) + "/status", b),
    orderHistory: (id) => get("/api/orders/" + encodeURIComponent(id) + "/history"),
    advanceOrder: (id) => post("/api/orders/" + encodeURIComponent(id) + "/advance"),
    assignOrder: (id, b) => post("/api/orders/" + encodeURIComponent(id) + "/assign", b),
    assignStaff: (id, b) => post("/api/orders/" + encodeURIComponent(id) + "/assign-staff", b),
    orderRiders: (id) => get("/api/orders/" + encodeURIComponent(id) + "/riders"),
    setPayment: (id, b) => post("/api/orders/" + encodeURIComponent(id) + "/payment", b),
    invoice: (id) => get("/api/orders/" + encodeURIComponent(id) + "/invoice"),
    invoicePdf: (id, layout) => blob("/api/orders/" + encodeURIComponent(id) + "/invoice.pdf?layout=" + (layout || "a4")),
    exportOrders: () => blob("/api/export/orders.csv"),
    toggleRiderOnline: (id) => post("/api/riders/" + id + "/toggle-online"),
    createRider: (b) => post("/api/riders", b),
    updateRider: (id, b) => put("/api/riders/" + id, b),
    deleteRider: (id) => del("/api/riders/" + id),
    updateRiderProfile: (b) => put("/api/riders/me/profile", b),
    // ---- CR-11: preferred customers, offers, unsubscribe, points & commission, reports, retention, jobs
    offers: (merchantId) => get("/api/offers" + qs({ merchant_id: merchantId })),
    myPreferred: () => get("/api/merchants/me/preferred"),
    setPreferredPct: (pct) => put("/api/merchants/me/preferred/settings", { discount_pct: pct }),
    addPreferred: (b) => post("/api/merchants/me/preferred", b),
    removePreferred: (customerId) => del("/api/merchants/me/preferred/" + customerId),
    myUnsubscribe: () => get("/api/merchants/me/unsubscribe"),
    requestUnsubscribe: (b) => post("/api/merchants/me/unsubscribe", b),
    unsubscribeRequests: (params) => get("/api/superadmin/unsubscribe-requests" + qs(params)),
    reactivateMerchant: (id, note) => post("/api/superadmin/unsubscribe-requests/" + id + "/reactivate", { note: note || "" }),
    myPoints: () => get("/api/merchants/me/points"),
    merchantDashboard: () => get("/api/merchants/me/dashboard"),
    orderCommission: (id) => get("/api/orders/" + encodeURIComponent(id) + "/commission"),
    commission: () => get("/api/superadmin/commission"),
    setPlanCommission: (planId, pct, note) => put("/api/superadmin/commission/plans/" + planId, { commission_pct: pct, note: note || "" }),
    setMerchantCommission: (mid, pct, note) => put("/api/superadmin/commission/merchants/" + mid, { commission_pct: pct, note: note || "" }),
    commissionTransactions: (params) => get("/api/superadmin/commission/transactions" + qs(params)),
    pointsLedger: (mid) => get("/api/superadmin/points/" + mid + "/ledger"),
    adjustPoints: (mid, points, reason) => post("/api/superadmin/points/" + mid + "/adjust", { points, reason }),
    liveReport: (params) => get("/api/reports/monthly" + qs(params)),
    generatedReports: (params) => get("/api/reports/generated" + qs(params)),
    generatedReport: (id) => get("/api/reports/generated/" + id),
    reportFile: (id, format) => blob("/api/reports/generated/" + id + "/download?format=" + format),
    generateReports: (month, force) => post("/api/superadmin/reports/generate", { month, force: !!force }),
    retention: () => get("/api/superadmin/retention"),
    saveRetention: (b) => put("/api/superadmin/retention", b),
    runRetention: () => post("/api/superadmin/retention/run", {}),
    jobs: () => get("/api/superadmin/jobs"),
    runJob: (name) => post("/api/superadmin/jobs/" + name + "/run", {}),
    crStats: () => get("/api/superadmin/cr-stats"),
  };
})();
