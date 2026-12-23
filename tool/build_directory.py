"""Builds directory.json: the anime of JKAnime and TioAnime, merged by AniList ID.

The list comes from the two sites, so only what can be watched in the app is
shown. AniList only adds the season, cover, score, popularity and genres. Manga comes
from AniList, limited to popular, non-adult titles.

    python tool/build_directory.py            # full run
    MAX_PAGES=3 python tool/build_directory.py  # quick local test

Env:
    DIRECTORY_SIGNING_KEY  base64 Ed25519 seed; without it the file is not signed.
    CACHE_DIR              AniList dumps (default .cache); refreshed weekly.
"""

from __future__ import annotations

import base64
import html
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "directory.json"
OVERRIDES = ROOT / "directory_overrides.json"
UNMATCHED = ROOT / "directory_unmatched.txt"
CACHE = Path(os.environ.get("CACHE_DIR", ROOT / ".cache"))
MAX_PAGES = int(os.environ.get("MAX_PAGES", "0")) or None
UA = (
    "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36"
)
JK = "https://jkanime.net"
TIO = "https://tioanime.com"
ANILIST_REFRESH = 7 * 24 * 3600
MANGA_MIN_POPULARITY = 1500

# A site that suddenly returns far fewer titles is broken, not emptied.
MIN_KEEP_RATIO = 0.6


def log(msg: str) -> None:
    print(msg, flush=True)


def get(url: str, *, data: bytes | None = None, headers: dict | None = None,
        tries: int = 4) -> bytes:
    hdrs = {"User-Agent": UA, **(headers or {})}
    for attempt in range(tries):
        try:
            req = urllib.request.Request(url, data=data, headers=hdrs)
            with urllib.request.urlopen(req, timeout=30) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            if e.code == 429:
                wait = int(e.headers.get("Retry-After") or 60)
                log(f"  429, waiting {wait}s")
                time.sleep(wait + 1)
                continue
            if e.code < 500 or attempt == tries - 1:
                raise
        except (urllib.error.URLError, TimeoutError):
            if attempt == tries - 1:
                raise
        time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"unreachable: {url}")


# --- Normalisation -----------------------------------------------------------

_SEASON_WORDS = re.compile(
    r"\b(\d+)(st|nd|rd|th) season\b|\bseason (\d+)\b|\btemporada (\d+)\b"
)


_ROMAN = {"ii": "2", "iii": "3", "iv": "4", "v": "5"}


def norm(title: str) -> str:
    t = unicodedata.normalize("NFKD", html.unescape(title))
    t = "".join(c for c in t if not unicodedata.combining(c)).lower()
    t = t.replace("&", " and ").replace("×", "x")
    t = _SEASON_WORDS.sub(lambda m: f" s{m.group(1) or m.group(3) or m.group(4)} ", t)
    t = re.sub(r"\((tv|ova|ona|movie|pelicula|especial|special)\)", " ", t)
    t = re.sub(r"[^a-z0-9]+", " ", t).strip()
    t = re.sub(r" (\d|ii|iii|iv|v)$",
               lambda m: f" s{_ROMAN.get(m.group(1), m.group(1))}", t)
    return " ".join(t.split())


# --- Sites -------------------------------------------------------------------

JK_FORMATS = {"tv": "TV", "serie": "TV", "movie": "MOVIE", "pelicula": "MOVIE",
              "ova": "OVA", "ona": "ONA", "special": "SPECIAL",
              "especial": "SPECIAL"}


def scrape_jk() -> list[dict]:
    out: list[dict] = []
    page, last = 1, 1
    while page <= last and (MAX_PAGES is None or page <= MAX_PAGES):
        raw = get(f"{JK}/directorio?p={page}").decode("utf-8", "replace")
        m = re.search(r"var animes = (\{.*?\});\s*\n", raw, re.S)
        if not m:
            raise RuntimeError(f"JKAnime page {page}: no animes data")
        data = json.loads(m.group(1))
        last = int(data.get("last_page") or 1)
        for a in data.get("data") or []:
            slug = a.get("slug")
            title = a.get("title")
            if not slug or not title:
                continue
            out.append({
                "site": "jk",
                "slug": slug,
                "title": html.unescape(title).strip(),
                "cover": a.get("image"),
                "format": JK_FORMATS.get(str(a.get("type") or a.get("tipo")).lower()),
                "airing": a.get("status") == "currently",
            })
        page += 1
        time.sleep(0.5)
    log(f"JKAnime: {len(out)} titles ({last} pages)")
    return out


TIO_TYPES = {"0": "TV", "1": "MOVIE", "2": "OVA", "3": "SPECIAL"}
_TIO_ITEM = re.compile(
    r'<article class="anime">\s*<a href="/anime/([^"]+)">.*?'
    r'<img src="([^"]+)".*?<h3 class="title">(.*?)</h3>', re.S)


def scrape_tio() -> list[dict]:
    out: list[dict] = []
    for code, fmt in TIO_TYPES.items():
        page, last = 1, 1
        while page <= last and (MAX_PAGES is None or page <= MAX_PAGES):
            raw = get(f"{TIO}/directorio?type%5B%5D={code}&p={page}").decode(
                "utf-8", "replace")
            pages = [int(p) for p in re.findall(r"[?&]p=(\d+)", raw)]
            last = max(pages + [page])
            items = _TIO_ITEM.findall(raw)
            for slug, img, title in items:
                out.append({
                    "site": "tio",
                    "slug": slug,
                    "title": html.unescape(title).strip(),
                    "cover": img if img.startswith("http") else TIO + img,
                    "format": fmt,
                    "airing": False,
                })
            if not items:
                break
            page += 1
            time.sleep(0.5)
    log(f"TioAnime: {len(out)} titles")
    return out


# --- AniList -----------------------------------------------------------------

_FIELDS = """id format season seasonYear startDate { year } episodes status
  averageScore popularity isAdult synonyms genres
  title { romaji english native } coverImage { large }"""


def anilist(query: str, variables: dict) -> dict:
    body = json.dumps({"query": query, "variables": variables}).encode()
    raw = get("https://graphql.anilist.co", data=body, headers={
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "aniken-directory/1.0",
    })
    time.sleep(2.1)  # AniList allows 30 requests per minute.
    return json.loads(raw)["data"]


def anilist_dump(kind: str) -> list[dict]:
    """Every non-adult anime, or popular manga; cached for a week."""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"anilist_{kind.lower()}.json"
    if path.exists() and time.time() - path.stat().st_mtime < ANILIST_REFRESH:
        cached = json.loads(path.read_text("utf-8"))
        # Dumps from before genres were requested are fetched again.
        if not cached or "genres" in cached[0]:
            return cached
    extra = (f", popularity_greater: {MANGA_MIN_POPULARITY}"
             if kind == "MANGA" else "")
    # AniList stops paging at page 100 (5000 results), so go year by year.
    query = (f"query($p:Int,$a:FuzzyDateInt,$b:FuzzyDateInt){{Page(page:$p,perPage:50)"
             f"{{pageInfo{{hasNextPage}} media(type:{kind}, isAdult:false, sort:ID,"
             f" startDate_greater:$a, startDate_lesser:$b{extra}){{{_FIELDS}}}}}}}")
    media: list[dict] = []
    last_year = datetime.now(timezone.utc).year + 2
    first_year = last_year - 3 if MAX_PAGES else 1930
    for year in range(first_year, last_year + 1):
        page = 1
        while True:
            data = anilist(query, {"p": page, "a": (year - 1) * 10000 + 9999,
                                   "b": (year + 1) * 10000})["Page"]
            media += data["media"]
            if not data["pageInfo"]["hasNextPage"] or page >= 100:
                break
            page += 1
        if year % 10 == 0:
            log(f"  AniList {kind} {year}: {len(media)}")
    path.write_text(json.dumps(media, ensure_ascii=False), "utf-8")
    log(f"AniList {kind}: {len(media)}")
    return media


def anilist_recent() -> list[dict]:
    """Previous, current and next season, always fresh, so new shows match."""
    now = datetime.now(timezone.utc)
    seasons = ["WINTER", "SPRING", "SUMMER", "FALL"]
    cur = now.year * 4 + (now.month - 1) // 3
    pairs = [(seasons[q % 4], q // 4) for q in (cur - 1, cur, cur + 1)]
    query = (f"query($p:Int,$s:MediaSeason,$y:Int){{Page(page:$p,perPage:50)"
             f"{{pageInfo{{hasNextPage}} media(type:ANIME, isAdult:false,"
             f" season:$s, seasonYear:$y){{{_FIELDS}}}}}}}")
    media: list[dict] = []
    for season, y in pairs:
        page = 1
        while True:
            data = anilist(query, {"p": page, "s": season, "y": y})["Page"]
            media += data["media"]
            if not data["pageInfo"]["hasNextPage"]:
                break
            page += 1
    return media


# --- Matching ----------------------------------------------------------------

COMPATIBLE = {
    "TV": {"TV", "TV_SHORT", "ONA"},
    "ONA": {"ONA", "TV", "TV_SHORT"},
    "MOVIE": {"MOVIE"},
    "OVA": {"OVA", "SPECIAL", "ONA"},
    "SPECIAL": {"SPECIAL", "OVA", "TV_SHORT"},
}


def index(media: list[dict]) -> dict[str, list[dict]]:
    idx: dict[str, list[dict]] = {}
    for m in media:
        t = m.get("title") or {}
        names = [t.get("romaji"), t.get("english"), *(m.get("synonyms") or [])]
        keys = {norm(n) for n in names if n}
        for key in keys | {k.replace(" ", "") for k in keys}:
            if key:
                idx.setdefault(key, []).append(m)
    return idx


# How sure a match is: the title itself, without its "movie"/"ova" ending, or
# only what comes before the colon.
EXACT, SUFFIX, PREFIX = range(3)


def match(entry: dict, idx: dict[str, list[dict]]) -> tuple[dict, int] | None:
    key = norm(entry["title"])
    candidates = idx.get(key) or []
    if not candidates:
        candidates = idx.get(key.replace(" ", "")) or []
    if not candidates:
        base = re.sub(r" (ova|oav|specials?|movie|recap|pelicula)$", "", key)
        if base != key:
            extras = [c for c in idx.get(base) or []
                      if c.get("format") in ("OVA", "SPECIAL", "MOVIE", "ONA")]
            if extras:
                return max(extras, key=lambda c: c.get("popularity") or 0), SUFFIX
    tier = EXACT
    if not candidates and ":" in entry["title"]:
        tier = PREFIX
        candidates = idx.get(norm(entry["title"].split(":")[0])) or []
    if not candidates:
        return None
    fmt = entry.get("format")
    ok = [c for c in candidates if not fmt or c.get("format") in COMPATIBLE.get(fmt, {fmt})]
    if tier == PREFIX and not ok:
        return None
    return max(ok or candidates, key=lambda c: c.get("popularity") or 0), tier


def match_all(sites: list[dict], idx: dict[str, list[dict]], by_id: dict[int, dict],
              overrides: dict) -> list[tuple[dict, dict | None]]:
    """Each site title with its AniList entry, the surest matches first.

    "One Piece: Episode of Nami" is not "One Piece": a match by what comes
    before the colon only stands if no other title has that entry.
    """
    found: list[tuple[int, dict, dict | None]] = []
    for e in sites:
        forced = overrides.get(f"{e['site']}:{e['slug']}", "auto")
        if forced == "auto":
            hit = match(e, idx)
        else:
            m = by_id.get(forced) if isinstance(forced, int) else None
            hit = (m, EXACT) if m else None
        found.append((hit[1], e, hit[0]) if hit else (PREFIX, e, None))
    found.sort(key=lambda f: f[0])
    owner: dict[int, str] = {}
    out = []
    for tier, e, m in found:
        if m:
            name = norm(e["title"])
            if tier == PREFIX and owner.get(m["id"], name) != name:
                m = None
            else:
                owner.setdefault(m["id"], name)
        out.append((e, m))
    return out


def year_of(m: dict) -> int | None:
    return m.get("seasonYear") or (m.get("startDate") or {}).get("year")


def build_anime(sites: list[dict], media: list[dict], overrides: dict) -> tuple[list, list]:
    by_id = {m["id"]: m for m in media}
    idx = index(media)
    merged: dict[str, dict] = {}
    unmatched: list[str] = []
    for e, m in match_all(sites, idx, by_id, overrides):
        ref = f"{e['site']}:{e['slug']}"
        key = f"a{m['id']}" if m else ref
        if not m and overrides.get(ref, "auto") == "auto":
            unmatched.append(f"{ref}\t{e['title']}")
        item = merged.get(key)
        if item is None:
            item = merged[key] = {"t": e["title"]}
            if m:
                t = m.get("title") or {}
                item.update({
                    "a": m["id"],
                    "r": t.get("romaji"),
                    "f": m.get("format"),
                    "y": year_of(m),
                    "s": m.get("season"),
                    "st": m.get("status"),
                    "c": (m.get("coverImage") or {}).get("large") or e["cover"],
                    "sc": m.get("averageScore"),
                    "p": m.get("popularity"),
                    "ep": m.get("episodes"),
                    "g": m.get("genres") or None,
                })
            else:
                item.update({"f": e.get("format"), "c": e["cover"],
                             "st": "RELEASING" if e.get("airing") else None})
        item.setdefault(e["site"], e["slug"])
    items = [{k: v for k, v in i.items() if v is not None} for i in merged.values()]
    items.sort(key=lambda i: norm(i["t"]))
    return items, unmatched


def build_manga(media: list[dict]) -> list[dict]:
    items = []
    for m in media:
        t = m.get("title") or {}
        title = t.get("romaji") or t.get("english")
        if not title:
            continue
        items.append({k: v for k, v in {
            "a": m["id"],
            "t": title,
            "e": t.get("english"),
            "f": m.get("format"),
            "y": year_of(m),
            "st": m.get("status"),
            "c": (m.get("coverImage") or {}).get("large"),
            "sc": m.get("averageScore"),
            "p": m.get("popularity"),
            "g": m.get("genres") or None,
        }.items() if v is not None})
    items.sort(key=lambda i: norm(i["t"]))
    return items


def index_genres(items: list[dict]) -> list[str]:
    """Replaces each item's genre names with indexes into the returned list."""
    names = sorted({g for i in items for g in i.get("g", [])})
    pos = {g: n for n, g in enumerate(names)}
    for i in items:
        if "g" in i:
            i["g"] = [pos[g] for g in i["g"]]
    return names


# --- Output ------------------------------------------------------------------

def previous() -> dict:
    try:
        return json.loads(OUT.read_text("utf-8"))
    except (OSError, ValueError):
        return {}


def guarded(name: str, scrape, prev_count: int) -> list[dict] | None:
    """Scraped titles, or None if the site failed or shrank suspiciously."""
    try:
        items = scrape()
    except Exception as e:  # noqa: BLE001 - any failure keeps the last list
        log(f"{name} failed: {e}")
        return None
    if MAX_PAGES is None and prev_count and len(items) < prev_count * MIN_KEEP_RATIO:
        log(f"{name}: {len(items)} titles vs {prev_count} before; keeping last list")
        return None
    return items


def sign(path: Path) -> None:
    seed = os.environ.get("DIRECTORY_SIGNING_KEY", "").strip()
    if not seed:
        log("DIRECTORY_SIGNING_KEY missing: not signed")
        return
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
    key = Ed25519PrivateKey.from_private_bytes(base64.b64decode(seed))
    sig = key.sign(path.read_bytes())
    path.with_suffix(path.suffix + ".sig").write_text(base64.b64encode(sig).decode())


def main() -> int:
    prev = previous()
    prev_sources = prev.get("sources", {})
    overrides = json.loads(OVERRIDES.read_text("utf-8")) if OVERRIDES.exists() else {}
    overrides = {k: v for k, v in overrides.items() if not k.startswith("_")}

    # Raw site lists are cached so a broken site keeps its last good titles.
    CACHE.mkdir(parents=True, exist_ok=True)
    sites: list[dict] = []
    for name, scrape in (("jk", scrape_jk), ("tio", scrape_tio)):
        cache = CACHE / f"site_{name}.json"
        items = guarded(name, scrape, prev_sources.get(name, 0))
        if items is None and cache.exists():
            items = json.loads(cache.read_text("utf-8"))
        elif items is not None and MAX_PAGES is None:
            cache.write_text(json.dumps(items, ensure_ascii=False), "utf-8")
        sites += items or []
    if not sites:
        log("No site responded and nothing cached: keeping the published file")
        return 1

    anime_media = {m["id"]: m for m in anilist_dump("ANIME")}
    for m in anilist_recent():
        anime_media[m["id"]] = m
    anime, unmatched = build_anime(sites, list(anime_media.values()), overrides)
    manga = build_manga(anilist_dump("MANGA"))
    genres = index_genres(anime + manga)

    data = {
        "version": 1,
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sources": {s: sum(1 for e in sites if e["site"] == s) for s in ("jk", "tio")},
        "genres": genres,
        "anime": anime,
        "manga": manga,
    }
    if prev and {k: v for k, v in prev.items() if k != "generated"} == \
            {k: v for k, v in data.items() if k != "generated"}:
        log("No changes")
        return 0
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), "utf-8")
    UNMATCHED.write_text("\n".join(sorted(unmatched)) + "\n", "utf-8")
    sign(OUT)
    matched = sum(1 for i in anime if "a" in i)
    log(f"anime: {len(anime)} ({matched} with AniList, {len(unmatched)} unmatched); "
        f"manga: {len(manga)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
