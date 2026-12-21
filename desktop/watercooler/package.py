#!/usr/bin/env python3
"""Build a Windows/WSL installer from a clean npm run build. No user state."""
import argparse
import gzip
import hashlib
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
SCRIPTS = (
    "gemini-spark.ps1", "grok-file.ps1", "hermes-hook.mjs", "inbox-reply.py",
    "mcp-gate.mjs", "start-bus.sh", "worker-journal.mjs",
)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def stage(work):
    # Install only the server's production dependencies into the temporary
    # directory. Never ship a developer's node_modules or their npm settings.
    for name in ("package.json", "package-lock.json", "server/package.json", "client/package.json"):
        (work / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(ROOT / name, work / name)
    subprocess.run(["npm", "ci", "--workspace", "server", "--omit=dev",
                    "--ignore-scripts", "--no-audit", "--no-fund"], cwd=work, check=True)
    app = work / "runtime"
    app.mkdir()

    def copy(src, relative):
        if src.is_symlink():
            raise ValueError(f"Unexpected link at {src}")
        dst = app / relative
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, dst)

    for src in (work / "node_modules").rglob("*"):
        if src.is_file() and not src.is_symlink() and src.name != ".package-lock.json":
            if src.suffix == ".node":
                raise ValueError(f"Package contains a platform-specific binary at {src}")
            copy(src, src.relative_to(work))
    for src in (ROOT / "server/dist").rglob("*.js"):
        if not src.name.endswith(".test.js") and "test" not in src.relative_to(ROOT).parts:
            copy(src, src.relative_to(ROOT))
    for src in (ROOT / "client/dist/assets").iterdir():
        if src.suffix in (".css", ".js"):
            copy(src, src.relative_to(ROOT))
    for name in ("client/dist/index.html", "server/package.json", "server/bus/bus_server.py", "schema/manifest.json"):
        copy(ROOT / name, name)
    for name in SCRIPTS:
        copy(ROOT / "server/scripts" / name, "server/scripts/" + name)
    for name in ("react", "react-dom", "scheduler", "tailwindcss"):
        copy(ROOT / "node_modules" / name / "LICENSE", f"licenses/{name}.txt")
    for name in ("start.sh", "start.mjs"):
        copy(HERE / name, name)

    if not (app / "server/dist/index.js").is_file() or not list((app / "client/dist/assets").glob("WatercoolerPage-*.js")):
        raise ValueError("Run npm run build before packaging.")
    paths = [p for p in sorted(app.rglob("*")) if p.is_file()]
    manifest = app / "SHA256SUMS"
    manifest.write_text("".join(f"{digest(p)}  {p.relative_to(app).as_posix()}\n" for p in paths))
    payload = work / "watercooler.tar.gz"
    with gzip.GzipFile(filename=str(payload), mode="wb", mtime=0) as gz:
        with tarfile.open(mode="w", fileobj=gz) as archive:
            for path in [*paths, manifest]:
                info = archive.gettarinfo(str(path), arcname=path.relative_to(app).as_posix())
                info.uid = info.gid = info.mtime = 0
                info.uname = info.gname = ""
                info.mode = 0o700 if path.suffix in (".sh", ".py", ".mjs") else 0o600
                with path.open("rb") as stream:
                    archive.addfile(info, stream)
    return payload


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--preview", type=Path, help="Self-contained, synthetic Watercooler demo HTML")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        payload = stage(Path(tmp))
        checksum = digest(payload)
        build = checksum[:12]
        with zipfile.ZipFile(args.output, "w", compression=zipfile.ZIP_DEFLATED) as out:
            for name in ("Install Watercooler.cmd", "README.txt", "install.sh"):
                body = (HERE / name).read_text().replace("@BUILD@", build).replace("@SHA256@", checksum)
                if name.endswith(".sh"):
                    out.writestr("app/" + name, body)
                else:
                    out.writestr(name, body.replace("\n", "\r\n"))
            out.write(payload, "app/watercooler.tar.gz", compress_type=zipfile.ZIP_STORED)
            if args.preview:
                out.write(args.preview, "Watercooler preview.html")
    print(f"Created {args.output} (build {build})")


if __name__ == "__main__":
    main()
