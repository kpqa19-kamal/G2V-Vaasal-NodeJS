"""Vaasal — seed the SQLite database with grocery test data.

Idempotent: wipes and repopulates core reference tables (plans, merchants,
products, riders) and demo users + sample orders on every run.
"""
from database import Base, engine, SessionLocal
import models
import migrate
from auth import hash_password

PLANS = migrate.PLAN_DEFS

MERCHANTS = [
    dict(id="m1", short_code="AFM", pincode="600017", upi_id="annam.demo@vaasal.test", name="Annam Fresh Mart", owner="Karthik R.", area="T. Nagar, Chennai", phone="+91 98400 11223", rating=4.7, plan_id="p3", status="active", joined="2025-03-12", login_email="karthik@annam.store"),
    dict(id="m2", short_code="GVO", pincode="600020", upi_id="greenvalley.demo@vaasal.test", name="Green Valley Organics", owner="Lakshmi S.", area="Adyar, Chennai", phone="+91 98400 44556", rating=4.9, plan_id="p2", status="active", joined="2025-05-02"),
    dict(id="m3", short_code="DNS", pincode="600042", upi_id="", name="Daily Needs Super", owner="Imran K.", area="Velachery, Chennai", phone="+91 98400 77889", rating=4.4, plan_id="p1", status="trial", joined="2026-10-20"),
    dict(id="m4", short_code="MSH", pincode="600040", upi_id="maduraispice.demo@vaasal.test", name="Madurai Spice House", owner="Priya V.", area="Anna Nagar, Chennai", phone="+91 98400 33221", rating=4.6, plan_id="p2", status="active", joined="2025-08-18"),
    dict(id="m5", short_code="CKI", pincode="600090", upi_id="", name="Coastal Kirana", owner="Suresh B.", area="Besant Nagar, Chennai", phone="+91 98400 66554", rating=4.2, plan_id="p1", status="expired", joined="2025-01-09"),
    dict(id="m6", short_code="SGPS", pincode="600004", upi_id="saiganesh.demo@vaasal.test", name="Sai Ganesh Provision Store", owner="Sai Ganesh", area="Mylapore, Chennai", phone="+91 98401 55667", rating=4.5, plan_id="p2", status="active", joined="2026-11-06"),
]

RIDERS = [
    dict(id="r1", pincode="600042", name="Mani K.", phone="+91 90000 11111", vehicle="Bike · TN-09 BK 4412", zone="Chennai South", rating=4.8, online=True),
    dict(id="r2", pincode="600017", name="Selva P.", phone="+91 90000 22222", vehicle="Bike · TN-01 AC 9087", zone="Chennai Central", rating=4.6, online=True),
    dict(id="r3", pincode="600040", name="Arjun D.", phone="+91 90000 33333", vehicle="Scooter · TN-10 ZX 5521", zone="Chennai North", rating=4.9, online=False),
]


def _p(pid, name, ta, cat, price, was, unit, emoji, mid, stock, tags):
    return dict(id=pid, name=name, ta=ta, category=cat, price=price, was=was,
                unit=unit, emoji=emoji, merchant_id=mid, stock=stock, tags=tags or [])


def _sized(pid, name, ta, emoji, base_500g, keywords="", mid="m6", stock=80, tags=None):
    """A Rice & Dal product offered in 500 g, 1 kg and 25 kg.

    Prices scale from the 500 g base: 1 kg ≈ 1.9x (small bulk discount),
    25 kg ≈ 46x (wholesale discount). Default size is 1 kg.
    `keywords` powers free-text search (use-cases, aliases).
    """
    p500 = base_500g
    p1kg = round(base_500g * 1.9)
    p25kg = round(base_500g * 46)
    sizes = [
        {"unit": "500 g", "price": p500},
        {"unit": "1 kg", "price": p1kg},
        {"unit": "25 kg", "price": p25kg},
    ]
    return dict(id=pid, name=name, ta=ta, category="staples", price=p1kg, was=None,
                unit="1 kg", emoji=emoji, merchant_id=mid, stock=stock,
                tags=tags or [], sizes=sizes, keywords=keywords)


# Sai Ganesh Provision Store — full Rice & Dal range (each in 500 g / 1 kg / 25 kg)
SAI_RICE_DAL = [
    # Rice varieties
    _sized("sg-r1",  "Ponni Rice",        "பொன்னி அரிசி",       "🍚", 34, "everyday white rice tamil nadu meals", tags=["deal"]),
    _sized("sg-r2",  "Sona Masoori Rice", "சோனா மசூரி அரிசி",   "🍚", 32, "light medium grain daily meals"),
    _sized("sg-r3",  "Idli Rice",         "இட்லி அரிசி",         "🍚", 30, "parboiled idli dosa batter breakfast tiffin"),
    _sized("sg-r4",  "Raw Rice (Pachai Arisi)", "பச்சை அரிசி",  "🍚", 31, "pachai arisi dosa kolam cooking"),
    _sized("sg-r5",  "Basmati Rice",      "பாஸ்மதி அரிசி",      "🍚", 82, "long grain aromatic biryani pulao"),
    _sized("sg-r6",  "Seeraga Samba Rice", "சீரக சம்பா அரிசி",  "🍚", 95, "small grain aromatic tamil biryani"),
    _sized("sg-r7",  "Matta Rice (Kerala Red)", "மட்ட அரிசி",   "🍚", 44, "kerala red rice thick fibre"),
    _sized("sg-r8",  "Brown Rice",        "பிரவுன் அரிசி",       "🍚", 52, "unpolished whole grain healthy fibre"),
    _sized("sg-r9",  "Mappillai Samba Rice", "மாப்பிள்ளை சம்பா", "🍚", 68, "traditional red rice"),
    _sized("sg-r10", "Karuppu Kavuni (Black Rice)", "கருப்பு கவுனி", "⚫", 120, "black rice traditional antioxidant", tags=["organic"]),
    _sized("sg-r11", "Poha (Aval)",       "அவல்",               "🍚", 28, "flattened rice quick breakfast poha aval"),
    _sized("sg-r12", "Puffed Rice (Pori)", "பொரி",              "🍚", 24, "puffed rice pori snacks bhel"),
    # Dal varieties
    _sized("sg-d1",  "Toor Dal",          "துவரம் பருப்பு",      "🫘", 78, "thuvaram paruppu sambar rasam kootu"),
    _sized("sg-d2",  "Moong Dal",         "பாசிப் பருப்பு",       "🫘", 70, "pasi paruppu pongal payasam light digest"),
    _sized("sg-d3",  "Urad Dal",          "உளுத்தம் பருப்பு",     "🫘", 86, "ulutham paruppu idli dosa vada tempering", tags=["deal"]),
    _sized("sg-d4",  "Chana Dal",         "கடலைப் பருப்பு",      "🫘", 62, "kadalai paruppu chutney vadai curry"),
    _sized("sg-d5",  "Masoor Dal",        "மைசூர் பருப்பு",      "🫘", 66, "red lentils quick cook dal soup"),
    _sized("sg-d6",  "Whole Green Moong", "பச்சைப் பயறு",       "🫛", 72, "green gram sprouts sundal"),
    _sized("sg-d7",  "Whole Urad (Black Gram)", "முழு உளுந்து", "⚫", 90, "black gram dal makhani"),
    _sized("sg-d8",  "Kabuli Chana (Chickpeas)", "கொண்டைக் கடலை", "🫘", 84, "chickpeas chole sundal"),
    _sized("sg-d9",  "Rajma (Kidney Beans)", "ராஜ்மா",          "🫘", 96, "kidney beans rajma masala"),
    _sized("sg-d10", "Horse Gram (Kollu)", "கொள்ளு",            "🫘", 58, "kollu rasam thuvaiyal"),
    _sized("sg-d11", "Cowpeas (Thattai Payir)", "தட்டைப் பயிறு", "🫘", 64, "karamani kuzhambu sundal"),
]


# Catalog limited to five categories: Rice & Dal (staples), Spices,
# Beverages, Snacks, Household. Products are distributed across all stores,
# with Sai Ganesh Provision Store (m6) stocked in every category.
PRODUCTS = [
    # ---------- Rice & Dal (staples) ----------
    _p("s1", "Ponni Boiled Rice", "பொன்னி அரிசி", "staples", 640, None, "10 kg", "🍚", "m1", 50, []),
    _p("s2", "Toor Dal", "துவரம் பருப்பு", "staples", 148, None, "1 kg", "🫘", "m3", 90, []),
    _p("s3", "Urad Dal", "உளுந்து", "staples", 162, 180, "1 kg", "🫘", "m4", 70, ["deal"]),
    _p("s4", "Wheat Flour (Atta)", "கோதுமை மாவு", "staples", 58, None, "1 kg", "🌾", "m1", 110, []),
    _p("s5", "Idli Rice", "இட்லி அரிசி", "staples", 560, None, "10 kg", "🍚", "m3", 40, []),
    _p("s6", "Basmati Rice", "பாஸ்மதி அரிசி", "staples", 820, 890, "5 kg", "🍚", "m2", 60, ["deal"]),
    _p("s7", "Moong Dal", "பாசிப் பருப்பு", "staples", 132, None, "1 kg", "🫘", "m6", 75, []),
    _p("s8", "Chana Dal", "கடலைப் பருப்பு", "staples", 118, None, "1 kg", "🫘", "m6", 80, []),
    _p("s9", "Masoor Dal", "மைசூர் பருப்பு", "staples", 124, None, "1 kg", "🫘", "m4", 65, []),
    _p("s10", "Sona Masoori Rice", "சோனா மசூரி அரிசி", "staples", 590, None, "10 kg", "🍚", "m6", 45, []),
    _p("s11", "Rava / Sooji", "ரவை", "staples", 46, None, "500 g", "🌾", "m6", 90, []),
    _p("s12", "Besan (Gram Flour)", "கடலை மாவு", "staples", 72, 84, "500 g", "🌾", "m3", 70, ["deal"]),

    # ---------- Spices ----------
    _p("sp1", "Turmeric Powder", "மஞ்சள் தூள்", "spices", 44, None, "100 g", "🟡", "m4", 140, ["organic"]),
    _p("sp2", "Red Chilli Powder", "மிளகாய் தூள்", "spices", 68, None, "200 g", "🌶️", "m4", 120, []),
    _p("sp3", "Coriander Powder", "தனியா தூள்", "spices", 52, None, "200 g", "🟤", "m4", 100, []),
    _p("sp4", "Mustard Seeds", "கடுகு", "spices", 38, None, "200 g", "⚫", "m4", 90, []),
    _p("sp5", "Sambar Powder", "சாம்பார் பொடி", "spices", 96, 112, "200 g", "🧂", "m4", 75, ["deal"]),
    _p("sp6", "Cumin Seeds (Jeera)", "சீரகம்", "spices", 84, None, "200 g", "🟤", "m6", 85, []),
    _p("sp7", "Garam Masala", "கரம் மசாலா", "spices", 110, None, "100 g", "🧂", "m6", 70, []),
    _p("sp8", "Black Pepper", "மிளகு", "spices", 190, 220, "100 g", "⚫", "m4", 55, ["deal"]),
    _p("sp9", "Cardamom (Elaichi)", "ஏலக்காய்", "spices", 320, None, "50 g", "🟢", "m6", 40, []),
    _p("sp10", "Rasam Powder", "ரசம் பொடி", "spices", 92, None, "200 g", "🌶️", "m6", 65, []),
    _p("sp11", "Fenugreek Seeds", "வெந்தயம்", "spices", 42, None, "200 g", "🟡", "m3", 95, []),
    _p("sp12", "Asafoetida (Hing)", "பெருங்காயம்", "spices", 68, None, "50 g", "🟤", "m4", 60, []),

    # ---------- Beverages ----------
    _p("bv1", "Filter Coffee Powder", "காபி பொடி", "beverages", 185, None, "250 g", "☕", "m1", 70, ["organic"]),
    _p("bv2", "Tea Dust", "தேயிலை", "beverages", 140, 165, "250 g", "🍵", "m3", 90, ["deal"]),
    _p("bv3", "Tender Coconut Water", "இளநீர்", "beverages", 45, None, "1 btl", "🥥", "m5", 50, []),
    _p("bv4", "Fresh Lime Soda Mix", "எலுமிச்சை", "beverages", 60, None, "500 ml", "🧃", "m2", 65, []),
    _p("bv5", "Badam Milk Mix", "பாதாம் பால்", "beverages", 165, None, "200 g", "🥛", "m6", 60, []),
    _p("bv6", "Horlicks", "ஹார்லிக்ஸ்", "beverages", 260, 290, "500 g", "🥤", "m6", 55, ["deal"]),
    _p("bv7", "Rose Milk Syrup", "ரோஸ் மில்க்", "beverages", 120, None, "750 ml", "🧃", "m6", 70, []),
    _p("bv8", "Green Tea Bags", "பச்சை தேநீர்", "beverages", 180, None, "25 bags", "🍵", "m2", 50, ["organic"]),
    _p("bv9", "Nannari Sarbath", "நன்னாரி சர்பத்", "beverages", 95, None, "750 ml", "🧃", "m6", 65, []),
    _p("bv10", "Bottled Water (6 pk)", "குடிநீர்", "beverages", 120, None, "6 x 1 L", "💧", "m3", 120, []),

    # ---------- Snacks ----------
    _p("sn1", "Murukku", "முறுக்கு", "snacks", 85, None, "250 g", "🥨", "m1", 80, []),
    _p("sn2", "Banana Chips", "வாழைக்காய் சிப்ஸ்", "snacks", 92, 110, "250 g", "🍌", "m5", 70, ["deal"]),
    _p("sn3", "Mixture", "மிக்சர்", "snacks", 78, None, "250 g", "🥜", "m1", 90, []),
    _p("sn4", "Roasted Peanuts", "வேர்கடலை", "snacks", 64, None, "500 g", "🥜", "m3", 100, []),
    _p("sn5", "Thattai", "தட்டை", "snacks", 88, None, "250 g", "🫓", "m6", 75, []),
    _p("sn6", "Ribbon Pakoda", "ரிப்பன் பகோடா", "snacks", 90, None, "250 g", "🥨", "m6", 70, []),
    _p("sn7", "Kara Boondi", "கார போந்தி", "snacks", 72, 84, "250 g", "🟠", "m6", 85, ["deal"]),
    _p("sn8", "Potato Chips", "உருளை சிப்ஸ்", "snacks", 40, None, "100 g", "🥔", "m3", 130, []),
    _p("sn9", "Sweet Boondi", "இனிப்பு போந்தி", "snacks", 96, None, "250 g", "🟡", "m4", 60, []),
    _p("sn10", "Appalam", "அப்பளம்", "snacks", 55, None, "100 g", "🫓", "m6", 100, []),
    _p("sn11", "Masala Peanuts", "மசாலா வேர்கடலை", "snacks", 70, None, "250 g", "🥜", "m6", 90, []),

    # ---------- Household ----------
    _p("h1", "Dish Wash Liquid", "பாத்திர சோப்பு", "household", 99, 120, "500 ml", "🧴", "m3", 120, ["deal"]),
    _p("h2", "Detergent Powder", "சலவை பொடி", "household", 210, None, "2 kg", "🧺", "m3", 80, []),
    _p("h3", "Floor Cleaner", "தரை சுத்தம்", "household", 135, None, "1 L", "🧼", "m5", 60, []),
    _p("h4", "Garbage Bags", "குப்பை பைகள்", "household", 85, None, "30 pcs", "🗑️", "m3", 110, []),
    _p("h5", "Toilet Cleaner", "கழிவறை சுத்தம்", "household", 98, None, "500 ml", "🧴", "m6", 75, []),
    _p("h6", "Bath Soap (4 pk)", "குளியல் சோப்பு", "household", 152, 180, "4 x 100 g", "🧼", "m6", 90, ["deal"]),
    _p("h7", "Agarbatti (Incense)", "ஊதுபத்தி", "household", 60, None, "1 pack", "🕯️", "m6", 100, []),
    _p("h8", "Phenyl", "பினாயில்", "household", 88, None, "1 L", "🧴", "m5", 70, []),
    _p("h9", "Scrub Pad (3 pk)", "ஸ்க்ரப் பேட்", "household", 45, None, "3 pcs", "🧽", "m6", 120, []),
    _p("h10", "Hand Wash", "கை சோப்பு", "household", 92, None, "250 ml", "🧴", "m3", 85, []),
    _p("h11", "Camphor", "கர்ப்பூரம்", "household", 75, None, "100 g", "⚪", "m6", 65, []),
] + SAI_RICE_DAL

ORDERS = [
    dict(id="VSL-10231", merchant_id="m1", customer="Divya M.", area="T. Nagar", address="12, Habibullah Rd", phone="+91 98111 20001", items=6, subtotal=486, delivery=0, total=486, status="delivered", stage=3, assigned_to="r1", placed_at="2026-11-05 09:12", lines=[]),
    dict(id="VSL-10232", merchant_id="m2", customer="Rahul J.", area="Adyar", address="4B, Gandhi Nagar", phone="+91 98111 20002", items=3, subtotal=322, delivery=0, total=322, status="out", stage=2, assigned_to="r1", placed_at="2026-11-06 08:40", lines=[]),
    dict(id="VSL-10233", merchant_id="m1", customer="Fatima A.", area="Nungambakkam", address="27, Sterling Rd", phone="+91 98111 20003", items=9, subtotal=740, delivery=0, total=740, status="packing", stage=1, assigned_to="r2", placed_at="2026-11-06 10:05", lines=[]),
    dict(id="VSL-10234", merchant_id="m3", customer="Vignesh P.", area="Velachery", address="9, Vijaya Nagar", phone="+91 98111 20004", items=4, subtotal=268, delivery=29, total=297, status="placed", stage=0, assigned_to=None, placed_at="2026-11-06 10:22", lines=[]),
    dict(id="VSL-10235", merchant_id="m4", customer="Anitha R.", area="Anna Nagar", address="55, 3rd Ave", phone="+91 98111 20005", items=5, subtotal=512, delivery=0, total=512, status="delivered", stage=3, assigned_to="r2", placed_at="2026-11-04 17:30", lines=[]),
    dict(id="VSL-10236", merchant_id="m2", customer="Karan S.", area="Besant Nagar", address="18, Beach Rd", phone="+91 98111 20006", items=2, subtotal=184, delivery=29, total=213, status="packing", stage=1, assigned_to=None, placed_at="2026-11-06 11:01", lines=[]),
]

DEMO_USERS = [
    dict(email="divya@vaasal.app", name="Divya M.", role="customer", password="vaasal123", phone="+91 90000 10001",
         address="12, Habibullah Road", area="T. Nagar", pincode="600017"),
    dict(email="karthik@annam.store", name="Karthik R.", role="merchant", password="vaasal123", merchant_id="m1", phone="+91 90000 10002"),
    dict(email="mani@vaasal.app", name="Mani K.", role="rider", password="vaasal123", rider_id="r1", phone="+91 90000 10003"),
    dict(email="admin@vaasal.app", name="Vaasal Admin", role="admin", password="vaasal123", phone="+91 90000 10004"),
]


def run():
    Base.metadata.drop_all(bind=engine)
    migrate.upgrade_schema()
    db = SessionLocal()
    try:
        for p in PLANS:
            db.add(models.Plan(**p))
        for m in MERCHANTS:
            db.add(models.Merchant(**m))
        for r in RIDERS:
            db.add(models.Rider(**r))
        for pr in PRODUCTS:
            db.add(models.Product(**pr))
        for o in ORDERS:
            db.add(models.Order(**o))
        for u in DEMO_USERS:
            db.add(models.User(
                email=u["email"], name=u["name"], role=u["role"],
                password_hash=hash_password(u["password"]),
                merchant_id=u.get("merchant_id"), rider_id=u.get("rider_id"),
                phone=u.get("phone", ""), address=u.get("address", ""),
                area=u.get("area", ""), pincode=u.get("pincode"),
            ))
        db.commit()
        migrate.backfill(db)
        print(f"Seeded: {len(PLANS)} plans, {len(MERCHANTS)} merchants, "
              f"{len(RIDERS)} riders, {len(PRODUCTS)} products, "
              f"{len(ORDERS)} orders, {len(DEMO_USERS)} users.")
    finally:
        db.close()


if __name__ == "__main__":
    run()
