# -*- coding: utf-8 -*-
"""Vaasal — English -> Tamil product-name translation.

Offline and deterministic (no product data leaves the server):
  1. Whole-name and multi-word phrases from a curated grocery glossary
     (so "Toor Dal" becomes the everyday term துவரம் பருப்பு, not a literal one).
  2. Word-by-word glossary lookup, keeping English word order (Tamil also puts
     modifiers before the noun: "Red Chilli Powder" -> மிளகாய் தூள்).
  3. Anything not in the glossary (brand names etc.) is phonetically
     transliterated into Tamil script and flagged `approximate` so the UI can
     ask the merchant to review it.
Existing catalog entries are consulted first by the API layer so a merchant's
earlier translation of the same name is reused.
"""
import re
from typing import Dict, List, Tuple

# ---------------------------------------------------------------- glossary
# Multi-word phrases (matched longest-first, case-insensitive).
PHRASES: Dict[str, str] = {
    "toor dal": "துவரம் பருப்பு", "tur dal": "துவரம் பருப்பு", "arhar dal": "துவரம் பருப்பு",
    "moong dal": "பாசிப் பருப்பு", "mung dal": "பாசிப் பருப்பு", "green gram dal": "பாசிப் பருப்பு",
    "urad dal": "உளுத்தம் பருப்பு", "black gram dal": "உளுத்தம் பருப்பு",
    "chana dal": "கடலைப் பருப்பு", "bengal gram dal": "கடலைப் பருப்பு",
    "masoor dal": "மைசூர் பருப்பு", "red lentils": "மைசூர் பருப்பு",
    "whole green moong": "பச்சைப் பயறு", "green moong": "பச்சைப் பயறு", "green gram": "பச்சைப் பயறு",
    "kabuli chana": "கொண்டைக் கடலை", "white chickpeas": "கொண்டைக் கடலை",
    "black chana": "கருப்பு கொண்டைக் கடலை", "horse gram": "கொள்ளு",
    "kidney beans": "ராஜ்மா", "black gram": "முழு உளுந்து",
    "ponni rice": "பொன்னி அரிசி", "boiled rice": "புழுங்கல் அரிசி", "raw rice": "பச்சை அரிசி",
    "sona masoori rice": "சோனா மசூரி அரிசி", "sona masoori": "சோனா மசூரி",
    "idli rice": "இட்லி அரிசி", "basmati rice": "பாஸ்மதி அரிசி",
    "seeraga samba rice": "சீரக சம்பா அரிசி", "jeera samba": "சீரக சம்பா",
    "mappillai samba": "மாப்பிள்ளை சம்பா", "brown rice": "பிரவுன் அரிசி",
    "matta rice": "மட்ட அரிசி", "red rice": "சிவப்பு அரிசி", "black rice": "கருப்பு அரிசி",
    "puffed rice": "பொரி", "flattened rice": "அவல்", "rice flakes": "அவல்",
    "rice flour": "அரிசி மாவு", "wheat flour": "கோதுமை மாவு", "whole wheat flour": "முழு கோதுமை மாவு",
    "gram flour": "கடலை மாவு", "besan flour": "கடலை மாவு", "ragi flour": "கேழ்வரகு மாவு",
    "idli batter": "இட்லி மாவு", "dosa batter": "தோசை மாவு", "dosa mix": "தோசை மாவு கலவை",
    "maida flour": "மைதா மாவு", "corn flour": "சோள மாவு", "cornflour": "சோள மாவு",
    "turmeric powder": "மஞ்சள் தூள்", "chilli powder": "மிளகாய் தூள்", "chili powder": "மிளகாய் தூள்",
    "red chilli powder": "மிளகாய் தூள்", "red chili powder": "மிளகாய் தூள்",
    "coriander powder": "மல்லித் தூள்", "pepper powder": "மிளகுத் தூள்",
    "cumin powder": "சீரகத் தூள்", "cumin seeds": "சீரகம்", "jeera": "சீரகம்",
    "mustard seeds": "கடுகு", "fenugreek seeds": "வெந்தயம்", "fennel seeds": "சோம்பு",
    "black pepper": "மிளகு", "dry red chilli": "வர மிளகாய்", "dry chilli": "வர மிளகாய்",
    "green chilli": "பச்சை மிளகாய்", "green chili": "பச்சை மிளகாய்",
    "sambar powder": "சாம்பார் பொடி", "rasam powder": "ரசம் பொடி", "idli podi": "இட்லி பொடி",
    "idli powder": "இட்லி பொடி", "garam masala": "கரம் மசாலா", "biryani masala": "பிரியாணி மசாலா",
    "chicken masala": "சிக்கன் மசாலா", "curry leaves": "கறிவேப்பிலை", "curry powder": "கறி பொடி",
    "tamarind paste": "புளி விழுது", "asafoetida": "பெருங்காயம்", "hing": "பெருங்காயம்",
    "cardamom": "ஏலக்காய்", "elaichi": "ஏலக்காய்", "cloves": "கிராம்பு", "cinnamon": "பட்டை",
    "star anise": "அன்னாசிப் பூ", "bay leaf": "பிரியாணி இலை",
    "sesame oil": "நல்லெண்ணெய்", "gingelly oil": "நல்லெண்ணெய்", "groundnut oil": "கடலை எண்ணெய்",
    "peanut oil": "கடலை எண்ணெய்", "coconut oil": "தேங்காய் எண்ணெய்", "sunflower oil": "சூரியகாந்தி எண்ணெய்",
    "palm oil": "பாமாயில்", "cooking oil": "சமையல் எண்ணெய்", "mustard oil": "கடுகு எண்ணெய்",
    "castor oil": "ஆமணக்கு எண்ணெய்", "rice bran oil": "அரிசி தவிடு எண்ணெய்",
    "filter coffee": "பில்டர் காபி", "coffee powder": "காபி பொடி", "tea dust": "தேயிலைத் தூள்",
    "tea powder": "தேயிலைத் தூள்", "tea leaves": "தேயிலை", "green tea": "பச்சை தேநீர்",
    "tea bags": "தேநீர் பைகள்", "green tea bags": "பச்சை தேநீர் பைகள்",
    "tender coconut": "இளநீர்", "coconut water": "இளநீர்", "tender coconut water": "இளநீர்",
    "rose milk": "ரோஸ் மில்க்", "badam milk": "பாதாம் பால்", "badam milk mix": "பாதாம் பால் கலவை",
    "nannari sarbath": "நன்னாரி சர்பத்", "lime soda": "எலுமிச்சை சோடா",
    "drinking water": "குடிநீர்", "bottled water": "குடிநீர் பாட்டில்", "mineral water": "மினரல் வாட்டர்",
    "soft drink": "குளிர்பானம்", "cold drink": "குளிர்பானம்", "fruit juice": "பழச்சாறு",
    "banana chips": "வாழைக்காய் சிப்ஸ்", "potato chips": "உருளைக்கிழங்கு சிப்ஸ்",
    "ribbon pakoda": "ரிப்பன் பக்கோடா", "kara boondi": "காரப் பூந்தி", "sweet boondi": "இனிப்புப் பூந்தி",
    "masala peanuts": "மசாலா கடலை", "roasted peanuts": "வறுத்த வேர்க்கடலை",
    "fried gram": "பொட்டுக்கடலை", "roasted gram": "பொட்டுக்கடலை",
    "dish wash": "பாத்திரம் கழுவும்", "dish wash liquid": "பாத்திரம் கழுவும் திரவம்",
    "dishwash liquid": "பாத்திரம் கழுவும் திரவம்", "washing powder": "சலவைத் தூள்",
    "detergent powder": "சலவைத் தூள்", "floor cleaner": "தரை சுத்தம் செய்யும் திரவம்",
    "toilet cleaner": "கழிவறை சுத்தம் செய்யும் திரவம்", "hand wash": "கை கழுவும் திரவம்",
    "bath soap": "குளியல் சோப்பு", "garbage bags": "குப்பைப் பைகள்", "garbage bag": "குப்பைப் பை",
    "scrub pad": "தேய்க்கும் பேட்", "tooth paste": "பற்பசை", "tooth brush": "பல் துலக்கி",
    "baby food": "குழந்தை உணவு", "palm sugar": "கருப்பட்டி", "palm jaggery": "கருப்பட்டி",
    "brown sugar": "பிரவுன் சர்க்கரை", "rock salt": "கல் உப்பு", "sea salt": "கடல் உப்பு",
    "iodised salt": "அயோடின் உப்பு", "iodized salt": "அயோடின் உப்பு",
    "whole wheat": "முழு கோதுமை", "pearl millet": "கம்பு", "finger millet": "கேழ்வரகு",
    "foxtail millet": "தினை", "little millet": "சாமை", "barnyard millet": "குதிரைவாலி",
    "sago": "ஜவ்வரிசி", "sabudana": "ஜவ்வரிசி", "baking soda": "சமையல் சோடா",
    "baking powder": "பேக்கிங் பவுடர்", "ice cream": "ஐஸ்கிரீம்", "tomato sauce": "தக்காளி சாஸ்",
    "tomato ketchup": "தக்காளி கெட்சப்", "soy sauce": "சோயா சாஸ்", "pickle": "ஊறுகாய்",
    "mango pickle": "மாங்காய் ஊறுகாய்", "lemon pickle": "எலுமிச்சை ஊறுகாய்",
    "dry fruits": "உலர் பழங்கள்", "dry grapes": "உலர் திராட்சை", "cashew nuts": "முந்திரிப் பருப்பு",
    "pista": "பிஸ்தா", "agarbatti": "ஊதுபத்தி", "incense sticks": "ஊதுபத்தி",
    "camphor": "கற்பூரம்", "matchbox": "தீப்பெட்டி", "match box": "தீப்பெட்டி",
}

# Single words.
WORDS: Dict[str, str] = {
    # staples
    "rice": "அரிசி", "dal": "பருப்பு", "dhal": "பருப்பு", "lentil": "பருப்பு", "lentils": "பருப்பு",
    "wheat": "கோதுமை", "flour": "மாவு", "atta": "ஆட்டா மாவு", "maida": "மைதா", "rava": "ரவை",
    "sooji": "ரவை", "semolina": "ரவை", "besan": "கடலை மாவு", "poha": "அவல்", "aval": "அவல்",
    "pori": "பொரி", "ragi": "கேழ்வரகு", "millet": "சிறுதானியம்", "millets": "சிறுதானியம்",
    "oats": "ஓட்ஸ்", "corn": "சோளம்", "maize": "மக்காச்சோளம்", "barley": "பார்லி",
    "chickpeas": "கொண்டைக் கடலை", "chickpea": "கொண்டைக் கடலை", "peas": "பட்டாணி", "beans": "பீன்ஸ்",
    "rajma": "ராஜ்மா", "soya": "சோயா", "soy": "சோயா", "groundnut": "வேர்க்கடலை", "peanut": "வேர்க்கடலை",
    "peanuts": "வேர்க்கடலை", "cashew": "முந்திரி", "almond": "பாதாம்", "almonds": "பாதாம்",
    "raisins": "உலர் திராட்சை", "dates": "பேரீச்சம்பழம்", "walnut": "வால்நட்",
    "ponni": "பொன்னி", "samba": "சம்பா", "basmati": "பாஸ்மதி", "idli": "இட்லி", "dosa": "தோசை",
    "matta": "மட்ட", "kollu": "கொள்ளு", "toor": "துவரம்", "moong": "பாசி", "urad": "உளுத்தம்",
    "chana": "கடலை", "masoor": "மைசூர்",
    # spices & condiments
    "turmeric": "மஞ்சள்", "chilli": "மிளகாய்", "chili": "மிளகாய்", "chillies": "மிளகாய்",
    "coriander": "மல்லி", "pepper": "மிளகு", "cumin": "சீரகம்", "mustard": "கடுகு",
    "fenugreek": "வெந்தயம்", "fennel": "சோம்பு", "ginger": "இஞ்சி", "garlic": "பூண்டு",
    "tamarind": "புளி", "salt": "உப்பு", "sugar": "சர்க்கரை", "jaggery": "வெல்லம்",
    "honey": "தேன்", "masala": "மசாலா", "spice": "மசாலா", "spices": "மசாலா", "podi": "பொடி",
    "sambar": "சாம்பார்", "rasam": "ரசம்", "biryani": "பிரியாணி", "pulao": "புலாவ்",
    "vinegar": "வினிகர்", "sauce": "சாஸ்", "ketchup": "கெட்சப்", "jam": "ஜாம்",
    "oil": "எண்ணெய்", "ghee": "நெய்", "butter": "வெண்ணெய்", "cheese": "பாலாடைக்கட்டி",
    "paneer": "பன்னீர்", "milk": "பால்", "curd": "தயிர்", "yogurt": "தயிர்", "yoghurt": "தயிர்",
    "buttermilk": "மோர்", "cream": "கிரீம்", "egg": "முட்டை", "eggs": "முட்டை",
    "coconut": "தேங்காய்", "sesame": "எள்", "gingelly": "நல்லெண்ணெய்", "sunflower": "சூரியகாந்தி",
    # drinks
    "tea": "தேநீர்", "coffee": "காபி", "water": "தண்ணீர்", "juice": "பழச்சாறு", "soda": "சோடா",
    "milkshake": "மில்க் ஷேக்", "horlicks": "ஹார்லிக்ஸ்", "boost": "பூஸ்ட்", "bournvita": "போர்ன்விடா",
    "sarbath": "சர்பத்", "syrup": "சிரப்", "lime": "எலுமிச்சை", "lemon": "எலுமிச்சை",
    # vegetables & fruits
    "tomato": "தக்காளி", "onion": "வெங்காயம்", "potato": "உருளைக்கிழங்கு", "carrot": "கேரட்",
    "brinjal": "கத்தரிக்காய்", "eggplant": "கத்தரிக்காய்", "spinach": "கீரை", "cabbage": "முட்டைக்கோஸ்",
    "cauliflower": "காலிஃபிளவர்", "beetroot": "பீட்ரூட்", "cucumber": "வெள்ளரிக்காய்",
    "pumpkin": "பூசணிக்காய்", "drumstick": "முருங்கைக்காய்", "ladyfinger": "வெண்டைக்காய்",
    "okra": "வெண்டைக்காய்", "banana": "வாழைப்பழம்", "apple": "ஆப்பிள்", "orange": "ஆரஞ்சு",
    "mango": "மாம்பழம்", "grapes": "திராட்சை", "pomegranate": "மாதுளை", "papaya": "பப்பாளி",
    "guava": "கொய்யாப்பழம்", "pineapple": "அன்னாசிப்பழம்", "watermelon": "தர்பூசணி",
    "coconuts": "தேங்காய்", "mint": "புதினா", "leaves": "இலை", "leaf": "இலை",
    # snacks
    "murukku": "முறுக்கு", "mixture": "மிக்சர்", "thattai": "தட்டை", "appalam": "அப்பளம்",
    "papad": "அப்பளம்", "chips": "சிப்ஸ்", "biscuit": "பிஸ்கட்", "biscuits": "பிஸ்கட்",
    "cookies": "குக்கீஸ்", "bread": "ரொட்டி", "rusk": "ரஸ்க்", "cake": "கேக்", "chocolate": "சாக்லேட்",
    "candy": "மிட்டாய்", "sweet": "இனிப்பு", "sweets": "இனிப்புகள்", "namkeen": "நொறுக்குத் தீனி",
    "snack": "நொறுக்குத் தீனி", "snacks": "நொறுக்குத் தீனிகள்", "noodles": "நூடுல்ஸ்",
    "pasta": "பாஸ்தா", "vermicelli": "சேமியா", "semiya": "சேமியா", "boondi": "பூந்தி",
    "pakoda": "பக்கோடா", "pakora": "பக்கோடா", "kara": "கார", "peanut_": "வேர்க்கடலை",
    # household
    "soap": "சோப்பு", "detergent": "சலவைத் தூள்", "shampoo": "ஷாம்பூ", "toothpaste": "பற்பசை",
    "cleaner": "சுத்தம் செய்யும் திரவம்", "liquid": "திரவம்", "phenyl": "பினாயில்", "bleach": "ப்ளீச்",
    "tissue": "டிஷ்யூ", "napkin": "நாப்கின்", "bag": "பை", "bags": "பைகள்", "pack": "பேக்",
    "brush": "பிரஷ்", "broom": "துடைப்பம்", "mop": "துடைப்பான்", "candle": "மெழுகுவர்த்தி",
    "incense": "ஊதுபத்தி", "pooja": "பூஜை", "puja": "பூஜை", "scrub": "தேய்ப்பான்", "pad": "பேட்",
    "bulb": "பல்பு", "battery": "பேட்டரி", "wash": "கழுவும்", "dish": "பாத்திரம்", "floor": "தரை",
    "toilet": "கழிவறை", "hand": "கை", "bath": "குளியல்",
    # qualifiers
    "powder": "தூள்", "seeds": "விதை", "seed": "விதை", "whole": "முழு", "raw": "பச்சை",
    "boiled": "புழுங்கல்", "roasted": "வறுத்த", "fried": "பொரித்த", "dry": "உலர்", "dried": "உலர்ந்த",
    "fresh": "புதிய", "organic": "இயற்கை", "natural": "இயற்கை", "pure": "சுத்தமான", "premium": "உயர்தர",
    "special": "சிறப்பு", "mini": "சிறிய", "big": "பெரிய", "small": "சிறிய", "large": "பெரிய",
    "red": "சிவப்பு", "green": "பச்சை", "black": "கருப்பு", "white": "வெள்ளை", "yellow": "மஞ்சள்",
    "brown": "பிரவுன்", "sweetened": "இனிப்பான", "salted": "உப்பு", "spicy": "காரமான",
    "hot": "காரம்", "mild": "மிதமான", "plain": "சாதாரண", "instant": "உடனடி", "mix": "கலவை",
    "paste": "விழுது", "batter": "மாவு", "chutney": "சட்னி", "pickle_": "ஊறுகாய்", "kerala": "கேரளா",
    "tamil": "தமிழ்", "nadu": "நாடு", "country": "நாட்டு", "local": "உள்ளூர்", "farm": "பண்ணை",
    "gold": "கோல்ட்", "classic": "கிளாசிக்", "extra": "கூடுதல்", "ultra": "அல்ட்ரா",
    "and": "மற்றும்", "with": "உடன்", "of": "", "the": "", "a": "", "in": "",
    # units / counts
    "kg": "கிலோ", "kgs": "கிலோ", "kilogram": "கிலோ", "g": "கிராம்", "gm": "கிராம்", "gms": "கிராம்",
    "gram": "கிராம்", "grams": "கிராம்", "mg": "மி.கி", "ml": "மி.லி", "l": "லிட்டர்", "ltr": "லிட்டர்",
    "litre": "லிட்டர்", "liter": "லிட்டர்", "litres": "லிட்டர்", "liters": "லிட்டர்",
    "pcs": "எண்", "pc": "எண்", "piece": "எண்", "pieces": "எண்", "dozen": "டஜன்", "packet": "பாக்கெட்",
    "packets": "பாக்கெட்", "bottle": "பாட்டில்", "btl": "பாட்டில்", "box": "பெட்டி", "tin": "டின்",
    "combo": "காம்போ", "set": "செட்",
}

# Words that take "பொடி" rather than "தூள்" before the word "powder".
PODI_WORDS = {"coffee", "sambar", "rasam", "idli", "gunpowder", "podi", "kuzhambu", "curry", "chutney"}

# ------------------------------------------------------------ transliteration
_CONS = [
    ("ksh", "க்ஷ"), ("sh", "ஷ"), ("ch", "ச"), ("th", "த"), ("dh", "த"), ("kh", "க"), ("gh", "க"),
    ("ph", "ஃப"), ("bh", "ப"), ("ng", "ங்"), ("zh", "ழ"), ("tt", "ட்ட"), ("ck", "க்"),
    ("k", "க"), ("g", "க"), ("c", "க"), ("j", "ஜ"), ("t", "ட"), ("d", "ட"), ("n", "ந"),
    ("p", "ப"), ("b", "ப"), ("m", "ம"), ("y", "ய"), ("r", "ர"), ("l", "ல"), ("v", "வ"),
    ("w", "வ"), ("s", "ஸ"), ("h", "ஹ"), ("f", "ஃப"), ("z", "ஸ"), ("x", "க்ஸ"), ("q", "க"),
]
_VOWELS = [  # (roman, independent, dependent sign)
    ("ia", "இயா", "ியா"), ("ie", "இ", "ி"), ("aa", "ஆ", "ா"), ("ai", "ஐ", "ை"), ("au", "ஔ", "ௌ"), ("ee", "ஈ", "ீ"), ("ea", "ஈ", "ீ"),
    ("oo", "ஊ", "ூ"), ("ou", "ஔ", "ௌ"), ("a", "அ", ""), ("i", "இ", "ி"), ("u", "உ", "ு"),
    ("e", "எ", "ெ"), ("o", "ஒ", "ொ"),
]
_PULLI = "்"


def _match(word: str, i: int, table):
    for item in table:
        if word.startswith(item[0], i):
            return item
    return None


def transliterate_word(word: str) -> str:
    w = re.sub(r"[^a-z]", "", word.lower())
    out: List[str] = []
    i = 0
    while i < len(w):
        c = _match(w, i, _CONS)
        if c:
            i += len(c[0])
            base = c[1]
            if base == "ந" and out:
                base = "ன"
            # "ng"/"ck"/"ksh" style tokens already carry their ending
            if base.endswith(_PULLI):
                v = _match(w, i, _VOWELS)
                out.append(base[:-1] + (v[2] if v else _PULLI) if v else base)
                if v:
                    i += len(v[0])
                continue
            v = _match(w, i, _VOWELS)
            # silent trailing 'e' (rice, cake, lime)
            if v and v[0] == "e" and i + 1 == len(w) and len(out) > 0:
                out.append(base + _PULLI)
                i += 1
                continue
            if v:
                sign = v[2]
                if v[0] == "a" and i + 1 == len(w) and len(w) > 3:
                    sign = "ா"            # word-final "a" is long (Cola -> கோலா)
                out.append(base + sign)
                i += len(v[0])
            else:
                out.append(base + _PULLI)
            continue
        v = _match(w, i, _VOWELS)
        if v:
            out.append(v[1])
            i += len(v[0])
            continue
        i += 1
    return "".join(out)


# ------------------------------------------------------------------- engine
_TOKEN = re.compile(r"[A-Za-z]+(?:'[A-Za-z]+)?|\d+(?:\.\d+)?|[^\sA-Za-z\d]")


def _case_key(s: str) -> str:
    return s.lower().strip()


def translate(text: str) -> Tuple[str, str, bool]:
    """Translate an English product name. Returns (tamil, source, approximate)."""
    src = re.sub(r"\s+", " ", (text or "").strip())
    if not src:
        return "", "empty", False

    whole = PHRASES.get(_case_key(src))
    if whole:
        return whole, "glossary", False

    tokens = _TOKEN.findall(src)
    out: List[str] = []
    used_glossary = used_translit = False
    i = 0
    n = len(tokens)
    while i < n:
        tok = tokens[i]
        if not re.match(r"[A-Za-z]", tok):
            out.append(tok)             # numbers / punctuation pass through
            i += 1
            continue
        # try the longest phrase starting here (up to 4 words)
        matched = False
        for span in (4, 3, 2):
            seq = [t for t in tokens[i:i + span]]
            if len(seq) < span or not all(re.match(r"[A-Za-z]", t) for t in seq):
                continue
            key = " ".join(t.lower() for t in seq)
            if key in PHRASES:
                out.append(PHRASES[key])
                i += span
                used_glossary = matched = True
                break
        if matched:
            continue
        low = tok.lower().rstrip("'s") if tok.lower().endswith("'s") else tok.lower()
        if low == "powder" and out and i > 0:
            prev = tokens[i - 1].lower()
            out.append("பொடி" if prev in PODI_WORDS else "தூள்")
            used_glossary = True
        elif low in ("g", "l", "gm", "pc") and not (i > 0 and re.match(r"\d", tokens[i - 1])):
            out.append(transliterate_word(tok))      # "Parle G" is not "grams"
            used_translit = True
        elif low in WORDS:
            if WORDS[low]:
                out.append(WORDS[low])
            used_glossary = True
        else:
            out.append(transliterate_word(tok))
            used_translit = True
        i += 1

    text_out = " ".join(p for p in out if p)
    # tidy spaces around punctuation
    text_out = re.sub(r"\s+([,.)%])", r"\1", text_out)
    text_out = re.sub(r"([(])\s+", r"\1", text_out)
    # drop immediately repeated identical words (e.g. "Dal Dal")
    parts: List[str] = []
    for w in text_out.split(" "):
        if not parts or parts[-1] != w:
            parts.append(w)
    text_out = " ".join(parts)
    source = "glossary" if used_glossary and not used_translit else (
        "mixed" if used_glossary else "transliteration")
    return text_out.strip(), source, used_translit


# ---------------------------------------------------------------- validation
TAMIL_RE = re.compile(r"[\u0B80-\u0BFF]")
EN_ALLOWED = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 .,&'()\-/%+]*$")
TA_ALLOWED = re.compile(r"^[\u0B80-\u0BFFA-Za-z0-9 .,&'()\-/%+]+$")


def validate_english_name(name: str) -> str:
    n = re.sub(r"\s+", " ", (name or "").strip())
    if len(n) < 2 or len(n) > 80:
        raise ValueError("Product name must be 2 to 80 characters")
    if TAMIL_RE.search(n):
        raise ValueError("Enter the product name in English letters; use the Tamil field for Tamil")
    if not EN_ALLOWED.match(n) or not re.search(r"[A-Za-z]", n):
        raise ValueError("Product name may contain letters, numbers and . , & ' ( ) - / % + only")
    return n


def validate_tamil_name(name: str) -> str:
    n = re.sub(r"\s+", " ", (name or "").strip())
    if len(n) < 2 or len(n) > 120:
        raise ValueError("Tamil name must be 2 to 120 characters")
    if not TAMIL_RE.search(n):
        raise ValueError("Tamil name must contain Tamil script (தமிழ்)")
    if not TA_ALLOWED.match(n):
        raise ValueError("Tamil name contains unsupported characters")
    return n
