/* ============================================================
   VAASAL — Seed / test data
   Grocery catalog, merchants, subscription plans, orders
   ============================================================ */

window.VAASAL_SEED = (function () {

  // Catalog is limited to these categories across the app.
  const CATEGORIES = [
    { id: "all",        name: "All",        ta: "அனைத்தும்",      emoji: "🛒" },
    { id: "staples",    name: "Rice & Dal", ta: "அரிசி பருப்பு",   emoji: "🍚" },
    { id: "spices",     name: "Spices",     ta: "மசாலா",          emoji: "🌶️" },
    { id: "beverages",  name: "Beverages",  ta: "பானங்கள்",       emoji: "🧃" },
    { id: "snacks",     name: "Snacks",     ta: "தின்பண்டங்கள்",   emoji: "🍿" },
    { id: "household",  name: "Household",  ta: "வீட்டு பொருட்கள்", emoji: "🧼" },
  ];

  // Merchants (grocery stores on the platform)
  const MERCHANTS = [
    { id: "m1", name: "Annam Fresh Mart",     owner: "Karthik R.",   area: "T. Nagar, Chennai",   phone: "+91 98400 11223", rating: 4.7, planId: "p3", status: "active",   joined: "2025-03-12" },
    { id: "m2", name: "Green Valley Organics", owner: "Lakshmi S.",   area: "Adyar, Chennai",      phone: "+91 98400 44556", rating: 4.9, planId: "p2", status: "active",   joined: "2025-05-02" },
    { id: "m3", name: "Daily Needs Super",     owner: "Imran K.",     area: "Velachery, Chennai",  phone: "+91 98400 77889", rating: 4.4, planId: "p1", status: "trial",    joined: "2026-10-20" },
    { id: "m4", name: "Madurai Spice House",   owner: "Priya V.",     area: "Anna Nagar, Chennai", phone: "+91 98400 33221", rating: 4.6, planId: "p2", status: "active",   joined: "2025-08-18" },
    { id: "m5", name: "Coastal Kirana",        owner: "Suresh B.",    area: "Besant Nagar, Chennai", phone:"+91 98400 66554", rating: 4.2, planId: "p1", status: "expired",  joined: "2025-01-09" },
  ];

  // Subscription plans the Admin offers to merchants
  const PLANS = [
    {
      id: "p1", name: "Starter", price: 499, cycle: "month", featured: false,
      tagline: "For new neighbourhood stores",
      limits: { products: 50, orders: 300, commission: "6%" },
      features: ["List up to 50 products", "300 orders / month", "Basic store page", "Email support"],
    },
    {
      id: "p2", name: "Growth", price: 1299, cycle: "month", featured: true,
      tagline: "Most popular for busy marts",
      limits: { products: 300, orders: 2000, commission: "4%" },
      features: ["List up to 300 products", "2,000 orders / month", "Featured in search", "Promo banners", "Priority support"],
    },
    {
      id: "p3", name: "Enterprise", price: 2999, cycle: "month", featured: false,
      tagline: "For multi-location chains",
      limits: { products: "Unlimited", orders: "Unlimited", commission: "2.5%" },
      features: ["Unlimited products", "Unlimited orders", "Multi-branch tools", "Dedicated manager", "Lowest commission"],
    },
  ];

  // Grocery catalog (general test data)
  const P = (id, name, ta, cat, price, was, unit, emoji, merchantId, stock, tags) =>
    ({ id, name, ta, category: cat, price, was: was || null, unit, emoji, merchantId, stock, tags: tags || [] });

  const PRODUCTS = [
    // Vegetables
    P("v1","Tomato","தக்காளி","vegetables",28,36,"1 kg","🍅","m1",120,["deal"]),
    P("v2","Onion (Big)","வெங்காயம்","vegetables",34,null,"1 kg","🧅","m1",200,[]),
    P("v3","Potato","உருளைக்கிழங்கு","vegetables",30,null,"1 kg","🥔","m3",160,[]),
    P("v4","Carrot","கேரட்","vegetables",48,null,"500 g","🥕","m2",80,["organic"]),
    P("v5","Lady's Finger","வெண்டைக்காய்","vegetables",40,52,"500 g","🫑","m1",60,["deal"]),
    P("v6","Spinach Bunch","கீரை","vegetables",18,null,"1 bunch","🥬","m2",45,["organic"]),
    P("v7","Green Chilli","பச்சை மிளகாய்","vegetables",22,null,"250 g","🌶️","m4",70,[]),
    P("v8","Brinjal","கத்தரிக்காய்","vegetables",38,null,"500 g","🍆","m3",55,[]),

    // Fruits
    P("f1","Banana (Yelakki)","ஏலக்கி வாழைப்பழம்","fruits",54,null,"1 dozen","🍌","m2",90,["organic"]),
    P("f2","Apple (Shimla)","ஆப்பிள்","fruits",168,199,"1 kg","🍎","m1",70,["deal"]),
    P("f3","Orange","ஆரஞ்சு","fruits",96,null,"1 kg","🍊","m3",64,[]),
    P("f4","Mango (Alphonso)","மாம்பழம்","fruits",240,null,"1 kg","🥭","m4",40,[]),
    P("f5","Pomegranate","மாதுளை","fruits",180,null,"500 g","🍈","m2",35,["organic"]),
    P("f6","Grapes","திராட்சை","fruits",88,110,"500 g","🍇","m1",50,["deal"]),

    // Dairy & Eggs
    P("d1","Full Cream Milk","பால்","dairy",32,null,"500 ml","🥛","m1",300,[]),
    P("d2","Curd","தயிர்","dairy",40,null,"400 g","🥣","m1",150,[]),
    P("d3","Paneer","பன்னீர்","dairy",94,null,"200 g","🧀","m2",60,["organic"]),
    P("d4","Butter","வெண்ணெய்","dairy",56,null,"100 g","🧈","m3",80,[]),
    P("d5","Farm Eggs","முட்டை","dairy",72,84,"6 pcs","🥚","m5",120,["deal"]),
    P("d6","Ghee","நெய்","dairy",310,null,"500 ml","🫙","m4",40,["organic"]),

    // Staples
    P("s1","Ponni Boiled Rice","பொன்னி அரிசி","staples",640,null,"10 kg","🍚","m1",50,[]),
    P("s2","Toor Dal","துவரம் பருப்பு","staples",148,null,"1 kg","🫘","m3",90,[]),
    P("s3","Urad Dal","உளுந்து","staples",162,180,"1 kg","🫘","m4",70,["deal"]),
    P("s4","Wheat Flour (Atta)","கோதுமை மாவு","staples",58,null,"1 kg","🌾","m1",110,[]),
    P("s5","Idli Rice","இட்லி அரிசி","staples",560,null,"10 kg","🍚","m3",40,[]),

    // Spices
    P("sp1","Turmeric Powder","மஞ்சள் தூள்","spices",44,null,"100 g","🟡","m4",140,["organic"]),
    P("sp2","Red Chilli Powder","மிளகாய் தூள்","spices",68,null,"200 g","🌶️","m4",120,[]),
    P("sp3","Coriander Powder","தனியா தூள்","spices",52,null,"200 g","🟤","m4",100,[]),
    P("sp4","Mustard Seeds","கடுகு","spices",38,null,"200 g","⚫","m4",90,[]),
    P("sp5","Sambar Powder","சாம்பார் பொடி","spices",96,112,"200 g","🧂","m4",75,["deal"]),

    // Bakery
    P("b1","Whole Wheat Bread","கோதுமை ரொட்டி","bakery",42,null,"400 g","🍞","m3",60,[]),
    P("b2","Butter Biscuits","வெண்ணெய் பிஸ்கட்","bakery",30,null,"200 g","🍪","m3",140,[]),
    P("b3","Rusk Toast","ரஸ்க்","bakery",48,null,"300 g","🥖","m1",80,[]),

    // Beverages
    P("bv1","Filter Coffee Powder","காபி பொடி","beverages",185,null,"250 g","☕","m1",70,["organic"]),
    P("bv2","Tea Dust","தேயிலை","beverages",140,165,"250 g","🍵","m3",90,["deal"]),
    P("bv3","Tender Coconut Water","இளநீர்","beverages",45,null,"1 btl","🥥","m5",50,[]),
    P("bv4","Fresh Lime Soda Mix","எலுமிச்சை","beverages",60,null,"500 ml","🧃","m2",65,[]),

    // Snacks
    P("sn1","Murukku","முறுக்கு","snacks",85,null,"250 g","🥨","m1",80,[]),
    P("sn2","Banana Chips","வாழைக்காய் சிப்ஸ்","snacks",92,110,"250 g","🍌","m5",70,["deal"]),
    P("sn3","Mixture","மிக்சர்","snacks",78,null,"250 g","🥜","m1",90,[]),
    P("sn4","Roasted Peanuts","வேர்கடலை","snacks",64,null,"500 g","🥜","m3",100,[]),

    // Household
    P("h1","Dish Wash Liquid","பாத்திர சோப்பு","household",99,120,"500 ml","🧴","m3",120,["deal"]),
    P("h2","Detergent Powder","சலவை பொடி","household",210,null,"2 kg","🧺","m3",80,[]),
    P("h3","Floor Cleaner","தரை சுத்தம்","household",135,null,"1 L","🧼","m5",60,[]),
    P("h4","Garbage Bags","குப்பை பைகள்","household",85,null,"30 pcs","🗑️","m3",110,[]),
  ];

  // Delivery agents / riders on the platform
  const RIDERS = [
    { id: "r1", name: "Mani K.",    phone: "+91 90000 11111", vehicle: "Bike · TN-09 BK 4412", zone: "Chennai South", rating: 4.8, online: true },
    { id: "r2", name: "Selva P.",   phone: "+91 90000 22222", vehicle: "Bike · TN-01 AC 9087", zone: "Chennai Central", rating: 4.6, online: true },
    { id: "r3", name: "Arjun D.",   phone: "+91 90000 33333", vehicle: "Scooter · TN-10 ZX 5521", zone: "Chennai North", rating: 4.9, online: false },
  ];

  // Sample customer orders (used in merchant + admin + rider views)
  // stage: 0 Placed · 1 Packing · 2 On the way · 3 Delivered
  const ORDERS = [
    { id: "VSL-10231", merchantId: "m1", customer: "Divya M.",   area: "T. Nagar",   address: "12, Habibullah Rd", phone: "+91 98111 20001", items: 6, total: 486, status: "delivered", placedAt: "2026-11-05 09:12", stage: 3, assignedTo: "r1" },
    { id: "VSL-10232", merchantId: "m2", customer: "Rahul J.",   area: "Adyar",      address: "4B, Gandhi Nagar", phone: "+91 98111 20002", items: 3, total: 322, status: "out",       placedAt: "2026-11-06 08:40", stage: 2, assignedTo: "r1" },
    { id: "VSL-10233", merchantId: "m1", customer: "Fatima A.",  area: "Nungambakkam", address: "27, Sterling Rd", phone: "+91 98111 20003", items: 9, total: 740, status: "packing", placedAt: "2026-11-06 10:05", stage: 1, assignedTo: "r2" },
    { id: "VSL-10234", merchantId: "m3", customer: "Vignesh P.", area: "Velachery",  address: "9, Vijaya Nagar", phone: "+91 98111 20004", items: 4, total: 268, status: "placed",    placedAt: "2026-11-06 10:22", stage: 0, assignedTo: null },
    { id: "VSL-10235", merchantId: "m4", customer: "Anitha R.",  area: "Anna Nagar", address: "55, 3rd Ave", phone: "+91 98111 20005", items: 5, total: 512, status: "delivered", placedAt: "2026-11-04 17:30", stage: 3, assignedTo: "r2" },
    { id: "VSL-10236", merchantId: "m2", customer: "Karan S.",   area: "Besant Nagar", address: "18, Beach Rd", phone: "+91 98111 20006", items: 2, total: 184, status: "packing", placedAt: "2026-11-06 11:01", stage: 1, assignedTo: null },
  ];

  return { CATEGORIES, MERCHANTS, PLANS, PRODUCTS, ORDERS, RIDERS };
})();
