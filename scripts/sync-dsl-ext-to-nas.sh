#!/usr/bin/env bash
# Pull-based sync script to mirror signed DSL extension packages and registry
# from GitHub Releases onto the domestic NAS downloads directory.
#
# Invariants:
# - Never modifies `extensions-registry.json` locally (preserves Ed25519 sig).
# - Verifies the Ed25519 signature of `extensions-registry.json` BEFORE
#   touching the live DOWNLOAD_PATH directory.
# - Atomically moves all `.pdslx` archives into DOWNLOAD_PATH FIRST, and only
#   then atomically replaces `extensions-registry.json` and `.sig`.
#
# Usage:
#   DOWNLOAD_PATH=/path/to/downloads ./scripts/sync-dsl-ext-to-nas.sh
#
# Optional env:
#   GITHUB_REPO=kqstone/perio-chart
#   REGISTRY_TAG=dsl-ext-registry
#   TRUSTED_PUBKEY_B64=<override>  (defaults to official release-2026 key)
set -euo pipefail

GITHUB_REPO="${GITHUB_REPO:-kqstone/perio-chart}"
REGISTRY_TAG="${REGISTRY_TAG:-dsl-ext-registry}"
DOWNLOAD_PATH="${DOWNLOAD_PATH:-}"
BASE_URL="https://github.com/${GITHUB_REPO}/releases/download/${REGISTRY_TAG}"
TRUSTED_KEY_ID="${TRUSTED_KEY_ID:-release-2026}"
TRUSTED_PUBKEY_B64="${TRUSTED_PUBKEY_B64:-I43ljuZuDkVIOKkISzYVYp1oOKVnYEaX7v5Z78BQDUM=}"

if [ -z "$DOWNLOAD_PATH" ]; then
  echo "ERROR: DOWNLOAD_PATH is required (e.g. DOWNLOAD_PATH=/volume1/perio/downloads $0)" >&2
  exit 1
fi
if [ ! -d "$DOWNLOAD_PATH" ]; then
  echo "ERROR: DOWNLOAD_PATH does not exist: $DOWNLOAD_PATH" >&2
  exit 1
fi

TMP_DIR="$(mktemp -d "${DOWNLOAD_PATH}/.dsl-ext-sync.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

echo "[1/4] Fetching signed registry from ${BASE_URL} ..."
curl -fsSL --retry 2 --max-time 30 -o "${TMP_DIR}/extensions-registry.json" "${BASE_URL}/extensions-registry.json"
curl -fsSL --retry 2 --max-time 30 -o "${TMP_DIR}/extensions-registry.sig" "${BASE_URL}/extensions-registry.sig"

echo "[2/4] Verifying Ed25519 signature locally ..."
python3 - "$TMP_DIR" "$TRUSTED_KEY_ID" "$TRUSTED_PUBKEY_B64" <<'PY'
import base64, json, sys
from pathlib import Path
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

tmp_dir = Path(sys.argv[1])
expected_kid = sys.argv[2]
pub_b64 = sys.argv[3]

reg_bytes = (tmp_dir / "extensions-registry.json").read_bytes()
sig = json.loads((tmp_dir / "extensions-registry.sig").read_text("utf-8"))
if set(sig.keys()) != {"keyId", "algorithm", "signatureBase64", "signedAt"}:
    raise SystemExit(f"ERROR: unexpected signature fields: {sorted(sig.keys())}")
if sig.get("algorithm") != "Ed25519":
    raise SystemExit(f"ERROR: unsupported algorithm: {sig.get('algorithm')}")
if sig.get("keyId") != expected_kid:
    raise SystemExit(f"ERROR: untrusted keyId: {sig.get('keyId')} (expected {expected_kid})")

pub = Ed25519PublicKey.from_public_bytes(base64.b64decode(pub_b64))
pub.verify(base64.b64decode(sig["signatureBase64"]), reg_bytes)
reg = json.loads(reg_bytes.decode("utf-8"))
if reg.get("schemaVersion") != 1 or not isinstance(reg.get("extensions"), list):
    raise SystemExit("ERROR: malformed extensions-registry.json")
print(f"Signature OK (keyId={sig['keyId']}, generatedAt={reg.get('generatedAt')}, count={len(reg['extensions'])})")
PY

echo "[3/4] Downloading & SHA-256 verifying missing .pdslx packages ..."
python3 - "$TMP_DIR" "$DOWNLOAD_PATH" "$GITHUB_REPO" <<'PY'
import hashlib, json, shutil, subprocess, sys
from pathlib import Path

tmp_dir = Path(sys.argv[1])
dl_dir = Path(sys.argv[2])
repo = sys.argv[3]
reg = json.loads((tmp_dir / "extensions-registry.json").read_text("utf-8"))

def sha256_file(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()

staged = []
for entry in reg.get("extensions", []):
    ext_id = entry["id"]
    ver = entry["version"]
    expected_sha = entry["sha256"].lower()
    filename = f"{ext_id}-{ver}.pdslx"
    live_path = dl_dir / filename
    if live_path.is_file() and sha256_file(live_path) == expected_sha:
        print(f"  [skip] {filename} already present with matching SHA-256")
        continue
    gh_urls = [u for u in entry.get("urls", []) if "github.com" in u]
    if not gh_urls:
        gh_urls = [f"https://github.com/{repo}/releases/download/dsl-ext-{ext_id}-{ver}/{filename}"]
    url = gh_urls[0]
    tmp_pkg = tmp_dir / filename
    print(f"  [get]  {filename} <- {url}")
    subprocess.check_call(["curl", "-fsSL", "--retry", "2", "--max-time", "60", "-o", str(tmp_pkg), url])
    got = sha256_file(tmp_pkg)
    if got != expected_sha:
        raise SystemExit(f"ERROR: SHA-256 mismatch for {filename}: expected {expected_sha}, got {got}")
    staged.append((tmp_pkg, live_path))

for src, dst in staged:
    src.chmod(0o644)
    shutil.move(str(src), str(dst))
    print(f"  [ok]   installed {dst.name}")
PY

echo "[4/4] Atomically updating registry files in ${DOWNLOAD_PATH} ..."
chmod 0644 "${TMP_DIR}/extensions-registry.json" "${TMP_DIR}/extensions-registry.sig"
mv -f "${TMP_DIR}/extensions-registry.json" "${DOWNLOAD_PATH}/extensions-registry.json"
mv -f "${TMP_DIR}/extensions-registry.sig" "${DOWNLOAD_PATH}/extensions-registry.sig"
echo "Done: NAS DSL extension mirror synced."
