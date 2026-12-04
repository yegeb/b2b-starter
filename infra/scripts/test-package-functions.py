"""Check package-functions.py against the workspace lockfile.

Run it with python3. It needs no network: it checks the archive bytes and
the pruned lockfile, not the pnpm install of the archive.
"""

import hashlib
import importlib.util
from pathlib import Path
import shutil
import sys
import tempfile
from zipfile import ZipFile

SCRIPTS = Path(__file__).resolve().parent
REPO = SCRIPTS.parents[1]
spec = importlib.util.spec_from_file_location("package_functions", SCRIPTS / "package-functions.py")
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)

failures = 0


def check(name, ok):
    global failures
    print(f"{'PASS' if ok else 'FAIL'} {name}")
    failures += not ok


def copy_repo(target):
    """The files that the packager reads."""
    shutil.copytree(REPO / "apps/functions/src", target / "apps/functions/src")
    for name in ["package.json", "pnpm-lock.yaml"]:
        shutil.copy(REPO / name, target / name)
    for name in ["package.json", "tsconfig.json", "tsconfig.build.json"]:
        shutil.copy(REPO / "apps/functions" / name, target / "apps/functions" / name)


def line_endings(repo, ending):
    """Write every file that the packager reads with the given line ending."""
    for path in repo.rglob("*"):
        if path.is_file():
            text = path.read_bytes().replace(b"\r\n", b"\n")
            path.write_bytes(text.replace(b"\n", ending))


def digest(repo, work, label):
    output = work / f"{label}.zip"
    packager.package(repo, output)
    return hashlib.sha256(output.read_bytes()).hexdigest()


with tempfile.TemporaryDirectory() as temp:
    work = Path(temp)
    repo = work / "repo"
    copy_repo(repo)
    first = digest(repo, work, "first")
    check("two builds give the same bytes", first == digest(repo, work, "second"))

    with ZipFile(work / "first.zip") as archive:
        lockfile = archive.read("pnpm-lock.yaml").decode()
        names = archive.namelist()
    importers = lockfile.split("\nimporters:\n", 1)[1].split("\npackages:\n", 1)[0]
    check("the only importer is the functions package", packager.entries(importers).keys() == {"."})
    check("no package of another importer", "@medusajs/" not in lockfile and "\n  next@" not in lockfile)
    check("the Linux sharp binary is kept", "\n  '@img/sharp-linux-x64@" in lockfile)
    check("no test file", not any(name.endswith(".test.ts") for name in names))

    # A dependency change of another importer: a new backend dependency with
    # its own package and snapshot entries.
    workspace = (repo / "pnpm-lock.yaml").read_text()
    changed = workspace.replace(
        "\n  apps/backend:\n    dependencies:\n",
        "\n  apps/backend:\n    dependencies:\n"
        "      left-pad:\n        specifier: 1.3.0\n        version: 1.3.0\n", 1)
    changed = changed.replace(
        "\npackages:\n\n",
        "\npackages:\n\n  left-pad@1.3.0:\n    resolution: {integrity: sha512-test}\n\n", 1)
    changed = changed.replace("\nsnapshots:\n\n", "\nsnapshots:\n\n  left-pad@1.3.0: {}\n\n", 1)
    check("the test changes the workspace lockfile", changed != workspace)
    (repo / "pnpm-lock.yaml").write_text(changed)
    check("a backend dependency change keeps the archive", digest(repo, work, "backend") == first)

    # A missing snapshot of a function dependency fails the packaging.
    broken = workspace.replace("\n  dejavu-fonts-ttf@2.37.3: {}\n", "\n", 1)
    try:
        packager.function_lockfile(broken)
        check("a missing snapshot fails", broken == workspace)
    except ValueError:
        check("a missing snapshot fails", True)

# A checkout with CRLF line endings, for example with core.autocrlf, gives
# the archive of an LF checkout.
with tempfile.TemporaryDirectory() as temp:
    work = Path(temp)
    lf, crlf = work / "lf", work / "crlf"
    copy_repo(lf)
    copy_repo(crlf)
    line_endings(lf, b"\n")
    line_endings(crlf, b"\r\n")
    check("the test writes CRLF line endings",
          b"\r\n" in (crlf / "apps/functions/src/index.ts").read_bytes())
    check("CRLF line endings keep the archive", digest(crlf, work, "crlf") == digest(lf, work, "lf"))

print(f"failures={failures}")
sys.exit(failures)
