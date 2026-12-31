#!/usr/bin/env python3
"""Build the data for the "Lytton 2021 fire" 3D place scene.

Regenerates, end to end:

  ecolens/web/scenes/lytton/imagery/before/{z}/{x}/{y}.jpg   Sentinel-2 L2A true colour, 26 Jun 2021
  ecolens/web/scenes/lytton/imagery/after/{z}/{x}/{y}.jpg    Sentinel-2 L2A true colour, 24 Jul 2021
  ecolens/web/scenes/lytton/imagery/meta.json                provenance for both layers
  ecolens/web/scenes/lytton/fire_2021.geojson                BC Wildfire Service perimeter of fire K71086

Sources (all public, no keys):
  * Element 84 Earth Search STAC v1, collection sentinel-2-l2a, asset "visual"
    (8-bit TCI Cloud-Optimised GeoTIFF on the AWS Open Data sentinel-cogs bucket).
  * BC open WFS (GeoServer) https://openmaps.gov.bc.ca/geo/pub/wfs ,
    layer WHSE_LAND_AND_NATURAL_RESOURCE.PROT_HISTORICAL_FIRE_POLYS_SP.

Usage:
  python build_lytton.py                     # build everything
  python build_lytton.py --only fire         # fire perimeter only
  python build_lytton.py --only imagery      # tiles + meta.json only
  python build_lytton.py --list-candidates   # print the STAC candidates and stop
  python build_lytton.py --previews ID [ID ...]  # write bbox previews of STAC items to the cache dir

  --cache-dir DIR (or env ECOLENS_SCENE_CACHE) sets where raw STAC/WFS responses
  and previews go; default is <system temp>/ecolens_scenes/lytton. Nothing
  intermediate is written into the repo.

Python packages: requests, numpy, rasterio (GDAL), pyproj, shapely, mercantile,
pillow, tzdata (only needed on Windows for the America/Vancouver time zone).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import shutil
import sys
import tempfile
import urllib.parse
from pathlib import Path

import mercantile
import numpy as np
import rasterio
import requests
from PIL import Image
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.warp import reproject, transform_bounds
from rasterio.windows import from_bounds
from shapely.geometry import Point, box, mapping, shape
import shapely

# --------------------------------------------------------------------------
# Paths (relative to this file; no personal absolute paths)
# --------------------------------------------------------------------------
SCRIPT = Path(__file__).resolve()
FLUTTER_DIR = SCRIPT.parents[2]                     # .../ecolens
OUT_DIR = FLUTTER_DIR / "web" / "scenes" / "lytton"  # served at /scenes/lytton/
IMG_DIR = OUT_DIR / "imagery"
FIRE_OUT = OUT_DIR / "fire_2021.geojson"
DEFAULT_CACHE = Path(tempfile.gettempdir()) / "ecolens_scenes" / "lytton"

# --------------------------------------------------------------------------
# Scene definition
# --------------------------------------------------------------------------
BBOX = (-121.66, 50.19, -121.50, 50.28)    # west, south, east, north (WGS84)
VILLAGE_LONLAT = (-121.581, 50.231)         # Lytton village, used only to verify the fire match
MINZOOM, MAXZOOM, TILE = 10, 14, 256
JPEG_QUALITY = 82
NEUTRAL_FILL = (100, 100, 100)              # only where no Sentinel-2 pixel exists (recorded per tile)

STAC_API = "https://earth-search.aws.element84.com/v1"
STAC_COLLECTION = "sentinel-2-l2a"
WINDOWS = {
    "before": "2021-06-10T00:00:00Z/2021-06-29T23:59:59Z",
    "after": "2021-07-02T00:00:00Z/2021-08-31T23:59:59Z",
}

# Pinned scene choices. Both windows were searched (33 items before, 100 after),
# every candidate that fully covers the bbox was listed, and the low-cloud ones
# were previewed over the bbox and inspected by eye, because eo:cloud_cover does
# not register wildfire smoke (e.g. 29 Jul 2021 reports 2.8 % cloud but the
# whole bbox is under thick smoke).
#  * before = 26 Jun 2021 (S2B, relative orbit 13): the clearest before-window
#    scene -- no cloud, smoke or haze over the bbox. 29 Jun (the day before the
#    fire) was rejected: a smoke plume in the SE corner of the bbox and a light
#    haze over the valley.
#  * after = 24 Jul 2021 (S2A, relative orbit 56): the clearest after-window
#    scene, no cloud or smoke over the bbox, burn scar plain on the slopes east of
#    the Fraser and around the village. Rejected after visual check: 9 Jul (haze,
#    cloud in SE), 11 Jul (haze E edge, cumulus SW), 14 Jul (smoke plume over E
#    third), 19 Jul (smoke plume E edge), 29 Jul (thick smoke over entire bbox),
#    3 Aug (cumulus in W half), 13 Aug (haze over E half).
# The "_1" items are the Copernicus collection-1 reprocessing (baseline 05.00);
# both picks use it so the two dates share a processing baseline.
# Each primary item fully covers the bbox. The sibling MGRS tile of the same
# datatake (10UFA) is used only to fill tile area outside the bbox that falls
# off the east edge of 10UEA, so edge tiles carry real imagery.
PICKS = {
    "before": {
        "primary": "S2B_10UEA_20210626_1_L2A",
        "fill": ["S2B_10UFA_20210626_1_L2A"],
        "visual_check": (
            "Inspected a 700 px preview of the whole bbox and a 10 m crop of the village: "
            "no cloud, smoke or haze over the bbox. Clearest scene of the before window. "
            "The 29 Jun 2021 scene (day before the fire, eo:cloud_cover 0.005) was rejected "
            "because a smoke plume sits in the SE corner of the bbox and a light haze covers "
            "the valley. Outside the bbox, the west part of z10 tile 165/346 is beyond this "
            "orbit's swath and is painted neutral grey (see neutral_fill)."
        ),
    },
    "after": {
        "primary": "S2A_10UEA_20210724_1_L2A",
        "fill": ["S2A_10UFA_20210724_1_L2A"],
        "visual_check": (
            "Inspected a 700 px preview of the whole bbox and a 10 m crop of the village: "
            "no cloud or smoke over the bbox; burn scar clearly visible on the slopes east of "
            "the Fraser River and around the village. Rejected after the same check: 9 Jul "
            "(haze, cloud in SE), 11 Jul (haze on E edge, cumulus SW), 14 Jul (smoke plume over "
            "E third), 19 Jul (smoke plume on E edge), 29 Jul (thick smoke over the whole bbox "
            "although eo:cloud_cover is 2.8), 3 Aug (cumulus in W half), 13 Aug (haze over E half). "
            "Outside the bbox, a smoke plume is visible east of it in the z10-z12 edge tiles."
        ),
    },
}

# --------------------------------------------------------------------------
# Fire perimeter
# --------------------------------------------------------------------------
WFS = "https://openmaps.gov.bc.ca/geo/pub/wfs"
FIRE_LAYER = "WHSE_LAND_AND_NATURAL_RESOURCE.PROT_HISTORICAL_FIRE_POLYS_SP"
# Companion point layer (one record per incident): carries the incident name,
# ignition and fire-out dates, which the perimeter layer does not have.
INCIDENT_LAYER = "WHSE_LAND_AND_NATURAL_RESOURCE.PROT_HISTORICAL_INCIDENTS_SP"
FIRE_NUMBER = "K71086"
FIRE_YEAR = 2021
SIMPLIFY_M = 5.0
LICENCE = {
    "name": "Open Government Licence - British Columbia",
    "url": "https://www2.gov.bc.ca/gov/content?id=A519A56BC2BF44E4A008B33FCF527F61",
    "catalogue_record": "https://catalogue.data.gov.bc.ca/dataset/bc-wildfire-fire-perimeters-historical",
}

UA = {"User-Agent": "EcoLens scene builder (https://github.com/RickyJ4/Ecolens)"}


def now_utc() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def wfs_url(params: dict, layer: str = FIRE_LAYER) -> str:
    base = {"service": "WFS", "version": "2.0.0", "request": "GetFeature", "typeNames": layer,
            "outputFormat": "application/json"}
    base.update(params)
    return WFS + "?" + urllib.parse.urlencode(base, quote_via=urllib.parse.quote, safe=",:'()=;")


def get_json(url: str, cache: Path, name: str) -> dict:
    r = requests.get(url, headers=UA, timeout=120)
    r.raise_for_status()
    j = r.json()
    (cache / name).write_text(json.dumps(j), encoding="utf-8")
    return j


# --------------------------------------------------------------------------
# STAC
# --------------------------------------------------------------------------
def stac_search(window: str, cache: Path) -> tuple[dict, list[dict]]:
    body = {"collections": [STAC_COLLECTION], "bbox": list(BBOX), "datetime": window, "limit": 100}
    url, req, feats = STAC_API + "/search", dict(body), []
    while True:
        r = requests.post(url, json=req, headers=UA, timeout=120)
        r.raise_for_status()
        j = r.json()
        feats += j["features"]
        nxt = [l for l in j.get("links", []) if l.get("rel") == "next"]
        if not nxt:
            break
        url, req = nxt[0]["href"], nxt[0].get("body", req)
    (cache / f"stac_{window[:10]}.json").write_text(json.dumps(feats), encoding="utf-8")
    return body, feats


def stac_item(item_id: str) -> dict:
    url = f"{STAC_API}/collections/{STAC_COLLECTION}/items/{item_id}"
    r = requests.get(url, headers=UA, timeout=60)
    r.raise_for_status()
    return r.json()


def list_candidates(cache: Path) -> None:
    bb = box(*BBOX)
    for k, w in WINDOWS.items():
        _, feats = stac_search(w, cache)
        print(f"== {k} {w}: {len(feats)} items")
        for f in sorted(feats, key=lambda f: f["properties"]["datetime"]):
            p, g = f["properties"], shape(f["geometry"])
            print(f'{f["id"]:28s} {p["datetime"]}  cloud {p.get("eo:cloud_cover", float("nan")):6.2f}  '
                  f'mgrs {p.get("grid:code", "")}  covers_bbox {g.contains(bb)}  '
                  f'bbox_frac {g.intersection(bb).area / bb.area:.2f}')


# --------------------------------------------------------------------------
# Imagery
# --------------------------------------------------------------------------
def gdal_env():
    return rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif",
                        GDAL_HTTP_MULTIRANGE="YES", GDAL_HTTP_MERGE_CONSECUTIVE_RANGES="YES",
                        GDAL_HTTP_MAX_RETRY="4", GDAL_HTTP_RETRY_DELAY="2")


def zoom_tiles(z: int) -> list[mercantile.Tile]:
    return list(mercantile.tiles(*BBOX, zooms=z))


def merc_extent(tiles) -> tuple[float, float, float, float]:
    bs = [mercantile.xy_bounds(t) for t in tiles]
    return (min(b.left for b in bs), min(b.bottom for b in bs), max(b.right for b in bs), max(b.top for b in bs))


def dilate(mask: np.ndarray, r: int) -> np.ndarray:
    """Binary dilation by r pixels (3x3 steps), numpy only."""
    m = mask.copy()
    for _ in range(r):
        p = np.pad(m, 1)
        m = (p[:-2, :-2] | p[:-2, 1:-1] | p[:-2, 2:] | p[1:-1, :-2] | p[1:-1, 1:-1] | p[1:-1, 2:]
             | p[2:, :-2] | p[2:, 1:-1] | p[2:, 2:])
    return m


def read_source(item: dict, merc_bounds) -> tuple[np.ndarray, object, object] | None:
    """Read full-resolution TCI pixels covering merc_bounds (plus margin) as RGBA.

    The TCI uses 0 as its nodata value, but deep terrain shadow in these canyons
    is also delivered as 0,0,0, so "all bands 0" alone would punch holes in valid
    imagery. True no-data is taken from the item's SCL band (class 0 = NO_DATA):
    a pixel is masked only if it is 0 in all three TCI bands AND lies within
    2 px (20 m) of SCL no-data. Isolated black shadow pixels stay as data.
    """
    with rasterio.open(item["assets"]["visual"]["href"]) as src:
        l, b, r, t = transform_bounds("EPSG:3857", src.crs, *merc_bounds, densify_pts=41)
        pad = 200.0  # metres of margin so resampling kernels at the edge have data
        l, b, r, t = max(l - pad, src.bounds.left), max(b - pad, src.bounds.bottom), \
            min(r + pad, src.bounds.right), min(t + pad, src.bounds.top)
        if l >= r or b >= t:
            return None
        win = from_bounds(l, b, r, t, transform=src.transform).round_offsets().round_lengths()
        rgb = src.read(window=win)
        wtr, crs = src.window_transform(win), src.crs
        wb = rasterio.windows.bounds(win, src.transform)
    with rasterio.open(item["assets"]["scl"]["href"]) as scl:
        # nearest is right here: SCL is a categorical class map, used only as a mask
        sclw = scl.read(1, window=from_bounds(*wb, transform=scl.transform), out_shape=rgb.shape[1:],
                        boundless=True, fill_value=0, resampling=Resampling.nearest)
    nodata = np.all(rgb == 0, axis=0) & dilate(sclw == 0, 2)
    alpha = np.where(nodata, 0, 255).astype(np.uint8)
    return np.concatenate([rgb, alpha[None]], axis=0), wtr, crs


def scl_in_bbox(href: str) -> dict:
    """SCL class percentages over BBOX (20 m pixels)."""
    with rasterio.open(href) as src:
        win = from_bounds(*transform_bounds("EPSG:4326", src.crs, *BBOX, densify_pts=21), transform=src.transform)
        a = src.read(1, window=win, boundless=True, fill_value=0)
    names = {0: "no_data", 1: "saturated_or_defective", 2: "dark_area_pixels", 3: "cloud_shadows",
             4: "vegetation", 5: "not_vegetated", 6: "water", 7: "unclassified",
             8: "cloud_medium_probability", 9: "cloud_high_probability", 10: "thin_cirrus", 11: "snow"}
    v, c = np.unique(a, return_counts=True)
    return {names.get(int(k), str(int(k))): round(100.0 * float(n) / a.size, 3) for k, n in zip(v, c)}


def build_layer(key: str, cache: Path) -> dict:
    pick = PICKS[key]
    ids = [pick["primary"]] + pick["fill"]
    items = [stac_item(i) for i in ids]
    (cache / f"item_{key}.json").write_text(json.dumps(items), encoding="utf-8")
    for it in items:
        same = it["properties"].get("s2:datatake_id") == items[0]["properties"].get("s2:datatake_id")
        assert same, "fill item must come from the same datatake as the primary"
    prim = items[0]
    assert shape(prim["geometry"]).contains(box(*BBOX)), f"{prim['id']} does not cover the bbox"

    out = IMG_DIR / key
    if out.exists():
        shutil.rmtree(out)
    ext10 = merc_extent(zoom_tiles(MINZOOM))  # every higher-zoom tile lies inside the z10 tiles
    sources = []
    with gdal_env():
        for it in items:
            src = read_source(it, ext10)
            if src is not None:
                sources.append((it["id"], *src))
                print(f"  {key}: read {it['id']} {src[0].shape}", flush=True)
        scl_bbox = scl_in_bbox(prim["assets"]["scl"]["href"])
    assert scl_bbox.get("no_data", 0.0) == 0.0, "primary item has no-data inside the bbox"

    tiles_written, fills = 0, []
    for z in range(MINZOOM, MAXZOOM + 1):
        tiles = zoom_tiles(z)
        l, b, r, t = merc_extent(tiles)
        res = (2 * 6378137 * np.pi) / (TILE * 2 ** z)
        w, h = int(round((r - l) / res)), int(round((t - b) / res))
        dst_tr = rasterio.transform.from_origin(l, t, res, res)
        # 10 m source -> z14 (~6.1 m ground here) is an upsample: bilinear.
        # z10-z13 are downsamples: area average.
        rs = Resampling.bilinear if z == MAXZOOM else Resampling.average
        # Composite sources in order (primary first) by their warped alpha;
        # colours are normalised by coverage so partly covered edge pixels keep
        # their true colour instead of being darkened.
        acc = np.zeros((3, h, w), np.float64)
        cov = np.zeros((h, w), np.float64)
        for sid, arr, tr, crs in sources:
            d = np.zeros((4, h, w), np.uint8)
            reproject(arr, d, src_transform=tr, src_crs=crs, dst_transform=dst_tr, dst_crs="EPSG:3857",
                      resampling=rs, src_alpha=4, dst_alpha=4, num_threads=4)
            a = d[3].astype(np.float64) / 255.0
            wgt = a * (1.0 - cov)
            acc += d[:3] * wgt
            cov += wgt
        holes_all = cov <= 0
        mosaic = np.zeros((3, h, w), np.uint8)
        ok = ~holes_all
        mosaic[:, ok] = np.clip(np.round(acc[:, ok] / cov[ok]), 0, 255).astype(np.uint8)
        for tl in tiles:
            tb = mercantile.xy_bounds(tl)
            c0, r0 = int(round((tb.left - l) / res)), int(round((t - tb.top) / res))
            block = mosaic[:, r0:r0 + TILE, c0:c0 + TILE]
            assert block.shape == (3, TILE, TILE), block.shape
            hole = holes_all[r0:r0 + TILE, c0:c0 + TILE]
            if hole.any():
                block = block.copy()
                for i in range(3):
                    block[i][hole] = NEUTRAL_FILL[i]
                fills.append({"z": z, "x": tl.x, "y": tl.y, "filled_pct": round(100.0 * float(hole.mean()), 2)})
            p = out / str(z) / str(tl.x) / f"{tl.y}.jpg"
            p.parent.mkdir(parents=True, exist_ok=True)
            Image.fromarray(np.transpose(block, (1, 2, 0))).save(p, "JPEG", quality=JPEG_QUALITY, optimize=True)
            tiles_written += 1
        print(f"  {key}: z{z} {len(tiles)} tiles ({rs.name})", flush=True)

    p = prim["properties"]
    t_utc = dt.datetime.fromisoformat(p["datetime"].replace("Z", "+00:00"))
    try:
        from zoneinfo import ZoneInfo
        t_loc = t_utc.astimezone(ZoneInfo("America/Vancouver"))
        local = {"local_datetime": t_loc.isoformat(timespec="seconds"), "local_date": t_loc.date().isoformat(),
                 "local_time_zone": "America/Vancouver"}
    except Exception:  # tzdata missing
        local = {"local_date": None, "local_time_zone_note": "tzdata unavailable; local date not computed"}
    self_url = next(l["href"] for l in prim["links"] if l["rel"] == "self")
    s2pct = {k: v for k, v in p.items() if k.startswith("s2:") and k.endswith("_percentage")}
    return {
        "stac_item_id": prim["id"],
        "stac_item_url": self_url,
        "visual_asset_href": prim["assets"]["visual"]["href"],
        "acquisition_datetime_utc": p["datetime"],
        **local,
        "platform": p.get("platform"),
        "constellation": p.get("constellation"),
        "mgrs_tile": p.get("grid:code", "").replace("MGRS-", ""),
        "product_uri": p.get("s2:product_uri"),
        "relative_orbit": int(p["s2:product_uri"].split("_R")[1][:3]) if "_R" in p.get("s2:product_uri", "") else None,
        "datatake_id": p.get("s2:datatake_id"),
        "processing_baseline": p.get("s2:processing_baseline"),
        "eo_cloud_cover_pct_whole_tile": p.get("eo:cloud_cover"),
        "s2_scene_classification_pct_whole_tile": s2pct,
        "scl_class_pct_within_bbox": {
            "values": scl_bbox,
            "how": "Computed by build_lytton.py from this item's 'scl' asset (20 m) over the bbox.",
            "scl_asset_href": prim["assets"]["scl"]["href"],
        },
        "primary_item_scl_nodata_pct_within_bbox": scl_bbox.get("no_data", 0.0),
        "fill_items": [{
            "stac_item_id": it["id"],
            "stac_item_url": next(l["href"] for l in it["links"] if l["rel"] == "self"),
            "visual_asset_href": it["assets"]["visual"]["href"],
            "acquisition_datetime_utc": it["properties"]["datetime"],
            "datatake_id": it["properties"].get("s2:datatake_id"),
            "role": "Same datatake, adjacent MGRS tile. Used only where the primary item has no pixels "
                    "(tile area east of the 10UEA tile edge, outside the bbox).",
        } for it in items[1:]],
        "visual_check": pick["visual_check"],
        "tiles": f"{key}/{{z}}/{{x}}/{{y}}.jpg",
        "tile_count": tiles_written,
        "neutral_fill": {
            "rgb": list(NEUTRAL_FILL),
            "tiles": fills,
            "note": ("Pixels with no Sentinel-2 data in either the primary or fill item (outside the "
                     "satellite swath, outside the bbox) are painted this flat grey.") if fills else
                    "None: every tile pixel carries Sentinel-2 data.",
        },
    }


def build_imagery(cache: Path) -> None:
    IMG_DIR.mkdir(parents=True, exist_ok=True)
    search = {}
    for k, w in WINDOWS.items():
        body, feats = stac_search(w, cache)
        ids = {f["id"] for f in feats}
        assert PICKS[k]["primary"] in ids, f"{PICKS[k]['primary']} not returned by the {k} search"
        search[k] = {"method": "POST", "url": STAC_API + "/search", "body": body, "items_returned": len(feats),
                     "retrieved_utc": now_utc()}
    layers = {}
    for k in ("before", "after"):
        print(f"[imagery] {k}", flush=True)
        layers[k] = build_layer(k, cache)
        layers[k]["stac_search"] = search[k]
    ext = {}
    for z in range(MINZOOM, MAXZOOM + 1):
        ts = zoom_tiles(z)
        bs = [mercantile.bounds(t) for t in ts]
        ext[str(z)] = {"tiles": len(ts), "lonlat_extent": [round(min(b.west for b in bs), 6), round(min(b.south for b in bs), 6),
                                                          round(max(b.east for b in bs), 6), round(max(b.north for b in bs), 6)]}
    meta = {
        "title": "Lytton, BC - Sentinel-2 before/after the 30 June 2021 fire",
        "attribution": "Contains modified Copernicus Sentinel data 2021",
        "attribution_note": "Sentinel-2 L2A via Element 84 Earth Search (AWS Open Data, sentinel-cogs).",
        "licence": {"name": "Copernicus Sentinel data terms",
                    "url": "https://sentinel.esa.int/documents/247904/690755/Sentinel_Data_Legal_Notice"},
        "bounds": list(BBOX),
        "bounds_note": "west, south, east, north (EPSG:4326). Tiles are every XYZ tile intersecting these bounds; "
                       "edge tiles carry imagery beyond them.",
        "minzoom": MINZOOM, "maxzoom": MAXZOOM, "tileSize": TILE, "scheme": "xyz", "format": "jpg",
        "tile_extent_by_zoom": ext,
        "processing": {
            "source_asset": "visual (TCI): 8-bit true colour B04/B03/B02 as delivered in the L2A product.",
            "nodata_mask": ("TCI declares nodata=0, but deep canyon shadow is also delivered as 0,0,0. A pixel is "
                            "treated as no-data only if it is 0 in all three bands AND within 20 m of SCL class 0 "
                            "(NO_DATA, read from the item's scl asset with nearest sampling, used only as a mask). "
                            "Black shadow pixels elsewhere are kept as data."),
            "colour": "None. No gamma, contrast or colour adjustment; pixel values are the delivered TCI values.",
            "reprojection": "EPSG:32610 -> EPSG:3857 with rasterio/GDAL reproject from full-resolution 10 m pixels; "
                            "z14 bilinear (upsample), z10-z13 average (downsample). No nearest-neighbour.",
            "mosaic": ("Primary item first, composited by warped alpha; the same-datatake fill item only contributes "
                       "where the primary has no pixels (outside the bbox)."),
            "encoding": f"JPEG quality {JPEG_QUALITY}, 256 px, optimize=True (Pillow).",
            "generated_by": "ecolens/tools/scenes/build_lytton.py",
            "generated_utc": now_utc(),
        },
        "before": layers["before"],
        "after": layers["after"],
    }
    (IMG_DIR / "meta.json").write_text(json.dumps(meta, indent=2, ensure_ascii=False), encoding="utf-8")
    print("[imagery] wrote", IMG_DIR / "meta.json")


# --------------------------------------------------------------------------
# Fire perimeter
# --------------------------------------------------------------------------
def round_coords(geom: dict, nd: int = 6) -> dict:
    def r(c):
        return [round(c[0], nd), round(c[1], nd)] if isinstance(c[0], (int, float)) else [r(x) for x in c]
    return {"type": geom["type"], "coordinates": r(geom["coordinates"])}


def build_fire(cache: Path) -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    retrieved = now_utc()
    # 1) List every 2021 fire polygon around Lytton (attributes only).
    list_url = wfs_url({"srsName": "EPSG:4326",
                        "propertyName": "FIRE_NUMBER,FIRE_YEAR,FIRE_DATE,FIRE_CAUSE,FIRE_SIZE_HECTARES",
                        "CQL_FILTER": "FIRE_YEAR=2021 AND BBOX(SHAPE,-121.8,50.1,-121.3,50.4,'EPSG:4326')"})
    fires_2021 = get_json(list_url, cache, "wfs_fires2021_lytton.json")["features"]
    # 2) Which polygon (any year) contains the village point?
    vx, vy = VILLAGE_LONLAT
    pt_url = wfs_url({"propertyName": "FIRE_NUMBER,FIRE_YEAR,FIRE_DATE",
                      "CQL_FILTER": f"INTERSECTS(SHAPE,SRID=4326;POINT({vx} {vy}))"})
    at_village = get_json(pt_url, cache, "wfs_at_village.json")["features"]
    nums = sorted({(f["properties"]["FIRE_NUMBER"], f["properties"]["FIRE_YEAR"]) for f in at_village})
    assert nums == [(FIRE_NUMBER, FIRE_YEAR)], f"village point is in {nums}, expected {FIRE_NUMBER}/{FIRE_YEAR}"
    # 3) Full feature, native BC Albers.
    q_url = wfs_url({"srsName": "EPSG:3005", "CQL_FILTER": f"FIRE_NUMBER='{FIRE_NUMBER}' AND FIRE_YEAR={FIRE_YEAR}"})
    fc = get_json(q_url, cache, "wfs_k71086_3005.json")
    feats = fc["features"]
    assert len(feats) == 1, f"expected one feature for {FIRE_NUMBER}, got {len(feats)}"
    f = feats[0]
    g = shape(f["geometry"])
    assert g.is_valid, "source geometry invalid"
    to_albers = Transformer.from_crs(4326, 3005, always_xy=True)
    assert g.contains(Point(*to_albers.transform(vx, vy))), "village point not inside the returned polygon"
    area_ha = g.area / 10000.0
    gs = g.simplify(SIMPLIFY_M, preserve_topology=True)
    to_wgs = Transformer.from_crs(3005, 4326, always_xy=True)
    g4326 = shapely.transform(gs, lambda xy: np.column_stack(to_wgs.transform(xy[:, 0], xy[:, 1])))
    geom = round_coords(mapping(g4326))
    gr = shape(geom)

    def nverts(geo):
        polys = getattr(geo, "geoms", [geo])
        return int(sum(len(p.exterior.coords) + sum(len(i.coords) for i in p.interiors) for p in polys))

    props = dict(f["properties"])
    # 4) Incident record (name, ignition / out dates, ignition point) from the companion layer.
    inc_url = wfs_url({"srsName": "EPSG:4326", "CQL_FILTER": f"FIRE_NUMBER='{FIRE_NUMBER}' AND FIRE_YEAR={FIRE_YEAR}"},
                      layer=INCIDENT_LAYER)
    inc = get_json(inc_url, cache, "wfs_k71086_incident.json")["features"]
    assert len(inc) == 1, f"expected one incident record, got {len(inc)}"
    inc_props = inc[0]["properties"]
    name = inc_props.get("INCIDENT_NAME") or inc_props.get("GEOGRAPHIC_DESCRIPTION")
    out = {
        "type": "FeatureCollection",
        "metadata": {
            "title": f"BC Wildfire Service fire perimeter {FIRE_YEAR}-{FIRE_NUMBER}" + (f" ({name})" if name else ""),
            "incident_record": {
                "source_layer": INCIDENT_LAYER,
                "query_url": inc_url,
                "note": "Point record of the same incident; source of the incident name, ignition and fire-out "
                        "dates. Not merged into the perimeter feature's properties.",
                "properties": inc_props,
                "point_lonlat": inc[0]["geometry"]["coordinates"] if inc[0].get("geometry") else None,
                "catalogue_record": "https://catalogue.data.gov.bc.ca/dataset/bc-wildfire-fire-incident-locations-historical",
            },
            "source_layer": FIRE_LAYER,
            "source_service": WFS,
            "source_publisher": "BC Wildfire Service via the BC Geographic Warehouse (openmaps.gov.bc.ca)",
            "query_url": q_url,
            "query_crs": "EPSG:3005 (BC Albers, the layer's native CRS)",
            "verification": {
                "fires_2021_near_lytton_query_url": list_url,
                "fires_2021_near_lytton": [x["properties"] for x in fires_2021],
                "polygon_containing_village_query_url": pt_url,
                "village_point_lonlat": list(VILLAGE_LONLAT),
                "polygon_containing_village": [x["properties"] for x in at_village],
                "result": f"Only {FIRE_YEAR}-{FIRE_NUMBER} contains the village point (any year); "
                          "also checked locally with shapely.",
            },
            "retrieved_utc": retrieved,
            "licence": LICENCE,
            "attribution": "Contains information licensed under the Open Government Licence - British Columbia.",
            "area_comparison_ha": {
                "FIRE_SIZE_HECTARES (dataset attribute)": props.get("FIRE_SIZE_HECTARES"),
                "FEATURE_AREA_SQM / 10000 (dataset attribute)":
                    round(props["FEATURE_AREA_SQM"] / 10000.0, 2) if props.get("FEATURE_AREA_SQM") else None,
                "computed_area_ha (EcoLens: planar area of the unsimplified WFS polygon in EPSG:3005)": round(area_ha, 2),
                "computed_area_ha_after_simplification (EcoLens, EPSG:3005)": round(gs.area / 10000.0, 2),
            },
            "simplification": {
                "method": f"shapely simplify(tolerance={SIMPLIFY_M} m, preserve_topology=True) in EPSG:3005, then "
                          "reprojected to EPSG:4326 (pyproj) and coordinates rounded to 6 decimals.",
                "vertices_source": nverts(g),
                "vertices_output": nverts(gr),
                "output_is_valid": bool(gr.is_valid),
            },
            "crs": "EPSG:4326 (lon, lat)",
            "generated_by": "ecolens/tools/scenes/build_lytton.py",
        },
        "features": [{"type": "Feature", "id": f.get("id"), "properties": props, "geometry": geom}],
    }
    FIRE_OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[fire] {FIRE_NUMBER}: {props.get('FIRE_SIZE_HECTARES')} ha (attr) vs {area_ha:.1f} ha (computed); "
          f"verts {nverts(g)} -> {nverts(gr)}; valid={gr.is_valid}; wrote {FIRE_OUT}")


def write_previews(ids: list[str], cache: Path) -> None:
    pdir = cache / "previews"
    pdir.mkdir(parents=True, exist_ok=True)
    with gdal_env():
        for iid in ids:
            it = stac_item(iid)
            with rasterio.open(it["assets"]["visual"]["href"]) as src:
                win = from_bounds(*transform_bounds("EPSG:4326", src.crs, *BBOX, densify_pts=21), transform=src.transform)
                h = int(round(700 * win.height / win.width))
                a = src.read(window=win, out_shape=(3, h, 700), resampling=Resampling.average, boundless=True, fill_value=0)
            Image.fromarray(np.transpose(a, (1, 2, 0))).save(pdir / f"{iid}.png")
            print("preview", pdir / f"{iid}.png", "cloud", it["properties"].get("eo:cloud_cover"))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--cache-dir", default=os.environ.get("ECOLENS_SCENE_CACHE", str(DEFAULT_CACHE)))
    ap.add_argument("--only", choices=["imagery", "fire"])
    ap.add_argument("--list-candidates", action="store_true")
    ap.add_argument("--previews", nargs="+", metavar="STAC_ID")
    a = ap.parse_args()
    cache = Path(a.cache_dir)
    cache.mkdir(parents=True, exist_ok=True)
    if a.list_candidates:
        list_candidates(cache)
        return
    if a.previews:
        write_previews(a.previews, cache)
        return
    if a.only in (None, "fire"):
        build_fire(cache)
    if a.only in (None, "imagery"):
        build_imagery(cache)


if __name__ == "__main__":
    sys.exit(main())
