from __future__ import annotations

import os
import re
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from app.config import settings

router = APIRouter(tags=["downloads"])

ALLOWED_SUFFIXES = {".exe": "desktop", ".apk": "android", ".zip": "extension"}
# Direct-download-only suffixes: served by filename but not listed in
# /api/downloads (DSL extension packages + signed registry).
DIRECT_SUFFIXES = {".pdslx", ".json", ".sig"}


def _kind_for(name: str, suffix: str) -> str | None:
    kind = ALLOWED_SUFFIXES.get(suffix)
    if kind == "desktop":
        lower = name.lower()
        if "server" in lower:
            return "server"
        if "client" in lower:
            return "client"
    return kind
_VERSION_RE = re.compile(r"(\d+\.\d+\.\d+(?:-build\.\d+)?)")


def _download_dir() -> Path:
    return Path(settings.DOWNLOAD_PATH).expanduser()


def _scan() -> list[dict]:
    root = _download_dir()
    items: list[dict] = []
    if not root.is_dir():
        return items
    for entry in root.iterdir():
        if not entry.is_file():
            continue
        kind = _kind_for(entry.name, entry.suffix.lower())
        if kind is None:
            continue
        stat = entry.stat()
        match = _VERSION_RE.search(entry.name)
        items.append(
            {
                "kind": kind,
                "filename": entry.name,
                "version": match.group(1) if match else None,
                "size": stat.st_size,
                "modifiedAt": int(stat.st_mtime),
                "url": f"/api/downloads/{entry.name}",
            }
        )
    # Latest per kind first: newest modification wins, filename as tiebreak.
    items.sort(key=lambda i: (i["modifiedAt"], i["filename"]), reverse=True)
    return items


@router.get("/api/downloads")
async def list_downloads():
    items = _scan()
    latest: dict[str, dict] = {}
    for item in items:
        latest.setdefault(item["kind"], item)
    return {"items": list(latest.values())}


@router.get("/api/downloads/{filename}")
async def download_file(filename: str):
    # Only a plain basename with a whitelisted suffix; anything else
    # (path separators, traversal, other extensions) is rejected.
    if (
        filename != os.path.basename(filename)
        or "/" in filename
        or "\\" in filename
        or Path(filename).suffix.lower() not in set(ALLOWED_SUFFIXES) | DIRECT_SUFFIXES
    ):
        raise HTTPException(status_code=404, detail="not found")
    root = _download_dir().resolve()
    target = (root / filename).resolve()
    if target.parent != root or not target.is_file():
        raise HTTPException(status_code=404, detail="not found")
    media = {
        ".apk": "application/vnd.android.package-archive",
        ".zip": "application/zip",
    }.get(target.suffix.lower(), "application/octet-stream")
    return FileResponse(target, media_type=media, filename=target.name)
