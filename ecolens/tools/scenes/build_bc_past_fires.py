"""Snapshot of large recent BC wildfire perimeters for the map's "Past fires" layer.

BC's open WFS (openmaps.gov.bc.ca) sends no Access-Control-Allow-Origin header,
so a browser cannot query it live. This script pulls the official perimeters
once and writes a simplified GeoJSON the map loads as a static file.

Source: BC Wildfire Service, "Fire Perimeters - Historical"
(WHSE_LAND_AND_NATURAL_RESOURCE.PROT_HISTORICAL_FIRE_POLYS_SP), BC Data
Catalogue, Open Government Licence - British Columbia.

    python build_bc_past_fires.py [out_path] [first_year] [min_hectares]

Needs: requests, shapely (2.x).
"""
import json
import sys
import datetime as dt
import pathlib

import requests
from shapely.geometry import shape, mapping

WFS = "https://openmaps.gov.bc.ca/geo/pub/wfs"
LAYER = "pub:WHSE_LAND_AND_NATURAL_RESOURCE.PROT_HISTORICAL_FIRE_POLYS_SP"

out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else
                   pathlib.Path(__file__).resolve().parents[2] / "web" / "scenes" / "bc" / "past_fires.geojson")
first_year = int(sys.argv[2]) if len(sys.argv) > 2 else 2015
min_ha = float(sys.argv[3]) if len(sys.argv) > 3 else 1000

features = []
start = 0
page = 500
while True:
    params = {
        "service": "WFS", "version": "2.0.0", "request": "GetFeature",
        "typeName": LAYER, "outputFormat": "application/json", "srsName": "EPSG:4326",
        "propertyName": "FIRE_NUMBER,FIRE_YEAR,FIRE_LABEL,FIRE_SIZE_HECTARES,FIRE_DATE,FIRE_CAUSE,SHAPE",
        "CQL_FILTER": f"FIRE_YEAR >= {first_year} AND FIRE_SIZE_HECTARES >= {min_ha}",
        "sortBy": "OBJECTID", "count": page, "startIndex": start,
    }
    r = requests.get(WFS, params=params, timeout=180)
    r.raise_for_status()
    batch = r.json().get("features", [])
    features.extend(batch)
    print(f"fetched {len(batch)} (total {len(features)})", flush=True)
    if len(batch) < page:
        break
    start += page

out_feats = []
for f in features:
    if not f.get("geometry"):
        continue
    g = shape(f["geometry"])
    # ~0.0004 deg ≈ 30-45 m here: plenty for a province-scale reference layer
    g = g.simplify(0.0004, preserve_topology=True)
    if g.is_empty:
        continue
    p = f["properties"]
    gj = mapping(g)
    gj = json.loads(json.dumps(gj), parse_float=lambda x: round(float(x), 5))
    out_feats.append({
        "type": "Feature",
        "geometry": gj,
        "properties": {
            "fire_number": p.get("FIRE_NUMBER"),
            "year": p.get("FIRE_YEAR"),
            "label": p.get("FIRE_LABEL"),
            "hectares": p.get("FIRE_SIZE_HECTARES"),
            "start": (p.get("FIRE_DATE") or "")[:10] or None,
            "cause": p.get("FIRE_CAUSE"),
        },
    })

out.parent.mkdir(parents=True, exist_ok=True)
fc = {
    "type": "FeatureCollection",
    "metadata": {
        "title": f"BC wildfire perimeters {first_year}+ of {int(min_ha)} ha or more",
        "source": "BC Wildfire Service, Fire Perimeters - Historical (PROT_HISTORICAL_FIRE_POLYS_SP), BC Data Catalogue",
        "source_url": "https://catalogue.data.gov.bc.ca/dataset/fire-perimeters-historical",
        "licence": "Open Government Licence - British Columbia",
        "query": f"FIRE_YEAR >= {first_year} AND FIRE_SIZE_HECTARES >= {min_ha}",
        "retrieved": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d"),
        "simplified": "Douglas-Peucker 0.0004 degrees",
        "count": len(out_feats),
    },
    "features": out_feats,
}
out.write_text(json.dumps(fc, separators=(",", ":")), encoding="utf-8")
print("wrote", out, out.stat().st_size, "bytes,", len(out_feats), "fires")
