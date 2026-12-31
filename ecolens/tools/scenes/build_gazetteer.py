"""Global place-name list the map uses to say where something is ("35 km NE of Nyeri, Kenya").

Source: GeoNames (https://www.geonames.org), CC BY 4.0 - cities15000, cities1000,
admin1CodesASCII and countryInfo dumps from https://download.geonames.org/export/dump/.

Every place of 15,000 people or more is kept. Smaller towns (1,000+) are added,
biggest first, only where nothing already kept lies within SPARSE_KM, so thinly
settled country (the outback, the Sahel, the Amazon, the North) still gets a
nearby name without bloating dense regions.

Writes ecolens/assets/maplibre_map/data/gazetteer.json:
  {"source", "license", "regions": ["Kenya", "BC", ...],
   "names": "Nairobi|Mombasa|...", "xy": [lon*100, lat*100, ...], "r": [region index, ...],
   "pop": [population class 0-4, ...]}

    python build_gazetteer.py [--work-dir DIR] [--out FILE]

Needs: requests.
"""
import argparse
import io
import json
import math
import os
import pathlib
import tempfile
import zipfile

import requests

DUMP = "https://download.geonames.org/export/dump/"
SPARSE_KM = 80

# Short forms readers in North America use; everywhere else the country name is clearer.
US_STATES_USE_CODE = True
CA_ABBR = {"01": "AB", "02": "BC", "03": "MB", "04": "NB", "05": "NL", "07": "NS", "08": "ON",
           "09": "PE", "10": "QC", "11": "SK", "12": "YT", "13": "NT", "14": "NU"}
COUNTRY_SHORT = {
    "US": "US", "GB": "UK", "CD": "DR Congo", "CG": "Congo", "CF": "Central African Republic",
    "KR": "South Korea", "KP": "North Korea", "RU": "Russia", "IR": "Iran", "SY": "Syria",
    "LA": "Laos", "VN": "Vietnam", "BO": "Bolivia", "VE": "Venezuela", "TZ": "Tanzania",
    "MD": "Moldova", "PS": "Palestine", "BN": "Brunei", "FM": "Micronesia", "CZ": "Czechia",
}


def get(work, name):
    p = work / name
    if not p.exists():
        r = requests.get(DUMP + name, timeout=600)
        r.raise_for_status()
        p.write_bytes(r.content)
    return p


def read_cities(work, name):
    z = zipfile.ZipFile(get(work, name + ".zip"))
    rows = []
    with z.open(name + ".txt") as f:
        for line in io.TextIOWrapper(f, encoding="utf-8"):
            c = line.rstrip("\n").split("\t")
            # 0 id, 1 name, 4 lat, 5 lon, 7 feature code, 8 country, 10 admin1, 14 population
            if c[7] in ("PPLX", "PPLH", "PPLQ", "PPLW"):  # sections, historical, abandoned, destroyed
                continue
            rows.append((int(c[0]), c[1], float(c[4]), float(c[5]), c[8], c[10], int(c[14] or 0)))
    return rows


def km(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work-dir", default=os.environ.get(
        "ECOLENS_GAZ_WORK", str(pathlib.Path(tempfile.gettempdir()) / "ecolens_gazetteer")))
    ap.add_argument("--out", default=str(pathlib.Path(__file__).resolve().parents[2]
                                         / "assets" / "maplibre_map" / "data" / "gazetteer.json"))
    args = ap.parse_args()
    work = pathlib.Path(args.work_dir)
    work.mkdir(parents=True, exist_ok=True)

    countries = {}
    for line in get(work, "countryInfo.txt").read_text(encoding="utf-8").splitlines():
        if line.startswith("#"):
            continue
        c = line.split("\t")
        countries[c[0]] = COUNTRY_SHORT.get(c[0], c[4])

    def region(cc, a1):
        if cc == "US" and a1:
            return a1  # GeoNames US admin1 codes are the postal abbreviations
        if cc == "CA" and a1 in CA_ABBR:
            return CA_ABBR[a1]
        return countries.get(cc, cc)

    big = read_cities(work, "cities15000")
    small = read_cities(work, "cities1000")
    big_ids = {r[0] for r in big}
    small = sorted((r for r in small if r[0] not in big_ids), key=lambda r: -r[6])

    # 1-degree bucket index for the sparse test
    kept = list(big)
    grid = {}

    def add(r):
        grid.setdefault((math.floor(r[2]), math.floor(r[3])), []).append(r)

    for r in kept:
        add(r)

    def near(r):
        la, lo = math.floor(r[2]), math.floor(r[3])
        for dy in (-1, 0, 1):
            for dx in (-2, -1, 0, 1, 2):
                for q in grid.get((la + dy, lo + dx), ()):
                    if km((r[2], r[3]), (q[2], q[3])) < SPARSE_KM:
                        return True
        return False

    added = 0
    for r in small:
        if not near(r):
            kept.append(r)
            add(r)
            added += 1

    kept.sort(key=lambda r: -r[6])
    regions, rindex = [], {}
    names, xy, ri, pop = [], [], [], []
    for _, name, lat, lon, cc, a1, p in kept:
        reg = region(cc, a1)
        if reg not in rindex:
            rindex[reg] = len(regions)
            regions.append(reg)
        names.append(name.replace("|", "/"))
        xy += [round(lon * 100), round(lat * 100)]
        ri.append(rindex[reg])
        pop.append(0 if p < 15000 else 1 if p < 100000 else 2 if p < 1000000 else 3 if p < 5000000 else 4)

    out = pathlib.Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps({
        "source": "GeoNames (geonames.org): cities15000, plus cities1000 towns where nothing bigger is within "
                  f"{SPARSE_KM} km",
        "license": "CC BY 4.0",
        "regions": regions,
        "names": "|".join(names),
        "xy": xy,
        "r": ri,
        "pop": pop,
    }, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"{len(big)} places of 15,000+, {added} smaller towns in sparse areas, "
          f"{len(kept)} total, {out.stat().st_size / 1e6:.2f} MB -> {out}")


if __name__ == "__main__":
    main()
