#!/usr/bin/env python3
"""Package the function sources and their pinned dependency importer."""

import json
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def function_lockfile(lockfile):
    before, separator, importers = lockfile.partition("\nimporters:\n")
    if not separator:
        raise ValueError("The workspace lockfile has no importers section")
    index = importers.index("  apps/functions:\n")
    lines = importers[index:].splitlines()
    end = next(i for i, line in enumerate(lines[1:], 1)
               if line and not line.startswith("    "))
    packages = importers.index("\npackages:\n")
    importer = "\n".join(["  .:", *lines[1:end]]).rstrip()
    return f"{before}\nimporters:\n\n{importer}\n{importers[packages:]}"


def add(archive, name, content):
    entry = ZipInfo(name)
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, content, compress_type=ZIP_DEFLATED)


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: package-functions.py OUTPUT.zip")

    repo = Path(__file__).resolve().parents[2]
    package = repo / "apps/functions"
    manifest = json.loads((package / "package.json").read_text())
    workspace = json.loads((repo / "package.json").read_text())
    manifest["pnpm"] = workspace["pnpm"]
    manifest["packageManager"] = workspace["packageManager"]
    manifest["engines"]["pnpm"] = workspace["packageManager"].removeprefix("pnpm@")
    manifest["scripts"] = {"build": manifest["scripts"]["build"]}

    with ZipFile(sys.argv[1], "w") as archive:
        add(archive, "package.json", json.dumps(manifest, indent=2) + "\n")
        add(archive, "pnpm-lock.yaml", function_lockfile(repo.joinpath("pnpm-lock.yaml").read_text()))
        for path in [package / "tsconfig.json", package / "tsconfig.build.json",
                     *sorted((package / "src").rglob("*.ts"))]:
            if not path.name.endswith(".test.ts"):
                add(archive, path.relative_to(package).as_posix(), path.read_bytes())


if __name__ == "__main__":
    main()
