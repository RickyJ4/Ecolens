"""Clip the sea-level scenarios to the shorelines the still-water method can defend.

In the Fraser lowlands (Richmond, Sea Island, Southlands) creeks and drainage canals
cross the dikes through tide gates and pump stations. A lidar ground model shows
those crossings as open channels, so a still-water fill "leaks" behind dikes that
actually hold (build_sealevel.py's spill check put most of diked Richmond under
water at today's highest tide, which does not happen). The scene therefore stops at
the Fraser River's North Arm: everything south of CLIP_SOUTH is dropped, and areas
are recomputed in BC Albers.

    python clip_sealevel.py <in_dir> <out_dir>
"""
import json
import os
import sys

from pyproj import Transformer
from shapely.geometry import shape, mapping, box
from shapely.ops import transform as shp_transform

CLIP_SOUTH = 49.225
CLIP_REASON = ("South of the Fraser River's North Arm (Richmond, Sea Island, Southlands) creeks and drainage "
               "canals pass through the dikes via tide gates and pumps; lidar shows them as open channels, "
               "so a still-water fill wrongly floods land the dikes protect. The layer stops at %.3f°N." % CLIP_SOUTH)

src, dst = sys.argv[1], sys.argv[2]
os.makedirs(dst, exist_ok=True)
to3005 = Transformer.from_crs(4326, 3005, always_xy=True).transform
summ = json.load(open(os.path.join(src, "summary.json"), encoding="utf-8"))
clip = box(summ["processing"]["output_clip_wgs84"][0], CLIP_SOUTH,
           summ["processing"]["output_clip_wgs84"][2], summ["processing"]["output_clip_wgs84"][3])

for lv in summ["levels"]:
    fc = json.load(open(os.path.join(src, lv["file"]), encoding="utf-8"))
    f = fc["features"][0]
    g = shape(f["geometry"]).buffer(0).intersection(clip)
    km2 = shp_transform(to3005, g).area / 1e6
    f["geometry"] = json.loads(json.dumps(mapping(g)), parse_float=lambda x: round(float(x), 6))
    f["properties"]["flooded_land_km2"] = round(km2, 2)
    f["properties"]["clip_south_lat"] = CLIP_SOUTH
    txt = json.dumps(fc, separators=(",", ":"))
    open(os.path.join(dst, lv["file"]), "w", encoding="utf-8").write(txt)
    lv["flooded_land_km2_before_clip"] = lv["flooded_land_km2"]
    lv["flooded_land_km2"] = round(km2, 2)
    lv["bytes"] = len(txt.encode())
    print(lv["scenario"], lv["level_m"], "m:", lv["flooded_land_km2_before_clip"], "->", lv["flooded_land_km2"], "km2,",
          round(lv["bytes"] / 1e6, 2), "MB")

summ["processing"]["output_clip_wgs84"][1] = CLIP_SOUTH
summ["processing"]["clip_reason"] = CLIP_REASON
summ["processing"]["area_note"] = "Areas after the clip are measured on the simplified polygons (EPSG:3005)."
summ["sanity_check_places"] = [p for p in summ["sanity_check_places"] if p["lat"] >= CLIP_SOUTH]
summ["method"] = summ["method"] + " " + CLIP_REASON
summ["generator"] = summ["generator"] + " + ecolens/tools/scenes/clip_sealevel.py"
json.dump(summ, open(os.path.join(dst, "summary.json"), "w", encoding="utf-8"), indent=2, ensure_ascii=False)
print("wrote", dst)
