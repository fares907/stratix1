"""قاعدة أماكن الكشّاف: مين يدخلها ومين لأ."""

from stratix_agents import places


def row(i, **over):
    base = {"id": str(i), "names": {"primary": f"عيادة {i}"}, "basic_category": "dental_clinic", "phones": [f"+2010000000{i:02d}"], "websites": None,
            "socials": None, "addresses": [{"freeform": None}], "confidence": 0.9, "operating_status": None, "brand": None,
            "bbox": {"ymin": 30.4630, "xmin": 31.1850}}
    return {**base, **over}


def test_reads_the_same_cities_as_the_scout():
    cities = places.cities()
    assert len(cities) >= 30 and cities["بنها"] == (30.4628, 31.1856)


def test_keeps_only_reachable_businesses_without_a_site():
    centers = places.cities()
    kept = places.pick([
        row(1), row(2, websites=["https://x.com"]), row(3, phones=["+20132222222"]), row(4, phones=["01000000001"]),  # مكرر مع 1
        row(5, basic_category="muslim_place_of_worship"), row(6, brand={"wikidata": "Q1"}), row(7, bbox={"ymin": 25.0, "xmin": 32.0}),
        row(8, operating_status="permanently_closed"), row(9, basic_category="cafe", phones=["0101 234 5678"]),
    ], centers)
    assert [(p["id"], p["city"], p["phone"]) for p in kept] == [
        ("overture/1", "بنها", "+201000000001"), ("overture/9", "بنها", "+201012345678")]
    assert "email" not in kept[0]


def test_caps_each_city(monkeypatch):
    monkeypatch.setattr(places, "PER_CITY", 3)
    assert len(places.pick([row(i) for i in range(10, 30)], places.cities())) == 3
