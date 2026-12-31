# Place-scene data builders

These scripts regenerate the static data behind the 3D place scenes. Their outputs go to
`ecolens/web/scenes/`, which `flutter build web` copies to the hosting root, so the files
are served at `/scenes/...`. Every number the scripts write carries its source URL in
the JSON next to it.

| Script | Writes | Sources |
|---|---|---|
| `build_vancouver_terrain.py` | `web/scenes/vancouver/terrain/{z}/{x}/{y}.png` (Terrain-RGB, 512 px, z9-13) and `tiles.json` | NRCan HRDEM 1 m lidar DTM mosaic, NRCan MRDEM 30 m, BC Freshwater Atlas (sea mask) |
| `build_sealevel.py` | `web/scenes/vancouver/sealevel/{baseline,plus050,plus100,plus200}.geojson` and `summary.json` | the same lidar, CHS IWLS tide datums (station 07735), BC 2011 sea-level guidelines, BC Freshwater Atlas |
| `build_lytton.py` | `web/scenes/lytton/imagery/{before,after}/{z}/{x}/{y}.jpg`, `imagery/meta.json`, `fire_2021.geojson` | Sentinel-2 L2A (Element 84 Earth Search), BC Wildfire Service historical perimeters (BC open WFS) |
| `build_bc_past_fires.py` | `web/scenes/bc/past_fires.geojson` | BC Wildfire Service historical perimeters (see its own docstring) |
| `build_climate_outlook.py` | `web/climate/meta.json`, `web/climate/t/{ty}_{tx}.png` (1,066 tiles, ~11 MB) | World Bank Climate Change Knowledge Portal CMIP6 0.25° ensemble (s3://wbg-cckp, CC BY 4.0); AWS Terrain Tiles; Natural Earth land |
| `build_climate_map.py` | `web/climate/warming/{z}/{x}/{y}.png` (z0-4, ~1.4 MB) and `legend.json` | the same CCKP file (SSP2-4.5, 2040-2059, median); Natural Earth land |
| `build_gazetteer.py` | `assets/maplibre_map/data/gazetteer.json` (~0.9 MB) | GeoNames cities15000 + cities1000 (CC BY 4.0) |

## Environment

Python 3.12 with: `rasterio` (1.4 or later; the wheels bundle GDAL with HTTP range reads),
`numpy`, `scipy`, `shapely` (2.x), `pillow`, `requests`, `mercantile`, `pyproj`, and
`tzdata` (only `build_lytton.py` needs it, on Windows). A throwaway venv works:

```
uv venv --python 3.12 .venv
uv pip install --python .venv rasterio numpy scipy shapely pillow requests mercantile pyproj tzdata
```

(or `python -m venv .venv` and `pip install` the same list). No API keys are needed.

## Running

From this folder:

```
python build_vancouver_terrain.py        # ~15 min: reads ~1,300 km2 of 1 m lidar over HTTP
python build_sealevel.py                 # ~15 min more: reads the larger sea-level domain
python build_lytton.py                   # a few minutes
```

- Intermediate rasters and API responses are cached in a work folder, never in the repo:
  `--work-dir DIR` or env `ECOLENS_SCENES_WORK` for the two Vancouver scripts (default
  `<system temp>/ecolens_scenes`), `--cache-dir DIR` or env `ECOLENS_SCENE_CACHE` for
  `build_lytton.py`. Delete a cached file to redo that step.
- The Vancouver cache is about 2 GB (2 m GeoTIFFs). `build_sealevel.py` peaks at roughly
  4-5 GB of RAM; `build_vancouver_terrain.py` at roughly 6 GB.
- `build_sealevel.py` reads the tide datums live from the CHS IWLS API and prints a note if
  they differ from the values pinned in the script (2026-10-13); if the API is down it uses
  the pinned values and says so in `summary.json`.
- `build_lytton.py` pins the two Sentinel-2 scene ids it chose by eye (cloud and smoke);
  `--list-candidates` and `--previews` help re-check that choice.

## Method notes

- Terrain: the 1 m DTM is read at full resolution and averaged 2x2 to 2 m, then resampled
  with GDAL `average` into Web Mercator tiles. MRDEM fills ground with no lidar, with a
  150 m blend at the lidar edge. Where the BC Freshwater Atlas says sea, missing lidar and
  lidar below 3 m (interpolated water surfaces) are set to 0 m.
- Sea level: still-water "bathtub" fill on the 2 m DTM built from the 2x2 maximum, so thin
  seawalls survive, with 4-connectivity from the Strait of Georgia. Only land counts: the
  output leaves out what is already wet at mean higher high water and anything the
  Freshwater Atlas maps as water. Waves, surge, erosion, drainage and future dikes are not
  modelled. `summary.json` has the full note.

## Sea-level clip (clip_sealevel.py)

`build_sealevel.py` fills still water from the Strait of Georgia over the lidar ground.
In the Fraser lowlands (Richmond, Sea Island, Southlands) creeks and drainage canals
cross the dikes through tide gates and pump stations, which lidar shows as open
channels, so the fill leaks behind dikes that hold. After building, run

    python clip_sealevel.py <build_sealevel out-dir> ../../web/scenes/vancouver/sealevel

to keep only the shorelines north of the Fraser's North Arm (49.225°N) and recompute
the areas. The scene's text says why the layer stops there.

## Climate outlook and gazetteer

```
python build_climate_outlook.py   # ~10 min: downloads 94 NetCDF files (~400 MB) and 1,024 terrain tiles
python build_climate_map.py       # ~2 min, after the outlook (reuses its downloads): the "Warming ahead" layer
python build_gazetteer.py         # ~1 min: downloads the GeoNames dumps (~20 MB)
```

- The climate tiles hold the published ensemble values for each 0.25° grid square: average
  temperature change, days at 30 °C and 35 °C or more, longest dry spell and yearly
  precipitation change, for SSP1-2.6, SSP2-4.5 and SSP3-7.0, 2040-2059 and 2080-2099, as
  the median model with the 10th and 90th percentiles. Values are stored at the precision
  the map shows (0.1 °C, whole days, whole percent). `js/climate-outlook.js` reads them.
- Each tile also carries the average land height of each grid square. The map compares it
  with the place's own height (Open-Meteo elevation API) and warns, or leaves out the hot-day
  count, when a town sits far above or below the ground its square averages.
- The gazetteer keeps every place of 15,000 people or more and adds smaller towns only where
  nothing already kept is within 80 km. `js/gazetteer.js` uses it for every "35 km NE of
  Nyeri, Kenya" label on the map.
