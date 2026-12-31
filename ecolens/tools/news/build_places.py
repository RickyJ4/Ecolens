"""Builds functions/data/news_places.json: the names the news collector looks
for in a headline, and where each one is.

Countries and large-country states: Natural Earth 1:50m (public domain).
Cities: the map's own gazetteer (GeoNames, CC BY 4.0), biggest towns only.

    python tools/news/build_places.py admin0.geojson admin1.geojson
"""
import json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
load = lambda p: json.load(open(p, encoding="utf-8"))
out = {}


def bbox(geom):
    xs, ys = [], []

    def walk(c):
        if isinstance(c[0], (int, float)):
            xs.append(c[0]); ys.append(c[1])
        else:
            for x in c:
                walk(x)
    walk(geom["coordinates"])
    return max(ys) - min(ys)


def add(name, label, lat, lon, span, rank):
    """rank: 0 town, 1 state or region, 2 country. The first one kept wins."""
    if name and name not in out:
        out[name] = [label, round(lat, 2), round(lon, 2), round(min(14, max(2.5, span)), 1), rank]


# Words people use for a place that are not its name on a map.
SAY = {
    "United States of America": ["United States", "US", "America"], "United Kingdom": ["UK", "Britain", "British"],
    "Democratic Republic of the Congo": ["DR Congo", "DRC", "Congolese"], "United Republic of Tanzania": ["Tanzania"],
    "Bolivia": ["Bolivian"], "Brazil": ["Brazilian"], "Peru": ["Peruvian"], "Colombia": ["Colombian"], "Italy": ["Italian"],
    "Indonesia": ["Indonesian"], "Venezuela": ["Venezuelan"], "Paraguay": ["Paraguayan"], "Mexico": ["Mexican"], "Fiji": ["Fijian"],
    "Pakistan": ["Pakistani"], "Nepal": ["Nepali"], "Turkey": ["Türkiye", "Turkish"], "Czechia": ["Czech Republic"], "Philippines": ["Philippine"],
    "Spain": ["Spanish"], "France": ["French"], "Greece": ["Greek"], "Portugal": ["Portuguese"], "Japan": ["Japanese"], "Chile": ["Chilean"],
    "Ecuador": ["Ecuadorian"], "Kenya": ["Kenyan"], "Malawi": ["Malawian"], "Australia": ["Australian"], "Canada": ["Canadian"], "Iceland": ["Icelandic"],
    "Victoria": ["Victorian"], "California": ["Californian"],
}
# Places the news names that neither source has, or that are drawn too wide.
EXTRA = {
    "England": (52.6, -1.5, 6, 1), "Scotland": (56.8, -4.2, 5, 1), "Wales": (52.3, -3.7, 3, 1), "Northern Ireland": (54.6, -6.7, 2.5, 1),
    "Tasmania": (-42.0, 146.6, 4.5, 1), "Tasman": (-43.0, 147.8, 2.5, 0), "Ballarat": (-37.56, 143.86, 2.5, 0), "Hawai’i": (20.6, -157.0, 5, 1),
    "Kashmir": (34.0, 75.5, 4, 1), "Gansu": (35.5, 104.5, 7, 1), "Tibet": (31.0, 88.5, 8, 1), "Chiapas": (16.4, -92.5, 4, 1), "Galicia": (42.8, -8.0, 3, 1),
    "Amazon": (-6.0, -60.0, 10, 1), "Punjab": (30.9, 75.5, 4, 1), "Four Corners": (37.0, -109.0, 7, 1), "Gulf Coast": (29.5, -88.5, 7, 1),
    "Pereira": (4.81, -75.69, 3, 0), "La Guaira": (10.6, -66.93, 2.5, 0), "Mount Etna": (37.75, 14.99, 2.5, 0), "Etna": (37.75, 14.99, 2.5, 0),
    "Krakatau": (-6.1, 105.42, 3, 0), "Mount Dukono": (1.69, 127.88, 2.5, 0), "Kilauea": (19.41, -155.29, 2.5, 0), "Vesuvius": (40.82, 14.43, 2.5, 0),
    "Mount Mulanje": (-15.95, 35.6, 2.5, 0), "Mato Grosso do Sul": (-20.5, -54.8, 6, 1), "Pacific islands": (-15.0, 175.0, 14, 1), "Balkan": (43.0, 21.0, 8, 1),
    "Los Angeles": (34.05, -118.24, 3, 0), "LA": (34.05, -118.24, 3, 0), "Mississippi River Delta": (29.3, -89.4, 3, 0), "Pantanal": (-17.8, -57.0, 5, 1),
    "Himalaya": (29.0, 84.0, 9, 1), "Borneo": (0.5, 114.0, 9, 1), "Sumatra": (-0.5, 101.5, 9, 1), "Queensland": (-19.0, 145.0, 12, 1), "Europe": (48.0, 9.0, 14, 2),
    "Central America": (13.5, -86.0, 12, 2), "South America": (-12.0, -68.0, 14, 2), "Latin America": (-12.0, -68.0, 14, 2), "Horn of Africa": (6.0, 45.0, 13, 2),
    "East Africa": (0.0, 36.0, 14, 2), "Southern Africa": (-20.0, 27.0, 14, 2), "West Africa": (11.0, -4.0, 14, 2), "Middle East": (31.0, 42.0, 14, 2),
    "Gaza": (31.42, 34.36, 2.5, 0), "Mediterranean": (37.0, 17.0, 14, 2), "Congo Basin": (0.0, 21.0, 13, 1), "Great Lakes": (45.0, -84.5, 11, 1),
    "B.C.": (52.5, -124.0, 11, 1), "Mount Fuji": (35.36, 138.73, 2.5, 0), "Puno": (-14.5, -70.0, 3.5, 0), "East Coast": (39.0, -75.5, 11, 1), "West Coast": (39.5, -122.5, 12, 1),
    "Central Africa": (2.0, 20.0, 14, 2), "Mount Maunganui": (-37.65, 176.19, 2.5, 0),
}
for n, (la, lo, sp, rk) in EXTRA.items():
    add(n, n, la, lo, sp, rk)
LABEL = {"B.C.": "British Columbia", "East Coast": "US East Coast", "West Coast": "US West Coast", "Etna": "Mount Etna", "LA": "Los Angeles", "Tasman": "Tasman National Park", "Krakatau": "Anak Krakatau", "Balkan": "the Balkans", "Hawai’i": "Hawaii"}
for k, v in LABEL.items():
    out[k][0] = v
for f in load(sys.argv[1])["features"]:
    p = f["properties"]
    label = p["NAME_LONG"] if p["ADMIN"] != "United Republic of Tanzania" else "Tanzania"
    for n in [p["ADMIN"], p["NAME_LONG"]] + SAY.get(p["ADMIN"], []):
        if "." not in n:
            add(n, {"Turkey": "Türkiye"}.get(label, label), p["LABEL_Y"], p["LABEL_X"], bbox(f["geometry"]) * .7, 2)
for f in load(sys.argv[2])["features"]:
    p = f["properties"]
    if p.get("name") and p["latitude"] is not None and p["name"] not in ("Georgia",):
        for n in [p["name"]] + SAY.get(p["name"], []):
            add(n, p["name"], p["latitude"], p["longitude"], bbox(f["geometry"]) * .9, 1)
g = load(ROOT / "assets/maplibre_map/data/gazetteer.json")
names = g["names"].split("|")
SKIP = {"Nice", "Reading", "Mobile", "Split", "Man", "Victoria", "Bath", "Orange", "Of", "Mission", "Santiago", "Concord", "Independence", "Salvador", "Valencia"}
for i, n in enumerate(names):
    if g["pop"][i] >= 3 and len(n) > 3 and n not in SKIP:
        add(n, n, g["xy"][2 * i + 1] / 100, g["xy"][2 * i] / 100, 3, 0)
dst = ROOT / "functions/data/news_places.json"
json.dump(out, open(dst, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print(len(out), "names,", dst.stat().st_size, "bytes")
