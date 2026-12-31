"""Build Mapbox Terrain-RGB tiles for the EcoLens Vancouver place scene.

Elevation: NRCan HRDEM 1 m lidar DTM mosaic (bare earth, CGVD2013), filled
with NRCan MRDEM 30 m where there is no lidar. Sea / no-return water = 0 m.

Steps (each cached in the work dir, delete the file to redo a step):
  1. lidar_2m_mean.tif / lidar_2m_max.tif  - the 1 m DTM read at full
     resolution over the z13 tile extent and aggregated 2x2 to 2 m
     (mean for the terrain tiles, max for the sea-level barrier analysis).
  2. mrdem_30m.tif - MRDEM-30 DTM over the z9 tile extent (native 30 m).
  3. Terrain-RGB PNG tiles z9-z13 (512 px) + tiles.json in
     ecolens/web/scenes/vancouver/terrain/.

Usage:
  python build_vancouver_terrain.py [--work-dir DIR] [--threads 8]
Work dir default: $ECOLENS_SCENES_WORK or <system temp>/ecolens_scenes.
"""
import argparse
import datetime as dt
import io
import json
import math
import os
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor

os.environ.setdefault("GDAL_DISABLE_READDIR_ON_OPEN", "EMPTY_DIR")
os.environ.setdefault("GDAL_HTTP_MULTIRANGE", "YES")
os.environ.setdefault("GDAL_HTTP_MERGE_CONSECUTIVE_RANGES", "YES")
os.environ.setdefault("GDAL_HTTP_MAX_RETRY", "5")
os.environ.setdefault("GDAL_HTTP_RETRY_DELAY", "2")
os.environ.setdefault("VSI_CACHE", "TRUE")

import mercantile
import numpy as np
import rasterio
import requests
from PIL import Image
from pyproj import Transformer
from rasterio.transform import from_origin, from_bounds as transform_from_bounds
from rasterio.warp import reproject, Resampling
from rasterio.windows import Window

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_APP = os.path.abspath(os.path.join(HERE, "..", ".."))  # .../ecolens
OUT_DIR = os.path.join(REPO_APP, "web", "scenes", "vancouver", "terrain")

BBOX = (-123.29, 49.195, -122.98, 49.43)  # W, S, E, N (WGS84)
MINZOOM, MAXZOOM = 9, 13
TILE = 512

STAC = "https://datacube.services.geo.ca/stac/api"
HRDEM_ITEM = STAC + "/collections/hrdem-mosaic-1m/items/2_3-mosaic-1m"
MRDEM_ITEM = STAC + "/collections/mrdem-30/items/mrdem"
# Fallbacks if the STAC API is unreachable (values as returned by the API on 2026-10-13)
HRDEM_DTM_FALLBACK = "https://canelevation-dem.s3.ca-central-1.amazonaws.com/hrdem-mosaic-1m/2_3-mosaic-1m-dtm.tif"
MRDEM_DTM_FALLBACK = "https://canelevation-dem.s3.ca-central-1.amazonaws.com/mrdem-30/mrdem-30-dtm.tif"

ATTRIBUTION = "Elevation: NRCan HRDEM 1 m lidar + MRDEM 30 m · Open Government Licence – Canada"


def work_dir_default():
    return os.environ.get("ECOLENS_SCENES_WORK", os.path.join(tempfile.gettempdir(), "ecolens_scenes"))


def stac_asset(item_url, key, fallback):
    try:
        r = requests.get(item_url, timeout=60)
        r.raise_for_status()
        item = r.json()
        return item["assets"][key]["href"], item
    except Exception as e:  # noqa: BLE001
        print("  STAC unreachable (%s); using fallback href" % e)
        return fallback, None


def tiles_for(z):
    return list(mercantile.tiles(*BBOX, z))


def tile_union_lonlat(z):
    ts = tiles_for(z)
    bs = [mercantile.bounds(t) for t in ts]
    return min(b.west for b in bs), min(b.south for b in bs), max(b.east for b in bs), max(b.north for b in bs)


def lonlat_box_to_crs(box, crs, n=100):
    w, s, e, nn = box
    lons = np.concatenate([np.linspace(w, e, n), np.full(n, e), np.linspace(e, w, n), np.full(n, w)])
    lats = np.concatenate([np.full(n, s), np.linspace(s, nn, n), np.full(n, nn), np.linspace(nn, s, n)])
    x, y = Transformer.from_crs(4326, crs, always_xy=True).transform(lons, lats)
    return float(x.min()), float(y.min()), float(x.max()), float(y.max())


# --------------------------------------------------------------------------- step 1
def build_lidar_2m(work, href, threads=8, margin=300.0, extent_lonlat=None, prefix="lidar_2m"):
    """Read the 1 m DTM at full resolution over extent_lonlat (default: the z13 tile
    extent) and aggregate 2x2 -> 2 m. Writes <prefix>_mean.tif and <prefix>_max.tif."""
    mean_p = os.path.join(work, prefix + "_mean.tif")
    max_p = os.path.join(work, prefix + "_max.tif")
    if os.path.exists(mean_p) and os.path.exists(max_p):
        print("lidar: cached", mean_p)
        return mean_p, max_p
    if extent_lonlat is None:
        extent_lonlat = tile_union_lonlat(MAXZOOM)
    src_path = "/vsicurl/" + href
    with rasterio.open(src_path) as src:
        crs = src.crs
        nod = src.nodata
        st = src.transform
        x0, y0, x1, y1 = lonlat_box_to_crs(extent_lonlat, crs)
        x0 -= margin; y0 -= margin; x1 += margin; y1 += margin
        # snap to the 2 m lattice of the source grid so every 2x2 block is whole 1 m pixels
        ox, oy = st.c, st.f
        x0 = ox + math.floor((x0 - ox) / 2.0) * 2.0
        x1 = ox + math.ceil((x1 - ox) / 2.0) * 2.0
        y1 = oy - math.floor((oy - y1) / 2.0) * 2.0
        y0 = oy - math.ceil((oy - y0) / 2.0) * 2.0
        col0 = int(round((x0 - ox) / st.a)); row0 = int(round((y1 - oy) / st.e))
        W1 = int(round((x1 - x0))); H1 = int(round((y1 - y0)))
    W2, H2 = W1 // 2, H1 // 2
    print("step 1: lidar window %d x %d px @1 m -> %d x %d @2 m, origin (%.0f, %.0f)" % (W1, H1, W2, H2, x0, y1))
    mean2 = np.full((H2, W2), np.nan, dtype=np.float32)
    max2 = np.full((H2, W2), np.nan, dtype=np.float32)
    CH = 4096
    jobs = [(r, c) for r in range(0, H1, CH) for c in range(0, W1, CH)]
    local = threading.local()
    done = [0]
    lock = threading.Lock()

    def work_one(rc):
        r, c = rc
        if not hasattr(local, "ds"):
            local.ds = rasterio.open(src_path)
        h = min(CH, H1 - r); w = min(CH, W1 - c)
        for attempt in range(5):
            try:
                a = local.ds.read(1, window=Window(col0 + c, row0 + r, w, h), boundless=True, fill_value=nod)
                break
            except Exception as e:  # noqa: BLE001
                print("   retry", rc, e)
                local.ds = rasterio.open(src_path)
        else:
            raise RuntimeError("failed chunk %s" % (rc,))
        a = a.astype(np.float32)
        a[a == nod] = np.nan
        a[a < -1000] = np.nan
        b = a.reshape(h // 2, 2, w // 2, 2)
        cnt = np.isfinite(b).sum(axis=(1, 3))
        with np.errstate(invalid="ignore", divide="ignore"):
            m = np.nansum(b, axis=(1, 3)) / cnt
            mx = np.nanmax(np.where(np.isfinite(b), b, -np.inf), axis=(1, 3))
        m[cnt == 0] = np.nan
        mx[cnt == 0] = np.nan
        mean2[r // 2:r // 2 + h // 2, c // 2:c // 2 + w // 2] = m
        max2[r // 2:r // 2 + h // 2, c // 2:c // 2 + w // 2] = mx
        with lock:
            done[0] += 1
            if done[0] % 10 == 0 or done[0] == len(jobs):
                print("   chunks %d/%d" % (done[0], len(jobs)), flush=True)

    with ThreadPoolExecutor(threads) as ex:
        list(ex.map(work_one, jobs))
    tr = from_origin(x0, y1, 2.0, 2.0)
    prof = dict(driver="GTiff", width=W2, height=H2, count=1, dtype="float32", crs=crs, transform=tr,
                nodata=np.nan, tiled=True, blockxsize=512, blockysize=512, compress="deflate", predictor=3,
                BIGTIFF="IF_SAFER")
    for p, arr in ((mean_p, mean2), (max_p, max2)):
        with rasterio.open(p, "w", **prof) as dst:
            dst.write(arr, 1)
    print("step 1: wrote", mean_p, max_p)
    return mean_p, max_p


# --------------------------------------------------------------------------- BC Freshwater Atlas
BC_WFS = "https://openmaps.gov.bc.ca/geo/pub/wfs"
FWA_LAYERS = {
    "watersheds": "WHSE_BASEMAPPING.FWA_WATERSHEDS_POLY",  # tiles all BC land (+ rivers/lakes), not the sea
    "lakes": "WHSE_BASEMAPPING.FWA_LAKES_POLY",
    "rivers": "WHSE_BASEMAPPING.FWA_RIVERS_POLY",
    "manmade": "WHSE_BASEMAPPING.FWA_MANMADE_WATERBODIES_POLY",
}
FWA_EXTENT = (-123.34, 49.07, -122.88, 49.46)  # covers the terrain lidar window and the sea-level domain


def fwa_url(layer, extent, start=0, count=2000):
    w, s, e, n = extent
    return ("%s?service=WFS&version=2.0.0&request=GetFeature&typeName=%s&outputFormat=application/json"
            "&srsName=EPSG:4326&sortBy=OBJECTID&count=%d&startIndex=%d&bbox=%s,%s,%s,%s,urn:ogc:def:crs:EPSG::4326"
            % (BC_WFS, layer, count, start, s, w, n, e))


def fetch_fwa(work, extent=FWA_EXTENT):
    """BC Freshwater Atlas polygons (EPSG:4326 GeoJSON features), cached in the work dir."""
    from shapely.geometry import shape as shp_shape
    out, urls = {}, {}
    for key, layer in FWA_LAYERS.items():
        p = os.path.join(work, "fwa_%s.json" % key)
        if not os.path.exists(p):
            feats, start = [], 0
            while True:
                u = fwa_url(layer, extent, start)
                r = requests.get(u, timeout=300)
                r.raise_for_status()
                d = r.json()
                feats += d["features"]
                start += len(d["features"])
                if not d["features"] or start >= int(d.get("numberMatched") or 0):
                    break
            with open(p, "w", encoding="utf-8") as f:
                json.dump({"type": "FeatureCollection", "features": feats, "query": fwa_url(layer, extent)}, f)
        with open(p, encoding="utf-8") as f:
            d = json.load(f)
        out[key] = [shp_shape(ft["geometry"]) for ft in d["features"] if ft.get("geometry")]
        urls[key] = d.get("query")
        print("FWA %s: %d polygons" % (key, len(out[key])))
    return out, urls


def rasterize_fwa(fwa, shape, transform, crs):
    """Returns (land, inland_water) boolean grids: land = inside any FWA watershed polygon
    (so everything else is sea); inland_water = FWA lakes, double-line rivers, man-made waterbodies."""
    from rasterio import features as rf
    from shapely.ops import transform as shp_tr
    to = Transformer.from_crs(4326, crs, always_xy=True).transform

    def burn(geoms):
        gs = [shp_tr(to, g) for g in geoms]
        if not gs:
            return np.zeros(shape, bool)
        return rf.rasterize(((g, 1) for g in gs), out_shape=shape, transform=transform, fill=0, dtype="uint8").astype(bool)

    land = burn(fwa["watersheds"])
    water = burn(fwa["lakes"] + fwa["rivers"] + fwa["manmade"])
    return land, water


# --------------------------------------------------------------------------- step 2
def build_mrdem(work, href, margin=2000.0):
    p = os.path.join(work, "mrdem_30m.tif")
    if os.path.exists(p):
        print("step 2: cached", p)
        return p
    with rasterio.open("/vsicurl/" + href) as src:
        x0, y0, x1, y1 = lonlat_box_to_crs(tile_union_lonlat(MINZOOM), src.crs)
        x0 -= margin; y0 -= margin; x1 += margin; y1 += margin
        win = rasterio.windows.from_bounds(x0, y0, x1, y1, src.transform).round_offsets().round_lengths()
        a = src.read(1, window=win).astype(np.float32)
        a[a == src.nodata] = np.nan
        tr = src.window_transform(win)
        prof = dict(driver="GTiff", width=a.shape[1], height=a.shape[0], count=1, dtype="float32",
                    crs=src.crs, transform=tr, nodata=np.nan, tiled=True, compress="deflate", predictor=3)
    with rasterio.open(p, "w", **prof) as dst:
        dst.write(a, 1)
    print("step 2: wrote", p, a.shape)
    return p


# --------------------------------------------------------------------------- step 3
def block_mean(a, f):
    h, w = (a.shape[0] // f) * f, (a.shape[1] // f) * f
    b = a[:h, :w].reshape(h // f, f, w // f, f)
    cnt = np.isfinite(b).sum(axis=(1, 3))
    with np.errstate(invalid="ignore", divide="ignore"):
        m = np.nansum(b, axis=(1, 3)) / cnt
    m[cnt == 0] = np.nan
    return m.astype(np.float32)


def encode_rgb(h):
    v = np.round((h.astype(np.float64) + 10000.0) * 10.0).astype(np.int64)
    v = np.clip(v, 0, 256 ** 3 - 1)
    rgb = np.stack([(v >> 16) & 255, (v >> 8) & 255, v & 255], axis=-1).astype(np.uint8)
    return rgb


def decode_rgb(rgb):
    rgb = rgb.astype(np.float64)
    return -10000.0 + (rgb[..., 0] * 65536 + rgb[..., 1] * 256 + rgb[..., 2]) * 0.1


SEA_FLATTEN_BELOW = 3.0  # m CGVD2013; see build_tiles
FEATHER_M = 150.0  # lidar -> MRDEM blend distance at the edge of lidar coverage
FEATHER_MIN_GAP_M2 = 250_000  # only no-lidar areas larger than this get a feathered edge


def feather_to_mrdem(li, li_tr, li_crs, mr, mr_tr, mr_crs):
    """In place: within FEATHER_M of a large no-lidar area (e.g. the upper North Shore
    mountains), blend the lidar linearly toward MRDEM so there is no step where the
    fill takes over (lidar and MRDEM differ by +/-10 m on steep slopes there)."""
    from scipy import ndimage
    f = 4  # work at 8 m
    H, W = li.shape
    h8, w8 = H // f, W // f
    v8 = np.isfinite(li[:h8 * f, :w8 * f]).reshape(h8, f, w8, f).all(axis=(1, 3))
    lab, n = ndimage.label(~v8)
    if n == 0:
        return
    sizes = np.bincount(lab.ravel())[1:] * (2.0 * f) ** 2
    big = np.isin(lab, 1 + np.nonzero(sizes >= FEATHER_MIN_GAP_M2)[0])
    del lab
    # the outside of the lidar window counts as no-lidar too (z9-z12 tiles reach beyond it)
    big = np.pad(big, 1, constant_values=True)
    dist = ndimage.distance_transform_edt(~big)[1:-1, 1:-1] * (2.0 * f)
    w = np.clip(dist / FEATHER_M, 0.0, 1.0).astype(np.float32)
    del dist, big
    rows = np.nonzero((w < 1).any(axis=1))[0]
    if rows.size == 0:
        return
    mr2 = np.full(li.shape, np.nan, np.float32)
    reproject(mr, mr2, src_transform=mr_tr, src_crs=mr_crs, src_nodata=np.nan,
              dst_transform=li_tr, dst_crs=li_crs, dst_nodata=np.nan, resampling=Resampling.bilinear)
    wf = np.ones(li.shape, np.float32)
    wf[:h8 * f, :w8 * f] = np.repeat(np.repeat(w, f, axis=0), f, axis=1)
    sel = (wf < 1) & np.isfinite(li) & np.isfinite(mr2)
    li[sel] = wf[sel] * li[sel] + (1.0 - wf[sel]) * mr2[sel]
    print("step 3: feathered %.2f%% of lidar cells toward MRDEM at coverage edges" % (100.0 * sel.mean()))


def build_tiles(mean_p, mrdem_p, out_dir, work):
    with rasterio.open(mean_p) as ds:
        li = ds.read(1)
        li_tr, li_crs = ds.transform, ds.crs
    # The lidar DTM carries interpolated (TIN) surfaces over water, with streaks from -6 m to
    # +3 m. Sea = 0 m: wherever the BC Freshwater Atlas says sea (outside every FWA watershed
    # polygon) and the lidar is missing or below SEA_FLATTEN_BELOW, set 0 m. Piers and
    # terminals (higher) are kept; lakes and rivers keep their lidar surface.
    fwa, _ = fetch_fwa(work)
    land, _ = rasterize_fwa(fwa, li.shape, li_tr, li_crs)
    flat = (~land) & (~np.isfinite(li) | (li < SEA_FLATTEN_BELOW))
    li[flat] = 0.0
    print("step 3: %.1f%% of the 2 m lidar window set to sea level 0 m" % (100.0 * flat.mean()))
    del land, flat
    with rasterio.open(mrdem_p) as ds:
        mr = ds.read(1)
        mr_tr, mr_crs = ds.transform, ds.crs
    feather_to_mrdem(li, li_tr, li_crs, mr, mr_tr, mr_crs)
    # pyramid of the lidar (2, 4, 8, 16, 32, 64 m), nan-aware means
    pyr = {1: (li, li_tr)}
    f = 1
    cur = li
    while f < 64:
        cur = block_mean(cur, 2)
        f *= 2
        pyr[f] = (cur, li_tr * li_tr.scale(f, f))
    count = 0
    total = 0
    for z in range(MINZOOM, MAXZOOM + 1):
        for t in tiles_for(z):
            xb = mercantile.xy_bounds(t)
            dst_tr = transform_from_bounds(xb.left, xb.bottom, xb.right, xb.top, TILE, TILE)
            px = (xb.right - xb.left) / TILE  # mercator metres per pixel
            ground_px = px * math.cos(math.radians(BBOX[1] / 2 + BBOX[3] / 2))
            # choose the coarsest pyramid level that is still >= 2x finer than the tile pixel
            lvl = 1
            for cand in sorted(pyr):
                if 2.0 * cand * 2.0 <= ground_px:
                    lvl = cand
            src_arr, src_tr = pyr[lvl]
            lid = np.full((TILE, TILE), np.nan, dtype=np.float32)
            reproject(src_arr, lid, src_transform=src_tr, src_crs=li_crs, src_nodata=np.nan,
                      dst_transform=dst_tr, dst_crs="EPSG:3857", dst_nodata=np.nan,
                      resampling=Resampling.average)
            mrd = np.full((TILE, TILE), np.nan, dtype=np.float32)
            reproject(mr, mrd, src_transform=mr_tr, src_crs=mr_crs, src_nodata=np.nan,
                      dst_transform=dst_tr, dst_crs="EPSG:3857", dst_nodata=np.nan,
                      resampling=Resampling.bilinear if ground_px < 30 else Resampling.average)
            fill = np.where(np.isfinite(mrd), mrd, 0.0)
            fill = np.where(fill <= 0.0, 0.0, fill)  # sea in MRDEM (~0 m, small negatives) -> 0 m
            h = np.where(np.isfinite(lid), lid, fill).astype(np.float32)
            rgb = encode_rgb(h)
            d = os.path.join(out_dir, str(z), str(t.x))
            os.makedirs(d, exist_ok=True)
            p = os.path.join(d, "%d.png" % t.y)
            Image.fromarray(rgb, "RGB").save(p, optimize=True, compress_level=9)
            count += 1
            total += os.path.getsize(p)
        print("step 3: z%d done (%d tiles so far, %.1f MB)" % (z, count, total / 1e6), flush=True)
    return count, total


def write_tilejson(out_dir, hrdem_href, mrdem_href, hrdem_item, mrdem_item, lidar_projects, fwa_urls):
    tj = {
        "tilejson": "2.2.0",
        "name": "EcoLens Vancouver lidar terrain",
        "description": "Bare-earth elevation (CGVD2013 metres) from NRCan HRDEM 1 m lidar DTM, aggregated to 2 m (mean) and resampled (average) to 512 px Web Mercator tiles; MRDEM 30 m where no lidar; sea = 0 m.",
        "version": "1.0.0",
        "scheme": "xyz",
        "tiles": ["{z}/{x}/{y}.png"],
        "bounds": list(BBOX),
        "minzoom": MINZOOM,
        "maxzoom": MAXZOOM,
        "tileSize": TILE,
        "encoding": "mapbox",
        "vertical_datum": "CGVD2013 (Canadian Geodetic Vertical Datum of 2013), metres",
        "attribution": ATTRIBUTION,
        "license": "Open Government Licence - Canada (https://open.canada.ca/en/open-government-licence-canada)",
        "generated": dt.date.today().isoformat(),
        "generator": "ecolens/tools/scenes/build_vancouver_terrain.py",
        "sources": [
            {
                "name": "HRDEM Mosaic 1 m - DTM (tile 2_3)",
                "stac_collection": STAC + "/collections/hrdem-mosaic-1m",
                "stac_item": HRDEM_ITEM,
                "asset": "dtm",
                "href": hrdem_href,
                "item_datetime": (hrdem_item or {}).get("properties", {}).get("datetime"),
                "note": "Mosaic rule (from the collection description): where lidar projects overlap, the most recent source is used. Vertical datum CGVD2013, EPSG:3979.",
                "lidar_projects_in_bbox": lidar_projects,
            },
            {
                "name": "MRDEM-30 DTM",
                "stac_collection": STAC + "/collections/mrdem-30",
                "stac_item": MRDEM_ITEM,
                "asset": "dtm",
                "href": mrdem_href,
                "item_datetime": (mrdem_item or {}).get("properties", {}).get("datetime"),
                "note": "Used where the HRDEM mosaic has no data (e.g. upper North Shore mountains) and outside the lidar window; values <= 0 m set to 0 m (sea).",
            },
            {
                "name": "BC Freshwater Atlas watershed polygons (sea mask only)",
                "wfs_query": fwa_urls.get("watersheds"),
                "licence": "Open Government Licence - British Columbia",
                "note": "Cells outside every FWA watershed polygon are sea; there, missing lidar and lidar below %.1f m (interpolated water surfaces, foreshore) are set to 0 m." % SEA_FLATTEN_BELOW,
            },
        ],
        "processing": {
            "lidar": "1 m DTM read at full resolution, 2x2 block mean to 2 m (EPSG:3979), then nan-aware 2x block-mean pyramid; each tile resampled with GDAL 'average' from the coarsest level still at least 2x finer than the tile pixel (2 m for z13)",
            "fill": "MRDEM-30 resampled bilinear (z12-z13) or average (z9-z11) where no lidar",
            "sea": "0 m",
            "encoding": "height = -10000 + (R*65536 + G*256 + B) * 0.1",
        },
    }
    with open(os.path.join(out_dir, "tiles.json"), "w", encoding="utf-8") as f:
        json.dump(tj, f, indent=2, ensure_ascii=False)


def lidar_projects_in_bbox(work):
    """Which HRDEM lidar projects intersect the bbox (from the hrdem-lidar STAC collection)."""
    out = []
    try:
        r = requests.post(STAC + "/search", json={"collections": ["hrdem-lidar"], "bbox": list(BBOX), "limit": 100}, timeout=60)
        r.raise_for_status()
        for it in r.json().get("features", []):
            out.append({
                "id": it["id"],
                "stac_item": STAC + "/collections/hrdem-lidar/items/" + it["id"],
                "item_datetime": it["properties"].get("datetime"),
                "dtm_href": it["assets"].get("dtm", {}).get("href"),
            })
    except Exception as e:  # noqa: BLE001
        print("  could not list lidar projects:", e)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--work-dir", default=work_dir_default())
    ap.add_argument("--threads", type=int, default=8)
    ap.add_argument("--out-dir", default=OUT_DIR)
    ap.add_argument("--skip-tiles", action="store_true", help="only build the cached rasters")
    a = ap.parse_args()
    os.makedirs(a.work_dir, exist_ok=True)
    hrdem_href, hrdem_item = stac_asset(HRDEM_ITEM, "dtm", HRDEM_DTM_FALLBACK)
    mrdem_href, mrdem_item = stac_asset(MRDEM_ITEM, "dtm", MRDEM_DTM_FALLBACK)
    print("HRDEM:", hrdem_href)
    print("MRDEM:", mrdem_href)
    mean_p, max_p = build_lidar_2m(a.work_dir, hrdem_href, threads=a.threads)
    mrdem_p = build_mrdem(a.work_dir, mrdem_href)
    if a.skip_tiles:
        return
    os.makedirs(a.out_dir, exist_ok=True)
    n, size = build_tiles(mean_p, mrdem_p, a.out_dir, a.work_dir)
    projects = lidar_projects_in_bbox(a.work_dir)
    _, fwa_urls = fetch_fwa(a.work_dir)
    write_tilejson(a.out_dir, hrdem_href, mrdem_href, hrdem_item, mrdem_item, projects, fwa_urls)
    print("done: %d tiles, %.2f MB" % (n, size / 1e6))


if __name__ == "__main__":
    sys.exit(main())
