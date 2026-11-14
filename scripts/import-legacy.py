"""One-time offline import; never used by the running application."""
from __future__ import annotations

import argparse
import json
import shutil
import zipfile
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
FILES = ("accounts.json", "image_tasks.json", "image_index.json", "image_tags.json", "logs.jsonl", ".cumulative_total")
DIRECTORIES = ("images", "image_thumbnails", "videos")


def import_legacy(source: Path, destination: Path, backups: Path) -> dict:
    source, destination = source.resolve(), destination.resolve()
    if source == destination or source in destination.parents or destination in source.parents:
        raise ValueError("源目录和目标目录必须彼此独立")
    if not (source / "config.json").is_file() or not (source / "data/accounts.json").is_file():
        raise ValueError("源目录缺少 config.json 或 data/accounts.json")
    if destination.exists() and any(destination.iterdir()):
        raise ValueError("目标数据目录非空，停止导入以免覆盖现有凭据")
    config = json.loads((source / "config.json").read_text(encoding="utf-8-sig"))
    accounts = json.loads((source / "data/accounts.json").read_text(encoding="utf-8-sig"))
    if not isinstance(config, dict) or not isinstance(accounts, (list, dict)):
        raise ValueError("配置或账号文件格式错误")
    backups.mkdir(parents=True, exist_ok=True)
    archive_path = backups / f"chatgpt2api-{datetime.now():%Y%m%d-%H%M%S-%f}.zip"
    inputs = [source / "config.json", *(source / "data" / name for name in FILES)]
    inputs += [path for name in DIRECTORIES for path in (source / "data" / name).rglob("*") if path.is_file()]
    with zipfile.ZipFile(archive_path, "x", zipfile.ZIP_DEFLATED) as archive:
        for path in inputs:
            if path.is_file():
                archive.write(path, path.relative_to(source).as_posix())
        # Preserve original environment/config for rollback, without printing credentials.
        if (source / ".env").is_file():
            archive.write(source / ".env", ".env")
    staging = destination.with_name(destination.name + "-importing")
    if staging.exists():
        raise ValueError(f"存在未完成的导入目录：{staging}")
    staging.mkdir(parents=True)
    for name in FILES:
        path = source / "data" / name
        if path.is_file():
            shutil.copy2(path, staging / name)
    for name in DIRECTORIES:
        if (source / "data" / name).is_dir():
            shutil.copytree(source / "data" / name, staging / name)
    # Public URLs must be rebuilt from the unified request origin. No legacy platform keys.
    config.pop("base_url", None)
    storage = config.get("image_storage") if isinstance(config.get("image_storage"), dict) else {}
    old_public_base = str(storage.get("public_base_url") or "").rstrip("/")
    storage["public_base_url"] = ""
    config["image_storage"] = storage
    (staging / "config.json").write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    task_path = staging / "image_tasks.json"
    if task_path.exists():
        tasks = json.loads(task_path.read_text(encoding="utf-8"))
        items = tasks.get("tasks", []) if isinstance(tasks, dict) else tasks
        for task in items:
            task["owner_id"] = "admin"
            for item in task.get("data", []):
                if isinstance(item, dict) and isinstance(item.get("url"), str):
                    path = urlsplit(item["url"]).path
                    if path.startswith(("/images/", "/videos/")):
                        item["url"] = "/api/internal" + path
                    elif old_public_base and item["url"].startswith(old_public_base + "/"):
                        item["url"] = "/api/internal/images/" + item["url"][len(old_public_base) + 1:]
        task_path.write_text(json.dumps({"tasks": items}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if destination.exists():
        destination.rmdir()  # Empty directory only; never remove existing data.
    staging.rename(destination)
    return {"backup": str(archive_path), "data": str(destination)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from", dest="source", type=Path, required=True)
    parser.add_argument("--data-dir", type=Path, default=ROOT / "data/backend")
    parser.add_argument("--backup-dir", type=Path, default=ROOT / "data/migration-backups")
    args = parser.parse_args()
    print(json.dumps(import_legacy(args.source, args.data_dir, args.backup_dir), ensure_ascii=False))
