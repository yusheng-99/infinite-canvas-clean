from __future__ import annotations

import io
import json
import os
import re
import shutil
import threading
from pathlib import Path
from urllib.parse import quote

from fastapi import HTTPException
from PIL import Image, ImageOps

from services.config import DATA_DIR

WORKSPACE_DIR = DATA_DIR / "workspace"
IMAGES_DIR = WORKSPACE_DIR / "images"
THUMBNAILS_DIR = WORKSPACE_DIR / "thumbnails"
VIDEOS_DIR = WORKSPACE_DIR / "videos"
AUDIO_DIR = WORKSPACE_DIR / "audio"
FILES_DIR = WORKSPACE_DIR / "files"
STATE_DIR = WORKSPACE_DIR / "state"
META_FILE = STATE_DIR / "_workspace_meta.json"

THUMBNAIL_MAX_EDGE = 768
STORAGE_KEY_RE = re.compile(r"^([A-Za-z0-9_-]+):([A-Za-z0-9._-]+)$")
LEGACY_KEY_RE = re.compile(r"^[A-Za-z0-9._:-]+$")
SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")

COMMON_EXTENSIONS = (
    ".png",
    ".jpg",
    ".jpeg",
    ".webp",
    ".gif",
    ".avif",
    ".svg",
    ".mp4",
    ".webm",
    ".mov",
    ".mp3",
    ".wav",
    ".ogg",
    ".m4a",
    ".aac",
    ".bin",
)

EXT_TO_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".avif": "image/avif",
    ".svg": "image/svg+xml",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".bin": "application/octet-stream",
}

MIME_TO_EXT = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/webp": ".webp",
    "image/gif": ".gif",
    "image/avif": ".avif",
    "image/svg+xml": ".svg",
    "video/mp4": ".mp4",
    "video/webm": ".webm",
    "video/quicktime": ".mov",
    "audio/mpeg": ".mp3",
    "audio/mp3": ".mp3",
    "audio/wav": ".wav",
    "audio/x-wav": ".wav",
    "audio/wave": ".wav",
    "audio/ogg": ".ogg",
    "audio/mp4": ".m4a",
    "audio/aac": ".aac",
}

_LOCKS_GUARD = threading.Lock()
_STORE_LOCKS: dict[str, threading.Lock] = {}
_MEDIA_LOCK = threading.Lock()


def _lock_for(name: str) -> threading.Lock:
    with _LOCKS_GUARD:
        lock = _STORE_LOCKS.get(name)
        if lock is None:
            lock = threading.Lock()
            _STORE_LOCKS[name] = lock
        return lock


def _parse_storage_key(storage_key: str) -> tuple[str, str]:
    value = str(storage_key or "").strip()
    if not value or ".." in value or not LEGACY_KEY_RE.fullmatch(value):
        raise HTTPException(400, "无效的媒体存储标识")
    match = STORAGE_KEY_RE.fullmatch(value)
    if match:
        prefix, item_id = match.groups()
    elif ":" in value:
        prefix, item_id = value.split(":", 1)
        prefix = re.sub(r"[^A-Za-z0-9_-]", "_", prefix) or "file"
        item_id = re.sub(r"[^A-Za-z0-9._-]", "_", item_id)
    else:
        prefix, item_id = "file", value
    if not item_id or item_id in {".", ".."}:
        raise HTTPException(400, "无效的媒体存储标识")
    return prefix, item_id


def _media_location(storage_key: str) -> tuple[Path, str, bool]:
    prefix, item_id = _parse_storage_key(storage_key)
    if prefix == "image":
        return IMAGES_DIR, item_id, True
    if prefix in {"video", "video-reference"}:
        return VIDEOS_DIR, f"{prefix}_{item_id}", False
    if prefix in {"audio", "audio-reference"}:
        return AUDIO_DIR, f"{prefix}_{item_id}", False
    return FILES_DIR, f"{prefix}_{item_id}", False


def _detect_extension(content: bytes, mime_type: str, is_image: bool) -> str:
    clean_mime = str(mime_type or "").split(";")[0].strip().lower()
    if clean_mime in MIME_TO_EXT:
        return MIME_TO_EXT[clean_mime]
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if content.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return ".webp"
    if content.startswith((b"GIF87a", b"GIF89a")):
        return ".gif"
    if b"<svg" in content[:512].lower():
        return ".svg"
    if content.startswith(b"\x1a\x45\xdf\xa3"):
        return ".webm"
    if len(content) >= 12 and content[4:8] == b"ftyp":
        return ".mp4"
    if len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WAVE":
        return ".wav"
    if content.startswith(b"ID3") or (len(content) >= 2 and content[0] == 0xFF and (content[1] & 0xE0) == 0xE0):
        return ".mp3"
    if content.startswith(b"OggS"):
        return ".ogg"
    return ".png" if is_image else ".bin"


def _find_media_file(folder: Path, stem: str) -> Path | None:
    if not folder.is_dir():
        return None
    for ext in COMMON_EXTENSIONS:
        candidate = folder / f"{stem}{ext}"
        if candidate.is_file():
            return candidate
    return None


def _write_bytes_atomic(target: Path, data: bytes) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.tmp")
    tmp.write_bytes(data)
    tmp.replace(target)


def _write_json_atomic(target: Path, data: object) -> None:
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    _write_bytes_atomic(target, text.encode("utf-8"))


def _read_json(target: Path, default: object) -> object:
    if not target.is_file():
        return default
    try:
        return json.loads(target.read_text(encoding="utf-8"))
    except Exception:
        return default


def _image_meta_and_thumbnail(content: bytes, stem: str, write_thumb: bool = True) -> tuple[int, int]:
    thumb_path = THUMBNAILS_DIR / f"{stem}.webp"
    try:
        with Image.open(io.BytesIO(content)) as raw:
            image = ImageOps.exif_transpose(raw)
            width, height = image.size
            if write_thumb:
                if max(width, height) > THUMBNAIL_MAX_EDGE:
                    scale = THUMBNAIL_MAX_EDGE / max(width, height)
                    thumb_w = max(1, round(width * scale))
                    thumb_h = max(1, round(height * scale))
                    if image.mode not in {"RGB", "RGBA"}:
                        image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
                    resized = image.resize((thumb_w, thumb_h), Image.Resampling.LANCZOS)
                    buf = io.BytesIO()
                    resized.save(buf, format="WEBP", quality=86)
                    _write_bytes_atomic(thumb_path, buf.getvalue())
                else:
                    thumb_path.unlink(missing_ok=True)
            return width, height
    except Exception:
        if write_thumb:
            thumb_path.unlink(missing_ok=True)
        return 0, 0


def media_url(storage_key: str) -> str:
    return f"/api/internal/storage/media/{quote(storage_key, safe='')}"


def save_media(storage_key: str, content: bytes, mime_type: str = "", overwrite: bool = True) -> dict[str, object]:
    if not content:
        raise HTTPException(400, "媒体文件内容为空")
    folder, stem, is_image = _media_location(storage_key)
    if not overwrite:
        existing = _find_media_file(folder, stem)
        if existing is not None:
            width, height = (0, 0)
            if is_image:
                try:
                    with Image.open(existing) as raw:
                        width, height = ImageOps.exif_transpose(raw).size
                except Exception:
                    width, height = (0, 0)
            resolved_mime = EXT_TO_MIME.get(existing.suffix.lower(), "application/octet-stream")
            return {"storageKey": storage_key, "url": media_url(storage_key), "bytes": existing.stat().st_size, "mimeType": resolved_mime, "width": width, "height": height}

    ext = _detect_extension(content, mime_type, is_image)
    resolved_mime = str(mime_type or "").split(";")[0].strip().lower() or EXT_TO_MIME.get(ext, "application/octet-stream")
    target = folder / f"{stem}{ext}"
    folder.mkdir(parents=True, exist_ok=True)
    tmp = target.with_name(f".{target.name}.tmp")
    tmp.write_bytes(content)
    with _MEDIA_LOCK:
        for old_ext in COMMON_EXTENSIONS:
            old = folder / f"{stem}{old_ext}"
            if old != target and old.is_file():
                old.unlink(missing_ok=True)
        tmp.replace(target)
    width, height = _image_meta_and_thumbnail(content, stem, write_thumb=True) if is_image else (0, 0)
    return {"storageKey": storage_key, "url": media_url(storage_key), "bytes": len(content), "mimeType": resolved_mime, "width": width, "height": height}


def get_media_path(storage_key: str) -> tuple[Path, str]:
    folder, stem, _ = _media_location(storage_key)
    path = _find_media_file(folder, stem)
    if path is None:
        raise HTTPException(404, "媒体文件不存在")
    return path, EXT_TO_MIME.get(path.suffix.lower(), "application/octet-stream")


def get_thumbnail_path(storage_key: str) -> tuple[Path, str]:
    folder, stem, is_image = _media_location(storage_key)
    if not is_image:
        raise HTTPException(404, "不支持非图片缩略图")
    orig = _find_media_file(folder, stem)
    if orig is None:
        (THUMBNAILS_DIR / f"{stem}.webp").unlink(missing_ok=True)
        raise HTTPException(404, "图片不存在")
    thumb = THUMBNAILS_DIR / f"{stem}.webp"
    if thumb.is_file() and thumb.stat().st_mtime >= orig.stat().st_mtime:
        return thumb, "image/webp"
    _image_meta_and_thumbnail(orig.read_bytes(), stem, write_thumb=True)
    if thumb.is_file():
        return thumb, "image/webp"
    return orig, EXT_TO_MIME.get(orig.suffix.lower(), "image/png")


def missing_media_keys(keys: list[str]) -> list[str]:
    stems_by_folder: dict[Path, set[str]] = {}
    missing: list[str] = []
    for key in keys:
        try:
            folder, stem, _ = _media_location(key)
        except HTTPException:
            continue
        stems = stems_by_folder.get(folder)
        if stems is None:
            if folder.is_dir():
                stems = {
                    Path(entry.name).stem
                    for entry in os.scandir(folder)
                    if entry.is_file() and not entry.name.startswith(".") and not entry.name.endswith(".tmp")
                }
            else:
                stems = set()
            stems_by_folder[folder] = stems
        if stem not in stems:
            missing.append(key)
    return missing


def delete_media(keys: list[str]) -> int:
    removed = 0
    with _MEDIA_LOCK:
        for key in set(keys):
            try:
                folder, stem, is_image = _media_location(key)
            except HTTPException:
                continue
            if folder.is_dir():
                for ext in COMMON_EXTENSIONS:
                    path = folder / f"{stem}{ext}"
                    if path.is_file():
                        path.unlink(missing_ok=True)
                        removed += 1
            if is_image:
                (THUMBNAILS_DIR / f"{stem}.webp").unlink(missing_ok=True)
    return removed


def cleanup_media(kind: str, keep_keys: list[str]) -> int:
    removed = 0
    if kind == "image":
        keep_stems = set()
        for key in keep_keys:
            try:
                prefix, item_id = _parse_storage_key(key)
            except HTTPException:
                continue
            if prefix == "image":
                keep_stems.add(item_id)
        with _MEDIA_LOCK:
            if IMAGES_DIR.is_dir():
                for path in list(IMAGES_DIR.iterdir()):
                    if path.is_file() and not path.name.startswith(".") and path.stem not in keep_stems:
                        path.unlink(missing_ok=True)
                        removed += 1
            if THUMBNAILS_DIR.is_dir():
                for path in list(THUMBNAILS_DIR.iterdir()):
                    if path.is_file() and not path.name.startswith(".") and path.stem not in keep_stems:
                        path.unlink(missing_ok=True)
        return removed

    keep_stems = set()
    for key in keep_keys:
        try:
            prefix, item_id = _parse_storage_key(key)
        except HTTPException:
            continue
        if prefix != "image":
            keep_stems.add(f"{prefix}_{item_id}")
    with _MEDIA_LOCK:
        for folder in (VIDEOS_DIR, AUDIO_DIR, FILES_DIR):
            if not folder.is_dir():
                continue
            for path in list(folder.iterdir()):
                if path.is_file() and not path.name.startswith(".") and path.stem not in keep_stems:
                    path.unlink(missing_ok=True)
                    removed += 1
    return removed


def _safe_state_name(name: str) -> str:
    clean = str(name or "").strip()
    if clean.startswith("infinite-canvas:"):
        clean = clean[len("infinite-canvas:"):]
    clean = clean.replace(":", "_")
    if not clean or clean in {".", "..", "_workspace_meta"} or ".." in clean or not SAFE_NAME_RE.fullmatch(clean):
        raise HTTPException(400, "无效的状态存储名称")
    return clean


def _state_file(name: str) -> Path:
    return STATE_DIR / f"{_safe_state_name(name)}.json"


def get_state(name: str) -> dict[str, object]:
    path = _state_file(name)
    with _lock_for(f"state:{path.name}"):
        if not path.is_file():
            return {"exists": False, "value": None}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return {"exists": False, "value": None}
        if isinstance(data, dict) and set(data.keys()) == {"__raw__"} and isinstance(data["__raw__"], str):
            return {"exists": True, "value": data["__raw__"]}
        return {"exists": True, "value": json.dumps(data, ensure_ascii=False)}


def set_state(name: str, value: str) -> dict[str, object]:
    path = _state_file(name)
    with _lock_for(f"state:{path.name}"):
        try:
            parsed = json.loads(value)
        except Exception:
            parsed = {"__raw__": value}
        _write_json_atomic(path, parsed)
    return {"saved": True}


def remove_state(name: str) -> dict[str, object]:
    path = _state_file(name)
    with _lock_for(f"state:{path.name}"):
        path.unlink(missing_ok=True)
    return {"removed": True}


def _kv_file(store: str) -> Path:
    return STATE_DIR / f"{_safe_state_name(store)}.json"


def _read_kv_items(path: Path) -> dict[str, object]:
    data = _read_json(path, {})
    items = data.get("items") if isinstance(data, dict) else None
    return dict(items) if isinstance(items, dict) else {}


def kv_get_all(store: str) -> dict[str, object]:
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        return {"items": _read_kv_items(path)}


def kv_get_item(store: str, key: str) -> dict[str, object]:
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        items = _read_kv_items(path)
        if key not in items:
            return {"exists": False, "value": None}
        return {"exists": True, "value": items[key]}


def kv_set_item(store: str, key: str, value: object) -> dict[str, object]:
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        items = _read_kv_items(path)
        items[str(key)] = value
        _write_json_atomic(path, {"items": items})
    return {"saved": True}


def kv_remove_items(store: str, keys: list[str]) -> dict[str, object]:
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        items = _read_kv_items(path)
        changed = False
        for key in keys:
            if str(key) in items:
                items.pop(str(key), None)
                changed = True
        if changed:
            _write_json_atomic(path, {"items": items})
    return {"removed": True}


def kv_clear(store: str) -> dict[str, object]:
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        _write_json_atomic(path, {"items": {}})
    return {"cleared": True}


def kv_replace(store: str, items: dict[str, object]) -> dict[str, object]:
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        _write_json_atomic(path, {"items": dict(items)})
    return {"saved": True}


def _state_file_has_data(path: Path) -> bool:
    data = _read_json(path, None)
    if not isinstance(data, dict):
        return False
    if "items" in data and isinstance(data["items"], dict):
        return bool(data["items"])
    state = data.get("state")
    if not isinstance(state, dict):
        return bool(data)
    for key in ("projects", "deletedProjects", "assets", "items", "favorites"):
        value = state.get(key)
        if isinstance(value, list) and len(value) > 0:
            return True
    return False


def workspace_status() -> dict[str, object]:
    has_state = STATE_DIR.is_dir() and any(
        path.is_file() and path.suffix == ".json" and path != META_FILE and not path.name.startswith(".") and _state_file_has_data(path)
        for path in STATE_DIR.iterdir()
    )
    has_media = any(
        folder.is_dir() and any(path.is_file() and not path.name.startswith(".") for path in folder.iterdir())
        for folder in (IMAGES_DIR, VIDEOS_DIR, AUDIO_DIR, FILES_DIR)
    )
    meta = _read_json(META_FILE, {})
    migrated = bool(meta.get("migrated")) if isinstance(meta, dict) else False
    state_migrated = bool(meta.get("state_migrated", migrated)) if isinstance(meta, dict) else False
    return {"workspace_dir": str(WORKSPACE_DIR), "has_data": has_state or has_media, "migrated": migrated, "state_migrated": state_migrated}


def mark_migrated(migrated: bool = True, state_migrated: bool = True) -> dict[str, object]:
    payload = {"state_migrated": bool(state_migrated), "migrated": bool(migrated)}
    with _lock_for("meta"):
        _write_json_atomic(META_FILE, payload)
    return payload


def workspace_usage() -> dict[str, object]:
    WORKSPACE_DIR.mkdir(parents=True, exist_ok=True)
    categories = [
        ("images", "图片原图", IMAGES_DIR),
        ("thumbnails", "图片缩略图", THUMBNAILS_DIR),
        ("videos", "视频文件", VIDEOS_DIR),
        ("audio", "音频文件", AUDIO_DIR),
        ("files", "其他媒体", FILES_DIR),
        ("state", "画布与记录数据", STATE_DIR),
    ]
    stores = []
    total_bytes = 0
    for key, label, folder in categories:
        records = 0
        size = 0
        if folder.is_dir():
            for path in folder.iterdir():
                if path.is_file() and not path.name.startswith(".") and path != META_FILE:
                    records += 1
                    size += path.stat().st_size
        total_bytes += size
        stores.append({"name": key, "label": label, "records": records, "bytes": size})
    disk = shutil.disk_usage(WORKSPACE_DIR)
    return {
        "workspace_dir": str(WORKSPACE_DIR),
        "total_bytes": total_bytes,
        "disk_free": disk.free,
        "disk_total": disk.total,
        "stores": stores,
    }
