"""Package the function sources and their pinned dependency importer.

Run it with python3. The archive holds only the lockfile entries that the
functions importer reaches, so a dependency change of another workspace
package keeps the archive, and the deployed functions, unchanged. The
archive holds LF line endings, also from a checkout with CRLF line endings.
"""

import json
from pathlib import Path
import sys
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

IMPORTER = "apps/functions"
DEPENDENCY_FIELDS = ("dependencies", "devDependencies", "optionalDependencies")


def entries(section):
    """Split a lockfile section into {key: block}. Each key is at indent 2."""
    blocks = {}
    key = None
    for line in section.splitlines(keepends=True):
        text = line.strip()
        # A block without fields is written on one line as "key: {}".
        if line.startswith("  ") and not line.startswith("   ") and text.endswith((":", ": {}")):
            key = text.removesuffix(" {}").removesuffix(":").strip("'")
            blocks[key] = line
        elif key is not None:
            blocks[key] += line
    return blocks


def snapshot_key(name, version):
    """The snapshot key of a dependency, or None for a workspace link."""
    version = version.strip("'")
    if version.startswith(("link:", "file:")):
        return None
    # An alias gives the target name with its version.
    return version if "@" in version.split("(")[0] else f"{name}@{version}"


def dependencies(block, importer=False):
    """The snapshot keys that the dependency fields of a block name.

    A snapshot gives "name: version" at indent 6. An importer gives the
    name at indent 6 and its "version:" line at indent 8.
    """
    keys = []
    field = name = None
    for line in block.splitlines():
        indent = len(line) - len(line.lstrip())
        text = line.strip()
        if indent == 4:
            field = text.removesuffix(":")
        elif field not in DEPENDENCY_FIELDS:
            continue
        elif indent == 6 and importer:
            name = text.removesuffix(":").strip("'")
        elif indent == 6:
            name, version = text.split(": ", 1)
            keys.append(snapshot_key(name.strip("'"), version))
        elif indent == 8 and importer and text.startswith("version: "):
            keys.append(snapshot_key(name, text.removeprefix("version: ")))
    return [key for key in keys if key]


def package_key(snapshot):
    """The packages key of a snapshot key: the key without its peer suffix."""
    return snapshot.split("(", 1)[0]


def function_lockfile(lockfile):
    before, separator, rest = lockfile.partition("\nimporters:\n")
    if not separator:
        raise ValueError("The workspace lockfile has no importers section")
    importers, separator, rest = rest.partition("\npackages:\n")
    if not separator:
        raise ValueError("The workspace lockfile has no packages section")
    packages, separator, snapshots = rest.partition("\nsnapshots:\n")
    if not separator:
        raise ValueError("The workspace lockfile has no snapshots section")

    importer = entries(importers).get(IMPORTER)
    if importer is None:
        raise ValueError(f"The workspace lockfile has no {IMPORTER} importer")
    package_blocks = entries(packages)
    snapshot_blocks = entries(snapshots)

    reached = set()
    pending = dependencies(importer, importer=True)
    while pending:
        key = pending.pop()
        if key in reached:
            continue
        if key not in snapshot_blocks:
            raise ValueError(f"The workspace lockfile has no snapshot {key}")
        reached.add(key)
        pending.extend(dependencies(snapshot_blocks[key]))

    def section(blocks, keys):
        return "".join(blocks[key].rstrip("\n") + "\n\n" for key in sorted(keys)).rstrip("\n")

    importer_text = "  .:\n" + importer.split("\n", 1)[1].rstrip("\n")
    return (
        f"{before}\nimporters:\n\n{importer_text}\n\n"
        f"packages:\n\n{section(package_blocks, {package_key(k) for k in reached})}\n\n"
        f"snapshots:\n\n{section(snapshot_blocks, reached)}\n"
    )


def add(archive, name, content):
    entry = ZipInfo(name)
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, content, compress_type=ZIP_DEFLATED)


def package(repo, output):
    package = repo / IMPORTER
    manifest = json.loads((package / "package.json").read_text())
    workspace = json.loads((repo / "package.json").read_text())
    manifest["pnpm"] = workspace["pnpm"]
    manifest["packageManager"] = workspace["packageManager"]
    manifest["engines"]["pnpm"] = workspace["packageManager"].removeprefix("pnpm@")
    manifest["scripts"] = {"build": manifest["scripts"]["build"]}

    with ZipFile(output, "w") as archive:
        add(archive, "package.json", json.dumps(manifest, indent=2) + "\n")
        add(archive, "pnpm-lock.yaml", function_lockfile(repo.joinpath("pnpm-lock.yaml").read_text()))
        for path in [package / "tsconfig.json", package / "tsconfig.build.json",
                     *sorted((package / "src").rglob("*.ts"))]:
            if not path.name.endswith(".test.ts"):
                # A checkout with CRLF line endings must give the same archive.
                content = path.read_bytes().replace(b"\r\n", b"\n")
                add(archive, path.relative_to(package).as_posix(), content)


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python3 package-functions.py OUTPUT.zip")
    package(Path(__file__).resolve().parents[2], sys.argv[1])


if __name__ == "__main__":
    main()
