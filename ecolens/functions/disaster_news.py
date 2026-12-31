"""Disaster news: headlines about floods, fires, storms, drought, earthquakes
and volcanoes, collected from public news feeds.

What is kept is what the feeds offer for this purpose: the headline, the
one-line summary, the date and the link to the publisher. The article is read
on the publisher's own page, and no newspaper photograph is copied. Each card
gets a NASA satellite view of the place instead (NASA imagery is free to
use), or no picture when cloud hides the ground, in which case the page draws
a small map.

`collect(previous)` returns the new feed. Nothing leaves the feed once it is
in it, so the feed is its own archive. Used by the hourly Cloud Function in
main.py and by tools/news/refresh_feed.py on a developer's machine.
"""
import datetime as dt
import hashlib
import html
import io
import json
import re
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime
from pathlib import Path

UA = "Mozilla/5.0 (compatible; feed reader)"
RW = "https://reliefweb.int/updates/rss.xml?search=title%3A{}"
# (address, publisher, disaster the feed is about or None, strict)
# strict: a general feed, so the summary must be about the disaster as well.
#
# The Guardian is left out on purpose: its site refuses this collector. Its
# own route for this is the free Open Platform key; add it here if we get one.
FEEDS = [
    ("https://feeds.bbci.co.uk/news/world/rss.xml", "BBC News", None, True),
    ("https://feeds.bbci.co.uk/news/science_and_environment/rss.xml", "BBC News", None, True),
    ("https://feeds.npr.org/1167/rss.xml", "NPR", None, True),
    ("https://www.cbc.ca/webfeed/rss/rss-canada-britishcolumbia", "CBC News", None, True),
    ("https://rss.dw.com/rdf/rss-en-all", "DW", None, True),
    ("https://www.france24.com/en/rss", "France 24", None, True),
    ("https://www.abc.net.au/news/feed/51120/rss.xml", "ABC News Australia", None, True),
    ("https://earthobservatory.nasa.gov/feeds/earth-observatory.rss", "NASA Earth Observatory", None, False),
    ("https://earthobservatory.nasa.gov/feeds/natural-hazards.rss", "NASA Earth Observatory", None, False),
    ("https://globalvoices.org/-/topics/disaster/feed/", "Global Voices", None, False),
    ("https://news.un.org/feed/subscribe/en/news/all/rss.xml", "UN News", None, True),
    ("https://news.un.org/feed/subscribe/en/news/topic/climate-change/feed/rss.xml", "UN News", None, False),
    ("https://news.un.org/feed/subscribe/en/news/topic/humanitarian-aid/feed/rss.xml", "UN News", None, True),
    (RW.format("flood"), "ReliefWeb", "FL", True), (RW.format("landslide"), "ReliefWeb", "FL", True),
    (RW.format("wildfire"), "ReliefWeb", "WF", True), (RW.format("cyclone"), "ReliefWeb", "TC", True),
    (RW.format("hurricane"), "ReliefWeb", "TC", True), (RW.format("drought"), "ReliefWeb", "DR", True),
    (RW.format("earthquake"), "ReliefWeb", "EQ", True), (RW.format("volcano"), "ReliefWeb", "VO", True),
    ("https://news.mongabay.com/feed/", "Mongabay", None, True),
    ("https://eos.org/feed", "Eos", None, True),
    ("https://www.preventionweb.net/rss.xml", "PreventionWeb", None, True),
    ("https://yaleclimateconnections.org/feed/", "Yale Climate Connections", None, True),
    ("https://theconversation.com/ca/environment/articles.atom", "The Conversation", None, True),
    ("https://theconversation.com/us/environment/articles.atom", "The Conversation", None, True),
    ("https://theconversation.com/au/environment/articles.atom", "The Conversation", None, True),
    ("https://phys.org/rss-feed/earth-news/", "Phys.org", None, True),
]
WORDS = {
    "VO": r"volcan\w*|erupt\w*|lava",
    "EQ": r"earthquakes?|quakes?|tremors?|aftershocks?|tsunamis?|seismic",
    "WF": r"wildfires?|bushfires?|forest fires?|crop fires|fires|firefight\w*|fire brigade|blazes?|haze",
    "FL": r"floods?|flooding|flooded|flash floods?|landslides?|mudslides?|atmospheric rivers?|deluge|inundat\w*|king tides?|submerged",
    "TC": r"hurricanes?|cyclones?|typhoons?|tropical storms?|storms?|tornado\w*|blizzards?",
    "DR": r"droughts?|water shortages?|parched|dry spells?",
}
# El Niño brings floods to one place and drought to another: the summary decides.
EL_NINO = re.compile(r"el niño", re.I)
WET = re.compile(r"\b(?:flood\w*|rains?|rainfall|landslides?|mudslides?|storms?)\b", re.I)
SKIP = re.compile(r"situation report|sit ?rep|flash update|snapshot|dashboard|factsheet|fact sheet|\bDREF\b|emergency appeal|operation(?:al)? update|operations? update|monitoring report|\[[A-Z]{2}(?:/|\])|infographic|as of \d|bulletin|\bMDR\w+|terms of reference|assessment report|World News in Brief|ECHO Daily|deep learning|counting down to|obituary|\breview\b|charity appeal|\bquiz\b|crossword|europa clipper|single tank of fuel|\beditorial\b", re.I)
KEEP_DAYS_FOR_PICTURE = 400
PLACES = json.load(open(Path(__file__).parent / "data/news_places.json", encoding="utf-8"))
_PLACE_RE = re.compile(r"(?<![\w’'-])(" + "|".join(re.escape(n) for n in sorted(PLACES, key=len, reverse=True)) + r")(?![\w-])")


def _get(url, timeout=40, **params):
    import requests
    r = requests.get(url, params=params or None, timeout=timeout, headers={"User-Agent": UA})
    r.raise_for_status()
    return r


def _clean(s):
    s = html.unescape(re.sub(r"<!\[CDATA\[|\]\]>", "", s or ""))
    p = re.search(r"<p[^>]*>([\s\S]*?)</p>", s)           # the stand-first, not the article
    s = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", p.group(1) if p else s)).strip()
    s = re.sub(r"\s*The post .{0,200} appeared first on .*$", "", s)
    if len(s) > 230:
        s = s[:230].rsplit(" ", 1)[0].rstrip(",;:") + "…"
    return s


def _when(s):
    try:
        t = parsedate_to_datetime(s)
    except Exception:
        t = dt.datetime.fromisoformat(s.strip().replace("Z", "+00:00"))
    if t.tzinfo is None:
        t = t.replace(tzinfo=dt.timezone.utc)
    return t.astimezone(dt.timezone.utc)


def kind_of(title, text, feed_kind=None, strict=False):
    """The disaster an article is about, from its headline first."""
    hits = []
    for k, w in WORDS.items():
        m = re.search(rf"\b(?:{w})\b", title, re.I)
        if m:
            hits.append((m.start(), k))
    if hits:
        kinds = [k for _, k in sorted(hits)]
        k = feed_kind if feed_kind in kinds else kinds[0]
        if strict and not re.search(rf"\b(?:{WORDS[k]})\b", text, re.I):
            return None
        return k
    if EL_NINO.search(title):
        both = title + " " + text
        if re.search(r"avalanche|\bsnow\b", both, re.I):
            return "TC"
        dry = re.search(r"\bdry|drought|low (?:\w+ ){0,3}rain|heatwave", both, re.I) and not re.search(r"flood|slide", both, re.I)
        return "FL" if WET.search(both) and not dry else "DR"
    if not strict:
        found = {k: len(re.findall(rf"\b(?:{w})\b", text, re.I)) for k, w in WORDS.items()}
        if feed_kind and found[feed_kind]:
            return feed_kind
        if feed_kind is None and max(found.values()) >= 2:
            return max(found, key=found.get)
    return None


# What a local newsroom means by a short name.
LOCAL = {
    "cbc.ca": {"Victoria": ["Victoria, British Columbia", 48.43, -123.37, 3, 0]},
    "abc.net.au": {"SA": ["South Australia", -32.0, 136.0, 10, 1], "NSW": ["New South Wales", -32.5, 147.0, 8, 1], "WA": ["Western Australia", -27.0, 121.0, 14, 1]},
    "theconversation.com/au": {"NZ": ["New Zealand", -41.5, 173.0, 11, 2]},
}


def place_of(title, text, url=""):
    """The most exact place named: in the headline first, then the summary.
    Towns beat states, states beat countries, and earlier beats later."""
    local = next((v for k, v in LOCAL.items() if k in url), {})
    for s in (title, text):
        for n, p in local.items():
            if re.search(rf"\b{n}\b", s):
                return {"name": p[0], "lat": p[1], "lon": p[2], "span": p[3], "exact": p[4] == 0}
        got = [(PLACES[m.group(1)][4], m.start(), PLACES[m.group(1)]) for m in _PLACE_RE.finditer(s)]
        if got:
            _, _, p = min(got, key=lambda g: g[:2])
            return {"name": p[0], "lat": p[1], "lon": p[2], "span": p[3], "exact": p[4] == 0}
    return None


def read_feed(feed):
    url, source, feed_kind, strict = feed
    xml = _get(url).content.decode("utf-8", "replace")
    out = []
    for x in re.findall(r"<(?:item|entry)\b[\s\S]*?</(?:item|entry)>", xml):
        def tag(k):
            m = re.search(rf"<{k}\b[^>]*>([\s\S]*?)</{k}>", x)
            return m.group(1) if m else ""
        title = _clean(tag("title"))
        text = _clean(tag("description") or tag("summary"))
        link = html.unescape(tag("link").strip())
        if not link:
            m = re.search(r'<link[^>]*href="([^"]+)"', x)
            link = html.unescape(m.group(1)) if m else ""
        if not title or not link.startswith("https://") or SKIP.search(title):
            continue
        try:
            when = _when(tag("pubDate") or tag("published") or tag("updated"))
        except Exception:
            continue
        kind = kind_of(title, text, feed_kind, strict)
        if not kind:
            continue
        item = {"id": hashlib.sha1(link.encode()).hexdigest()[:12], "k": kind, "t": title, "s": text,
                "u": link, "src": source, "d": when.strftime("%Y-%m-%dT%H:%MZ"), "p": place_of(title, text, url)}
        if source.startswith("NASA"):
            m = re.search(r'(?:url|src)=["\'](https://assets\.science\.nasa\.gov/[^"\']+?\.(?:jpe?g|png))', html.unescape(x))
            if m:
                item["_nasa"] = m.group(1)
        out.append(item)
    return out


# ── Pictures ──────────────────────────────────────────────────────────────
WVS = "https://wvs.earthdata.nasa.gov/api/v1/snapshot"
W, H = 900, 640


def _snapshot(p, day, w, h):
    from PIL import Image
    half = max(p["span"], 3.5) / 2 * 1.25
    dlon = half * w / h
    lat = max(-88 + half, min(88 - half, p["lat"]))
    west, east = p["lon"] - dlon, p["lon"] + dlon
    if west < -180 or east > 180:                       # the date line: slide the frame inside the map
        shift = -180 - west if west < -180 else 180 - east
        west, east = west + shift, east + shift
    r = _get(WVS, 50, REQUEST="GetSnapshot", LAYERS="VIIRS_NOAA20_CorrectedReflectance_TrueColor", CRS="EPSG:4326",
             TIME=day.isoformat(), BBOX=f"{lat - half:.3f},{west:.3f},{lat + half:.3f},{east:.3f}",
             FORMAT="image/jpeg", WIDTH=w, HEIGHT=h)
    return Image.open(io.BytesIO(r.content)).convert("RGB")


def _look(im):
    """(share hidden by cloud or snow, share with no picture)"""
    px = list(im.resize((60, 42)).getdata())
    cloud = sum(1 for r, g, b in px if min(r, g, b) > 165 and max(r, g, b) - min(r, g, b) < 38)
    empty = sum(1 for c in px if max(c) < 6)
    return cloud / len(px), empty / len(px)


def picture(item):
    """(JPEG bytes, credit) or None when the ground cannot be seen."""
    from PIL import Image

    def pack(im):
        b = io.BytesIO()
        im.save(b, "JPEG", quality=80, optimize=True)
        return b.getvalue()

    if item.get("_nasa"):
        im = Image.open(io.BytesIO(_get(item["_nasa"], w=1200).content)).convert("RGB")
        im.thumbnail((1200, 1200))
        return pack(im), "Picture: NASA"
    p = item.get("p")
    if not p:
        return None
    news_day = dt.date.fromisoformat(item["d"][:10])
    storm = item["k"] == "TC"
    # Cloud is the story in a storm. Otherwise look back a few days for a
    # clear view: longer for things that change slowly.
    days = [1, 0, 2] if storm else [1, 0, 2, 3] if item["k"] in ("FL", "WF") else [1, 0, 2, 3, 5, 7, 9]
    best = None
    for back in days:
        day = news_day - dt.timedelta(days=back)
        try:
            cloud, empty = _look(_snapshot(p, day, 150, 105))
        except Exception:
            continue
        if empty > .12 and not (empty < .9 and p["lat"] < -60):
            continue
        if storm:
            if cloud > .85:                              # nothing but white
                continue
            best = (0, day)
            break
        if best is None or cloud < best[0]:
            best = (cloud, day)
        if cloud < .15:
            break
    if best is None or best[0] > .42:
        return None
    im = _snapshot(p, best[1], W, H)
    if _look(im)[1] > .3:                                # a busy server answers with black tiles
        raise RuntimeError("picture came back empty")
    return pack(im), f"Satellite view, {best[1].day} {best[1]:%b %Y}: NASA"


# ── The feed ──────────────────────────────────────────────────────────────
def collect(previous=None, save_picture=None, max_pictures=40, log=print):
    """Merge what the feeds hold now into `previous`.

    save_picture(name, jpeg) stores a picture and returns its address. An
    article that has been tried once is not tried again ("pic": None)."""
    items = {a["id"]: a for a in (previous or {}).get("items", [])}
    failed = []

    def one(f):
        try:
            return read_feed(f)
        except Exception as e:
            failed.append(f[0])
            log(f"[news] {f[0]}: {e}")
            return []

    with ThreadPoolExecutor(6) as ex:
        found = [a for l in ex.map(one, FEEDS) for a in l]
    new = 0
    for a in found:
        old = items.get(a["id"])
        if old is None:
            items[a["id"]] = a
            new += 1
        else:                                            # publishers do correct headlines
            old.update(t=a["t"], s=a["s"])
            if "pic" not in old and a.get("_nasa"):
                old["_nasa"] = a["_nasa"]
    # The same article under two addresses, or a video of the same story.
    seen, out = set(), []
    for a in sorted(items.values(), key=lambda a: a["d"], reverse=True):
        key = re.sub(r"\W+", "", a["t"].lower())
        if key not in seen:
            seen.add(key)
            out.append(a)

    todo = [a for a in out if "pic" not in a][:max_pictures] if save_picture else []

    def shoot(a):
        try:
            got = picture(a)
        except Exception as e:
            log(f"[news] picture for {a['t'][:50]}: {e}")
            return                                       # tried again next time
        a["pic"] = None
        if got:
            a["pic"], a["cr"] = save_picture(a["id"] + ".jpg", got[0]), got[1]

    with ThreadPoolExecutor(4) as ex:
        list(ex.map(shoot, todo))
    for a in out:
        a.pop("_nasa", None)
    log(f"[news] {len(out)} articles, {new} new, {sum(1 for a in out if a.get('pic'))} with a picture, {len(failed)} feeds failed")
    return {"updated": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ"), "failed": len(failed), "items": out}
