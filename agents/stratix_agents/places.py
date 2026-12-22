"""قاعدة أماكن محلية للكشّاف: محلات مصر اللي معاها موبايل ومن غير موقع، من بيانات Overture Maps المفتوحة.

سيرفرات OpenStreetMap المجانية كانت بتقع أغلب اليوم وبتطلّع محلات تتعد على الصوابع. هنا بننزّل المنطقة كلها
مرة في الشهر، ونحفظ أحسن أماكن كل مدينة في جدول places، والكشّاف (tools.ts) بياخد منه فورًا.
بنحفظ بيانات النشاط التجاري بس (الاسم والنوع والعنوان وموبايل المحل وصفحته)، ومن غير إيميلات.
"""

from __future__ import annotations

import math
import re
import urllib.request

from .config import CONFIG_DIR

BUCKET = "overturemaps-us-west-2"
MIN_CONFIDENCE, PER_CITY, MAX_KM, BATCH = 0.7, 400, 9.0, 500

# النوع في Overture ← (الأولوية من 5، الاسم اللي بيتكتب بيه في الرسالة). اللي مش هنا مابناخدهوش.
KINDS: dict[str, tuple[int, str]] = {
    "dental_clinic": (5, "عيادة أسنان"), "restaurant": (5, "مطعم"), "casual_eatery": (5, "مطعم"), "hotel": (5, "فندق"), "lodging": (5, "مكان إقامة"),
    "real_estate_service": (5, "مكتب عقارات"), "travel_service": (5, "شركة سياحة"), "reproductive_perinatal_and_womens_care": (5, "عيادة نساء وتوليد"),
    "pediatric_clinic": (5, "عيادة أطفال"), "surgery": (5, "عيادة جراحة"), "specialized_health_care": (5, "عيادة"), "outpatient_care_facility": (5, "مركز طبي"),
    "vision_or_eye_care_clinic": (5, "عيادة عيون"), "physical_medicine_and_rehabilitation": (5, "مركز علاج طبيعي"), "event_venue": (5, "قاعة مناسبات"),
    "diagnostics_imaging_or_lab_service": (4, "معمل أو مركز أشعة"), "health_care": (4, "مركز طبي"), "attorney_or_law_firm": (4, "مكتب محاماة"),
    "gym": (4, "جيم"), "sport_or_fitness_facility": (4, "مركز رياضي"), "cafe": (4, "كافيه"), "coffee_shop": (4, "كافيه"), "event_or_party_service": (4, "تنظيم مناسبات"),
    "preschool": (4, "حضانة"), "specialty_school": (4, "مركز تعليمي"), "place_of_learning": (4, "مركز تعليمي"), "education": (4, "مركز تعليمي"),
    "auto_dealer": (4, "معرض سيارات"), "building_or_construction_service": (4, "شركة مقاولات"), "design_service": (4, "مكتب تصميم"), "wellness_service": (4, "سنتر"),
    "personal_or_beauty_service": (4, "صالون تجميل"), "manufacturer": (4, "مصنع"), "home_service": (3, "خدمات منزلية"), "professional_service": (3, "مكتب خدمات"),
    "corporate_or_business_office": (3, "شركة"), "fashion_and_apparel_store": (3, "محل ملابس"), "hardware_home_and_garden_store": (3, "محل أدوات منزلية وأثاث"),
    "flowers_and_gifts_store": (3, "محل ورد وهدايا"), "electronics_store": (3, "محل إلكترونيات"), "automotive_service": (3, "مركز صيانة سيارات"),
    "printing_service": (3, "مطبعة"), "animal_or_pet_service": (3, "عيادة بيطرية"), "fast_food_restaurant": (3, "مطعم"), "sporting_goods_store": (3, "محل أدوات رياضية"),
}
_MOBILE = re.compile(r"(?:\+?20|0020|0)?(1[0125]\d{8})")


def cities() -> dict[str, tuple[float, float]]:
    """نفس قايمة مدن الكشّاف في logic.ts، عشان الاتنين مايختلفوش."""
    text = (CONFIG_DIR.parent / "supabase/functions/company-clock/logic.ts").read_text(encoding="utf-8")
    block = text[text.index("export const CITIES"):text.index("};")]
    return {m[0]: (float(m[1]), float(m[2])) for m in re.findall(r'"([^"]+)": \[([\d.]+), ([\d.]+)\]', block)}


def mobile(phones: list[str] | None) -> str | None:
    for raw in phones or []:
        hit = _MOBILE.fullmatch(re.sub(r"[^\d+]", "", raw))
        if hit:
            return f"+20{hit[1]}"
    return None


def nearest(lat: float, lon: float, centers: dict[str, tuple[float, float]]) -> str | None:
    def km(c):
        return math.hypot((lat - c[0]) * 111, (lon - c[1]) * 111 * math.cos(math.radians(lat)))
    city = min(centers, key=lambda k: km(centers[k]))
    return city if km(centers[city]) <= MAX_KM else None


def pick(rows: list[dict], centers: dict[str, tuple[float, float]]) -> list[dict]:
    """أحسن PER_CITY مكان في كل مدينة: نشاط ينفعه موقع، وموبايل سليم، ومن غير موقع ولا سلسلة كبيرة."""
    by_city: dict[str, list[dict]] = {}
    seen: set[str] = set()
    for r in sorted(rows, key=lambda r: -(r.get("confidence") or 0)):
        kind, name = KINDS.get(r.get("basic_category") or ""), ((r.get("names") or {}).get("primary") or "").strip()
        phone = mobile(r.get("phones"))
        if not kind or not name or not phone or phone in seen or r.get("websites") or (r.get("brand") or {}).get("wikidata"):
            continue
        if r.get("operating_status") not in (None, "open"):
            continue
        lat, lon = r["bbox"]["ymin"], r["bbox"]["xmin"]
        city = nearest(lat, lon, centers)
        if not city:
            continue
        seen.add(phone)
        address = next((a.get("freeform") for a in r.get("addresses") or [] if a.get("freeform")), None)
        by_city.setdefault(city, []).append({
            "id": f"overture/{r['id']}", "name": name[:200], "category": kind[1], "city": city, "address": address[:300] if address else None, "phone": phone,
            "social_url": next(iter(r.get("socials") or []), None), "lat": round(lat, 6), "lon": round(lon, 6), "priority": kind[0],
            "confidence": round(float(r["confidence"]), 3)})
    return [p for city in by_city.values() for p in sorted(city, key=lambda p: (-p["priority"], -p["confidence"]))[:PER_CITY]]


def download(centers: dict[str, tuple[float, float]]) -> tuple[str, list[dict]]:
    import pyarrow.dataset as ds  # تقيلة، وبتتثبّت بس في تشغيلة places
    import pyarrow.fs as fs

    with urllib.request.urlopen(f"https://{BUCKET}.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/", timeout=30) as res:
        release = max(re.findall(r"release/([\d.\-]+)/", res.read().decode()))
    data = ds.dataset(f"{BUCKET}/release/{release}/theme=places/type=place/", format="parquet", filesystem=fs.S3FileSystem(anonymous=True, region="us-west-2"))
    lats, lons = [c[0] for c in centers.values()], [c[1] for c in centers.values()]
    box = lambda k: ds.field("bbox", k)  # noqa: E731
    where = ((box("xmin") > min(lons) - 0.1) & (box("xmax") < max(lons) + 0.1) & (box("ymin") > min(lats) - 0.1) & (box("ymax") < max(lats) + 0.1)
             & (ds.field("confidence") >= MIN_CONFIDENCE))
    columns = ["id", "names", "basic_category", "phones", "websites", "socials", "addresses", "confidence", "operating_status", "brand", "bbox"]
    return release, data.to_table(columns=columns, filter=where).to_pylist()


def refresh(company) -> str:
    centers = cities()
    release, rows = download(centers)
    places = pick(rows, centers)
    for i in range(0, len(places), BATCH):
        company.store.upsert("places", places[i:i + BATCH], on_conflict="id")
    summary = f"حدّثت قاعدة الأماكن: {len(places)} محل بموبايل ومن غير موقع في {len({p['city'] for p in places})} مدينة، من {len(rows)} مكان راجعتهم."
    company.store.insert("work_log", {"agent_id": "scout", "action": "places", "ok": bool(places), "changed": bool(places), "summary": summary,
                                      "evidence": {"release": release, "seen": len(rows), "kept": len(places)}})
    return summary
