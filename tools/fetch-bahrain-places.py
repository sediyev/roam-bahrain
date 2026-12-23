#!/usr/bin/env python3
"""Downloads the shops of the full-detail zones from the places of Overture Maps and saves the ones worth a sign, with cleaned
names, in tools/data/bahrain/places.parquet.

    pip install pyarrow numpy shapely
    python3 tools/fetch-bahrain-places.py [--cache FILE] [--out FILE] [--list]

Source: Overture Maps places, https://docs.overturemaps.org/attribution/ . Every record names its sources and their
licences: CDLA-Permissive-2.0 (Meta, Microsoft and others), Apache-2.0 (Foursquare) and CC0-1.0 (AllThePlaces). Records
with a source under any other licence are left out. Only the position, the kind of shop, its name, the confidence and the
sources are kept: no addresses, telephone numbers or web pages.

A sign goes up in public under a real name, so when in doubt a place is left out: whatever a passer-by would not see as a
shop, may be a private person or somebody's home business, is religious, political, medical or nightlife, has little
confidence behind it, an internet handle for a name, or sits on a point where a geocoder drops whatever it cannot find.
DOUBTFUL lists what the rules let through and a reader did not. All of it is untrusted text: it is only compared, cut and
stored here. build-bahrain-shops.py finds each one a shop front.
"""
import argparse
import collections
import functools
import operator
import os
import re
import struct
import unicodedata

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as fs
import pyarrow.parquet as pq

from bahrain_common import ZONES

RELEASE = '2026-12-16.0'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data', 'bahrain', 'places.parquet')
LICENCES = {'CDLA-Permissive-2.0', 'Apache-2.0', 'CC0-1.0'}
CONFIDENCE = 0.6
CROWD = 6 # different places on one point: a geocoder's idea of "Manama"

# Kinds of shop (KINDS in js/shop-signs.js) by Overture's taxonomy; whatever is not listed is left out
KINDS = {
    'food': 'cafe coffee_shop diner delicatessen bagel_shop bubble_tea_shop tea_room smoothie_juice_bar food_and_drink '
            'pizza_delivery_service food_delivery_service sandwich_shop food_court',
    'bakery': 'bakery candy_store chocolatier frozen_yogurt_shop dessert_shop ice_cream_shop cupcake_shop',
    'grocery': 'grocery_store convenience_store food_and_beverage_store fishmonger specialty_foods_store organic_grocery_store '
               'ethical_grocery_store butcher_shop farmers_market supermarket',
    'textiles': 'clothing_store womens_clothing_store mens_clothing_store childrens_clothing_store fashion_boutique shoe_store '
                'fashion_and_apparel_store fashion_accessories_store uniform_store leather_goods_store fabric_store tailor '
                'sewing_and_alterations baby_gear_and_nursery_store arts_crafts_and_hobby_store department_store discount_store',
    'gold': 'jewelry_store watch_store jewelry_and_watches_manufacturer',
    'electronics': 'mobile_phone_store electronics_store computer_store camera_and_photography_store audio_visual_equipment_store '
                   'appliance_store telecommunications_company eyewear_store photography_store_and_services',
    'bank': 'bank_or_credit_union bank money_transfer_service currency_exchange',
    'office': 'travel_service travel_agent travel_agency travel_company airline car_rental_service printing_service '
              'shipping_or_delivery_service courier_and_delivery_service hotel hostel resort translation_service',
    'salon': 'beauty_salon barber hair_salon',
    'laundry': 'laundromat dry_cleaning laundry_service',
    'pharmacy': 'pharmacy pharmacy_and_drug_store',
    'perfume': 'beauty_supply_store cosmetics_and_fragrance_store hair_supply_store',
    'hardware': 'building_supply_store hardware_store furniture_store home_improvement_store carpet_store home_goods_store '
                'mattress_store automotive_repair tire_dealer_and_repair tire_shop auto_parts_store car_wash automotive_service '
                'nursery_and_gardening_store',
    'gifts': 'flowers_and_gifts_store toys_and_games_store bookstore office_supply_store sporting_goods_store '
             'bicycle_store pet_store musical_instrument_store specialty_store',
    'antiques': 'antique_store gift_shop souvenir_shop'
}
KIND_OF = {t: kind for kind, text in KINDS.items() for t in text.split()}
# What a name says about its trade counts for more than the taxonomy, which often guesses
TRADES = [(kind, re.compile(words, re.I)) for kind, words in (
    ('gold', r'jewel|مجوهرات'), ('office', r'travel|touris|hotel|airways|airline|rent a car|سفريات|سياحة|فندق'),
    ('food', r'restaurant|\bcaf[eé]\b|coffee|مطعم|مطاعم|مقهى'), ('gold', r'\bgold\b|diamond|ذهب'), ('bank', r'\bbank\b|exchange|\bbfc\b|بنك|صراف'), ('pharmacy', r'pharmac|صيدلي'),
    ('laundry', r'laundr|dry clean|مصبغ|غسيل'), ('perfume', r'perfum|\boud\b|cosmetic|fragrance|عطور|\bعود\b'),
    ('salon', r'salon|saloon|barber|hairdress|صالون|حلاق'), ('bakery', r'bak(ery|es)|pastr|sweets|halwa|chocolat|مخبز|حلويات|حلوى'),
    ('food', r'cafeteria|kitchen$|inasal|tapsilog|grill|shawarma|biryani|burger|pizza|juice|tikka|كافي|مشويات|شاورما|كرك|برجر|broasted'),
    ('electronics', r'mobile|phone|computer|electronic|optic|camera|هواتف|الكترونيات|إلكترونيات|نظارات'),
    ('textiles', r'tailor|textile|fashion|garment|boutique|\babaya|\bsilk|shoes|saree|suitings|خياط|أقمشة|ازياء|أزياء|عباي'),
    ('grocery', r'market|cold store|\bmart\b|foodstuff|grocer|برادات|سوبر ?ماركت|أسواق'),
    ('antiques', r'antique|handicraft|تحف'), ('gifts', r'gift|toys|book|stationer|flower|هدايا|زهور|ورد|مكتبة|قرطاسية'),
    ('hardware', r'building material|hardware|tyre|tire|garage|spare|furniture|carpet|مواد البناء|كراج|إطارات|أثاث'))]

# Not signs a stranger should put up, whatever the category says
UNFIT = re.compile(r'''\w['’]s kitchen|home ?(made|foods?|kitchen)\b|\bbakes\b|massage|\bspa\b|\bclub\b|loung|\bbar\b|\bpub\b|night|disco|casino|escort|girl|sexy|wine|liquor|beer|vodka|vape|tattoo|
    |karaoke|shisha|hooka|smoke|tobacco|church|mosque|masjid|temple|quran|islamic cent|gospel|ministr|\bparty\b(?!\s+(shop|store))|politic|embass|clinic|medical|dental|
    |doctor|\bdr\b|hospital|therap|\blaw\b|lawyer|attorney|consult|for rent|for sale|\bflat\b|apartment|\bvilla\b|residence|\broom|parking|
    |school|academy|institute|training|nursery|foundation|charity|society|association|ministry|airport|closed|\btest\b|online|unlock|manpower|recruit|
    |visa\b|marketing|advert|restobar|sh[ei]sha|umrah|disco|ديسكو|شيشة|قاعة|قاعه|media|studio|event|contract|logistic|cargo|real estate|propert|insur|invest|audit|account|\bCR\b|whatsapp|\bmob\b|\btel\b|
    |مسجد|جامع|مأتم|ماتم|حسيني|قرآن|كنيسة|معبد|مدرسة|روضة|جمعية|عيادة|طبي|مستشفى|دكتور|محام|شقق|شقة|للإيجار|للايجار|عقار|تدليك|مساج|نادي|ملهى|حزب|سفارة|وزارة|شيخ|مغلق'''.replace('|\n    |', '|'), re.I)
# Tenants of malls and towers have no front on a street, and some addresses are nowhere near their point
ELSEWHERE = {'manama': r'marassi|muharraq|galleria|المحرق', 'marassi': r'galleria|marassi mall|manama|المنامة'}
ELSEWHERE = {zone: re.compile(words + r'|moda mall|avenues|city cent|seef|marina mall|saar|riffa|hidd|isa town|sitra|juffair|adliya|world trade|dana mall|'
                              r'hamad town|budaiya|sanabis|jidhafs|tubli|الرفاع|السيف|الجفير|العدلية|سترة|مودا|مارينا|المركز التجاري العالمي', re.I)
             for zone, words in ELSEWHERE.items()}
# Read one by one: people, wrong places, jokes that do not travel, names that say nothing, brands that are only in malls
# The people among them are listed by their record only
PEOPLE = set('''
b9ad42dc-5088-4d90-b181-958cbbcdb05f
cac5d146-eac5-454e-aa5b-4ad9d7ffc615
ec10427a-49a3-4ad8-9203-cef89fc65f82
f4302fab-ab8d-4d58-aa48-b8c9802ea11e
3f3ff561-2ddd-4060-be34-af439777d6fa
7d54be93-cb18-451a-94ed-127eabe589bd
9882c5a7-2990-4a37-90e0-d2dafc11437c
c49a6ec1-9d8a-4e92-ab22-4454f380e09b
8a9badb5-7255-46b3-a74b-68d287d391a0
d9ea0977-3424-4b6b-8bd7-a07111188184
47decd98-23f1-4998-8bb0-9c623b228ef6
370a71a7-6637-44fd-99a7-83b172097bc0
080f915c-f6f0-4aa0-acba-ab2d92cdadfc
e5224c6a-4cc3-49ea-8d88-4b84b78cfa9f
6b4ac6e3-31bf-4065-b4f0-12f366fb33ba
f01147dc-6039-4287-80ee-e4e349560991
'''.split())
DOUBTFUL = dict(line.lower().split(': ') for line in '''
HOORA: a place, not a shop
Al Hoora: place
Manama: place
Quidabiya: place
Reef Island: place
Persian Gulf: place
Bahreyn: place
Souq: place
Durrat Marina: elsewhere
Raffles Al Areen Palace: elsewhere
Diplomat Auto Center: elsewhere
Noor Tent: event
Pool Delight: hotel pool
Central Bank of Bahrain: institution
Al Hassawi Tower: building
Khalifa Tower Restaurants: building
Al Baraka Tower: building
Jasmine Tower: building
Family Plaza: building
Hawaii Plaza: building
Razan Plaza: building
Aroob Plaza: building
Teatro Downtown: building
Teatro: says nothing
Hayat Palace: says nothing
World Gate: says nothing
Elite 1: says nothing
Aqua Vista: says nothing
Palm Suite: says nothing
The Domain: building
The Domain Prive: building
Charthouse: says nothing
Ground Zero: insensitive
Falafel Gaza: politics
IQra: religious
Madam Honey: taste
Second Wife Restaurant: taste
Casanova Hotel: taste
Long: cut off
Allstyle: says nothing
ATB: says nothing
Legacy: says nothing
Fast Food Restaurant: says nothing
Famous Food: says nothing
Last Chance: says nothing
Selections Restaurant: says nothing
Bank Bahrain Kuwait: wrong name
NBK Manamma: misspelt
Marina Clearancee Corner: misspelt
Getawacay Holidays: misspelt
Goldilocks Dasman: misspelt
Aalow Basheer: misspelt
Manama Hotels: says nothing
Q8.hotels: web page
FreedomTravel: handle
AdamQueen: handle
ComfortZone Salon: handle
King Ina.sal: handle
Larry’s Inasal2: handle
Lambardar Autos Service: twice
Shri Gowri Kkrishna: misspelt
Mustfa Travel: misspelt
Viva Yateem Center: gone
70 Cars: says nothing
24x7Cruise: handle
ATC BAHRAIN: office
Clean & Pest Links: office
Burberry: mall
Dolce & Gabbana: mall
Marina Rinaldi: mall
Lefties: mall
Christian Dior Parfums: mall
Clinique: mall
Le Venchi: mall
Mouawad: mall
IWC Schaffhausen Boutique: mall
H&M: mall
Shake Shack: mall
Adidas Originals: mall
New Balance: mall
Caribou Coffee: mall
IHOP: mall
'''.strip().split('\n'))

LEGAL = re.compile(r'[\s,.\-]*(?<!& )(?<!\band )\b(w\.?\s?l\.?\s?l\.?|wii|b\.?\s?s\.?\s?c\.?|s\.?\s?p\.?\s?c\.?|b\.?\s?p\.?\s?c\.?|ltd|llc|l\.l\.c|est\.?|co\.?|company|corporation|inc|group)(?=$|[\s,.\-()&])\.?', re.I)
BRANCH = re.compile(r'[\s,\-–]+(kingdom of bahrain|bahrain|bh|manama|gudaibiya|gudaibia|qudaibiya|hoora|al hoora|souq|manama souq|main branch|branch|exhibition road|official|al ?seef|reef island)\s*$', re.I)
BRANCH_ARABIC = re.compile(r'\s+(فرع\s.*|البحرين|المنامة|شارع المعارض)$')
ARABIC, LATIN = 'ARABIC', 'LATIN'


def script(ch):
    name = unicodedata.name(ch, '')
    return ARABIC if name.startswith('ARABIC') else LATIN if name.startswith('LATIN') else 'other' if ch.isalpha() else None


def tidy(text, wanted):
    """The words of one script in a name, without slogans, legal forms, branches and ornaments; '' if nothing is left."""
    text = ''.join(c for c in text if c != 'ـ' and unicodedata.category(c) not in ('Cf', 'So', 'Sk', 'Cs', 'Co', 'Cn'))
    text = re.sub(r'\([^)]*\)?|\[[^\]]*\]?|"|«|»|“|”|\*', ' ', text)
    parts = []
    for part in re.split(r'\s*[|/•·~:;]\s*|\.\s+(?=[A-Z][a-z]{3})|\s+[-–—]+\s*|\s*[-–—]+\s+|\s{3,}', text):
        run, last = '', None
        for c in part:
            last = script(c) or last
            run += c if last in (wanted, None) else ' '
        run = re.sub(r'\s+', ' ', run).strip(' .,-_&+')
        if any(script(c) == wanted for c in run):
            parts.append(run)
    if not parts:
        return ''
    text = parts[0]
    if wanted == ARABIC:
        short = BRANCH_ARABIC.sub('', text)
        return short if len(short) > 3 and short not in ('بنك', 'فندق', 'مطعم') else text
    if wanted == LATIN:
        text = re.sub(r"[^A-Za-zÀ-ÿ0-9&'’.+ \-]", ' ', text)
        text = LEGAL.sub(' ', text) if len(LEGAL.sub(' ', text).strip()) > 3 else text
        for _ in range(2):
            short = BRANCH.sub('', text.strip(' .,-&'))
            text = short if len(short) > 2 and short.lower() not in ('super', 'national bank of', 'bank of', 'national', 'hotel') and not short.lower().endswith((' of', ' the', ' in', ' al')) else text
        text = re.sub(r'\s+', ' ', text).strip(' .,-&')
        # Every word begins with a capital; whole names in capitals and short ones (BBK, KFC) stay as they are
        shout = text.isupper()
        text = ' '.join(w if w in ('of', 'and', 'the', 'by', 'for') else w[0] + w[1:].lower() if w.isupper() and len(w) > 3 and not shout
                        else w if any(c.isupper() for c in w) else w[:1].upper() + w[1:] for w in text.split(' '))
        for wrong, right in (('Resturant', 'Restaurant'), ('Resteaurant', 'Restaurant'), ('Botique', 'Boutique'), ('Biriyani', 'Biryani'),
                             (r'Gril\b', 'Grill'), ('^Nbb$', 'NBB')):
            text = re.sub(wrong, right, text)
        text = text[:1].upper() + text[1:]
    return text


def looks_like_a_name(text, latin):
    letters = sum(c.isalpha() for c in text)
    if letters < 3 or len(text) > 27 or re.search(r'\d{4}|@|_|www|\.com|\.net', text) or sum(c.isdigit() for c in text) > 3:
        return False
    # A handle: one long word, or words run together
    return not latin or not re.search(r'[A-Za-z]{15}|[a-z]bh$|[a-z]bahrain$|\.bh$|[a-z][A-Z][a-z]+[A-Z]', text)


def point(wkb):
    return struct.unpack('<dd' if wkb[0] else '>dd', wkb[-16:])


def fetch():
    s3 = fs.S3FileSystem(anonymous=True, region='us-west-2')
    places = ds.dataset(f'overturemaps-us-west-2/release/{RELEASE}/theme=places/type=place/', filesystem=s3, format='parquet')
    box = lambda c: pc.field('bbox', c)
    inside = functools.reduce(operator.or_, ((box('xmin') < e) & (box('xmax') > w) & (box('ymin') < n) & (box('ymax') > s) for _, _, (w, s, e, n) in ZONES))
    return places.to_table(columns=['id', 'geometry', 'names', 'taxonomy', 'confidence', 'operating_status', 'addresses', 'sources'],
                           filter=inside)


def choose(rows, zone):
    """The rows worth a sign in one of the zones, by its id, and why the others are not"""
    crowd = collections.defaultdict(set)
    spot = lambda r: tuple(round(v, 4) for v in point(r['geometry']))
    for r in rows:
        crowd[spot(r)].add(r['names']['primary'])
    kept, left = [], collections.Counter()
    for r in rows:
        name, common = r['names']['primary'] or '', dict(r['names']['common'] or [])
        address = ' '.join((a['freeform'] or '') + ' ' + (a['locality'] or '') for a in r['addresses'] or [])
        kind = KIND_OF.get((r['taxonomy'] or {}).get('primary'))
        if (r['taxonomy'] or {}).get('primary', '').endswith('restaurant') if r['taxonomy'] else False:
            kind = 'food'
        arabic, english = tidy(common.get('ar') or name, ARABIC), tidy(common.get('en') or name, LATIN)
        trade = next((k for k, words in TRADES if words.search(name)), None)
        reason = (
            'licence' if any(s['license'] not in LICENCES for s in r['sources']) else
            'closed' if r['operating_status'] not in (None, 'open') else
            'not a shop' if not kind else
            'confidence' if r['confidence'] < CONFIDENCE else
            'unfit' if UNFIT.search(name) else
            'mall or elsewhere' if ELSEWHERE[zone].search(name + ' ' + address) else
            'person' if r['id'] in PEOPLE else
            'doubtful' if (english or arabic).lower() in DOUBTFUL else None)
        if not reason:
            arabic = arabic if looks_like_a_name(arabic, False) else ''
            english = english if looks_like_a_name(english, True) else ''
            reason = 'name' if not (arabic or english) else 'geocode' if len(crowd[spot(r)]) >= CROWD else None
        if reason:
            left[reason] += 1
            continue
        kept.append(dict(id=r['id'], lon=point(r['geometry'])[0], lat=point(r['geometry'])[1], kind=trade or kind, arabic=arabic, english=english,
                         confidence=round(r['confidence'], 2), source=','.join(sorted({s['dataset'] for s in r['sources']} - {'Overture'}))))
    # The same shop entered twice: the surer record stays
    kept.sort(key=lambda p: (-p['confidence'], p['id']))
    out = []
    key = lambda p: re.sub(r'\W|restaurant|cafe|the', '', (p['english'] or p['arabic']).lower())
    for p in kept:
        if any(key(p) == key(q) and abs(p['lon'] - q['lon']) * 1e5 < 90 and abs(p['lat'] - q['lat']) * 1.1e5 < 90 for q in out):
            left['twice'] += 1
        else:
            out.append(p)
    return sorted(out, key=lambda p: (p['lat'], p['lon'], p['id'])), left


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--cache', help='keep the raw download in this file and reuse it')
    ap.add_argument('--out', default=OUT, help='write the snapshot here')
    ap.add_argument('--list', action='store_true', help='print every name kept, to be read by somebody')
    args = ap.parse_args()
    if args.cache and os.path.exists(args.cache):
        table = pq.read_table(args.cache)
    else:
        table = fetch()
        if args.cache:
            pq.write_table(table, args.cache)
    rows, places, left = table.to_pylist(), [], collections.Counter()
    for zone, _, (w, s, e, n) in ZONES:
        kept, others = choose([r for r in rows if w < point(r['geometry'])[0] < e and s < point(r['geometry'])[1] < n], zone)
        print(f'[fetch] {zone}: {len(kept)}')
        places += kept
        left += others
    print(f'[fetch] {table.num_rows:,} places, {len(places):,} kept; left out: ' + ', '.join(f'{n} {k}' for k, n in left.most_common()))
    if args.list:
        for p in places:
            print(p['kind'], p['confidence'], '|', p['english'], '|', p['arabic'])
    columns = {'id': pa.array([p['id'] for p in places]), 'lon': pa.array([round(p['lon'], 6) for p in places]), 'lat': pa.array([round(p['lat'], 6) for p in places]),
               'kind': pa.array([p['kind'] for p in places]), 'arabic': pa.array([p['arabic'] for p in places]), 'english': pa.array([p['english'] for p in places]),
               'confidence': pa.array([p['confidence'] for p in places], pa.float32()), 'source': pa.array([p['source'] for p in places])}
    pq.write_table(pa.table(columns), args.out, compression='zstd', compression_level=19)
    print(f'[fetch] wrote {args.out}: {os.path.getsize(args.out) / 1e3:.0f} kB')


if __name__ == '__main__':
    main()
