"""Map tiles for the "Warming ahead" layer: how much warmer each place gets by 2040-2059
on the middle emissions path (SSP2-4.5), median of the models.

Source: the same World Bank Climate Change Knowledge Portal CMIP6 0.25-degree ensemble
file build_climate_outlook.py downloads (CC BY 4.0). Land is cut with Natural Earth
1:50m land so coasts stay crisp; each 0.25-degree grid square keeps its published value
(nearest-cell sampling, no smoothing). South of 60 S is left out, like the outlook tiles.

Writes ecolens/web/climate/warming/{z}/{x}/{y}.png for z0-4 (Web Mercator, 256 px) and
ecolens/web/climate/warming/legend.json (the colour stops). Tiles with no land are
written blank, so every z0-4 tile exists.

    python build_climate_map.py [--work-dir DIR] [--out DIR]

Run build_climate_outlook.py first (it fills the work dir). Needs: rasterio, numpy, pillow.
"""
import argparse
import json
import math
import os
import pathlib
import tempfile

import numpy as np
import rasterio
import rasterio.features
from PIL import Image

FILE = "anomaly-tas-annual-mean_cmip6-x0.25_ensemble-all-ssp245_climatology_median_2040-2059.nc"
BAND = "anomaly-tas-annual-mean"
MAX_Z = 4

# degC -> colour; the map key shows the same stops
STOPS = [(0.5, "#FFF3C4"), (1.0, "#FFE08A"), (1.5, "#FDB863"), (2.0, "#F4874B"),
         (2.5, "#E0533A"), (3.0, "#B8283A"), (4.0, "#7A1035"), (5.0, "#4A0C2E")]


def hex_rgb(h):
    return [int(h[i:i + 2], 16) for i in (1, 3, 5)]


def colour(v):
    xs = np.array([s[0] for s in STOPS])
    rgb = np.array([hex_rgb(s[1]) for s in STOPS], dtype=float)
    out = np.zeros(v.shape + (3,))
    for k in range(3):
        out[..., k] = np.interp(v, xs, rgb[:, k])
    return out.astype(np.uint8)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work-dir", default=os.environ.get(
        "ECOLENS_CLIMATE_WORK", str(pathlib.Path(tempfile.gettempdir()) / "ecolens_climate")))
    ap.add_argument("--out", default=str(pathlib.Path(__file__).resolve().parents[2] / "web" / "climate" / "warming"))
    args = ap.parse_args()
    work = pathlib.Path(args.work_dir)
    out = pathlib.Path(args.out)

    with rasterio.open(f'netcdf:"{work / FILE}":{BAND}') as d:
        grid = d.read(1).astype(np.float64)
    grid[(grid > 1e19) | ~np.isfinite(grid)] = np.nan
    land = json.loads((work / "ne_50m_land.geojson").read_text(encoding="utf-8"))
    shapes = [f["geometry"] for f in land["features"]]

    R = 6378137.0
    total = 0
    for z in range(MAX_Z + 1):
        n = 2 ** z
        span = 2 * math.pi * R / n
        for x in range(n):
            for y in range(n):
                west = -math.pi * R + x * span
                north = math.pi * R - y * span
                px = (np.arange(256) + 0.5) / 256
                mx = west + px * span
                my = north - px * span
                lon = np.degrees(mx / R)
                lat = np.degrees(2 * np.arctan(np.exp(my / R)) - math.pi / 2)
                if lat.max() < -60:
                    continue
                cols = np.round((lon + 180) / 0.25).astype(int) % 1440
                rows = np.clip(np.round((90 - lat) / 0.25).astype(int), 0, 720)
                v = grid[rows[:, None], cols[None, :]]
                transform = rasterio.transform.from_origin(west, north, span / 256, span / 256)
                # land mask in Web Mercator: reproject the outlines on the fly
                mask = rasterio.features.rasterize(
                    [(rasterio.warp.transform_geom("EPSG:4326", "EPSG:3857", g), 1) for g in shapes_for(shapes, lon, lat)],
                    out_shape=(256, 256), transform=transform, fill=0, dtype="uint8").astype(bool)
                ok = mask & np.isfinite(v) & (lat[:, None] >= -60)
                if not ok.any():
                    continue
                rgba = np.zeros((256, 256, 4), dtype=np.uint8)
                rgba[..., :3] = colour(np.where(ok, v, 0))
                rgba[..., 3] = np.where(ok, 255, 0)
                p = out / str(z) / str(x)
                p.mkdir(parents=True, exist_ok=True)
                Image.fromarray(rgba, "RGBA").save(p / f"{y}.png", optimize=True)
                total += 1
        print(f"z{z} done", flush=True)

    # Hosting answers a missing file with the app page, which the map cannot
    # decode; every other z0-4 tile (open ocean, Antarctica) is written blank.
    blank = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    for z in range(MAX_Z + 1):
        for x in range(2 ** z):
            for y in range(2 ** z):
                p = out / str(z) / str(x) / f"{y}.png"
                if not p.exists():
                    p.parent.mkdir(parents=True, exist_ok=True)
                    blank.save(p, optimize=True)

    (out / "legend.json").write_text(json.dumps({
        "title": "Warming by 2040-2059, middle emissions path (SSP2-4.5)",
        "unit": "degC above 1995-2014",
        "stops": STOPS,
        "source": "World Bank Climate Change Knowledge Portal, CMIP6 ensemble median (NASA NEX-GDDP-CMIP6), 0.25-degree grid",
        "license": "CC BY 4.0",
    }, indent=1), encoding="utf-8")
    size = sum(p.stat().st_size for p in out.rglob("*.png"))
    print(f"wrote {total} tiles, {size / 1e6:.1f} MB -> {out}")


_bbox_cache = {}


def shapes_for(shapes, lon, lat):
    """Only the land polygons whose bounding box meets this tile (keeps reprojection cheap)."""
    w, e, s, n = lon.min(), lon.max(), lat.min(), lat.max()
    out = []
    for i, g in enumerate(shapes):
        if i not in _bbox_cache:
            xs, ys = [], []
            def walk(c):
                if isinstance(c[0], (int, float)):
                    xs.append(c[0]); ys.append(c[1]); return
                for k in c:
                    walk(k)
            walk(g["coordinates"])
            _bbox_cache[i] = (min(xs), max(xs), max(-85, min(ys)), min(85, max(ys)))
        x0, x1, y0, y1 = _bbox_cache[i]
        if x1 < w or x0 > e or y1 < s or y0 > n:
            continue
        out.append(clip_lat(g))
    return out


def clip_lat(g):
    """Web Mercator cannot take +-90; Antarctica's ring touches -90."""
    def fix(c):
        if isinstance(c[0], (int, float)):
            return [c[0], max(-85.0, min(85.0, c[1]))]
        return [fix(k) for k in c]
    return {"type": g["type"], "coordinates": fix(g["coordinates"])}


if __name__ == "__main__":
    import rasterio.warp  # noqa: F401  (transform_geom)
    main()
