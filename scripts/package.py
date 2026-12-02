"""Build an unpacked-extension ZIP from tracked resources and both licenses."""
import json
import os
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
version = json.loads((root / "extension/manifest.json").read_text())["version"]
output = root / f"xhs-transcript-extension-{version}.zip"
tracked = subprocess.check_output(["git", "ls-files", "-z", "extension"], cwd=root)
files = {name: Path(name).relative_to("extension") for name in
         os.fsdecode(tracked).split("\0") if name}
files.update({"LICENSE": "LICENSE", "vendor/upstream/LICENSE": "vendor/upstream/LICENSE"})

with tempfile.TemporaryDirectory(dir=root) as staging:
    archive = Path(staging) / output.name
    with ZipFile(archive, "w", ZIP_DEFLATED) as package:
        for source, destination in sorted(files.items()):
            package.write(root / source, destination)
    with ZipFile(archive) as package:
        if package.testzip() or "manifest.json" not in package.namelist():
            raise ValueError("Invalid extension archive")
    archive.replace(output)
print(output.name)
