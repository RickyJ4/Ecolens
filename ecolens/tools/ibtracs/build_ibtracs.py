"""Build the compact IBTrACS best-track index EcoEyes reads in the browser.

Source: NOAA NCEI IBTrACS v04r01, "since1980" list CSV
  https://www.ncei.noaa.gov/data/international-best-track-archive-for-climate-stewardship-ibtracs/v04r01/access/csv/ibtracs.since1980.list.v04r01.csv
Citation: Knapp, K. R., M. C. Kruk, D. H. Levinson, H. J. Diamond, and C. J. Neumann, 2010:
  The International Best Track Archive for Climate Stewardship (IBTrACS). BAMS, 91, 363-376.
  Gahmann, A. et al., 2024: IBTrACS v04r01. NOAA NCEI.

Output: ecolens/web/data/ibtracs/<BASIN>.json, one file per basin, plus index.json
  { "v": 1, "source": ..., "built": ISO date, "storms": [
      { "sid", "name", "season", "basin", "maxKt": wind (WMO, else USA, knots),
        "agency": WMO agency, "t": [[lon*100, lat*100, windKt, hoursSinceStart], ...] } ] }
Tracks keep only the 6-hourly synoptic points (00/06/12/18 UTC) and the
observed "main" track type. Nothing is interpolated.

    python build_ibtracs.py <since1980.csv> <output dir>
"""
import csv
import io
import json
import os
import sys
from collections import defaultdict
from datetime import datetime, timezone

sys.stdout.reconfigure(encoding='utf-8')
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

storms = {}
order = []
with io.open(src, 'r', encoding='utf-8', newline='') as f:
    reader = csv.reader(f)
    header = next(reader)
    next(reader)  # units row
    col = {name: i for i, name in enumerate(header)}
    need = ['SID', 'SEASON', 'BASIN', 'NAME', 'ISO_TIME', 'LAT', 'LON', 'WMO_WIND', 'USA_WIND', 'WMO_AGENCY', 'TRACK_TYPE', 'NATURE']
    for row in reader:
        if len(row) < len(header):
            continue
        g = lambda k: row[col[k]].strip()
        if g('TRACK_TYPE') != 'main':
            continue
        t = g('ISO_TIME')
        if len(t) < 16 or t[11:13] not in ('00', '06', '12', '18') or t[14:16] != '00':
            continue
        sid = g('SID')
        try:
            lat = float(g('LAT')); lon = float(g('LON'))
        except ValueError:
            continue
        w = g('WMO_WIND') or g('USA_WIND')
        try:
            wind = int(float(w)) if w else -1
        except ValueError:
            wind = -1
        s = storms.get(sid)
        if s is None:
            s = {'sid': sid, 'name': g('NAME') or 'UNNAMED', 'season': int(g('SEASON') or 0), 'basin': g('BASIN') or 'MM',
                 'agency': g('WMO_AGENCY'), 'maxKt': -1, 'start': None, 't': []}
            storms[sid] = s
            order.append(sid)
        when = datetime.strptime(t[:16], '%Y-%m-%d %H:%M').replace(tzinfo=timezone.utc)
        if s['start'] is None:
            s['start'] = when
        hours = int((when - s['start']).total_seconds() // 3600)
        s['t'].append([int(round(lon * 100)), int(round(lat * 100)), wind, hours])
        if wind > s['maxKt']:
            s['maxKt'] = wind

by_basin = defaultdict(list)
for sid in order:
    s = storms[sid]
    if len(s['t']) < 2:
        continue
    rec = {'sid': s['sid'], 'name': s['name'], 'season': s['season'], 'basin': s['basin'], 'agency': s['agency'],
           'maxKt': s['maxKt'], 'start': s['start'].strftime('%Y-%m-%dT%H:%MZ'), 't': s['t']}
    by_basin[s['basin']].append(rec)

built = datetime.now(timezone.utc).strftime('%Y-%m-%d')
meta = {'v': 1, 'built': built, 'source': 'NOAA NCEI IBTrACS v04r01, since-1980 list, main track, 6-hourly points',
        'url': 'https://www.ncei.noaa.gov/products/international-best-track-archive',
        'wind': 'knots, 10-minute or 1-minute sustained as reported by the WMO agency (USA agency where WMO is blank); -1 = not reported',
        'basins': {}}
for basin, recs in by_basin.items():
    lons = [p[0] for r in recs for p in r['t']]; lats = [p[1] for r in recs for p in r['t']]
    meta['basins'][basin] = {'storms': len(recs), 'bbox': [min(lons) / 100, min(lats) / 100, max(lons) / 100, max(lats) / 100],
                             'seasons': [min(r['season'] for r in recs), max(r['season'] for r in recs)]}
    with io.open(os.path.join(out, basin + '.json'), 'w', encoding='utf-8', newline='') as f:
        json.dump({'v': 1, 'built': built, 'basin': basin, 'source': meta['source'], 'storms': recs}, f, separators=(',', ':'))
    print(basin, len(recs), 'storms', os.path.getsize(os.path.join(out, basin + '.json')) // 1024, 'KB')
with io.open(os.path.join(out, 'index.json'), 'w', encoding='utf-8', newline='') as f:
    json.dump(meta, f, indent=1)
print('done', sum(len(v) for v in by_basin.values()), 'storms')
