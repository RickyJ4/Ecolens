"""Refresh the copy of the disaster news feed that ships with the site.

    uv run --with requests --with pillow tools/news/refresh_feed.py [--no-pictures]

The live site reads the hourly copy first (see refresh_disaster_news in
functions/main.py) and falls back to this one.
"""
import json, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "functions"))
from disaster_news import collect  # noqa: E402

DST = ROOT / "web/news"
f = DST / "feed.json"
(DST / "img").mkdir(parents=True, exist_ok=True)


def save(name, data):
    (DST / "img" / name).write_bytes(data)
    return "img/" + name


old = json.loads(f.read_text("utf-8")) if f.exists() else None
feed = collect(old, None if "--no-pictures" in sys.argv else save)
f.write_text(json.dumps(feed, ensure_ascii=False, indent=0), "utf-8")

# Seed for the hourly job's first run: same articles, pictures still to be taken.
seed = {**feed, "items": [{k: v for k, v in a.items() if k not in ("pic", "cr")} for a in feed["items"]]}
(ROOT / "functions/data/disaster_news_seed.json").write_text(json.dumps(seed, ensure_ascii=False), "utf-8")
