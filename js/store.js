/* ============================================================
   VAASAL — Store (API-backed cache)

   Data lives in the FastAPI backend. This store keeps an in-memory
   cache so views can read synchronously, while mutations call the
   API and then refresh the relevant slice of cache + emit.

   UI-only concerns (cart, role, view/route, language, location)
   stay client-side and are persisted to localStorage.
   ============================================================ */

window.Store = (function () {
  const UI_KEY = "vaasal.ui.v3";

  // ---------- Field normalization (snake_case API -> camelCase UI) ----------
  function normProduct(p) {
    return { id: p.id, name: p.name, ta: p.ta, category: p.category, price: p.price,
      was: p.was, unit: p.unit, emoji: p.emoji, merchantId: p.merchant_id,
      stock: p.stock, tags: p.tags || [], sizes: p.sizes || [], keywords: p.keywords || "",
      imageUrl: p.image_url || "", taxPct: p.tax_pct || 0,
      masterId: p.master_id || null, sku: p.sku || "", brand: p.brand || "",
      description: p.description || "", subcategory: p.subcategory || "",
      merchantName: p.merchant_name || "", merchantArea: p.merchant_area || "", discountPct: p.discount_pct || 0,
      createdAt: p.created_at || "", purchasePrice: p.purchase_price != null ? p.purchase_price : null,
      merchantSku: p.merchant_sku || "" };
  }
  function normMerchant(m) {
    return { id: m.id, name: m.name, owner: m.owner, area: m.area, phone: m.phone,
      rating: m.rating, planId: m.plan_id, status: m.status, joined: m.joined,
      loginEmail: m.login_email || null, shortCode: m.short_code || "", address: m.address || "",
      email: m.email || "", gstin: m.gstin || "", logoUrl: m.logo_url || "", upiId: m.upi_id || "",
      pincode: m.pincode || "", lat: m.lat, lng: m.lng, serviceRadiusKm: m.service_radius_km || 10,
      acceptingOrders: m.accepting_orders !== false, deliveryFee: m.delivery_fee, convenienceFee: m.convenience_fee || 0,
      freeDeliveryAbove: m.free_delivery_above, deliveryEta: m.delivery_eta || "",
      pickupEnabled: m.pickup_enabled !== false, expiryReason: m.expiry_reason || "", state: m.state || "",
      planStart: m.plan_start || "", planExpiry: m.plan_expiry || "" };
  }
  function normPlan(p) {
    return { id: p.id, name: p.name, price: p.price, cycle: p.cycle, featured: p.featured,
      tagline: p.tagline, limits: p.limits || {}, features: p.features || [],
      durationDays: p.duration_days || 30, permissions: p.permissions || {},
      limitations: p.limitations || [], sortOrder: p.sort_order || 0,
      // pricing is computed by the server; the UI only displays it
      monthlyBase: p.monthly_base || 0, discountPct: p.discount_pct, gstPct: p.gst_pct,
      version: p.version || 1, updatedAt: p.updated_at || "", isFree: !!p.is_free, pricing: p.pricing || {} };
  }
  function normRider(r) {
    return { id: r.id, name: r.name, phone: r.phone, vehicle: r.vehicle, zone: r.zone,
      rating: r.rating, online: r.online, pincode: r.pincode || "",
      servicePincodes: r.service_pincodes || [], distanceKm: r.distance_km,
      loginEmail: r.login_email || null, createdByMerchantId: r.created_by_merchant_id || null };
  }
  function normOrder(o) {
    return { id: o.id, orderNo: o.order_no || o.id, merchantId: o.merchant_id, customer: o.customer,
      customerEmail: o.customer_email, area: o.area, address: o.address, phone: o.phone,
      pincode: o.pincode || "", payment: o.payment, paymentMethod: o.payment_method || "cod",
      paymentStatus: o.payment_status || "pending", paymentRef: o.payment_ref || "",
      items: o.items, subtotal: o.subtotal, delivery: o.delivery, convenience: o.convenience_fee || 0,
      preferredPct: o.preferred_pct || 0, preferredDiscount: o.preferred_discount || 0, archived: !!o.archived, purged: !!o.purged, staffId: o.staff_id || null, staffName: o.staff_name || "", tax: o.tax || 0,
      discount: o.discount || 0, coupon: o.coupon || "",
      total: o.total, status: o.status, stage: o.stage, assignedTo: o.assigned_to,
      placedAt: o.placed_at, lines: o.lines || [], cancelReason: o.cancel_reason || "",
      deliveryMethod: o.delivery_method || "delivery", customerId: o.customer_id || null, customerPhone: o.customer_phone || "",
      city: o.city || "", state: o.state || "", landmark: o.landmark || "" };
  }
  function normAddress(a) {
    return { id: a.id, label: a.label, name: a.name, phone: a.phone, line1: a.line1, area: a.area,
      city: a.city, state: a.state || "", landmark: a.landmark || "", pincode: a.pincode, lat: a.lat, lng: a.lng, isDefault: !!a.is_default };
  }
  function normStore(s) {
    return { id: s.id, name: s.name, area: s.area, address: s.address, pincode: s.pincode,
      rating: s.rating, logoUrl: s.logo_url, distanceKm: s.distance_km, match: s.match,
      serviceable: s.serviceable, available: s.available, note: s.availability_note,
      itemCount: s.item_count, planName: s.plan_name, deliveryEta: s.delivery_eta,
      deliveryFee: s.delivery_fee, convenienceFee: s.convenience_fee || 0, freeDeliveryAbove: s.free_delivery_above, isFavorite: s.is_favorite,
      pickupEnabled: s.pickup_enabled !== false };
  }
  function authFromApi(me) {
    return { role: me.role, name: me.name, email: me.email,
      merchantId: me.merchant_id, riderId: me.rider_id,
      address: me.address || "", area: me.area || "", phone: me.phone || "",
      favoriteShop: me.favorite_shop || null,
      pincode: me.pincode || "", lat: me.lat, lng: me.lng,
      permissions: me.permissions || [], roleLabel: me.role_label || "", storeName: me.store_name || "" };
  }

  // ---------- Routing ----------
  const VIEWS = {
    customer: ["stores", "shop", "orders", "order", "checkout", "confirm", "placed", "search", "categories", "product", "account", "addresses", "addaddress"],
    merchant: ["dashboard", "orders", "order", "products", "customers", "delivery", "bills", "staff", "payments", "subscription", "profile",
               "preferred", "points", "reports", "archived", "unsubscribe"],
    // Staff: only the screens their permissions open (orders / delivery / bills / reports). Never products,
    // payments, subscription, staff, points, preferred customers or store settings.
    staff: ["dashboard", "orders", "order", "delivery", "bills", "reports", "archived"],
    rider: ["dashboard", "profile"],
    admin: ["dashboard", "order"],
    superadmin: ["dashboard", "order"],
  };
  // Roles that share a console
  const STORE_ROLES = ["merchant", "staff"];
  const ADMIN_ROLES = ["admin", "superadmin"];
  const defaultView = (role) => (role === "customer" ? "shop" : "dashboard");
  // Customers see the Select Store screen ("stores") until they pick a store;
  // after that "shop" (Product Selection) is the landing screen.
  // Customers must have a selected, serviceable delivery address before they can browse, search or check out.
  const NEEDS_ADDRESS = ["stores", "shop", "search", "categories", "product", "checkout", "confirm"];
  function guardView() {
    if (state.auth && state.auth.role === "customer" && NEEDS_ADDRESS.includes(state.view) && !state.addressReady) {
      state.view = state.addresses.length ? "addresses" : "addaddress"; state.params = {};
      return;
    }
    if (state.auth && state.auth.role === "customer" && state.view === "shop" && (!state.storeChosen || !state.shop)) {
      state.view = "stores"; state.params = {};
    }
  }

  // ---------- State ----------
  const uiDefaults = () => ({
    role: "customer",
    activeMerchantId: "",
    category: "all",
    search: "",
    shop: "",             // customer: selected store id
    shopAuto: true,       // true until the customer picks a store manually
    storeChosen: false,   // customer has explicitly picked a store this session
    view: "shop",
    params: {},
    cart: {},
    cartSizes: {},
    coupon: "",
    auth: null,
    lang: "both",         // both | en | ta
    loc: { pincode: "", lat: null, lng: null, radius: 10 },
  });

  function loadUi() {
    try {
      const raw = localStorage.getItem(UI_KEY);
      const s = raw ? Object.assign(uiDefaults(), JSON.parse(raw)) : uiDefaults();
      if (s.shop === "all") s.shop = "";
      return s;
    } catch (e) { return uiDefaults(); }
  }

  const state = Object.assign(loadUi(), {
    products: [], merchants: [], plans: [], riders: [], orders: [],
    nearby: { stores: [], message: "", origin: null, loading: false, error: "" },
    addresses: [], checkout: { addressId: null, payment: "cod", method: "delivery", idemKey: null, methods: [] },
    notifs: { unread: 0, items: [] }, sub: null, subHistory: [], categories: [], offers: {},
    selectedAddressId: null, addressReady: false, addrCheck: null,
    ready: false, loadingOrders: false,
  });

  const listeners = new Set();

  function persistUi() {
    try {
      const { role, activeMerchantId, category, search, shop, shopAuto, storeChosen, view, params, cart, cartSizes, coupon, auth, lang, loc } = state;
      localStorage.setItem(UI_KEY, JSON.stringify({ role, activeMerchantId, category, search, shop, shopAuto, storeChosen, view, params, cart, cartSizes, coupon, auth, lang, loc }));
    } catch (e) {}
  }
  function emit() { persistUi(); listeners.forEach((fn) => fn(state)); }

  const uuid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID()
    : "k" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

  // ---------- Loaders ----------
  const authed = () => !!state.auth;
  async function refreshReference() {
    const [plans, merchants, products] = await Promise.all([Api.plans(), Api.merchants(), Api.products()]);
    state.plans = plans.map(normPlan);
    state.merchants = merchants.map(normMerchant);
    state.products = products.map(normProduct);
    await refreshCategories();
    if (authed() && ["admin", "superadmin", "merchant", "staff", "rider"].includes(state.auth.role)) {
      try { state.riders = (await Api.riders()).map(normRider); } catch (e) { state.riders = []; }
    } else state.riders = [];
  }
  async function refreshOrders() {
    if (!authed()) { state.orders = []; return; }
    try { state.orders = (await Api.orders()).map(normOrder); }
    catch (e) { if (e.status === 403) state.orders = []; else throw e; }   // e.g. an Admin without "view orders"
  }
  // Categories come from the server (Super Admin / Admin can add more); the shop and the
  // product form read VAASAL_SEED.CATEGORIES, so keep that list in step.
  async function refreshCategories() {
    try {
      const cats = await Api.categories();
      state.categories = cats;
      const list = VAASAL_SEED.CATEGORIES;
      list.length = 0;
      list.push({ id: "all", name: "All", ta: "அனைத்தும்", emoji: "🛒" });
      cats.forEach((c) => list.push({ id: c.code, name: c.name, ta: c.ta || "", emoji: c.emoji || "🛒", subcategories: c.subcategories || [] }));
    } catch (e) { /* keep the bundled list */ }
  }
  async function refreshAddresses() {
    if (authed() && state.auth.role === "customer") {
      try { state.addresses = (await Api.addresses()).map(normAddress); } catch (e) { state.addresses = []; }
    } else state.addresses = [];
  }

  // Customer: location defaults from the registered (default) address.
  function seedLocationFromProfile() {
    const a = state.auth;
    if (!a || a.role !== "customer") return;
    if (!state.loc.pincode && a.pincode) {
      state.loc = Object.assign({}, state.loc, { pincode: a.pincode, lat: a.lat, lng: a.lng });
    }
  }

  async function loadNearby() {
    if (!authed() || state.auth.role !== "customer") return;
    const loc = state.loc;
    if (!loc.pincode && loc.lat == null) {
      state.nearby = { stores: [], message: "", origin: null, loading: false, error: "" };
      return;
    }
    state.nearby = Object.assign({}, state.nearby, { loading: true, error: "" });
    emit();
    try {
      const res = await Api.nearbyStores({
        pincode: loc.pincode || undefined,
        lat: loc.lat != null ? loc.lat : undefined, lng: loc.lng != null ? loc.lng : undefined,
        radius_km: loc.radius || 10,
      });
      const stores = res.stores.map(normStore);
      state.nearby = { stores, message: res.message || "", origin: res.origin, loading: false, error: "" };
      // default store: keep a valid manual choice; else favourite; else nearest available
      const cur = stores.find((s) => s.id === state.shop);
      if (!cur || (state.shopAuto && !cur.available)) {
        const fav = state.auth.favoriteShop && stores.find((s) => s.id === state.auth.favoriteShop && s.available);
        const pick = fav || stores.find((s) => s.available && s.serviceable) || stores.find((s) => s.available) || null;
        state.shop = pick ? pick.id : "";
        state.shopAuto = true;
        if (!cur || !pick) state.storeChosen = false;   // the chosen store is gone → ask again
      }
    } catch (e) {
      state.nearby = { stores: [], message: "", origin: null, loading: false, error: e.message || "Could not load stores" };
    }
    emit();
  }

  // Pick the delivery address (stored choice -> default -> first), check that real merchants serve its PIN code,
  // and point store discovery / product browsing at it.
  const addrKey = () => "vaasal.addr." + ((state.auth && state.auth.email) || "");
  async function resolveAddress(preferId) {
    state.addrCheck = null;
    if (!authed() || state.auth.role !== "customer") { state.addressReady = true; return; }
    const list = state.addresses;
    if (!list.length) { state.selectedAddressId = null; state.addressReady = false; return; }
    let stored = null;
    try { stored = +localStorage.getItem(addrKey()) || null; } catch (e) {}
    const pick = list.find((a) => a.id === preferId) || list.find((a) => a.id === stored) || list.find((a) => a.isDefault) || list[0];
    state.selectedAddressId = pick.id;
    try { localStorage.setItem(addrKey(), String(pick.id)); } catch (e) {}
    try { state.addrCheck = await Api.pinService(pick.pincode); }
    catch (e) { state.addrCheck = { serviceable: false, message: e.message || "Could not check this PIN code" }; }
    state.addressReady = !!state.addrCheck.serviceable;
    if (state.addressReady) state.loc = Object.assign({}, state.loc, { pincode: pick.pincode, lat: pick.lat, lng: pick.lng });
  }
  async function reloadAll() {
    await refreshReference();
    await Promise.all([refreshOrders(), refreshAddresses()]);
    await resolveAddress();
  }

  // ---------- Hash <-> route ----------
  function parseHash() {
    const h = (location.hash || "").replace(/^#\/?/, "");
    if (!h) return null;
    const [path, query] = h.split("?");
    const parts = path.split("/").filter(Boolean);
    const params = {};
    new URLSearchParams(query || "").forEach((v, k) => { params[k] = v; });
    if (parts[1]) params.id = decodeURIComponent(parts[1]);
    return { view: parts[0], params };
  }
  function hashFor(view, params) {
    const p = Object.assign({}, params || {});
    const id = p.id; delete p.id;
    const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== "" && v != null)).toString();
    return "#/" + view + (id ? "/" + encodeURIComponent(id) : "") + (q ? "?" + q : "");
  }
  function validView(role, view) { return (VIEWS[role] || []).includes(view); }

  return {
    get: () => state,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    normOrder, normProduct, uuid,
    defaultView,

    async init() {
      if (Api.token()) {
        try {
          const me = await Api.me();
          Api.setToken(me.token);
          state.auth = authFromApi(me);
          state.role = me.role;
          if (me.merchant_id) state.activeMerchantId = me.merchant_id;
        } catch (e) {
          if (e.status === 401 || e.status === 403) { Api.setToken(null); state.auth = null; }
          else throw e;
        }
      }
      await reloadAll();
      if (state.auth) {
        seedLocationFromProfile();
        // honour a deep link such as #/orders?status=confirmed
        const r = parseHash();
        if (r && validView(state.auth.role, r.view)) { state.view = r.view; state.params = r.params; }
        else if (!validView(state.auth.role, state.view)) { state.view = defaultView(state.auth.role); state.params = {}; }
        guardView();
      }
      state.ready = true;
      emit();
      if (state.auth && state.auth.role === "customer") loadNearby();
    },

    // Called when the URL hash changes (back/forward, pasted deep links).
    syncFromHash() {
      if (!state.auth) return;
      const r = parseHash();
      if (!r || !validView(state.auth.role, r.view)) return;
      if (r.view === state.view && JSON.stringify(r.params) === JSON.stringify(state.params || {})) return;
      state.view = r.view; state.params = r.params;
      guardView();
      emit();
    },
    hashFor, parseHash,

    set(patch) { Object.assign(state, patch); emit(); },
    go(view, params) {
      state.view = view; state.params = params || {};
      guardView();
      emit();
      window.scrollTo({ top: 0 });
    },

    setLang(lang) { state.lang = lang; emit(); },

    // ---------- Customer location & store selection ----------
    async setLocation(loc) {
      state.loc = Object.assign({}, state.loc, { pincode: "", lat: null, lng: null }, loc);
      state.shopAuto = true;
      state.storeChosen = false;     // a new location needs a fresh store choice
      await loadNearby();
    },
    async setRadius(km) {
      state.loc = Object.assign({}, state.loc, { radius: km });
      await loadNearby();
    },
    reloadNearby: () => loadNearby(),
    // Picking a store sends the customer straight to Product Selection and
    // keeps the choice for the rest of the session.
    selectShop(id) {
      state.shop = id; state.shopAuto = false; state.storeChosen = true;
      state.category = "all"; state.search = "";
      state.view = "shop"; state.params = {};
      emit();
      window.scrollTo({ top: 0 });
    },
    // "Change Store": open Select Store again without discarding the current choice.
    changeStore() { state.view = "stores"; state.params = {}; emit(); window.scrollTo({ top: 0 }); },
    storeInfo(id) { return state.nearby.stores.find((s) => s.id === id) || null; },

    // ---------- Sizes ----------
    selectedSize(product) {
      if (!product || !product.sizes || !product.sizes.length) return null;
      const unit = state.cartSizes[product.id];
      return product.sizes.find((s) => s.unit === unit) || product.sizes[0];
    },
    priceFor(product) { const sz = this.selectedSize(product); return sz ? sz.price : product.price; },
    unitFor(product) { const sz = this.selectedSize(product); return sz ? sz.unit : product.unit; },
    setSize(productId, unit) { state.cartSizes[productId] = unit; emit(); },

    // ---------- Cart (client-side, persisted) ----------
    cartMerchantId() {
      const first = Object.keys(state.cart)[0];
      const p = first && state.products.find((x) => x.id === first);
      return p ? p.merchantId : null;
    },
    // returns "ok" | "conflict" (different store) | "max" (stock) | "soldout"
    addToCart(productId, delta = 1) {
      const p = state.products.find((x) => x.id === productId);
      if (!p) return "soldout";
      const q = (state.cart[productId] || 0) + delta;
      if (delta > 0) {
        if (!(p.stock > 0)) return "soldout";
        const cm = this.cartMerchantId();
        if (cm && cm !== p.merchantId) return "conflict";
        if (q > p.stock) return "max";
      }
      if (q <= 0) delete state.cart[productId]; else state.cart[productId] = q;
      state.checkout.idemKey = null;
      emit();
      return "ok";
    },
    setQty(productId, qty) {
      if (qty <= 0) delete state.cart[productId]; else state.cart[productId] = qty;
      state.checkout.idemKey = null;
      emit();
    },
    clearCart() { state.cart = {}; state.cartSizes = {}; state.checkout.idemKey = null; emit(); },
    cartItems() {
      return Object.entries(state.cart).map(([pid, qty]) => {
        const p = state.products.find((x) => x.id === pid);
        if (!p) return null;
        return { product: p, qty, unit: this.unitFor(p), price: this.priceFor(p) };
      }).filter(Boolean);
    },
    cartCount() { return Object.values(state.cart).reduce((a, b) => a + b, 0); },
    cartSubtotal() { return this.cartItems().reduce((s, it) => s + it.price * it.qty, 0); },

    // ---------- Coupons ----------
    COUPONS: { SAVE10: { pct: 10, label: "10% off MRP" } },
    applyCoupon(code) {
      const c = String(code || "").trim().toUpperCase();
      if (this.COUPONS[c]) { state.coupon = c; state.checkout.idemKey = null; emit(); return true; }
      return false;
    },
    clearCoupon() { state.coupon = ""; state.checkout.idemKey = null; emit(); },
    couponInfo() { return state.coupon ? this.COUPONS[state.coupon] : null; },
    couponDiscount() { return this.quote().discount; },

    // Bill preview — mirrors the server's pricing rules (the server is authoritative).
    quote() {
      const items = this.cartItems();
      const m = this.merchantById(this.cartMerchantId());
      const subtotal = items.reduce((s, it) => s + it.price * it.qty, 0);
      const info = this.couponInfo();
      const discount = info ? Math.round(subtotal * info.pct / 100) : 0;
      // Preferred Customer discount of this store (mirrors services.compute_totals; the server decides at checkout)
      const off = m && state.offers[m.id];
      const preferredPct = off && off.preferred ? +off.preferred_pct || 0 : 0;
      const preferred = preferredPct ? Math.max(Math.min(Math.round(subtotal * preferredPct / 100), subtotal - discount), 0) : 0;
      const factor = subtotal ? (subtotal - discount - preferred) / subtotal : 1;
      let tax = 0;
      items.forEach((it) => { tax += it.price * it.qty * factor * (it.product.taxPct || 0) / 100; });
      tax = Math.round(tax);
      const discounted = subtotal - discount - preferred;
      const fee = m && m.deliveryFee != null ? m.deliveryFee : 29;
      const freeAbove = m && m.freeDeliveryAbove != null ? m.freeDeliveryAbove : 499;
      const pickup = state.checkout.method === "pickup" && !!(m && m.pickupEnabled);
      const delivery = pickup || subtotal === 0 || discounted >= freeAbove ? 0 : fee;
      const convenience = subtotal > 0 && m ? Math.max(+m.convenienceFee || 0, 0) : 0;      // set per merchant by the Super Admin
      return { items, merchant: m, subtotal, discount, preferred, preferredPct, tax, delivery, convenience, freeAbove, pickup, total: discounted + tax + delivery + convenience,
        count: items.reduce((s, it) => s + it.qty, 0) };
    },

    // ---------- Auth ----------
    async login(auth) {
      window.dispatchEvent(new Event("vaasal:session"));        // forget the previous user's checkout form
      state.auth = auth;
      state.role = auth.role;
      if (auth.merchantId) state.activeMerchantId = auth.merchantId;
      state.view = defaultView(auth.role); state.params = {};
      state.shop = ""; state.shopAuto = true; state.storeChosen = false;
      guardView();
      state.loc = { pincode: "", lat: null, lng: null, radius: 10 };
      await reloadAll();
      seedLocationFromProfile();
      const r = parseHash();
      if (auth.role === "customer") {
        // CR-11: after signing in, customers start on their Delivery Address page (saved addresses + Add New Address)
        state.view = state.addresses.length ? "addresses" : "addaddress"; state.params = {};
      } else if (r && validView(auth.role, r.view)) { state.view = r.view; state.params = r.params; }
      guardView();
      emit();
      if (auth.role === "customer") loadNearby();
    },

    async saveProfile(patch) {
      const body = {};
      ["name", "address", "area", "phone", "pincode", "lat", "lng"].forEach((k) => { if (patch[k] !== undefined) body[k] = patch[k]; });
      if (patch.favoriteShop !== undefined) body.favorite_shop = patch.favoriteShop;
      const me = await Api.updateProfile(body);
      Api.setToken(me.token);
      state.auth = authFromApi(me);
      emit();
      return state.auth;
    },
    async setFavoriteShop(merchantId) { return this.saveProfile({ favoriteShop: merchantId || "" }); },
    logout() {
      window.dispatchEvent(new Event("vaasal:session"));
      Api.setToken(null);
      Object.assign(state, { auth: null, view: "shop", params: {}, cart: {}, cartSizes: {}, coupon: "",
        orders: [], riders: [], addresses: [], shop: "", shopAuto: true, storeChosen: false, sub: null, subHistory: [],
        notifs: { unread: 0, items: [] }, role: "customer", selectedAddressId: null, addressReady: false, addrCheck: null, offers: {},
        nearby: { stores: [], message: "", origin: null, loading: false, error: "" },
        loc: { pincode: "", lat: null, lng: null, radius: 10 },
        checkout: { addressId: null, payment: "cod", method: "delivery", idemKey: null, methods: [] } });
      history.replaceState(null, "", location.pathname);
      emit();
    },
    isAuthed() { return !!state.auth; },

    // ---------- Addresses ----------
    async reloadAddresses() { await refreshAddresses(); emit(); },
    async saveAddress(id, data) {
      const body = { label: data.label || "Home", name: data.name || "", phone: data.phone || "",
        line1: data.line1, area: data.area || "", city: data.city || "", state: data.state || "", landmark: data.landmark || "", pincode: data.pincode,
        lat: data.lat != null ? data.lat : null, lng: data.lng != null ? data.lng : null,
        is_default: !!data.isDefault };
      const saved = id ? await Api.updateAddress(id, body) : await Api.addAddress(body);
      await refreshAddresses();
      // keep the cached profile (default address) in step
      try { const me = await Api.me(); state.auth = authFromApi(me); } catch (e) {}
      if (!state.addressReady || !id) await resolveAddress(saved.id);       // first address / new address becomes the delivery address
      emit();
      return normAddress(saved);
    },
    addressById(id) { return state.addresses.find((a) => a.id === id); },
    selectedAddress() { return state.addresses.find((a) => a.id === state.selectedAddressId) || null; },
    // Choose the delivery address for browsing: re-checks merchant coverage and refreshes the nearby stores / products.
    async selectAddress(id, opts) {
      opts = opts || {};
      await resolveAddress(id);
      if (state.addressReady && !opts.keepStore) {
        state.shop = ""; state.shopAuto = true; state.storeChosen = false;
        emit();
        await loadNearby();
      }
      emit();
      return state.addrCheck;
    },
    async makeDefaultAddress(id) {
      const a = state.addresses.find((x) => x.id === id);
      await this.saveAddress(id, Object.assign({}, a, { isDefault: true }));
    },
    async removeAddress(id) {
      await Api.deleteAddress(id);
      await refreshAddresses();
      if (state.checkout.addressId === id) state.checkout.addressId = null;
      await resolveAddress(state.selectedAddressId === id ? null : state.selectedAddressId);
      guardView();
      emit();
    },
    async loadPaymentMethods(merchantId) {
      const methods = await Api.paymentMethods(merchantId);
      state.checkout.methods = methods;
      if (!methods.find((m) => m.code === state.checkout.payment)) state.checkout.payment = methods.length ? methods[0].code : "";
      emit();
      return methods;
    },

    // ---------- Orders ----------
    upsertOrder(raw) {
      const o = normOrder(raw);
      const i = state.orders.findIndex((x) => x.id === o.id);
      if (i >= 0) state.orders[i] = o; else state.orders.unshift(o);
      return o;
    },
    async placeOrder(details) {
      const q = this.quote();
      if (!state.checkout.idemKey) state.checkout.idemKey = uuid();
      const payload = {
        address_id: details.addressId || null,        // the server reads the saved address (and the customer's profile name)
        area: details.area || "", address: details.address || "", phone: details.phone || "",
        pincode: details.pincode || "", lat: details.lat != null ? details.lat : null,
        lng: details.lng != null ? details.lng : null,
        payment_method: details.payment || "cod", coupon: state.coupon || "",
        idempotency_key: state.checkout.idemKey,
        payment_details: details.paymentDetails || null,
        delivery_method: q.pickup ? "pickup" : "delivery",
        lines: q.items.map(({ product, qty, unit, price }) => ({
          id: product.id, name: product.name, qty, price, unit: unit || "", emoji: product.emoji })),
      };
      const created = this.upsertOrder(await Api.placeOrder(payload));
      state.cart = {}; state.cartSizes = {}; state.coupon = ""; state.checkout.idemKey = null;
      // refresh stock levels + order list
      state.products = (await Api.products()).map(normProduct);
      emit();
      return created;
    },
    async reorder(orderId) {
      const o = state.orders.find((x) => x.id === orderId);
      if (!o || !o.lines) return 0;
      let added = 0;
      for (const l of o.lines) {
        const p = state.products.find((x) => x.id === l.id);
        if (!p || !(p.stock > 0)) continue;
        if (l.unit) state.cartSizes[p.id] = l.unit;
        const cm = this.cartMerchantId();
        if (cm && cm !== p.merchantId) { state.cart = {}; }
        state.cart[l.id] = Math.min((state.cart[l.id] || 0) + l.qty, p.stock);
        added += l.qty;
      }
      state.checkout.idemKey = null;
      emit();
      return added;
    },
    myOrders() { return state.orders.slice(); },
    async fetchOrder(id) {
      const raw = await Api.order(id);
      const o = this.upsertOrder(raw);
      emit();
      return o;
    },
    async refreshOrders() { await refreshOrders(); emit(); },
    async setOrderStatus(orderId, status, reason) {
      const o = this.upsertOrder(await Api.setOrderStatus(orderId, status, reason));
      emit();
      return o;
    },
    async advanceOrder(orderId) {
      const o = this.upsertOrder(await Api.advanceOrder(orderId));
      emit();
      return o;
    },
    async adminSetOrderStatus(orderId, status, reason, notify) {
      const o = this.upsertOrder(await Api.adminSetOrderStatus(orderId, { status, reason, notify: notify !== false }));
      emit();
      return o;
    },
    async assignStaff(orderId, staffId) {
      const o = this.upsertOrder(await Api.assignStaff(orderId, { staff_id: staffId || null }));
      emit();
      return o;
    },
    async assignOrder(orderId, riderId) {
      const o = this.upsertOrder(await Api.assignOrder(orderId, { rider_id: riderId }));
      emit();
      return o;
    },
    async setPayment(orderId, status, ref) {
      const o = this.upsertOrder(await Api.setPayment(orderId, { payment_status: status, payment_ref: ref || "" }));
      emit();
      return o;
    },
    async toggleRiderOnline(riderId) {
      await Api.toggleRiderOnline(riderId);
      state.riders = (await Api.riders()).map(normRider);
      emit();
    },
    async saveRider(id, body) {
      if (id) await Api.updateRider(id, body); else await Api.createRider(body);
      state.riders = (await Api.riders()).map(normRider);
      emit();
    },
    async removeRider(id) {
      await Api.deleteRider(id);
      state.riders = state.riders.filter((r) => r.id !== id);
      emit();
    },
    async updateRiderProfile(body) {
      await Api.updateRiderProfile(body);
      state.riders = (await Api.riders()).map(normRider);
      emit();
    },

    // ---------- Notifications ----------
    async refreshNotifications() {
      if (!authed()) return;
      try {
        const r = await Api.notifications();
        const changed = r.unread !== state.notifs.unread || (r.items[0] && r.items[0].id) !== (state.notifs.items[0] && state.notifs.items[0].id);
        state.notifs = r;
        if (changed) emit();
      } catch (e) { /* silent */ }
    },
    async markNotificationsRead() {
      await Api.readNotifications();
      state.notifs = Object.assign({}, state.notifs, { unread: 0, items: state.notifs.items.map((n) => Object.assign({}, n, { read: true })) });
      emit();
    },

    // ---------- Merchant: products ----------
    productPayload(prod) {
      return { sku: prod.sku || "", brand: prod.brand || "", description: prod.description || "",
        subcategory: prod.subcategory || "",
        name: prod.name, ta: prod.ta, category: prod.category,
        price: prod.price, was: prod.was, unit: prod.unit, emoji: prod.emoji,
        merchant_id: prod.merchantId, stock: prod.stock, tags: prod.tags || [],
        sizes: prod.sizes || [], keywords: prod.keywords || "",
        image_url: prod.imageUrl || "", tax_pct: prod.taxPct || 0,
        purchase_price: prod.purchasePrice != null ? prod.purchasePrice : null, merchant_sku: prod.merchantSku || "" };
    },
    async addProduct(prod) {
      await Api.createProduct(this.productPayload(prod));
      state.products = (await Api.products()).map(normProduct);
      emit();
    },
    async updateProduct(id, patch) {
      const cur = state.products.find((x) => x.id === id) || {};
      await Api.updateProduct(id, this.productPayload(Object.assign({}, cur, patch)));
      state.products = (await Api.products()).map(normProduct);
      emit();
    },
    async removeProduct(id) {
      await Api.deleteProduct(id);
      state.products = state.products.filter((x) => x.id !== id);
      emit();
    },

    // ---------- Merchant: own store + subscription ----------
    async updateMyStore(patch) {
      await Api.updateMyStore(patch);
      state.merchants = (await Api.merchants()).map(normMerchant);
      emit();
    },
    // Offers for the signed-in customer at a store (Preferred Customer %). Cached for a minute.
    async loadOffers(merchantId) {
      if (!merchantId || !state.auth || state.auth.role !== "customer") return null;
      const cur = state.offers[merchantId];
      if (cur && Date.now() - cur.at < 60000) return cur;
      try {
        const o = await Api.offers(merchantId);
        const changed = !cur || cur.preferred !== o.preferred || cur.preferred_pct !== o.preferred_pct;
        state.offers[merchantId] = Object.assign(o, { at: Date.now() });
        if (changed) emit();
        return state.offers[merchantId];
      } catch (e) { return null; }
    },
    async loadSubscription() {
      const [sub, hist, merchants] = await Promise.all([Api.subscription(), Api.subscriptionHistory(), Api.merchants()]);
      state.sub = sub; state.subHistory = hist;
      state.merchants = merchants.map(normMerchant);
      emit();
    },

    // ---------- Admin: merchants + subscriptions ----------
    merchantPayload(m) {
      return { name: m.name, owner: m.owner, area: m.area, phone: m.phone, rating: m.rating || 5.0,
        plan_id: m.planId, status: m.status, joined: m.joined || "", short_code: m.shortCode || null,
        address: m.address || "", email: m.email || "", gstin: m.gstin || "", logo_url: m.logoUrl || "",
        upi_id: m.upiId || "", pickup_enabled: m.pickupEnabled !== false, pincode: m.pincode || null, lat: m.lat != null ? m.lat : null,
        lng: m.lng != null ? m.lng : null, service_radius_km: m.serviceRadiusKm || 10,
        state: m.state || "",
        accepting_orders: m.acceptingOrders !== false, delivery_fee: m.deliveryFee != null ? m.deliveryFee : 29, convenience_fee: m.convenienceFee || 0,
        free_delivery_above: m.freeDeliveryAbove != null ? m.freeDeliveryAbove : 499, delivery_eta: m.deliveryEta || "" };
    },
    async addMerchant(m) {
      await Api.createMerchant(Object.assign(this.merchantPayload(m), {
        login_email: m.loginEmail || null, password: m.password || null }));
      state.merchants = (await Api.merchants()).map(normMerchant);
      emit();
    },
    async updateMerchant(id, patch) {
      const cur = state.merchants.find((x) => x.id === id) || {};
      await Api.updateMerchant(id, this.merchantPayload(Object.assign({}, cur, patch)));
      state.merchants = (await Api.merchants()).map(normMerchant);
      emit();
    },
    async removeMerchant(id) {
      await Api.deleteMerchant(id);
      state.merchants = state.merchants.filter((x) => x.id !== id);
      emit();
    },
    async assignPlan(merchantId, planId, status) {
      await Api.assignPlan(merchantId, { plan_id: planId, status: status || null });
      state.merchants = (await Api.merchants()).map(normMerchant);
      emit();
    },
    async setMerchantLogin(merchantId, loginEmail, password) {
      await Api.setMerchantLogin(merchantId, { login_email: loginEmail, password });
      state.merchants = (await Api.merchants()).map(normMerchant);
      emit();
    },

    // ---------- Admin: plans ----------
    planPayload(p) {
      return { name: p.name, monthly_base: p.monthlyBase, discount_pct: p.discountPct, gst_pct: p.gstPct,
        cycle: p.cycle, featured: p.featured, tagline: p.tagline,
        limits: p.limits, features: p.features, auto_features: !!p.autoFeatures, duration_days: p.durationDays || 30,
        permissions: p.permissions || {}, limitations: p.limitations || [], sort_order: p.sortOrder || 0,
        note: p.note || "" };
    },
    async addPlan(plan) {
      await Api.createPlan(this.planPayload(plan));
      state.plans = (await Api.plans()).map(normPlan);
      emit();
    },
    async updatePlan(id, patch) {
      const cur = state.plans.find((x) => x.id === id) || {};
      await Api.updatePlan(id, this.planPayload(Object.assign({}, cur, patch)));
      state.plans = (await Api.plans()).map(normPlan);
      emit();
    },
    async refreshMerchants() { state.merchants = (await Api.merchants()).map(normMerchant); emit(); },
    async refreshPlans() { state.plans = (await Api.plans()).map(normPlan); emit(); },
    async removePlan(id) {
      await Api.deletePlan(id);
      state.plans = state.plans.filter((x) => x.id !== id);
      emit();
    },

    // ---------- Lookups ----------
    planById(id) { return state.plans.find((p) => p.id === id); },
    merchantById(id) { return state.merchants.find((m) => m.id === id); },
    riderById(id) { return state.riders.find((r) => r.id === id); },
    productsByMerchant(id) { return state.products.filter((p) => p.merchantId === id); },
    ordersByMerchant(id) { return state.orders.filter((o) => o.merchantId === id); },
    ordersByRider(id) { return state.orders.filter((o) => o.assignedTo === id); },
    availableOrders() {
      return state.orders.filter((o) => !o.assignedTo && ["confirmed", "packing"].includes(o.status));
    },
    myMerchantId() { return state.auth && state.auth.merchantId; },
    // Permission check used to show / hide UI. The server enforces the same rules.
    can(perm) { return !!(state.auth && (state.auth.permissions || []).includes(perm)); },
    isStoreRole() { return !!(state.auth && STORE_ROLES.includes(state.auth.role)); },
    isAdminRole() { return !!(state.auth && ADMIN_ROLES.includes(state.auth.role)); },
    // Search results are merged into the product cache (no re-render) so the cart can price them.
    upsertProducts(list) {
      list.forEach((raw) => {
        const p = normProduct(raw), i = state.products.findIndex((x) => x.id === p.id);
        if (i >= 0) state.products[i] = Object.assign({}, state.products[i], p); else state.products.push(p);
      });
    },
    async refreshProducts() { state.products = (await Api.products()).map(normProduct); emit(); },
    async refreshCategories() { await refreshCategories(); },   // no emit: callers redraw their own panel
    categories() { return state.categories || []; },
    myMerchant() { return state.merchants.find((m) => m.id === this.myMerchantId()); },
    orderById(id) { return state.orders.find((o) => o.id === id || o.orderNo === id); },
  };
})();
