from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

from fastapi import HTTPException

from services.config import DATA_DIR

LIBRARY = DATA_DIR / "pose-library"
ANGLES = ("正面", "斜侧", "侧面", "俯视", "仰视")
FILES = {
    "preview": ("thumbs", "jpg", "image/jpeg"),
    "original": ("img", "png", "image/png"),
    "depth-preview": ("thumbs/depth", "webp", "image/webp"),
    "depth": ("img/depth", "webp", "image/webp"),
}


@lru_cache(maxsize=1)
def _load_index(path: Path, modified: int) -> tuple[list[dict], set[str]]:
    groups = {}
    ids = set()
    rows = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(rows, list) or not rows:
        raise ValueError("动作索引为空或无效")
    for row in rows:
        if not all(isinstance(row[field], str) and row[field].strip() for field in ("体系", "姿势编号", "姿势名称", "分类", "角度")):
            raise ValueError("动作信息不完整")
        key = row["id"]
        if not re.fullmatch(r"[A-Za-z0-9_-]+", key) or key in ids:
            raise ValueError("动作编号无效或重复")
        ids.add(key)
        # 不同体系复用 P001 等编号，按体系与编号分组，不按名称合并。
        group = groups.setdefault((row["体系"], row["姿势编号"]), {
            "id": key.rsplit("_", 1)[0], "name": row["姿势名称"], "number": row["姿势编号"],
            "series": row["体系"], "category": row["分类"], "views": [],
        })
        if any(view["angle"] == row["角度"] for view in group["views"]):
            raise ValueError("动作角度重复")
        group["views"].append({"id": key, "angle": row["角度"]})
    for group in groups.values():
        group["views"].sort(key=lambda view: ANGLES.index(view["angle"]))
    return list(groups.values()), ids


def pose_index() -> tuple[list[dict], set[str]]:
    path = LIBRARY / "data" / "pose-zh.json"
    try:
        return _load_index(path, path.stat().st_mtime_ns)
    except FileNotFoundError:
        raise HTTPException(404, "未安装本地动作库，请检查后端数据目录中的 pose-library") from None
    except (OSError, ValueError, KeyError, TypeError):
        raise HTTPException(503, "本地动作库索引不可用，请检查 pose-zh.json") from None


def pose_file(pose_id: str, variant: str) -> tuple[Path, str]:
    _, ids = pose_index()
    if pose_id not in ids or variant not in FILES:
        raise HTTPException(404, "动作不存在")
    folder, extension, mime = FILES[variant]
    path = (LIBRARY / folder / f"{pose_id}.{extension}").resolve()
    if not path.is_relative_to(LIBRARY.resolve()) or not path.is_file():
        raise HTTPException(404, "本地缺少该角度的动作图片")
    return path, mime
