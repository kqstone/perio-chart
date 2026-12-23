#!/usr/bin/env python3
"""Plan and publish the unified main-branch release bundle.

The bundle is the single release produced for every main update.  It
always contains docker-compose.yml and example.env from HEAD plus the
Windows server, Windows client and Android client installers.  A
component is rebuilt only when files that can affect it changed since
the source commit recorded for that component in the previous bundle
manifest; otherwise its installer is copied from the previous bundle
release (downloaded and re-uploaded, as GitHub has no cross-release
copy API).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

COMPONENTS = {
    "android": {
        "paths": [
            "packages/perio-chart/src",
            "packages/perio-chart/package.json",
            "apps/mobile",
            "package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".github/workflows/android-release.yml",
            ".github/workflows/unified-release.yml",
            "scripts/unified_release.py",
        ],
        "seed_tag_prefixes": ("mobile-v",),
    },
    "client": {
        "paths": [
            "packages/perio-chart/src",
            "packages/perio-chart/package.json",
            "apps/web/src",
            "apps/web/index.html",
            "apps/web/public",
            "apps/web/vite.config.ts",
            "apps/web/package.json",
            "apps/desktop",
            "package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".github/workflows/desktop-release.yml",
            ".github/workflows/unified-release.yml",
            "scripts/unified_release.py",
        ],
        "seed_tag_prefixes": ("client-v", "desktop-v"),
    },
    "server": {
        "paths": [
            "apps/windows-server",
            "apps/api",
            "apps/web",
            "apps/website",
            "packages/perio-chart",
            "package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".github/workflows/windows-server.yml",
            ".github/workflows/unified-release.yml",
            "scripts/unified_release.py",
        ],
        "seed_tag_prefixes": (),
    },
}

BUILD_RE = re.compile(r"-build\.(\d+)$")


def run(cmd, *, check=True, capture=True):
    return subprocess.run(
        cmd, check=check, text=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.PIPE if capture else None,
    )


def gh_json(args):
    out = run(["gh", *args]).stdout
    return json.loads(out) if out.strip() else None


def list_releases():
    # --paginate with --slurp yields one JSON array per page; flatten.
    out = run([
        "gh", "api", "--paginate", "--slurp",
        f"repos/{os.environ['GITHUB_REPOSITORY']}/releases?per_page=100",
    ]).stdout
    pages = json.loads(out)
    releases = []
    for page in pages:
        releases.extend(page if isinstance(page, list) else [page])
    return releases


def previous_bundle(releases):
    bundles = [
        r for r in releases
        if r["tag_name"].startswith("bundle-") and not r.get("draft")
    ]
    bundles.sort(key=lambda r: r["created_at"], reverse=True)
    return bundles[0] if bundles else None


def download_manifest(tag):
    with tempfile.TemporaryDirectory() as tmp:
        proc = run(
            ["gh", "release", "download", tag,
             "-p", "release-manifest.json", "-D", tmp],
            check=False,
        )
        path = Path(tmp) / "release-manifest.json"
        if proc.returncode != 0 or not path.exists():
            return None
        return json.loads(path.read_text(encoding="utf-8"))


def seed_build_number(releases, prefixes):
    best = 0
    for rel in releases:
        tag = rel["tag_name"]
        if any(tag.startswith(p) for p in prefixes):
            m = BUILD_RE.search(tag)
            if m:
                best = max(best, int(m.group(1)))
    return best + 1


def is_ancestor(sha):
    if not sha:
        return False
    proc = run(["git", "merge-base", "--is-ancestor", sha, "HEAD"],
               check=False)
    return proc.returncode == 0


def changed_since(sha, paths):
    out = run(["git", "diff", "--name-only", f"{sha}..HEAD", "--", *paths]).stdout
    return bool(out.strip())


def decide_build(prev_component, paths, force):
    """Return (should_build, reason)."""
    if force:
        return True, "forced"
    if not prev_component:
        return True, "no previous bundle component"
    sha = prev_component.get("source_sha")
    if not is_ancestor(sha):
        return True, "previous source commit not in history"
    if changed_since(sha, paths):
        return True, "component files changed"
    return False, "unchanged since previous bundle"


def write_outputs(outputs):
    path = os.environ.get("GITHUB_OUTPUT")
    lines = [f"{k}={v}" for k, v in outputs.items()]
    print("\n".join(lines))
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")


def cmd_plan(args):
    head = os.environ["GITHUB_SHA"]
    run_number = os.environ.get("GITHUB_RUN_NUMBER", "0")
    attempt = int(os.environ.get("GITHUB_RUN_ATTEMPT", "1"))
    date = datetime.now(timezone.utc).strftime("%Y%m%d")
    tag = f"bundle-{date}.{run_number}"
    if attempt > 1:
        tag = f"{tag}.{attempt}"

    releases = list_releases()
    prev = previous_bundle(releases)
    manifest = download_manifest(prev["tag_name"]) if prev else None
    prev_components = (manifest or {}).get("components", {})

    force_all = args.force_all
    forces = {
        "android": force_all or args.force_android,
        "client": force_all or args.force_client,
        "server": force_all or args.force_server,
    }

    if manifest and manifest.get("unified_commit") == head and not any(forces.values()):
        print(f"HEAD already released as {prev['tag_name']}; skipping.")
        write_outputs({"skip": "true", "tag": prev["tag_name"],
                       "prev_tag": prev["tag_name"]})
        return

    outputs = {
        "skip": "false",
        "tag": tag,
        "prev_tag": prev["tag_name"] if prev else "",
    }
    for name, spec in COMPONENTS.items():
        prev_c = prev_components.get(name)
        build, reason = decide_build(prev_c, spec["paths"], forces[name])
        print(f"{name}: build={build} ({reason})")
        if prev_c and prev_c.get("build_number"):
            next_build = int(prev_c["build_number"]) + 1
        else:
            next_build = seed_build_number(releases, spec["seed_tag_prefixes"])
        outputs[f"{name}_build"] = str(build).lower()
        outputs[f"{name}_build_number"] = str(next_build)
        outputs[f"{name}_prev_asset"] = (prev_c or {}).get("asset", "")
        outputs[f"{name}_prev_version"] = (prev_c or {}).get("version", "")
        outputs[f"{name}_prev_source_sha"] = (prev_c or {}).get("source_sha", "")
        outputs[f"{name}_prev_sha256"] = (prev_c or {}).get("sha256", "")
        outputs[f"{name}_prev_build_number"] = str((prev_c or {}).get("build_number", ""))
    write_outputs(outputs)


def sha256_of(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def cmd_publish(args):
    head = os.environ["GITHUB_SHA"]
    assets_dir = Path(args.assets_dir)
    assets_dir.mkdir(parents=True, exist_ok=True)

    # Deployment files always come from HEAD.
    for name in ("docker-compose.yml", "example.env"):
        (assets_dir / name).write_bytes(Path(name).read_bytes())

    components = {}
    for name in COMPONENTS:
        build = os.environ[f"{name.upper()}_BUILD"] == "true"
        if build:
            asset = os.environ[f"{name.upper()}_ASSET"]
            version = os.environ[f"{name.upper()}_VERSION"]
            build_number = int(os.environ[f"{name.upper()}_BUILD_NUMBER"])
            source_sha, source_tag, rebuilt = head, args.tag, True
            src = Path(args.incoming_dir) / asset
            if not src.exists():
                raise SystemExit(f"built asset missing: {src}")
            (assets_dir / asset).write_bytes(src.read_bytes())
        else:
            asset = os.environ[f"{name.upper()}_PREV_ASSET"]
            version = os.environ[f"{name.upper()}_PREV_VERSION"]
            build_number = int(os.environ[f"{name.upper()}_PREV_BUILD_NUMBER"])
            source_sha = os.environ[f"{name.upper()}_PREV_SOURCE_SHA"]
            source_tag, rebuilt = args.prev_tag, False
            if not asset or not args.prev_tag:
                raise SystemExit(f"{name}: nothing to copy from previous release")
            run(["gh", "release", "download", args.prev_tag,
                 "-p", asset, "-D", str(assets_dir), "--clobber"])
            expected = os.environ.get(f"{name.upper()}_PREV_SHA256", "")
            actual = sha256_of(assets_dir / asset)
            if expected and actual != expected:
                raise SystemExit(
                    f"{name}: copied asset sha256 {actual} != manifest {expected}")
        digest = sha256_of(assets_dir / asset)
        (assets_dir / f"{asset}.sha256").write_text(
            f"{digest}  {asset}\n", encoding="ascii")
        components[name] = {
            "asset": asset,
            "version": version,
            "build_number": build_number,
            "sha256": digest,
            "source_sha": source_sha,
            "source_tag": source_tag,
            "rebuilt": rebuilt,
        }
        print(f"{name}: {'rebuilt' if rebuilt else 'copied'} {asset}")

    manifest = {
        "schema": 1,
        "tag": args.tag,
        "unified_commit": head,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "docker_images": {
            "api": f"ghcr.io/kqstone/perio-chart-api:sha-{head[:7]}",
            "web": f"ghcr.io/kqstone/perio-chart-web:sha-{head[:7]}",
        },
        "components": components,
    }
    (assets_dir / "release-manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8")

    sums = []
    for path in sorted(assets_dir.iterdir()):
        if path.is_file() and path.name != "SHA256SUMS":
            sums.append(f"{sha256_of(path)}  {path.name}")
    (assets_dir / "SHA256SUMS").write_text("\n".join(sums) + "\n",
                                           encoding="ascii")

    files = sorted(str(p) for p in assets_dir.iterdir() if p.is_file())
    notes_lines = [
        f"Unified release built from main @ {head}.",
        "",
        "| Component | Version | Status |",
        "| --- | --- | --- |",
    ]
    for name, c in components.items():
        status = "rebuilt" if c["rebuilt"] else f"copied from {c['source_tag']}"
        notes_lines.append(f"| {name} | {c['version']} | {status} |")
    notes_lines += [
        "",
        "Deployment: docker-compose.yml + example.env (cp example.env .env).",
        f"Docker images for this commit: {manifest['docker_images']['api']}, "
        f"{manifest['docker_images']['web']} (also :edge).",
    ]
    notes = "\n".join(notes_lines)

    # Replace a leftover draft from a failed attempt of the same tag.
    existing = run(["gh", "release", "view", args.tag,
                    "--json", "isDraft"], check=False)
    if existing.returncode == 0:
        if json.loads(existing.stdout).get("isDraft"):
            run(["gh", "release", "delete", args.tag,
                 "--yes", "--cleanup-tag"])
        else:
            raise SystemExit(f"release {args.tag} already published")

    created = False
    try:
        run(["gh", "release", "create", args.tag, *files,
             "--draft", "--prerelease",
             "--target", head,
             "--title", f"PerioChart {args.tag}",
             "--notes", notes], capture=False)
        created = True
        # Verify every asset landed before making the release visible.
        info = gh_json(["release", "view", args.tag,
                        "--json", "assets"])
        landed = {a["name"]: a["size"] for a in info["assets"]}
        expected = {Path(f).name: Path(f).stat().st_size for f in files}
        if landed != expected:
            raise SystemExit(f"asset mismatch: landed={landed} expected={expected}")
        run(["gh", "release", "edit", args.tag, "--draft=false"],
            capture=False)
    except BaseException:
        if created:
            run(["gh", "release", "delete", args.tag,
                 "--yes", "--cleanup-tag"], check=False)
        raise
    print(f"Published {args.tag} with {len(files)} assets.")


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan")
    p.add_argument("--force-all", action="store_true")
    p.add_argument("--force-android", action="store_true")
    p.add_argument("--force-client", action="store_true")
    p.add_argument("--force-server", action="store_true")
    p.set_defaults(func=cmd_plan)
    p = sub.add_parser("publish")
    p.add_argument("--tag", required=True)
    p.add_argument("--prev-tag", default="")
    p.add_argument("--incoming-dir", default="incoming")
    p.add_argument("--assets-dir", default="release-assets")
    p.set_defaults(func=cmd_publish)
    args = parser.parse_args()
    args.func(args)


if __name__ == "__main__":
    sys.exit(main())
