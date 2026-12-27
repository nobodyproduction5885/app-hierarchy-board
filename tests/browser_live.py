"""Run the complete default React browser suite on an installed permitted browser."""
from pathlib import Path
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
node = shutil.which("node")
if not node:
    raise SystemExit("Node is required; no dependency or browser installation was attempted.")
for args in (["--test", "tests/react/build.test.mjs"],
             ["node_modules/@playwright/test/cli.js", "test", "--config", "playwright.react.config.ts"]):
    result = subprocess.run([node, *args], cwd=root)
    if result.returncode:
        raise SystemExit(result.returncode)
