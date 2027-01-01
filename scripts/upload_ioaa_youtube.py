#!/usr/bin/env python3
"""Upload the 65 IOAA lessons to YouTube and wire the IDs into playlists.json.

Prerequisites:
    python3 scripts/youtube_oauth.py --client-secrets /path/to/client_secret.json

Usage:
    python3 scripts/upload_ioaa_youtube.py --dry-run
    python3 scripts/upload_ioaa_youtube.py --limit 4            # ~1 day of default API quota
    python3 scripts/upload_ioaa_youtube.py --unit U10 --limit 4

Each run skips lessons that already have a youtubeId, creates unit playlists as needed,
uploads the MP4, thumbnail, English and zh-Hant subtitles, adds the video to its unit
playlist, and rewrites playlists.json plus data/courses.{json,js}.

Default YouTube Data API v3 quota is 10,000 units/day; each lesson costs roughly
1600 (video) + 50 (thumbnail) + 2*400 (captions) + 50 (playlist item) = 2450 units,
so about 4 lessons per day unless the quota is raised.
"""
import argparse
import json
import mimetypes
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "playlists.json"
TOKEN_DEFAULT = Path.home() / ".config/ioaa-youtube/token.json"
TOKEN_URL = "https://oauth2.googleapis.com/token"
API = "https://www.googleapis.com/youtube/v3"
UPLOAD = "https://www.googleapis.com/upload/youtube/v3"
SITE = "https://syssch.github.io/ioaa/"
# python.org macOS builds can lack a CA bundle; use the system roots.
if sys.platform == "darwin" and not os.environ.get("SSL_CERT_FILE"):
    os.environ["SSL_CERT_FILE"] = "/private/etc/ssl/cert.pem"


def load_token(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def refresh(token):
    payload = urllib.parse.urlencode({
        "client_id": token["client_id"],
        "client_secret": token["client_secret"],
        "refresh_token": token["refresh_token"],
        "grant_type": "refresh_token",
    }).encode()
    with urllib.request.urlopen(urllib.request.Request(TOKEN_URL, data=payload)) as resp:
        fresh = json.loads(resp.read().decode())
    token["access_token"] = fresh["access_token"]
    Path(TOKEN_PATH).write_text(json.dumps(token, indent=2), encoding="utf-8")
    return token


TOKEN_PATH = None


def api(method, url, body=None, content_type="application/json", headers=None):
    for attempt in range(2):
        req = urllib.request.Request(url, data=body, method=method)
        req.add_header("Authorization", f"Bearer {TOKEN['access_token']}")
        if body is not None:
            req.add_header("Content-Type", content_type)
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=180) as resp:
                raw = resp.read()
                return json.loads(raw.decode()) if raw else {}
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            if e.code == 401 and attempt == 0:
                refresh(TOKEN)
                continue
            raise RuntimeError(f"{method} {url} -> {e.code}: {detail[:600]}")
    raise RuntimeError("Unreachable")


def multipart(parts, boundary=None):
    """parts: list of (headers_dict, bytes); returns (content_type, body)."""
    boundary = boundary or f"ioaa_{uuid.uuid4().hex}"
    chunks = []
    for hdrs, data in parts:
        chunks.append(b"--" + boundary.encode() + b"\r\n")
        for k, v in hdrs.items():
            chunks.append(f"{k}: {v}\r\n".encode())
        chunks.append(b"\r\n" + data + b"\r\n")
    chunks.append(b"--" + boundary.encode() + b"--\r\n")
    return f"multipart/related; boundary={boundary}", b"".join(chunks)


def find_assets(course_dir, lesson_id):
    unit, ep = lesson_id.split("-")
    folder = Path(course_dir) / f"ioaa-ep-{unit}-{ep}"
    if not folder.is_dir():
        return None
    videos = sorted(folder.glob("*.mp4"), key=lambda p: p.stat().st_size, reverse=True)
    if not videos:
        return None
    base = videos[0].stem
    en = folder / (base + ".en.srt")
    zh = folder / (base + ".zh-Hant.srt")
    cover = folder / (base + ".png")
    return {
        "mp4": videos[0],
        "en": en if en.is_file() else None,
        "zh": zh if zh.is_file() else None,
        "png": cover if cover.is_file() else None,
    }


def upload_video(assets, mod, video, privacy):
    size = assets["mp4"].stat().st_size
    title = f"{mod['code']} ep{video['ep']:02d} {video['title']}"
    notes = (mod.get("notes") or {}).get("pdf")
    lines = [
        f"IOAA Video Course — {mod['code']} {mod['title']}, episode {video['ep']:02d}.",
        f"Instructor: {CONFIG_DATA['instructor']}, {CONFIG_DATA['school']}.",
    ]
    if notes:
        lines.append(f"Teaching notes: {SITE}{notes}")
    metadata = {
        "snippet": {
            "title": title,
            "description": "\n".join(lines),
            "tags": ["IOAA", "astronomy", "astrophysics", "olympiad", mod["code"]],
            "categoryId": "27",  # Education
            "defaultLanguage": "en",
        },
        "status": {"privacyStatus": privacy, "embeddable": True, "selfDeclaredMadeForKids": False},
    }
    init_req = urllib.request.Request(
        f"{UPLOAD}/videos?uploadType=resumable&part=snippet,status",
        data=json.dumps(metadata).encode(),
        method="POST",
    )
    init_req.add_header("Authorization", f"Bearer {TOKEN['access_token']}")
    init_req.add_header("Content-Type", "application/json; charset=UTF-8")
    init_req.add_header("X-Upload-Content-Type", "video/mp4")
    init_req.add_header("X-Upload-Content-Length", str(size))
    try:
        with urllib.request.urlopen(init_req, timeout=180) as resp:
            location = resp.headers["Location"]
    except urllib.error.HTTPError as e:
        if e.code == 401:
            refresh(TOKEN)
            init_req.add_header("Authorization", f"Bearer {TOKEN['access_token']}")
            with urllib.request.urlopen(init_req, timeout=180) as resp:
                location = resp.headers["Location"]
        else:
            raise RuntimeError(f"Init upload -> {e.code}: {e.read().decode()[:600]}")

    # Stream the file in 8 MB chunks with 308 resume support
    chunk_size = 8 * 1024 * 1024
    offset = 0
    with assets["mp4"].open("rb") as f:
        while offset < size:
            f.seek(offset)
            chunk = f.read(chunk_size)
            end = offset + len(chunk) - 1
            put = urllib.request.Request(
                location, data=chunk, method="PUT",
                headers={"Content-Range": f"bytes {offset}-{end}/{size}", "Content-Type": "video/mp4"},
            )
            try:
                with urllib.request.urlopen(put, timeout=600) as resp:
                    return json.loads(resp.read().decode())
            except urllib.error.HTTPError as e:
                if e.code == 308:
                    rng = e.headers.get("Range", "")
                    if rng.startswith("bytes=0-"):
                        offset = int(rng.split("-")[1]) + 1
                    else:
                        offset = size
                    continue
                raise RuntimeError(f"PUT upload -> {e.code}: {e.read().decode()[:600]}")
    raise RuntimeError("Upload ended without a video id")


def upload_thumbnail(video_id, png_path):
    ctype, body = multipart([
        ({"Content-Type": "application/json; charset=UTF-8"}, b"{}"),
        ({"Content-Type": "image/png"}, png_path.read_bytes()),
    ])
    api("POST", f"{UPLOAD}/thumbnails/set?videoId={video_id}&uploadType=multipart",
        body, ctype)


def upload_caption(video_id, srt_path, language, name):
    meta = {"snippet": {"videoId": video_id, "language": language, "name": name}}
    ctype, body = multipart([
        ({"Content-Type": "application/json; charset=UTF-8"}, json.dumps(meta).encode()),
        # YouTube's captions.insert rejects text/plain and application/x-subrip here;
        # application/octet-stream is accepted for the SRT payload.
        ({"Content-Type": "application/octet-stream"}, srt_path.read_bytes()),
    ])
    api("POST", f"{UPLOAD}/captions?part=snippet&sync=false", body, ctype)


def ensure_playlist(mod, privacy):
    if mod.get("playlistId"):
        return mod["playlistId"]
    meta = {"snippet": {
        "title": f"{mod['code']} {mod['title']} — IOAA Video Course",
        "description": f"Unit {mod['code']} of the IOAA Video Course. {mod.get('summary', '')}",
        "status": {"privacyStatus": privacy},
    }}
    created = api("POST", f"{API}/playlists?part=snippet,status", json.dumps(meta).encode())
    pid = created["id"]
    mod["playlistId"] = pid
    mod["playlistUrl"] = f"https://www.youtube.com/playlist?list={pid}"
    return pid


def add_to_playlist(playlist_id, video_id):
    meta = {"snippet": {"playlistId": playlist_id, "resourceId": {"kind": "youtube#video", "videoId": video_id}}}
    return api("POST", f"{API}/playlistItems?part=snippet", json.dumps(meta).encode())


def save_config():
    CONFIG.write_text(json.dumps(CONFIG_DATA, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def main():
    global TOKEN, TOKEN_PATH, CONFIG_DATA
    ap = argparse.ArgumentParser()
    ap.add_argument("--course-dir", default="/Users/shicheung/Library/CloudStorage/GoogleDrive-syssch@singyin.edu.hk/My Drive/Claude/Projects/IOAA Video Course")
    ap.add_argument("--token", default=str(TOKEN_DEFAULT))
    ap.add_argument("--limit", type=int, default=4, help="Max new lessons to upload this run (default 4 ≈ 1 day quota)")
    ap.add_argument("--unit", help="Only this unit code, e.g. U10")
    ap.add_argument("--privacy", choices=["unlisted", "public", "private"], default="public")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    CONFIG_DATA = json.loads(CONFIG.read_text(encoding="utf-8"))
    TOKEN_PATH = Path(args.token)
    if not args.dry_run:
        TOKEN = load_token(args.token)

    queued = []
    for mod in CONFIG_DATA["playlists"]:
        if args.unit and mod["code"] != args.unit:
            continue
        for video in mod["videos"]:
            if video.get("youtubeId"):
                continue
            assets = find_assets(args.course_dir, video["id"])
            if not assets:
                print(f"MISSING assets for {video['id']}", file=sys.stderr)
                continue
            queued.append((mod, video, assets))

    done = sum(1 for m in CONFIG_DATA["playlists"] for v in m["videos"] if v.get("youtubeId"))
    print(f"Already on YouTube: {done}/65. Queued: {len(queued)}. This run: {min(args.limit, len(queued))}")
    for mod, video, assets in queued[:args.limit]:
        label = f"{mod['code']} ep{video['ep']:02d} {video['title']}"
        if args.dry_run:
            print(f"[dry-run] {label} <- {assets['mp4'].name} "
                  f"({assets['mp4'].stat().st_size/1e6:.1f} MB), en={bool(assets['en'])}, "
                  f"zh={bool(assets['zh'])}, png={bool(assets['png'])}")
            continue
        print(f"Uploading {label} ...", flush=True)
        try:
            result = upload_video(assets, mod, video, args.privacy)
            vid = result["id"]
            # Ensure embedding is allowed from any site, including the course page.
            try:
                api("PUT", f"{API}/videos?part=status",
                    json.dumps({"id": vid, "status": {"embeddable": True}}).encode())
            except Exception as e:
                print(f"  embed setting warning: {str(e)[:200]}", file=sys.stderr, flush=True)
            if assets["png"]:
                upload_thumbnail(vid, assets["png"])
            if assets["en"]:
                upload_caption(vid, assets["en"], "en", "English")
            if assets["zh"]:
                upload_caption(vid, assets["zh"], "zh-Hant", "繁體中文")
            pid = ensure_playlist(mod, args.privacy)
            add_to_playlist(pid, vid)
            video["youtubeId"] = vid
            video["playlistId"] = pid
            save_config()
            print(f"  -> https://www.youtube.com/watch?v={vid} (playlist {pid})", flush=True)
        except Exception as e:
            save_config()
            msg = str(e)
            print(f"  FAILED: {msg[:400]}", file=sys.stderr, flush=True)
            if "quotaExceeded" in msg or "quota" in msg.lower():
                print("Daily quota reached; stopping this batch.", flush=True)
                break
    save_config()


if __name__ == "__main__":
    main()
