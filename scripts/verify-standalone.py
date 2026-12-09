"""Validate the portable, history-free source snapshot from the repository root."""
import json
from pathlib import Path
import re
import subprocess

root = Path(__file__).resolve().parent.parent
tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=root).decode().split("\0")
errors = []
pointer = b"version https://" + b"git-lfs.github.com/spec/v1"
absolute = re.compile(rb"/(?:tm" + rb"p|workspac" + rb"e)/")
old_domain = b"aural" + b"-ai.com"
for name in filter(None, tracked):
    path = root / name
    if path.name == ".gitmodules":
        errors.append(f"{name}: submodule configuration")
    data = path.read_bytes()
    if data.startswith(pointer):
        errors.append(f"{name}: unresolved LFS pointer")
    if absolute.search(data):
        errors.append(f"{name}: machine-specific absolute path")
    if name.startswith(("src/", "server/")) and old_domain in data.lower():
        errors.append(f"{name}: upstream runtime URL")

entries = subprocess.check_output(["git", "ls-files", "--stage"], cwd=root).decode()
if any(line.startswith("160000 ") for line in entries.splitlines()):
    errors.append("Git links remain")
for path in root.rglob(".git"):
    if path != root / ".git" and "node_modules" not in path.parts:
        errors.append(f"{path.relative_to(root)}: nested Git metadata")
package = json.loads((root / "package.json").read_text())
lock = json.loads((root / "package-lock.json").read_text())
if package["devDependencies"]["braces"] != "file:vendor/braces":
    errors.append("Local braces dependency changed")
if lock["packages"]["node_modules/braces"]["name"] != "@aural/braces":
    errors.append("Local braces lock identity changed")
for name in ("package.json", "LICENSE", "README.md", "index.js"):
    if not (root / "vendor/braces" / name).is_file():
        errors.append(f"Missing vendor/braces/{name}")
if errors:
    raise SystemExit("\n".join(errors))
print(f"Standalone source verification passed for {len(tracked) - 1} tracked files")
