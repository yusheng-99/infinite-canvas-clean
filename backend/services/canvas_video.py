from __future__ import annotations

from pathlib import Path

from services.config import DATA_DIR

VIDEO_DIR = DATA_DIR / "videos"


def video_path(filename: str) -> Path:
    path = (VIDEO_DIR / filename).resolve()
    if path.parent != VIDEO_DIR.resolve() or not path.is_file():
        from fastapi import HTTPException
        raise HTTPException(404, "视频文件不存在")
    return path
