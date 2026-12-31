"""Sea-level scenarios ("Next") for the EcoLens Vancouver place scene.

Levels (CGVD2013 metres, the HRDEM vertical datum):
  baseline = Higher High Water, Large Tide (HHWLT) at CHS station 07735 Vancouver,
             converted from chart datum with the station's published CGVD2013 offset
  plus050  = baseline + 0.5 m  (BC planning allowance, 2050)
  plus100  = baseline + 1.0 m  (BC planning allowance, 2100)
  plus200  = baseline + 2.0 m  (BC planning allowance, 2200)

Method: on the HRDEM 1 m lidar DTM aggregated to 2 m by taking the MAXIMUM of each
2x2 block (so 1 m-wide seawalls and dike crests are not averaged away), a cell is wet
at level L if its elevation <= L and it is 4-connected (no diagonal leaks) to the open
sea. "Land that becomes wet" excludes everything already wet at Mean Higher High Water
(MHHW, the ordinary daily high tide - the sea and foreshore), cells with no lidar return,
and anything the BC Freshwater Atlas maps as sea, lake, river or man-made waterbody
(the lidar DTM carries interpolated surfaces over water).

The analysis domain is larger than the scene box (it covers all of Sea Island and Lulu
Island) so water that would reach the scene through Richmond's other dikes is counted;
outputs are clipped to the scene box.

Usage:
  python build_sealevel.py [--work-dir DIR] [--threads 8]
Needs the MRDEM cache from build_vancouver_terrain.py (built automatically if missing).
"""
import argparse
import datetime as dt
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import build_vancouver_terrain as T  # noqa: E402

import numpy as np  # noqa: E402
import rasterio  # noqa: E402
import requests  # noqa: E402
from pyproj import Transformer  # noqa: E402
from rasterio import features  # noqa: E402
from rasterio.warp import reproject, Resampling  # noqa: E402
from scipy import ndimage  # noqa: E402
from shapely.geometry import shape, mapping, Polygon, MultiPolygon, box  # noqa: E402
from shapely.ops import transform as shp_transform  # noqa: E402
from shapely import set_precision  # noqa: E402

OUT_DIR = os.path.join(T.REPO_APP, "web", "scenes", "vancouver", "sealevel")
SCENE_BBOX = T.BBOX
# analysis domain: scene box + all of Sea Island / Lulu Island (Richmond) + Queensborough
DOMAIN = (-123.31, 49.09, -122.90, 49.44)

IWLS = "https://api-iwls.dfo-mpo.gc.ca/api/v1"
STATION_CODE = "07735"  # Vancouver (Burrard Inlet), CHS reference port
CROSSCHECK_CODE = "07795"  # Point Atkinson
# Values as published by the IWLS API on 2026-10-13 (used only if the API is unreachable)
PINNED = {
    "07735": {"HHWLT": 5.01, "MHHW": 4.47, "MWL": 3.06, "HAT": 5.08, "HRWL": 5.75, "HRWL_date": "2022-12-27", "CGVD2013": -2.88},
    "07795": {"HHWLT": 5.00, "MHHW": 4.46, "MWL": 3.09, "HAT": 5.05, "HRWL": 5.70, "HRWL_date": "2022-12-27", "CGVD2013": -2.90},
}

BC_RELEASE = "https://news.gov.bc.ca/releases/2011FOR0050-000507"
BC_LANDUSE_PDF = "https://www.env.gov.bc.ca/wsd/public_safety/flood/pdfs_word/coastal_flooded_land_guidelines.pdf"
BC_DIKE_PDF = "https://www.env.gov.bc.ca/wsd/public_safety/flood/pdfs_word/sea_dike_guidelines.pdf"
BC_POLICY_PDF = "https://www.env.gov.bc.ca/wsd/public_safety/flood/pdfs_word/draft_policy_rev.pdf"
CHS_GLOSSARY = "https://www.tides.gc.ca/en/definitions-content-tides-and-currents"

SCENARIOS = [
    # key, increment, year, label
    ("baseline", 0.0, None, "Today's highest tide (higher high water, large tide)"),
    ("plus050", 0.5, 2050, "Today's highest tide + 0.5 m (BC's allowance for 2050)"),
    ("plus100", 1.0, 2100, "Today's highest tide + 1 m (BC's allowance for 2100)"),
    ("plus200", 2.0, 2200, "Today's highest tide + 2 m (BC's allowance for 2200)"),
]

MIN_AREA_M2 = 200.0
SIMPLIFY_M = 1.5
MAX_BYTES = 1_500_000

# Well-known low places for the sanity check (approximate centres, WGS84) and radius in m
PLACES = [
    ("False Creek Flats (east of Main St)", -123.0915, 49.2685, 250),
    ("Olympic Village (SE False Creek)", -123.1085, 49.2700, 150),
    ("Spanish Banks (beach park)", -123.2150, 49.2770, 200),
    ("Kitsilano Point", -123.1440, 49.2765, 200),
    ("Lost Lagoon (Stanley Park)", -123.1415, 49.2955, 150),
    ("Lower Lonsdale", -123.0820, 49.3110, 150),
    ("Mosquito Creek mouth", -123.0950, 49.3125, 120),
    ("Ambleside (park and waterfront)", -123.1560, 49.3260, 200),
    ("Maplewood Flats", -122.9990, 49.3045, 200),
    ("Sea Island / YVR (airport)", -123.1800, 49.1950, 600),
    ("Richmond north-arm dikeland (River Rd at No. 3 Rd)", -123.1340, 49.1960, 300),
]


def iwls_station(code):
    st = requests.get(IWLS + "/stations", params={"code": code}, timeout=60).json()[0]
    meta_url = IWLS + "/stations/%s/metadata" % st["id"]
    meta = requests.get(meta_url, timeout=60).json()
    types = {h["id"]: h["code"] for h in requests.get(IWLS + "/height-types", timeout=60).json()}
    vals = {}
    for h in meta.get("heights", []):
        c = types.get(h["heightTypeId"])
        if c:
            vals[c] = h["value"]
            if h.get("date"):
                vals[c + "_date"] = h["date"]
    for d in meta.get("datums", []):
        vals[d["code"]] = d["offset"]
    return {
        "code": code, "name": meta.get("officialName"), "lat": meta.get("latitude"), "lon": meta.get("longitude"),
        "station_url": IWLS + "/stations?code=" + code, "metadata_url": meta_url,
        "height_types_url": IWLS + "/height-types", "values_chart_datum_m": vals,
    }


def get_tides():
    out = {}
    for code in (STATION_CODE, CROSSCHECK_CODE):
        try:
            s = iwls_station(code)
            s["retrieved"] = dt.date.today().isoformat()
            s["pinned_fallback_used"] = False
            for k, v in PINNED[code].items():
                if k in s["values_chart_datum_m"] and s["values_chart_datum_m"][k] != v:
                    print("  NOTE: IWLS %s %s now %s (pinned %s)" % (code, k, s["values_chart_datum_m"][k], v))
        except Exception as e:  # noqa: BLE001
            print("  IWLS unreachable (%s), using pinned values" % e)
            s = {"code": code, "values_chart_datum_m": dict(PINNED[code]), "pinned_fallback_used": True,
                 "metadata_url": IWLS + "/stations?code=" + code}
        out[code] = s
    return out


def to_cgvd(s, key):
    v = s["values_chart_datum_m"]
    return round(v[key] + v["CGVD2013"], 2)


def load_dem(work, threads):
    """Returns (elev, valid, transform, crs, hrdem_href, mrdem_href). elev is the 2 m
    max-aggregated lidar with gaps filled from MRDEM (filled row-block by row-block to keep
    memory low); valid marks cells that have lidar."""
    hrdem_href, _ = T.stac_asset(T.HRDEM_ITEM, "dtm", T.HRDEM_DTM_FALLBACK)
    mrdem_href, _ = T.stac_asset(T.MRDEM_ITEM, "dtm", T.MRDEM_DTM_FALLBACK)
    _, max_p = T.build_lidar_2m(work, hrdem_href, threads=threads, margin=100.0,
                                extent_lonlat=DOMAIN, prefix="sealevel_lidar_2m")
    mr_p = T.build_mrdem(work, mrdem_href)
    with rasterio.open(max_p) as ds:
        elev = ds.read(1)
        tr, crs = ds.transform, ds.crs
    valid = np.isfinite(elev)
    with rasterio.open(mr_p) as ds:
        mr, mr_tr, mr_crs = ds.read(1), ds.transform, ds.crs
    B = 2048
    for r in range(0, elev.shape[0], B):
        blk = elev[r:r + B]
        miss = ~np.isfinite(blk)
        if not miss.any():
            continue
        m = np.full(blk.shape, np.nan, np.float32)
        reproject(mr, m, src_transform=mr_tr, src_crs=mr_crs, src_nodata=np.nan,
                  dst_transform=tr * rasterio.Affine.translation(0, r), dst_crs=crs, dst_nodata=np.nan,
                  resampling=Resampling.bilinear)
        m[~np.isfinite(m)] = 0.0
        blk[miss] = m[miss]
    return elev, valid, tr, crs, hrdem_href, mrdem_href


def seed_cells(elev, valid_lidar, mwl):
    """Open sea: cells on the domain's west and south edges (Strait of Georgia) at or
    below mean water level and without a lidar ground return. Returns (rows, cols)."""
    H, W = elev.shape
    west = np.nonzero((elev[:, 0] <= mwl) & ~valid_lidar[:, 0])[0]
    south = np.nonzero((elev[H - 1, :] <= mwl) & ~valid_lidar[H - 1, :])[0]
    rows = np.concatenate([west, np.full(south.size, H - 1)])
    cols = np.concatenate([np.zeros(west.size, int), south])
    return rows, cols


def wet_at(elev, level, seeds):
    below = elev <= level
    lab, n = ndimage.label(below, structure=ndimage.generate_binary_structure(2, 1))
    del below
    ids = np.unique(lab[seeds])
    ids = ids[ids > 0]
    wet = np.isin(lab, ids)
    del lab
    return wet


def polygons_from_mask(mask, tr, min_area=MIN_AREA_M2):
    polys = []
    for geom, val in features.shapes(mask.astype(np.uint8), mask=mask, transform=tr, connectivity=4):
        p = shape(geom)
        if p.area < min_area:
            continue
        holes = [r for r in p.interiors if Polygon(r).area >= min_area]
        polys.append(Polygon(p.exterior, holes))
    return polys


def to_geojson_geom(polys_3979, tol, to4326):
    out = []
    for p in polys_3979:
        q = p.simplify(tol, preserve_topology=True)
        if q.is_empty:
            continue
        q = shp_transform(to4326, q)
        q = set_precision(q, 1e-6)
        if q.is_empty:
            continue
        if q.geom_type == "Polygon":
            out.append(q)
        elif q.geom_type == "MultiPolygon":
            out.extend(q.geoms)
    return MultiPolygon(out) if out else MultiPolygon()


def area_km2_albers(polys_3979, t3005):
    return sum(shp_transform(t3005, p).area for p in polys_3979) / 1e6


def place_windows(tr, shape_, to3979):
    """Pixel windows + disk masks for the sanity-check places."""
    out = []
    for name, lon, lat, rad in PLACES:
        x, y = to3979.transform(lon, lat)
        cf, rf = ~tr * (x, y)
        rpx = rad / abs(tr.a)
        r_lo, r_hi = int(max(0, rf - rpx)), int(min(shape_[0], rf + rpx + 1))
        c_lo, c_hi = int(max(0, cf - rpx)), int(min(shape_[1], cf + rpx + 1))
        rr, cc = np.mgrid[r_lo:r_hi, c_lo:c_hi]
        disk = (rr + 0.5 - rf) ** 2 + (cc + 0.5 - cf) ** 2 <= rpx ** 2
        out.append((name, lon, lat, rad, (slice(r_lo, r_hi), slice(c_lo, c_hi)), disk))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--work-dir", default=T.work_dir_default())
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--out-dir", default=OUT_DIR)
    a = ap.parse_args()
    os.makedirs(a.work_dir, exist_ok=True)
    os.makedirs(a.out_dir, exist_ok=True)

    tides = get_tides()
    st = tides[STATION_CODE]
    hhwlt = to_cgvd(st, "HHWLT")
    mhhw = to_cgvd(st, "MHHW")
    mwl = to_cgvd(st, "MWL")
    print("HHWLT %.2f m CGVD2013, MHHW %.2f, MWL %.2f" % (hhwlt, mhhw, mwl))

    elev, valid, tr, crs, hrdem_href, mrdem_href = load_dem(a.work_dir, a.threads)
    print("domain grid", elev.shape)
    seeds = seed_cells(elev, valid, mwl)
    print("seed cells:", seeds[0].size)
    # land/water from the BC Freshwater Atlas: the lidar DTM carries interpolated surfaces over
    # water, so "land" must also be inside an FWA watershed polygon and outside FWA lakes,
    # double-line rivers and man-made waterbodies
    fwa, fwa_urls = T.fetch_fwa(a.work_dir)
    fwa_land, fwa_water = T.rasterize_fwa(fwa, elev.shape, tr, crs)
    landok = valid & fwa_land & ~fwa_water
    del fwa_land, fwa_water, valid

    to3979 = Transformer.from_crs(4326, crs, always_xy=True)
    to4326 = Transformer.from_crs(crs, 4326, always_xy=True).transform
    t3005 = Transformer.from_crs(crs, 3005, always_xy=True).transform
    # scene box (cell centres inside the WGS84 box), as a crop window + mask
    scene_poly = shp_transform(to3979.transform, box(*SCENE_BBOX).segmentize(0.001))
    bx0, by0, bx1, by1 = scene_poly.bounds
    c0 = max(0, int(np.floor((bx0 - tr.c) / tr.a)) - 1)
    c1 = min(elev.shape[1], int(np.ceil((bx1 - tr.c) / tr.a)) + 1)
    r0 = max(0, int(np.floor((by1 - tr.f) / tr.e)) - 1)
    r1 = min(elev.shape[0], int(np.ceil((by0 - tr.f) / tr.e)) + 1)
    sub_tr = tr * rasterio.Affine.translation(c0, r0)
    inscene = features.geometry_mask([scene_poly], out_shape=(r1 - r0, c1 - c0), transform=sub_tr, invert=True)

    sea_ref = wet_at(elev, mhhw, seeds)  # the sea + foreshore at an ordinary daily high tide
    print("sea at MHHW cells:", int(sea_ref.sum()))
    landok &= ~sea_ref
    del sea_ref

    places = place_windows(tr, elev.shape, to3979)
    with rasterio.open(os.path.join(a.work_dir, "sealevel_lidar_2m_mean.tif")) as ds:
        place_elev = [ds.read(1, window=rasterio.windows.Window(w[1].start, w[0].start,
                                                                 w[1].stop - w[1].start, w[0].stop - w[0].start))
                      for (_, _, _, _, w, _) in places]
    checks = []
    for (name, lon, lat, rad, w, disk), pe in zip(places, place_elev):
        ok = landok[w] & disk
        ev = pe[ok]
        ev = ev[np.isfinite(ev)]
        checks.append({"place": name, "lon": lon, "lat": lat, "radius_m": rad,
                       "land_cells_2m": int(ok.sum()),
                       "ground_elev_m_p10": round(float(np.percentile(ev, 10)), 2) if ev.size else None,
                       "ground_elev_m_median": round(float(np.median(ev)), 2) if ev.size else None})

    results = []
    for key, inc, year, label in SCENARIOS:
        L = round(hhwlt + inc, 2)
        wet = wet_at(elev, L, seeds)
        wet &= landok  # flooded land
        for chk, (name, lon, lat, rad, w, disk) in zip(checks, places):
            ok = landok[w] & disk
            chk["wet_pct_" + key] = round(100.0 * (wet[w] & disk).sum() / max(1, ok.sum()), 1)
        land_scene = wet[r0:r1, c0:c1] & inscene
        del wet
        polys = polygons_from_mask(land_scene, sub_tr)
        cell_area = float(land_scene.sum()) * abs(tr.a * tr.e) / 1e6
        del land_scene
        area = area_km2_albers(polys, t3005)
        tol = SIMPLIFY_M
        while True:
            geom = to_geojson_geom(polys, tol, to4326)
            feat = {
                "type": "Feature",
                "properties": {
                    "scenario": key,
                    "level_m": L,
                    "datum": "CGVD2013",
                    "label": label,
                    "year": year,
                    "increment_m": inc,
                    "flooded_land_km2": round(area, 2),
                    "simplify_tolerance_m": tol,
                },
                "geometry": mapping(geom),
            }
            fc = {"type": "FeatureCollection", "features": [feat]}
            txt = json.dumps(fc, separators=(",", ":"))
            if len(txt.encode()) <= MAX_BYTES or tol >= 12:
                break
            tol = round(tol * 1.6, 1)
            print("   %s: %.2f MB > limit, simplifying harder (%.1f m)" % (key, len(txt) / 1e6, tol))
        p = os.path.join(a.out_dir, key + ".geojson")
        with open(p, "w", encoding="utf-8") as f:
            f.write(txt)
        print("%s L=%.2f m: %.3f km2 (polys), %.3f km2 (cells), %d polygons, tol %.1f m, %.2f MB" % (
            key, L, area, cell_area, len(polys), tol, os.path.getsize(p) / 1e6), flush=True)
        results.append({"scenario": key, "level_m": L, "increment_m": inc, "year": year, "label": label,
                        "flooded_land_km2": round(area, 2), "polygons": len(polys),
                        "simplify_tolerance_m": tol, "file": key + ".geojson", "bytes": os.path.getsize(p)})
    for row in checks:
        print("  %-52s p10 %5s med %5s | %s" % (row["place"], row["ground_elev_m_p10"], row["ground_elev_m_median"],
              " ".join("%s %5.1f%%" % (k, row["wet_pct_" + k]) for k, *_ in SCENARIOS)))

    v = st["values_chart_datum_m"]
    xc = tides[CROSSCHECK_CODE]
    summary = {
        "title": "Vancouver sea-level scenarios",
        "generated": dt.date.today().isoformat(),
        "generator": "ecolens/tools/scenes/build_sealevel.py",
        "datum": "CGVD2013 (Canadian Geodetic Vertical Datum of 2013), metres; 0 m is close to mean sea level (mean water level at Vancouver is %.2f m CGVD2013)" % mwl,
        "levels": results,
        "tide_reference": {
            "station": "%s %s (Canadian Hydrographic Service)" % (STATION_CODE, st.get("name") or "Vancouver"),
            "HHWLT_chart_datum_m": v["HHWLT"],
            "chart_datum_to_CGVD2013_offset_m": v["CGVD2013"],
            "HHWLT_CGVD2013_m": hhwlt,
            "MHHW_chart_datum_m": v["MHHW"], "MHHW_CGVD2013_m": mhhw,
            "MWL_chart_datum_m": v["MWL"], "MWL_CGVD2013_m": mwl,
            "HAT_chart_datum_m": v.get("HAT"), "HAT_CGVD2013_m": round(v["HAT"] + v["CGVD2013"], 2) if "HAT" in v else None,
            "highest_recorded_chart_datum_m": v.get("HRWL"), "highest_recorded_date": v.get("HRWL_date"),
            "highest_recorded_CGVD2013_m": round(v["HRWL"] + v["CGVD2013"], 2) if "HRWL" in v else None,
            "conversion": "CGVD2013 height = chart-datum height + offset. The offset is the station's published CGVD2013 datum offset; its sign was checked against CHS benchmark M08C9006 at this station, published at 7.015 m CD and 4.134 m CGVD2013 (difference -2.881 m).",
            "definition_HHWLT": "The average over 19 years of the highest predicted high water level of each year (CHS glossary).",
            "definition_MHHW": "Mean Higher High Water (Higher High Water Mean Tide) (CHS height type).",
            "cross_check": {
                "station": "%s %s" % (CROSSCHECK_CODE, xc.get("name") or "Point Atkinson"),
                "HHWLT_chart_datum_m": xc["values_chart_datum_m"]["HHWLT"],
                "chart_datum_to_CGVD2013_offset_m": xc["values_chart_datum_m"]["CGVD2013"],
                "HHWLT_CGVD2013_m": to_cgvd(xc, "HHWLT"),
                "metadata_url": xc.get("metadata_url"),
            },
            "sources": [st.get("station_url"), st.get("metadata_url"), st.get("height_types_url"),
                        IWLS + "/benchmarks?stationId=" + (st.get("metadata_url", "").split("/stations/")[-1].split("/")[0]),
                        CHS_GLOSSARY],
            "retrieved": st.get("retrieved"),
            "pinned_fallback_used": st.get("pinned_fallback_used"),
        },
        "allowances": {
            "values_m": {"2050": 0.5, "2100": 1.0, "2200": 2.0},
            "relative_to": "Year 2000 sea level",
            "authority": "BC Ministry of Environment (2011), Climate Change Adaptation Guidelines for Sea Dikes and Coastal Flood Hazard Land Use (prepared by Ausenco Sandwell)",
            "evidence": [
                {"url": BC_RELEASE, "says": "B.C. releases new sea level rise report (6 May 2011): a 0.5-metre rise for developments with design life spans up to the year 2050, and 1.0 metres up to the year 2100."},
                {"url": BC_LANDUSE_PDF, "says": "Guidelines for Management of Coastal Flood Hazard Land Use, p.9: an allowance of 1.0 m of SLR for 2100, extended to 2200 with an additional ~1.0 m, for a total allowance of approximately 2.0 m; p.13: 1.0 m minimum over Year 2000 levels (2100), 2.0 m higher than Year 2000 levels (2200)."},
                {"url": BC_POLICY_PDF, "says": "Policy Discussion Paper, Table 3-2: global SLR of 0.5 m for short to medium term (25-50 year life)."},
                {"url": BC_DIKE_PDF, "says": "Sea Dike Guidelines (companion document)."},
            ],
            "note": "The allowances are global sea-level rise; the guidelines say regional adjustments (land uplift or subsidence) are to be made site by site. None are applied here.",
        },
        "elevation_source": {
            "dataset": "NRCan HRDEM Mosaic 1 m DTM (lidar bare earth), CGVD2013",
            "href": hrdem_href, "stac_item": T.HRDEM_ITEM,
            "fill": "NRCan MRDEM-30 DTM where there is no lidar (connectivity only; never counted as flooded land)",
            "fill_href": mrdem_href, "fill_stac_item": T.MRDEM_ITEM,
            "licence": "Open Government Licence - Canada",
        },
        "land_water_source": {
            "dataset": "BC Freshwater Atlas (1:20,000): watershed polygons (land), lakes, double-line rivers, man-made waterbodies",
            "wfs_queries": fwa_urls,
            "licence": "Open Government Licence - British Columbia",
            "use": "Flooded 'land' must lie inside an FWA watershed polygon and outside FWA lakes, rivers and man-made waterbodies (the lidar DTM carries interpolated surfaces over water). Lost Lagoon is an FWA lake, so its water surface is never counted as land.",
        },
        "method": (
            "Each shaded area is land that would be under water if the sea stood still at that level. "
            "We took the federal 1 m lidar ground model, kept the highest point of every 2 m by 2 m square so that "
            "seawalls and dikes are not smoothed away, and let the sea spread from the Strait of Georgia into every "
            "square at or below the level that it can reach side-to-side (never through a diagonal gap). Low ground "
            "sealed off behind a dike, seawall or road embankment stays dry. Ground the sea already covers at an "
            "ordinary daily high tide (mean higher high water, %.2f m) is treated as sea, not land, and so are the "
            "sea, lakes and rivers mapped in the BC Freshwater Atlas. 'Today's highest "
            "tide' is the Canadian Hydrographic Service's higher high water, large tide for Vancouver (%.2f m above "
            "chart datum = %.2f m CGVD2013); the other levels add British Columbia's planning allowances of 0.5 m "
            "(2050), 1 m (2100) and 2 m (2200). This is a 'bathtub' picture of still water. It does NOT model waves, "
            "storm surge or wind set-up, which can add a metre or more for a few hours; erosion or dike failure; "
            "rain, rivers, storm drains, culverts or pumps; land rising or sinking; or dikes and seawalls that will be "
            "raised in future. The lidar dates from 2013-2018 and does not show newer construction."
        ) % (mhhw, v["HHWLT"], hhwlt),
        "processing": {
            "dem": "HRDEM 1 m DTM read at full resolution, aggregated to 2 m by 2x2 maximum (EPSG:3979)",
            "connectivity": "4-connected flood fill from open-sea seed cells on the domain's west and south edges (Strait of Georgia)",
            "sea_reference": "cells wet at MHHW (%.2f m CGVD2013) are excluded; cells without lidar, outside BC Freshwater Atlas land, or inside FWA lakes/rivers/man-made waterbodies are excluded" % mhhw,
            "analysis_domain_wgs84": list(DOMAIN),
            "output_clip_wgs84": list(SCENE_BBOX),
            "min_polygon_area_m2": MIN_AREA_M2,
            "min_hole_area_m2": MIN_AREA_M2,
            "simplify_tolerance_m": "%.1f m (Douglas-Peucker, topology-preserving, EPSG:3979) unless noted per level" % SIMPLIFY_M,
            "coordinate_precision": "6 decimals",
            "area_crs": "EPSG:3005 (BC Albers equal-area), polygons before simplification",
        },
        "sanity_check_places": checks,
    }
    with open(os.path.join(a.out_dir, "summary.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, indent=2, ensure_ascii=False)
    print("wrote", os.path.join(a.out_dir, "summary.json"))


if __name__ == "__main__":
    sys.exit(main())
