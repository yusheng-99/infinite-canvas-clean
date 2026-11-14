"""Install the Windows fingerprint browser used by the Firefly Sherlock SDK."""
import os
from pathlib import Path
import subprocess
import tempfile
from urllib.request import getproxies
from zipfile import ZipFile

root = Path(__file__).resolve().parents[2]
target = Path(os.environ.get("CANVAS_DATA_DIR") or root / "data/backend") / "fingerprint-chromium"
if os.environ.get("FP_CHROME_BIN") or next(target.rglob("chrome.exe"), None):
    print("Firefly fingerprint browser is already configured.")
else:
    if os.name != "nt":
        raise SystemExit("Set FP_CHROME_BIN to a headful fingerprint-chromium executable on this system.")
    url = "https://github.com/adryfish/fingerprint-chromium/releases/download/148.0.7778.215/ungoogled-chromium_148.0.7778.215-1.1_windows_x64.zip"
    print("Downloading fingerprint-chromium 148 for Firefly...", flush=True)
    with tempfile.TemporaryDirectory(prefix="firefly-browser-install-") as folder:
        archive = Path(folder) / "browser.zip"
        proxy = getproxies().get("https")
        args = ["curl.exe", "--fail", "--location", "--retry", "2", "--connect-timeout", "20", "--output", str(archive), url]
        if proxy:
            args.extend(["--proxy", proxy])
        subprocess.run(args, check=True)
        with ZipFile(archive) as package:
            package.extractall(target)
    if not next(target.rglob("chrome.exe"), None):
        raise SystemExit("The fingerprint browser archive does not contain chrome.exe.")
    print("Firefly fingerprint browser installed.")
