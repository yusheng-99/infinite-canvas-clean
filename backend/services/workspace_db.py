"""Local project and generation records. Media stays in the workspace directories."""
from __future__ import annotations

import json
import math
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote
from uuid import uuid4

from fastapi import HTTPException

from services.config import DATA_DIR

STATE_DIR = DATA_DIR / "workspace" / "state"
DATABASE = STATE_DIR / "workspace.sqlite3"
CANVAS = "canvas_store"
IMAGES = "image_generation_logs"
VIDEOS = "video_generation_logs"
HISTORY = {IMAGES, VIDEOS}
MEDIA_KEY = re.compile(r"(?:image|video|audio|file|video-reference|audio-reference):[\w.:-]+")
MEDIA_URL = re.compile(r"/api/internal/storage/(?:media|thumbnail)/([^?#]+)")


def encode(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def media_keys(value) -> set[str]:
    keys = set()

    def visit(item, reference=False):
        if isinstance(item, dict):
            if item.get("storageKey"):
                key = item["storageKey"]
                if not isinstance(key, str) or not re.fullmatch(r"[\w.-]+:[\w.:-]+", key) or ".." in key:
                    raise HTTPException(409, "存在异常媒体引用，已暂停操作")
                keys.add(key)
            for name, child in item.items():
                visit(child, name == "references")
        elif isinstance(item, list):
            for child in item:
                visit(child, reference)
        elif isinstance(item, str):
            if match := MEDIA_URL.match(item):
                keys.add(unquote(match[1]))
            elif reference and MEDIA_KEY.fullmatch(item):
                keys.add(item)

    visit(value)
    return keys


def _millis(value) -> int:
    if isinstance(value, (int, float)):
        return int(value)
    try:
        return int(datetime.fromisoformat(str(value)).timestamp() * 1000)
    except (TypeError, ValueError, OverflowError):
        return 0


def _canvas_summary(project: dict) -> dict:
    covers = []
    seen = set()
    for node in project["nodes"]:
        meta = node.get("metadata") or {}
        kind = node.get("type")
        key = meta.get("storageKey")
        content = meta.get("content") or ""
        if kind not in ("image", "video", "text") or not (key or content):
            continue
        sample = key or content
        if sample in seen or sum(c["type"] == kind for c in covers) >= (3 if kind == "image" else 1):
            continue
        seen.add(sample)
        covers.append({"type": kind, "metadata": {"storageKey": key, "content": "" if key else content[:128] if kind == "text" else content}})
    return {
        "id": project["id"], "title": project["title"], "createdAt": project["createdAt"],
        "updatedAt": project["updatedAt"], "nodeCount": len(project["nodes"]),
        "connectionCount": len(project["connections"]), "covers": covers,
    }


def _index_images(db, bucket, item):
    owner = item["id"]
    db.execute("DELETE FROM images WHERE bucket=? AND owner=?", (bucket, owner))
    if bucket == VIDEOS or "deletedAt" in item:
        return
    canvas = bucket == CANVAS
    label = f"画布 · {item['title']}" if canvas else "生图工作台"
    for index, entry in enumerate(item["nodes"] if canvas else item.get("images") or []):
        meta = (entry.get("metadata") or {}) if canvas else entry
        if canvas and (entry.get("type") != "image" or not meta.get("content") or not (meta.get("generationType") or meta.get("model"))):
            continue
        key = meta.get("storageKey")
        url = meta.get("content" if canvas else "dataUrl") or ""
        if not (key or url):
            continue
        prompt = (meta.get("prompt") or entry.get("title")) if canvas else (item.get("prompt") or item.get("title"))
        source = "canvas" if canvas else "workbench"
        created = _millis(meta.get("generatedAt") if canvas else item.get("createdAt"))
        image = {
            "id": f"{source}:{owner}:{entry.get('id') or index}", "projectId": owner if canvas else None,
            "source": source, "sourceLabel": label, "createdAt": created, "prompt": prompt or "生成图片",
            "url": "" if key else url, "storageKey": key, "model": (meta if canvas else item).get("model") or "",
            "width": meta.get("naturalWidth") or entry.get("width") or 0,
            "height": meta.get("naturalHeight") or entry.get("height") or 0,
            "bytes": meta.get("bytes") or 0, "mimeType": meta.get("mimeType") or "image/png",
        }
        db.execute("INSERT INTO images VALUES (?,?,?,?,?)", (bucket, owner, key or url, created, encode(image)))


def _task_rows(bucket, item):
    if "deletedAt" in item:
        return
    canvas = bucket == CANVAS
    for entry in item["nodes"] if canvas else [item]:
        meta = (entry.get("metadata") or {}) if canvas else entry
        kind = entry.get("type") if canvas else "image" if bucket == IMAGES else "video"
        status = meta.get("status")
        if canvas:
            if kind not in ("image", "video", "audio", "text") or meta.get("isBatchRoot"):
                continue
            if status not in ("loading", "success", "error"):
                if not (meta.get("videoTask") or meta.get("imageTask")):
                    continue
                status = "error"
            if not (meta.get("imageTask") or meta.get("videoTask") or meta.get("generationType")
                    or (meta.get("model") and (meta.get("content") or status != "success"))):
                continue
        images = bucket == IMAGES
        tasks = meta["tasks"] if images and isinstance(meta.get("tasks"), dict) else {}
        failures = meta["failures"] if images and isinstance(meta.get("failures"), dict) else {}
        image_tasks = tasks.values() if images else [meta.get("imageTask")]
        ids = [key for task in image_tasks if isinstance(task, dict) and task.get("source") == "adobe"
               for key in task.get("ids") or [] if isinstance(key, str) and key]
        video = meta.get("videoTask" if canvas else "task")
        can_query = bool(ids or (isinstance(video, dict) and video.get("id") and video.get("provider") != "builtin"))
        failed = status in ("失败", "error") or (images and (meta.get("failCount") or failures or tasks))
        state = "running" if status in ("生成中", "loading") else "failed" if failed else "success"
        total = (meta.get("imageCount") or len(meta.get("images") or []) or 1) if images else 1
        completed = len(meta.get("images") or []) if images else int(state == "success")
        error = meta.get("errorDetails" if canvas else "error") or meta.get("retryMessage")
        if images and isinstance(meta.get("taskMessages"), dict):
            error = next(iter(meta["taskMessages"].values()), error)
        created = meta.get("generationStartedAt") or meta.get("generatedAt") or item.get("createdAt")
        yield {
            "source": "canvas" if canvas else kind, "kind": kind, "id": item["id"],
            "nodeId": entry["id"] if canvas else None, "projectTitle": item["title"] if canvas else "",
            "title": str(meta.get("prompt") or entry.get("title") or "未命名任务")[:120],
            "model": str(meta.get("model") or "")[:160], "createdAt": _millis(created),
            "status": state, "completed": completed, "total": total, "canQuery": can_query and state != "success",
            "error": str(error or "")[:300] if state != "success" else "",
            "failure": str(next(iter(failures.values()), ""))[:32],
            "imageIds": ids,
        }


def _index_tasks(db, bucket, item):
    db.execute("DELETE FROM generation_tasks WHERE bucket=? AND owner=?", (bucket, item["id"]))
    db.executemany("INSERT INTO generation_tasks VALUES (?,?,?,?,?)", (
        (bucket, item["id"], task["status"], task["createdAt"], encode(task)) for task in _task_rows(bucket, item)
    ))


def _put(db, bucket, key, value):
    if not isinstance(value, dict) or not isinstance(key, str) or not key or value.get("id") != key:
        raise HTTPException(422, "画布或生成记录的编号无效")
    revision = uuid4().hex
    summary = None
    if bucket == CANVAS and "deletedAt" not in value:
        if not (isinstance(value.get("nodes"), list) and isinstance(value.get("connections"), list)
                and all(isinstance(value.get(k), str) for k in ("title", "createdAt", "updatedAt"))
                and all(isinstance(node, dict) and isinstance(node.get("id"), str)
                        and isinstance(node.get("metadata") or {}, dict) for node in value["nodes"])):
            raise HTTPException(422, "画布结构不完整")
        for node in value["nodes"]:
            meta = node.get("metadata")
            if node.get("type") == "image" and meta and meta.get("content") and not meta.get("generatedAt"):
                meta["generatedAt"] = _millis(value["updatedAt"])
        summary = {**_canvas_summary(value), "revision": revision}
    db.execute("INSERT OR REPLACE INTO items VALUES (?,?,?,?,?,?,?)", (
        bucket, key, revision, _millis(value.get("createdAt")), encode(value),
        encode(summary) if summary else None, encode(sorted(media_keys(value))),
    ))
    _index_images(db, bucket, value)
    _index_tasks(db, bucket, value)
    db.execute("INSERT OR REPLACE INTO versions VALUES (?,?)", (bucket, revision))
    return summary


def _load_canvas(db, snapshot, *, merge=False):
    state = snapshot["state"]
    projects, deleted = state["projects"], state.get("deletedProjects", [])
    if not isinstance(projects, list) or not isinstance(deleted, list):
        raise ValueError("invalid canvas list")
    existing = {}
    if merge:
        existing = {key: json.loads(body) for key, body in db.execute("SELECT id,body FROM items WHERE bucket=?", (CANVAS,))}
    ids = set()
    for project in projects:
        if project["id"] in ids or "deletedAt" in project:
            raise ValueError("invalid canvas")
        if existing.get(project["id"]) != project:
            _put(db, CANVAS, project["id"], project)
        ids.add(project["id"])
    for tombstone in deleted:
        if not tombstone.get("deletedAt") or tombstone["id"] in ids:
            raise ValueError("invalid deletion marker")
        if existing.get(tombstone["id"]) != tombstone:
            _put(db, CANVAS, tombstone["id"], tombstone)
        ids.add(tombstone["id"])
    if existing.keys() - ids:
        raise HTTPException(409, "同步清单缺少已有项目或删除标记，已取消替换")


def _initialize(db):
    db.execute("BEGIN IMMEDIATE")
    version = db.execute("PRAGMA user_version").fetchone()[0]
    if version < 2:
        db.execute("CREATE TABLE generation_tasks (bucket TEXT, owner TEXT, status TEXT, created INTEGER, body TEXT)")
        db.execute("CREATE INDEX owner_tasks ON generation_tasks(bucket, owner)")
        db.execute("CREATE INDEX recent_tasks ON generation_tasks(status, created DESC)")
        if not version:
            _create_workspace(db)
        else:
            # 只建可重算的任务摘要，不重写项目、历史、版本号或原始 JSON。
            for bucket, body in db.execute("SELECT bucket,body FROM items"):
                _index_tasks(db, bucket, json.loads(body))
        db.execute("PRAGMA user_version=2")
    db.commit()


def _create_workspace(db):
    db.execute("""CREATE TABLE items (
        bucket TEXT, id TEXT, revision TEXT NOT NULL, created INTEGER NOT NULL,
        body TEXT NOT NULL, summary TEXT, media TEXT NOT NULL, PRIMARY KEY(bucket,id))""")
    db.execute("CREATE INDEX recent ON items(bucket,created DESC,id DESC)")
    db.execute("CREATE TABLE versions (bucket TEXT PRIMARY KEY, revision TEXT NOT NULL)")
    db.execute("CREATE TABLE images (bucket TEXT, owner TEXT, media_id TEXT, created INTEGER, body TEXT)")
    db.execute("CREATE INDEX owner_images ON images(bucket,owner)")
    db.execute("CREATE TABLE kept_media (key TEXT PRIMARY KEY)")
    for bucket in (CANVAS, IMAGES, VIDEOS):
        try:
            raw = (STATE_DIR / f"{bucket}.json").read_text(encoding="utf-8")
        except FileNotFoundError:
            continue
        try:
            data = json.loads(raw)
            if bucket == CANVAS:
                _load_canvas(db, data)
            else:
                for key, record in data["items"].items():
                    _put(db, bucket, key, record)
        except (ValueError, TypeError, AttributeError, KeyError, HTTPException) as exc:
            raise HTTPException(503, f"{bucket}.json 读取异常，首次导入已回滚。请核对原文件后重试") from exc


@contextmanager
def connection(*, write=False):
    try:
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(DATABASE, timeout=15)) as db, db:
            if db.execute("PRAGMA user_version").fetchone()[0] < 2:
                _initialize(db)
            db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
            yield db
    except (OSError, sqlite3.Error) as exc:
        raise HTTPException(503, "工作区数据库读写失败，已暂停操作，请检查磁盘后重试") from exc


def version(db, bucket):
    row = db.execute("SELECT revision FROM versions WHERE bucket=?", (bucket,)).fetchone()
    return row[0] if row else ""


def has_data():
    with connection() as db:
        return bool(db.execute("SELECT 1 FROM items LIMIT 1").fetchone())


def list_canvases():
    with connection() as db:
        rows = db.execute("SELECT summary FROM items WHERE bucket=? AND summary IS NOT NULL ORDER BY created DESC", (CANVAS,))
        return {"projects": [json.loads(row[0]) for row in rows]}


def get_canvas(key):
    with connection() as db:
        row = db.execute("SELECT body,summary FROM items WHERE bucket=? AND id=? AND summary IS NOT NULL", (CANVAS, key)).fetchone()
        if not row:
            raise HTTPException(404, "未找到画布，请返回画布列表")
        return {"project": json.loads(row[0]), "summary": json.loads(row[1])}


def write_canvases(changes):
    if not isinstance(changes, list) or not changes:
        raise HTTPException(400, "缺少画布变更")
    with connection(write=True) as db:
        summaries = []
        for change in changes:
            if isinstance(change, dict) and set(change) == {"id", "viewport"}:
                view = change["viewport"]
                if (not isinstance(change["id"], str) or not isinstance(view, dict) or set(view) != {"x", "y", "k"}
                        or not all(type(n) in (float, int) and math.isfinite(n) for n in view.values()) or view["k"] <= 0):
                    raise HTTPException(422, "无效的视口参数")
                # 视口单独更新，不覆盖节点，不改变内容版本和最近创作时间。
                result = db.execute("""UPDATE items SET body=json_set(body, '$.viewport', json(?))
                    WHERE bucket=? AND id=? AND summary IS NOT NULL""", (encode(view), CANVAS, change["id"]))
                if not result.rowcount:
                    raise HTTPException(409, "画布已删除，请将本地修改另存为副本")
                continue
            if not isinstance(change, dict) or "expected_revision" not in change:
                raise HTTPException(400, "缺少画布版本")
            value = change.get("project")
            if not isinstance(value, dict) or not isinstance(value.get("id"), str):
                raise HTTPException(400, "无效的画布")
            key = value["id"]
            row = db.execute("SELECT revision,body,summary FROM items WHERE bucket=? AND id=?", (CANVAS, key)).fetchone()
            if (row[0] if row else None) != change["expected_revision"]:
                if row and json.loads(row[1]) == value:
                    if row[2]:
                        summaries.append(json.loads(row[2]))
                    continue
                raise HTTPException(409, "画布已有变化，已阻止覆盖。请将本地修改另存为副本")
            if "deletedAt" in value and (not row or not value.get("deletedAt")):
                raise HTTPException(409, "无法确认待删除的画布")
            summary = _put(db, CANVAS, key, value)
            if summary:
                summaries.append(summary)
        return {"saved": True, "projects": summaries}


def canvas_snapshot():
    with connection() as db:
        projects, deleted = [], []
        for body, summary in db.execute("SELECT body,summary FROM items WHERE bucket=? ORDER BY created DESC", (CANVAS,)):
            (projects if summary else deleted).append(json.loads(body))
        value = {"state": {"projects": projects, "deletedProjects": deleted}, "version": 0}
        return {"exists": True, "value": encode(value), "revision": version(db, CANVAS)}


def _clear(db, bucket, expected):
    if version(db, bucket) != expected:
        raise HTTPException(409, "工作区已有变化，请刷新后再同步")
    db.execute("DELETE FROM items WHERE bucket=?", (bucket,))
    db.execute("DELETE FROM images WHERE bucket=?", (bucket,))
    db.execute("DELETE FROM generation_tasks WHERE bucket=?", (bucket,))
    db.execute("INSERT OR REPLACE INTO versions VALUES (?,?)", (bucket, uuid4().hex))


def replace_canvases(value, expected):
    with connection(write=True) as db:
        if version(db, CANVAS) != expected:
            raise HTTPException(409, "画布已有变化，请刷新后再同步")
        try:
            _load_canvas(db, json.loads(value), merge=True)
        except (ValueError, TypeError, AttributeError, KeyError) as exc:
            raise HTTPException(422, "画布数据无效，未覆盖工作区") from exc
        return {"saved": True, "revision": version(db, CANVAS)}


def history_page(bucket, page, size, query, pending, ids_only):
    if bucket not in HISTORY:
        raise HTTPException(400, "无效的生成记录类型")
    where = "bucket=?"
    params = [bucket]
    if query.strip():
        where += " AND (instr(lower(body->>'title'),?) OR instr(lower(body->>'prompt'),?))"
        params += [query.strip().lower()] * 2
    if pending:
        where += " AND body->>'status'='生成中'"
    order = " ORDER BY created DESC,id DESC"
    with connection() as db:
        if ids_only:
            return {"ids": [r[0] for r in db.execute(f"SELECT id FROM items WHERE {where}", params)]}
        count = db.execute(f"SELECT count(*) FROM items WHERE {where}", params).fetchone()[0]
        rows = db.execute(f"SELECT body FROM items WHERE {where}{order} LIMIT ? OFFSET ?", (*params, size, (page-1)*size))
        return {"items": [json.loads(r[0]) for r in rows], "total": count}


def task_page(page, size, status, query=""):
    where = "1"
    params = []
    if query.strip():
        where = "(instr(lower(body->>'title'),?) OR instr(lower(body->>'projectTitle'),?) OR instr(lower(body->>'model'),?))"
        params = [query.strip().lower()] * 3
    with connection() as db:
        counts = dict(db.execute(f"SELECT status,count(*) FROM generation_tasks WHERE {where} GROUP BY status", params))
        if status:
            where += " AND status=?"
            params.append(status)
        rows = db.execute(f"""SELECT body FROM generation_tasks WHERE {where}
            ORDER BY (status='running') DESC, created DESC, bucket, owner, rowid LIMIT ? OFFSET ?""",
            (*params, size, (page - 1) * size))
        return {"items": [json.loads(row[0]) for row in rows], "counts": counts}


def generated_images(limit):
    with connection() as db:
        rows = db.execute("""WITH ranked AS (
            SELECT body,created,media_id,row_number() OVER (PARTITION BY media_id ORDER BY bucket DESC,created DESC,owner,rowid) AS rank
            FROM images)
            SELECT body,count(*) OVER () FROM ranked WHERE rank=1 ORDER BY created DESC,media_id LIMIT ?""", (limit or -1,)).fetchall()
        return {"items": [json.loads(r[0]) for r in rows], "total": rows[0][1] if rows else 0}


def history_all(bucket):
    with connection() as db:
        rows = db.execute("SELECT id,body FROM items WHERE bucket=?", (bucket,))
        return {"items": {k: json.loads(v) for k, v in rows}, "revision": version(db, bucket)}


def history_item(bucket, key):
    with connection() as db:
        row = db.execute("SELECT body FROM items WHERE bucket=? AND id=?", (bucket, key)).fetchone()
        return {"exists": bool(row), "value": json.loads(row[0]) if row else None}


def save_history(bucket, key, value, expected):
    with connection(write=True) as db:
        row = db.execute("SELECT body FROM items WHERE bucket=? AND id=?", (bucket, key)).fetchone()
        actual = (json.loads(row[0]).get("revision") or "") if row else None
        if actual != expected:
            raise HTTPException(409, "记录已变化，未提交重复任务")
        _put(db, bucket, key, value)
        return {"saved": True}


def remove_history(bucket, keys):
    with connection(write=True) as db:
        for key in set(keys):
            row = db.execute("SELECT media FROM items WHERE bucket=? AND id=?", (bucket, key)).fetchone()
            if not row:
                raise HTTPException(409, "记录已变化，请刷新后再试")
            db.executemany("INSERT OR IGNORE INTO kept_media VALUES (?)", [(k,) for k in json.loads(row[0])])
            db.execute("DELETE FROM images WHERE bucket=? AND owner=?", (bucket, key))
            db.execute("DELETE FROM generation_tasks WHERE bucket=? AND owner=?", (bucket, key))
            db.execute("DELETE FROM items WHERE bucket=? AND id=?", (bucket, key))
        db.execute("INSERT OR REPLACE INTO versions VALUES (?,?)", (bucket, uuid4().hex))
        return {"removed": True}


def replace_history(bucket, items, expected):
    with connection(write=True) as db:
        _clear(db, bucket, expected)
        for key, value in items.items():
            _put(db, bucket, key, value)
        return {"saved": True}
