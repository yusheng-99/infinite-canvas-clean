from __future__ import annotations

import json
import hashlib
import threading
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

from services.account_service import account_service
from services.config import DATA_DIR, config
from services.content_filter import request_text
from services.log_service import LOG_TYPE_CALL, log_service
from services.firefly_backend_api import FireflyError, generate_image
from services.firefly_web import firefly_web

TASK_STATUS_QUEUED = "queued"
TASK_STATUS_RUNNING = "running"
TASK_STATUS_SUCCESS = "success"
TASK_STATUS_ERROR = "error"
TASK_STATUS_INTERRUPTED = "interrupted"
TERMINAL_STATUSES = {TASK_STATUS_SUCCESS, TASK_STATUS_ERROR}
UNFINISHED_STATUSES = {TASK_STATUS_QUEUED, TASK_STATUS_RUNNING}
RETIRED_CHANNEL_MESSAGE = "原内置渠道已移除，无法继续未完成的任务"


def _now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _timestamp(value: object) -> float:
    if not isinstance(value, str) or not value.strip():
        return 0.0
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(value[:26], fmt).timestamp()
        except ValueError:
            continue
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except Exception:
        return 0.0


def _clean(value: object, default: str = "") -> str:
    return str(value or default).strip()


def _owner_id(identity: dict[str, object]) -> str:
    return _clean(identity.get("id")) or "anonymous"


def _task_key(owner_id: str, task_id: str) -> str:
    return f"{owner_id}:{task_id}"


def _collect_image_urls(data: list[Any]) -> list[str]:
    urls: list[str] = []
    for item in data:
        if isinstance(item, dict):
            url = item.get("url")
            if isinstance(url, str) and url:
                urls.append(url)
    return urls


def _is_retired_task(task: dict[str, Any]) -> bool:
    return (task.get("upstream") or {}).get("provider") != "firefly"


def _can_resume(task: dict) -> bool:
    return not _is_retired_task(task) and bool(task["upstream"].get("result_url"))


def _public_task(task: dict[str, Any]) -> dict[str, Any]:
    item = {
        "id": task.get("id"),
        "status": task.get("status"),
        "mode": task.get("mode"),
        "model": task.get("model"),
        "size": task.get("size"),
        "resolution": task.get("resolution"),
        "quality": task.get("quality"),
        "created_at": task.get("created_at"),
        "updated_at": task.get("updated_at"),
    }
    retired = _is_retired_task(task)
    item["resumable"] = item["status"] == TASK_STATUS_INTERRUPTED and _can_resume(task)
    if task.get("error_code"):
        item["error_code"] = task["error_code"]
    if task.get("error_status"):
        item["error_status"] = task["error_status"]
    if task.get("retryable"):
        item["retryable"] = True
        item["retry_after"] = task.get("retry_after", 0)
    if task.get("data") is not None:
        item["data"] = task.get("data")
    if task.get("usage") is not None:
        item["usage"] = task.get("usage")
    if task.get("error"):
        item["error"] = task.get("error")
    if task.get("progress"):
        item["progress"] = task.get("progress")
    if task.get("duration_ms") is not None:
        item["duration_ms"] = task.get("duration_ms")
    if task.get("status") in (TASK_STATUS_RUNNING, TASK_STATUS_QUEUED):
        if task.get("status") == TASK_STATUS_RUNNING:
            base_ts = task.get("started_ts")
        else:
            # QUEUED 状态从 created_ts 开始计时（排队等待中）
            base_ts = task.get("created_ts") or task.get("updated_ts")
        if base_ts:
            item["elapsed_secs"] = round(time.time() - base_ts, 1)
    if retired and item["status"] not in TERMINAL_STATUSES:
        item.update(status=TASK_STATUS_ERROR, error=RETIRED_CHANNEL_MESSAGE, error_code="builtin_source_removed")
        item.pop("elapsed_secs", None)
    return item


class ImageTaskService:
    def __init__(
        self,
        path: Path,
        *,
        retention_days_getter: Callable[[], int] | None = None,
    ):
        self.path = path
        self.retention_days_getter = retention_days_getter or (lambda: config.image_retention_days)
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._workers: set[threading.Thread] = set()
        self._tasks: dict[str, dict[str, Any]] = {}
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            self._tasks = self._load_locked()
            changed = self._recover_unfinished_locked()
            changed = self._cleanup_locked() or changed
            if changed:
                self._save_locked()

    def _start_worker(self, target, args, name):
        def run():
            try:
                target(*args)
            finally:
                with self._lock:
                    self._workers.discard(threading.current_thread())
        thread = threading.Thread(target=run, name=name, daemon=True)
        with self._lock:
            self._workers.add(thread)
        thread.start()

    def start(self):
        self._stop_event.clear()
        for task in list(self._tasks.values()):
            if task["status"] == TASK_STATUS_INTERRUPTED and _can_resume(task):
                self.resume_poll({"id": task["owner_id"]}, task["id"])

    def stop(self):
        self._stop_event.set()
        for thread in list(self._workers):
            thread.join(timeout=1)

    def list_tasks(self, identity: dict[str, object], task_ids: list[str]) -> dict[str, Any]:
        owner = _owner_id(identity)
        requested_ids = [_clean(task_id) for task_id in task_ids if _clean(task_id)]
        with self._lock:
            if self._cleanup_locked():
                self._save_locked()
            items = []
            missing_ids = []
            for task_id in requested_ids:
                task = self._tasks.get(_task_key(owner, task_id))
                if task is None:
                    missing_ids.append(task_id)
                else:
                    items.append(_public_task(task))
            if not requested_ids:
                items = [
                    _public_task(task)
                    for task in self._tasks.values()
                    if task.get("owner_id") == owner
                ]
                items.sort(key=lambda item: str(item.get("updated_at") or ""), reverse=True)
                items = items[:200]
                missing_ids = []
            return {"items": items, "missing_ids": missing_ids}

    def submit_image(self, identity: dict, client_task_id: str, payload: dict) -> dict:
        task_id = _clean(client_task_id)
        owner = _owner_id(identity)
        key = _task_key(owner, task_id)
        now = _now_iso()
        mode = "edit" if payload.get("images") else "generate"
        fingerprint_values = {**payload, "images": [hashlib.sha256(data).hexdigest() for data, _, _ in payload["images"]]}
        fingerprint = hashlib.sha256(json.dumps(fingerprint_values, sort_keys=True).encode()).hexdigest()
        if self._stop_event.is_set():
            raise ValueError("服务正在停止，请稍后查询原任务")
        with self._lock:
            cleaned = self._cleanup_locked()
            task = self._tasks.get(key)
            if task is not None:
                if task.get("fingerprint") and task["fingerprint"] != fingerprint:
                    raise ValueError("同一任务 ID 的生成参数不同，请查询原任务")
                if cleaned:
                    self._save_locked()
                return _public_task(task)
            task = {
                "id": task_id,
                "owner_id": owner,
                "fingerprint": fingerprint,
                "status": TASK_STATUS_QUEUED,
                "mode": mode,
                "model": payload["model"],
                "upstream": {"provider": "firefly", "web": config.firefly_web},
                "size": _clean(payload.get("size")),
                "resolution": payload.get("resolution"),
                "quality": _clean(payload.get("quality"), "auto"),
                "created_at": now,
                "updated_at": now,
                "created_ts": time.time(),
            }
            self._tasks[key] = task
            self._save_locked()
            self._start_worker(self._run_task, (key, identity, payload), f"canvas-task-{task_id[:16]}")
            return _public_task(task)

    def _run_task(self, key: str, identity: dict, payload: dict) -> None:
        started = time.time()
        task = self._tasks[key]
        upstream = task["upstream"]

        def update(values: dict) -> None:
            self._update_task(key, upstream={**task["upstream"], **values})

        def start_web() -> None:
            self._update_task(key, status=TASK_STATUS_RUNNING, started_ts=time.time(),
                              upstream={**upstream, "phase": "web_submitting"})

        try:
            if upstream.get("web"):
                data = firefly_web.generate(payload, self._stop_event, start_web)
            else:
                with account_service.image_slot(upstream.get("account_ref", "")) as (account_id, account):
                    if self._stop_event.is_set():
                        raise FireflyError("服务已停止，任务未提交")
                    self._update_task(key, status=TASK_STATUS_RUNNING, started_ts=time.time(), error="", error_code="", error_status=None)
                    data = generate_image(account_id, account, payload, upstream.get("result_url"), update, self._stop_event)
            self._update_task(key, status=TASK_STATUS_SUCCESS, data=data, duration_ms=int((time.time() - started) * 1000))
            self._log_call(identity, task["mode"], task["model"], started, "调用完成",
                           request_preview=request_text(payload.get("prompt")), urls=_collect_image_urls(data), task_id=task["id"])
        except Exception as exc:
            # 未确认提交结果或已经受理的任务只能续查，不能当作失败重新提交。
            uncertain = bool(task["upstream"].get("phase")) and not getattr(exc, "definitive", False)
            retryable = not uncertain and isinstance(exc, FireflyError) and (exc.retryable or exc.status_code == 451)
            message = str(exc) if isinstance(exc, (FireflyError, ValueError)) else "Firefly 处理失败，请查看网页生成记录"
            self._update_task(key, status=TASK_STATUS_INTERRUPTED if uncertain else TASK_STATUS_ERROR,
                              error=message, error_code="submission_uncertain" if uncertain else "generation_failed",
                              retryable=retryable, retry_after=exc.retry_after if retryable else 0,
                              error_status=getattr(exc, "status_code", None), duration_ms=int((time.time() - started) * 1000))
            self._log_call(identity, task["mode"], task["model"], started, "调用失败", status="failed",
                           request_preview=request_text(payload.get("prompt")), error=message, task_id=task["id"])

    def _log_call(
        self,
        identity: dict[str, object],
        mode: str,
        model: str,
        started: float,
        suffix: str,
        *,
        request_preview: str = "",
        status: str = "success",
        error: str = "",
        urls: list[str] | None = None,
        task_id: str = "",
    ) -> None:
        endpoint = "/api/internal/images/edits" if mode == "edit" else "/api/internal/images/generations"
        summary_prefix = "图生图" if mode == "edit" else "文生图"
        detail = {
            "key_id": identity.get("id"),
            "key_name": identity.get("name"),
            "role": identity.get("role"),
            "endpoint": endpoint,
            "model": model,
            "started_at": datetime.fromtimestamp(started).strftime("%Y-%m-%d %H:%M:%S"),
            "ended_at": _now_iso(),
            "duration_ms": int((time.time() - started) * 1000),
            "status": status,
        }
        if request_preview:
            detail["request_text"] = request_preview
        if task_id:
            detail["task_id"] = task_id
        if error:
            detail["error"] = error
        if urls:
            detail["urls"] = list(dict.fromkeys(urls))
        try:
            log_service.add(LOG_TYPE_CALL, f"{summary_prefix}{suffix}", detail)
        except Exception:
            pass

    def _update_task(self, key: str, **updates: Any) -> None:
        with self._lock:
            task = self._tasks.get(key)
            if task is None:
                return
            task.update(updates)
            task["updated_at"] = _now_iso()
            task["updated_ts"] = time.time()
            self._save_locked()

    def _load_locked(self) -> dict[str, dict[str, Any]]:
        if not self.path.exists():
            return {}
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
        except Exception:
            return {}
        raw_items = raw.get("tasks") if isinstance(raw, dict) else raw
        if not isinstance(raw_items, list):
            return {}
        tasks: dict[str, dict[str, Any]] = {}
        for item in raw_items:
            if not isinstance(item, dict):
                continue
            task_id = _clean(item.get("id"))
            owner = _clean(item.get("owner_id"))
            if not task_id or not owner:
                continue
            status = _clean(item.get("status"))
            if status not in {TASK_STATUS_QUEUED, TASK_STATUS_RUNNING, TASK_STATUS_SUCCESS, TASK_STATUS_ERROR, TASK_STATUS_INTERRUPTED}:
                status = TASK_STATUS_ERROR
            task = {
                "id": task_id,
                "owner_id": owner,
                "status": status,
                "mode": item.get("mode") if item.get("mode") in {"edit", "video"} else "generate",
                "model": _clean(item.get("model")),
                "size": _clean(item.get("size")),
                "resolution": item.get("resolution"),
                "quality": _clean(item.get("quality"), "auto"),
                "created_at": _clean(item.get("created_at"), _now_iso()),
                "updated_at": _clean(item.get("updated_at"), _clean(item.get("created_at"), _now_iso())),
                "created_ts": item.get("created_ts"),
                "updated_ts": item.get("updated_ts"),
                "started_ts": item.get("started_ts"),
                "duration_ms": item.get("duration_ms"),
            }
            for field in ("upstream", "fingerprint", "error_code", "error_status", "retryable", "retry_after"):
                if field in item:
                    task[field] = item[field]
            data = item.get("data")
            if isinstance(data, list):
                task["data"] = data
            usage = item.get("usage")
            if isinstance(usage, dict):
                task["usage"] = usage
            error = _clean(item.get("error"))
            if error:
                task["error"] = error
            tasks[_task_key(owner, task_id)] = task
        return tasks

    def _save_locked(self) -> None:
        items = sorted(self._tasks.values(), key=lambda item: str(item.get("updated_at") or ""), reverse=True)
        tmp_path = self.path.with_suffix(self.path.suffix + ".tmp")
        tmp_path.write_text(json.dumps({"tasks": items}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        tmp_path.replace(self.path)

    def _recover_unfinished_locked(self) -> bool:
        changed = False
        for task in self._tasks.values():
            if not _is_retired_task(task) and task.get("status") in UNFINISHED_STATUSES:
                task["status"] = TASK_STATUS_INTERRUPTED
                task["error"] = "服务已重启；仅查询原任务，提交结果未确认时不会重新生成"
                task["updated_at"] = _now_iso()
                changed = True
        return changed

    def _cleanup_locked(self) -> bool:
        try:
            retention_days = max(1, int(self.retention_days_getter()))
        except Exception:
            retention_days = 30
        cutoff = time.time() - retention_days * 86400
        removed_keys = [
            key
            for key, task in self._tasks.items()
            if task.get("status") in TERMINAL_STATUSES and _timestamp(task.get("updated_at")) < cutoff
        ]
        for key in removed_keys:
            self._tasks.pop(key, None)
        return bool(removed_keys)

    def resume_poll(self, identity: dict, task_id: str) -> dict:
        key = _task_key(_owner_id(identity), _clean(task_id))
        with self._lock:
            task = self._tasks.get(key)
            if task is None:
                raise ValueError("任务不存在")
            if task["status"] != TASK_STATUS_INTERRUPTED:
                return _public_task(task)
            if not _can_resume(task):
                raise ValueError("没有可查询的 Firefly 任务，请核对网页生成记录")
            self._update_task(key, status=TASK_STATUS_RUNNING, error="")
            self._start_worker(self._run_task, (key, identity, {}), f"canvas-resume-{task_id[:16]}")
            return _public_task(task)


image_task_service = ImageTaskService(DATA_DIR / "image_tasks.json")
