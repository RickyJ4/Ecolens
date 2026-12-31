"""Point-level climate projections for any place on the map ("Next" for anywhere).

Source: World Bank Climate Change Knowledge Portal (CCKP), CMIP6 0.25-degree
multi-model ensemble (28 models; NASA NEX-GDDP-CMIP6 downscaling, bias-corrected,
regridded to 721x1440). Public bucket s3://wbg-cckp (AWS Open Data), CC BY 4.0.
Acknowledge as: World Bank Climate Change Knowledge Portal,
https://climateknowledgeportal.worldbank.org

What it writes (served at /climate/ from ecolens/web/climate/):
  meta.json         layer order, scales, scenarios, periods, source and method
  t/{ty}_{tx}.png   one 5x5-degree tile = 20x20 grid cells per layer, as an 8-bit grey
                    PNG 20 px wide: rows 0..20L-1 hold the high bytes of (value + 32768),
                    layer after layer, and rows 20L..40L-1 the low bytes in the same order.
                    0/0 means no data. value / scale gives the published number, rounded
                    to the precision the map shows.

The last layer, "elev.cell", is the average height of the land in each grid square
(metres, from the AWS Open Data Terrain Tiles, terrarium z5, land pixels only). The map
compares it with a place's own height to warn when a town sits well above or below the
ground its grid square averages (a canyon town, a hill station).

Only land squares carry values and only tiles that touch land are written (Natural
Earth 1:50m land, all-touched, so coastal squares count as land).
Numbers are the published ensemble values for the grid cell; nothing is modelled
or interpolated here.

    python build_climate_outlook.py [--work-dir DIR] [--out DIR]

Needs: rasterio (with the netCDF driver, as in the PyPI wheels), numpy, pillow, requests.
"""
import argparse
import concurrent.futures as cf
import json
import math
import os
import pathlib
import tempfile

import numpy as np
import rasterio
import rasterio.features
import requests
from PIL import Image

BUCKET = "https://wbg-cckp.s3.amazonaws.com/data/cmip6-x0.25"
LAND = ("https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/"
        "geojson/ne_50m_land.geojson")
TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
ELEV_Z = 5

SCENARIOS = ["ssp126", "ssp245", "ssp370"]
PERIODS = {"2050": "2040-2059", "2090": "2080-2099"}
PCTS = ["median", "p10", "p90"]

# variable -> (future product, keep a 1995-2014 baseline?, scale, label, unit)
VARIABLES = {
    # scale = stored precision, the same precision the map shows (0.1 degC, whole days, whole %)
    "tas":      ("anomaly",     True,  10, "Average temperature", "degC"),
    "hd30":     ("climatology", True,  1,  "Days at or above 30 degC", "days"),
    "hd35":     ("climatology", True,  1,  "Days at or above 35 degC", "days"),
    "cdd":      ("climatology", True,  1,  "Longest run of dry days (under 1 mm)", "days"),
    "prpercnt": ("anomaly",     False, 1,  "Yearly precipitation change", "percent"),
}

TILE_DEG = 5
CELLS = int(TILE_DEG / 0.25)  # 20


def layer_list():
    out = []
    for var, (product, base, scale, _, _) in VARIABLES.items():
        if base:
            name = f"climatology-{var}-annual-mean_cmip6-x0.25_ensemble-all-historical_climatology_median_1995-2014.nc"
            out.append({"key": f"{var}.base", "var": var, "file": f"{var}/ensemble-all-historical/{name}",
                        "band": f"climatology-{var}-annual-mean", "scale": scale})
        for scen in SCENARIOS:
            for pkey, period in PERIODS.items():
                for pct in PCTS:
                    name = (f"{product}-{var}-annual-mean_cmip6-x0.25_ensemble-all-{scen}"
                            f"_climatology_{pct}_{period}.nc")
                    out.append({"key": f"{var}.{scen}.{pkey}.{pct}", "var": var,
                                "file": f"{var}/ensemble-all-{scen}/{name}",
                                "band": f"{product}-{var}-annual-mean", "scale": scale})
    return out


def fetch(url, dest):
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    tmp = dest.with_suffix(dest.suffix + ".part")
    with requests.get(url, stream=True, timeout=300) as r:
        r.raise_for_status()
        with open(tmp, "wb") as f:
            for chunk in r.iter_content(1 << 20):
                f.write(chunk)
    tmp.replace(dest)
    return dest


def read_grid(path, band):
    with rasterio.open(f'netcdf:"{path}":{band}') as d:
        a = d.read(1).astype(np.float64)
        t = d.transform
    # 721 x 1440, north-up, first column centred on -180.0, first row on 90.0
    assert a.shape == (721, 1440), a.shape
    assert abs(t.c + 180.125) < 1e-6 and abs(t.f - 90.125) < 1e-6 and abs(t.a - 0.25) < 1e-9, t
    a[(a > 1e19) | ~np.isfinite(a)] = np.nan
    return a


def cell_elevation(work):
    """Mean land height (m) per 0.25-degree cell from terrarium tiles at ELEV_Z."""
    tdir = work / f"terrarium{ELEV_Z}"
    tdir.mkdir(exist_ok=True)
    n = 2 ** ELEV_Z
    jobs = [(x, y) for x in range(n) for y in range(n)]
    with cf.ThreadPoolExecutor(12) as ex:
        list(ex.map(lambda xy: fetch(TERRARIUM.format(z=ELEV_Z, x=xy[0], y=xy[1]),
                                     tdir / f"{xy[0]}_{xy[1]}.png"), jobs))
    total = np.zeros((721, 1440))
    count = np.zeros((721, 1440))
    px = np.arange(256) + 0.5
    for x, y in jobs:
        a = np.asarray(Image.open(tdir / f"{x}_{y}.png").convert("RGB")).astype(np.float64)
        h = a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768
        lon = (x + px / 256) / n * 360 - 180
        merc = math.pi * (1 - 2 * (y + px / 256) / n)
        lat = np.degrees(np.arctan(np.sinh(merc)))
        cols = np.round((lon + 180) / 0.25).astype(int) % 1440
        rows = np.clip(np.round((90 - lat) / 0.25).astype(int), 0, 720)
        rr, cc = np.meshgrid(rows, cols, indexing="ij")
        land = h > 0
        np.add.at(total, (rr[land], cc[land]), h[land])
        np.add.at(count, (rr[land], cc[land]), 1)
    with np.errstate(invalid="ignore", divide="ignore"):
        return np.where(count > 0, total / count, np.nan)


def land_mask(work):
    p = fetch(LAND, work / "ne_50m_land.geojson")
    gj = json.loads(p.read_text(encoding="utf-8"))
    shapes = [(f["geometry"], 1) for f in gj["features"]]
    transform = rasterio.transform.from_origin(-180.125, 90.125, 0.25, 0.25)
    m = rasterio.features.rasterize(shapes, out_shape=(721, 1440), transform=transform,
                                    all_touched=True, fill=0, dtype="uint8")
    return m.astype(bool)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--work-dir", default=os.environ.get(
        "ECOLENS_CLIMATE_WORK", str(pathlib.Path(tempfile.gettempdir()) / "ecolens_climate")))
    ap.add_argument("--out", default=str(pathlib.Path(__file__).resolve().parents[2] / "web" / "climate"))
    args = ap.parse_args()
    work = pathlib.Path(args.work_dir)
    work.mkdir(parents=True, exist_ok=True)
    out = pathlib.Path(args.out)
    (out / "t").mkdir(parents=True, exist_ok=True)

    layers = layer_list()
    print(f"{len(layers)} layers; downloading to {work}", flush=True)
    with cf.ThreadPoolExecutor(6) as ex:
        futs = {ex.submit(fetch, f"{BUCKET}/{L['file']}", work / pathlib.Path(L["file"]).name): L for L in layers}
        for i, fut in enumerate(cf.as_completed(futs), 1):
            fut.result()
            if i % 10 == 0:
                print(f"  {i}/{len(layers)} files", flush=True)

    stack = np.full((len(layers), 721, 1440), -32768, dtype=np.int32)
    for i, L in enumerate(layers):
        a = read_grid(work / pathlib.Path(L["file"]).name, L["band"])
        v = np.round(a * L["scale"])
        ok = np.isfinite(v)
        if np.any(np.abs(v[ok]) > 32767):
            raise SystemExit(f"{L['key']}: value out of int16 range")
        stack[i][ok] = v[ok].astype(np.int32)
    land = land_mask(work)
    elev = np.round(cell_elevation(work))
    ok = np.isfinite(elev)
    elev_layer = np.full((1, 721, 1440), -32768, dtype=np.int32)
    elev_layer[0][ok] = elev[ok].astype(np.int32)
    stack = np.concatenate([stack, elev_layer])
    layers.append({"key": "elev.cell", "var": "elev", "scale": 1})
    # The ensemble covers the oceans too; only land squares (any land touching
    # the square, so coasts count) carry values, or a click on open sea would
    # get a reading.
    stack[:, ~land] = -32768

    written = 0
    for p in (out / "t").glob("*.png"):
        p.unlink()
    for ty in range(150 // TILE_DEG):  # 90N to 60S; Antarctica left out
        r0 = ty * CELLS
        for tx in range(360 // TILE_DEG):
            c0 = tx * CELLS
            if not land[r0:r0 + CELLS, c0:c0 + CELLS].any():
                continue
            block = stack[:, r0:r0 + CELLS, c0:c0 + CELLS]  # L x 20 x 20
            if block.shape[1] != CELLS:
                continue
            u = (block + 32768).astype(np.uint16).reshape(len(layers) * CELLS, CELLS)
            planes = np.concatenate([(u >> 8).astype(np.uint8), (u & 255).astype(np.uint8)])
            Image.fromarray(planes, "L").save(out / "t" / f"{ty}_{tx}.png", optimize=True)
            written += 1

    meta = {
        "source": "World Bank Climate Change Knowledge Portal, CMIP6 0.25-degree ensemble",
        "source_url": "https://climateknowledgeportal.worldbank.org",
        "data_url": "https://registry.opendata.aws/wbg-cckp/",
        "license": "CC BY 4.0",
        "method": ("28 CMIP6 models, downscaled and bias-corrected by NASA NEX-GDDP-CMIP6, "
                   "regridded to 0.25 degrees. median = middle model; p10 and p90 = the 10th "
                   "and 90th percentile across models. Baseline 1995-2014."),
        "baseline": "1995-2014",
        "scenarios": SCENARIOS,
        "periods": PERIODS,
        "grid": {"origin_lon": -180.0, "origin_lat": 90.0, "step": 0.25, "tile_deg": TILE_DEG, "cells": CELLS},
        "encoding": ("grey PNG, width 20; high bytes in rows 0..20L-1, low bytes in rows 20L..40L-1; "
                     "value = ((hi << 8) | lo) - 32768, divided by scale; hi=lo=0 is no data"),
        "variables": {**{k: {"product": v[0], "scale": v[2], "label": v[3], "unit": v[4]}
                         for k, v in VARIABLES.items()},
                      "elev": {"product": "mean land height of the grid square", "scale": 1,
                               "label": "Average ground height", "unit": "m",
                               "source": "AWS Open Data Terrain Tiles (terrarium), z5"}},
        "layers": [L["key"] for L in layers],
        "tiles": written,
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=1), encoding="utf-8")
    size = sum(p.stat().st_size for p in (out / "t").glob("*.png"))
    print(f"wrote {written} tiles, {size / 1e6:.1f} MB, to {out}")


if __name__ == "__main__":
    main()
