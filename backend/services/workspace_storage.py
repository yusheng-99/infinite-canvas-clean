from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import threading
import time
from pathlib import Path
from urllib.parse import quote

from fastapi import HTTPException
from PIL import Image, ImageOps

from services import workspace_db
from services.config import DATA_DIR

WORKSPACE_DIR = DATA_DIR / "workspace"
IMAGES_DIR = WORKSPACE_DIR / "images"
THUMBNAILS_DIR = WORKSPACE_DIR / "thumbnails"
VIDEOS_DIR = WORKSPACE_DIR / "videos"
AUDIO_DIR = WORKSPACE_DIR / "audio"
FILES_DIR = WORKSPACE_DIR / "files"
STATE_DIR = WORKSPACE_DIR / "state"
META_FILE = STATE_DIR / "_workspace_meta.json"
RECYCLE_DIR = WORKSPACE_DIR / "recycle"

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
_MEDIA_LOCK = threading.RLock()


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
    for directory in (folder, RECYCLE_DIR / folder.name):
        if not directory.is_dir():
            continue
        for ext in COMMON_EXTENSIONS:
            candidate = directory / f"{stem}{ext}"
            if candidate.is_file():
                if directory != folder:
                    with _MEDIA_LOCK:
                        folder.mkdir(parents=True, exist_ok=True)
                        target = folder / candidate.name
                        if not target.exists() and candidate.exists():
                            candidate.rename(target)
                        return target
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
    try:
        return json.loads(target.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default
    except (OSError, ValueError) as exc:
        raise HTTPException(503, "本地数据不可读，已暂停写入和清理") from exc


def _image_meta_and_thumbnail(content: bytes) -> tuple[int, int, bytes | None]:
    try:
        with Image.open(io.BytesIO(content)) as raw:
            image = ImageOps.exif_transpose(raw)
            width, height = image.size
            if max(width, height) <= THUMBNAIL_MAX_EDGE:
                return width, height, None
            if image.mode not in {"RGB", "RGBA"}:
                image = image.convert("RGBA" if "A" in image.getbands() else "RGB")
            image.thumbnail((THUMBNAIL_MAX_EDGE, THUMBNAIL_MAX_EDGE), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            image.save(buf, format="WEBP", quality=86)
            return width, height, buf.getvalue()
    except Exception:
        return 0, 0, None


def _replace_thumbnail(stem: str, content: bytes | None) -> None:
    path = THUMBNAILS_DIR / f"{stem}.webp"
    if content:
        _write_bytes_atomic(path, content)
    else:
        path.unlink(missing_ok=True)


def media_url(storage_key: str) -> str:
    return f"/api/internal/storage/media/{quote(storage_key, safe='')}"


def save_media(storage_key: str, content: bytes, mime_type: str = "", overwrite: bool = True) -> dict[str, object]:
    if not content:
        raise HTTPException(400, "媒体文件内容为空")
    folder, stem, is_image = _media_location(storage_key)
    if not overwrite:
        existing = _find_media_file(folder, stem)
        if existing is not None:
            if existing.stat().st_size != len(content) or existing.read_bytes() != content:
                raise HTTPException(409, "同名本地媒体与导入内容不一致，原文件未被覆盖")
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
    # 编码在锁外完成，原图与缩略图在同一次写入中替换，避免删除后又写回旧缩略图。
    width, height, thumbnail = _image_meta_and_thumbnail(content) if is_image else (0, 0, None)
    with _MEDIA_LOCK:
        if not overwrite and _find_media_file(folder, stem) is not None:
            raise HTTPException(409, "媒体已在其他窗口写入，请重试导入")
        _write_bytes_atomic(target, content)
        for old_ext in COMMON_EXTENSIONS:
            old = folder / f"{stem}{old_ext}"
            if old != target and old.is_file():
                old.unlink(missing_ok=True)
        if is_image:
            _replace_thumbnail(stem, thumbnail)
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
    with _MEDIA_LOCK:
        orig = _find_media_file(folder, stem)
        thumb = THUMBNAILS_DIR / f"{stem}.webp"
        if orig is None:
            thumb.unlink(missing_ok=True)
            raise HTTPException(404, "图片不存在")
        if not thumb.is_file() or thumb.stat().st_mtime_ns < orig.stat().st_mtime_ns:
            _, _, content = _image_meta_and_thumbnail(orig.read_bytes())
            _replace_thumbnail(stem, content)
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
        if stem not in stems and _find_media_file(folder, stem) is None:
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


def _protected_history_keys() -> set[str]:
    if not workspace_status()["migrated"]:
        raise HTTPException(409, "工作区迁移未完成，已暂停删除和清理")
    keep = set()
    for batch in kv_get_all("generation_media_keep")["items"].values():
        if not isinstance(batch, list) or not batch or not all(isinstance(key, str) and LEGACY_KEY_RE.fullmatch(key) and ".." not in key for key in batch):
            raise HTTPException(503, "媒体保护表异常，已暂停操作")
        keep.update(batch)
    return keep


def cleanup_media(kind: str, keep_keys: list[str]) -> int:
    # 标签页只知道自己的草稿，最终以磁盘上所有项目和记录的引用并集为准。
    keep = _protected_history_keys().union(keep_keys)
    for store, field in (("asset_store", "assets"), ("gallery_store", "items")):
        snapshot = get_state(store)
        if snapshot["exists"]:
            items = json.loads(snapshot["value"])["state"][field]
            keep.update(workspace_db.media_keys(items))

    moved = 0
    cutoff = time.time() - 86400
    folders = (IMAGES_DIR,) if kind == "image" else (VIDEOS_DIR, AUDIO_DIR, FILES_DIR)
    with workspace_db.connection(write=True) as db, _MEDIA_LOCK:
        for (keys,) in db.execute("SELECT media FROM items"):
            keep.update(json.loads(keys))
        keep.update(key for (key,) in db.execute("SELECT key FROM kept_media"))
        protected = {_media_location(key)[:2] for key in keep}
        for folder in folders:
            if not folder.is_dir():
                continue
            for path in folder.iterdir():
                if path.name.startswith(".") or not path.is_file() or (folder, path.stem) in protected or path.stat().st_mtime > cutoff:
                    continue
                # 原件只移入隔离目录，其他窗口的草稿或撤销操作再次访问时可以取回。
                target = RECYCLE_DIR / folder.name / path.name
                if target.exists():
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                path.rename(target)
                if folder == IMAGES_DIR:
                    (THUMBNAILS_DIR / f"{path.stem}.webp").unlink(missing_ok=True)
                moved += 1
    return moved


def _safe_state_name(name: str) -> str:
    clean = str(name or "").strip()
    if clean.startswith("infinite-canvas:"):
        clean = clean[len("infinite-canvas:"):]
    clean = clean.replace(":", "_")
    if not clean or clean in {".", "..", "_workspace_meta"} or ".." in clean or not SAFE_NAME_RE.fullmatch(clean):
        raise HTTPException(400, "无效的状态存储名称")
    return clean


def _state_file(name: str) -> Path:
    key = _safe_state_name(name)
    if key.lower() in workspace_db.HISTORY or (key.lower() == workspace_db.CANVAS and key != workspace_db.CANVAS):
        raise HTTPException(409, "请使用项目或生成记录接口")
    return STATE_DIR / f"{key}.json"


def get_state(name: str, with_revision: bool = False) -> dict[str, object]:
    path = _state_file(name)
    if path.stem == workspace_db.CANVAS:
        return workspace_db.canvas_snapshot()
    with _lock_for(f"state:{path.name}"):
        try:
            raw = path.read_text(encoding="utf-8")
            data = json.loads(raw)
            field = {"asset_store": "assets", "gallery_store": "items"}.get(path.stem)
            if field and not isinstance(data["state"][field], list):
                raise ValueError("invalid list")
        except FileNotFoundError:
            return {"exists": False, "value": None, "revision": ""}
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise HTTPException(503, "无法读取工作区状态，已暂停保存和清理") from exc
        result = {"exists": True, "value": data["__raw__"] if isinstance(data, dict) and set(data) == {"__raw__"} else raw}
        if with_revision:
            result["revision"] = hashlib.sha256(raw.encode()).hexdigest()
        return result


def set_state(name: str, value: str, expected_revision: str | None = None) -> dict[str, object]:
    path = _state_file(name)
    if path.stem == workspace_db.CANVAS:
        return workspace_db.replace_canvases(value, expected_revision)
    with _lock_for(f"state:{path.name}"):
        if expected_revision is not None or path.stem in {"asset_store", "gallery_store"}:
            try:
                revision = hashlib.sha256(path.read_text(encoding="utf-8").encode()).hexdigest()
            except FileNotFoundError:
                revision = ""
            if revision != expected_revision:
                raise HTTPException(409, "工作区已有变化，已阻止覆盖。请刷新核对")
        try:
            parsed = json.loads(value)
        except ValueError:
            parsed = {"__raw__": value}
        field = {"asset_store": "assets", "gallery_store": "items"}.get(path.stem)
        if field and (not isinstance(parsed, dict) or not isinstance(parsed.get("state"), dict) or not isinstance(parsed["state"].get(field), list)):
            raise HTTPException(422, "工作区状态不完整，已取消写入")
        raw = workspace_db.encode(parsed)
        _write_bytes_atomic(path, raw.encode())
        return {"saved": True, "revision": hashlib.sha256(raw.encode()).hexdigest()}


def remove_state(name: str) -> dict[str, object]:
    path = _state_file(name)
    if path.stem in {workspace_db.CANVAS, *workspace_db.HISTORY}:
        raise HTTPException(409, "请按项目或记录操作")
    with _lock_for(f"state:{path.name}"):
        path.unlink(missing_ok=True)
    return {"removed": True}


def _kv_file(store: str) -> Path:
    key = _safe_state_name(store)
    if key.lower() in {workspace_db.CANVAS, *workspace_db.HISTORY, "asset_store", "gallery_store"}:
        raise HTTPException(409, "请使用工作区专用接口")
    return STATE_DIR / f"{key}.json"


def _read_kv_items(path: Path) -> dict[str, object]:
    data = _read_json(path, {"items": {}})
    if not isinstance(data, dict) or not isinstance(data.get("items"), dict):
        raise HTTPException(503, "本地记录格式异常，已暂停操作")
    return data["items"]


def kv_get_all(store: str) -> dict[str, object]:
    if store in workspace_db.HISTORY:
        return workspace_db.history_all(store)
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        return {"items": _read_kv_items(path)}


def kv_get_item(store: str, key: str) -> dict[str, object]:
    if store in workspace_db.HISTORY:
        return workspace_db.history_item(store, key)
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        items = _read_kv_items(path)
        if key not in items:
            return {"exists": False, "value": None}
        return {"exists": True, "value": items[key]}


def kv_set_item(store: str, key: str, value: object, expected_revision: str | None = None) -> dict[str, object]:
    if store in workspace_db.HISTORY:
        return workspace_db.save_history(store, key, value, expected_revision)
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        items = _read_kv_items(path)
        items[str(key)] = value
        _write_json_atomic(path, {"items": items})
    return {"saved": True}


def kv_remove_items(store: str, keys: list[str]) -> dict[str, object]:
    if store in workspace_db.HISTORY:
        _protected_history_keys()
        return workspace_db.remove_history(store, keys)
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
    if store in workspace_db.HISTORY:
        raise HTTPException(409, "请按生成记录操作")
    path = _kv_file(store)
    with _lock_for(f"kv:{path.name}"):
        _write_json_atomic(path, {"items": {}})
    return {"cleared": True}


def kv_replace(store: str, items: dict[str, object], expected_revision: str | None = None) -> dict[str, object]:
    if store in workspace_db.HISTORY:
        return workspace_db.replace_history(store, items, expected_revision)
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
    has_state = workspace_db.has_data() or (STATE_DIR.is_dir() and any(
        path.is_file() and path.suffix == ".json" and path != META_FILE and not path.name.startswith(".") and _state_file_has_data(path)
        for path in STATE_DIR.iterdir() if path.stem not in {workspace_db.CANVAS, *workspace_db.HISTORY}
    ))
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
        ("recycle", "暂存的未引用媒体", RECYCLE_DIR),
    ]
    stores = []
    total_bytes = 0
    for key, label, folder in categories:
        records = 0
        size = 0
        if folder.is_dir():
            for path in (folder.rglob("*") if folder == RECYCLE_DIR else folder.iterdir()):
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
