"""Fail-closed `.pdslx` Ed25519 verifier and local package store.

Mirrors `packages/dsl-ext-runtime/src/{pdslx,keys,version}.ts` using Python
`cryptography`, `zipfile`, and `hashlib.sha256`.

SECURITY:
- NO private keys are ever stored in this repository.
- Built-in public key maps are intentionally empty until the maintainer
  injects production Ed25519 public keys.
- Organization-supplied keys via `PERIO_EXTRA_EXT_PUBKEYS` are always marked
  `trust_level = "custom"` so admins/users distinguish them from official keys.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import re
import stat
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from app.config import settings

# TODO: inject production Ed25519 master root public key before release.
TRUSTED_EXTENSION_ROOT_PUBKEYS: dict[str, str] = {}

# TODO: inject production Ed25519 release subkey public keys before release.
TRUSTED_EXTENSION_PUBKEYS: dict[str, str] = {}

# Revoked root or subkey IDs.
REVOKED_EXTENSION_KEY_IDS: set[str] = set()

CORE_HOST_VERSION = "2.0.0"
HOST_EXT_API_VERSION = 1

MAX_ARCHIVE_BYTES = 2 * 1024 * 1024
MAX_TOTAL_UNCOMPRESSED_BYTES = 8 * 1024 * 1024
MAX_SINGLE_FILE_BYTES = 4 * 1024 * 1024
MAX_COMPRESSION_RATIO = 20
MAX_ENTRIES = 20

EXTENSION_ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{2,47}$")
SEMVER_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$")
SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
KNOWN_CAPABILITIES = {
    "value_expr",
    "delta_expr",
    "default_expr",
    "custom_statement",
    "post_diagnostic",
    "autofill_provider",
}


class PdslxError(ValueError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass
class VerifiedPdslx:
    manifest: dict[str, Any]
    package_sha256: str
    trust_level: str  # "official" | "custom"
    signing_key_id: str


def extensions_base_dir() -> Path:
    configured = settings.PERIO_DSL_EXT_DIR.strip()
    if configured:
        return Path(configured)
    if settings.PERIO_DATA_DIR.strip():
        return Path(settings.PERIO_DATA_DIR) / "dsl-extensions"
    return Path("/app/dsl-extensions")


def package_file_path(extension_id: str, version: str) -> Path:
    _assert_safe_id_and_version(extension_id, version)
    return extensions_base_dir() / "packages" / extension_id / f"{version}.pdslx"


def _assert_safe_id_and_version(extension_id: str, version: str) -> None:
    if not EXTENSION_ID_RE.match(extension_id):
        raise PdslxError("INVALID_MANIFEST", f"Invalid extension id: {extension_id}")
    if not SEMVER_RE.match(version):
        raise PdslxError("INVALID_MANIFEST", f"Invalid SemVer version: {version}")


def parse_extra_pubkeys(raw: str) -> dict[str, str]:
    text = (raw or "").strip()
    if not text:
        return {}
    if text.startswith("{"):
        data = json.loads(text)
        if not isinstance(data, dict):
            return {}
        return {str(k).strip(): str(v).strip() for k, v in data.items() if str(k).strip() and str(v).strip()}
    out: dict[str, str] = {}
    for pair in text.split(","):
        if "=" not in pair:
            continue
        k, v = pair.split("=", 1)
        if k.strip() and v.strip():
            out[k.strip()] = v.strip()
    return out


def _decode_pubkey(encoded: str) -> Ed25519PublicKey:
    s = encoded.strip()
    if re.fullmatch(r"[0-9a-fA-F]{64}", s):
        raw = bytes.fromhex(s)
    else:
        raw = base64.b64decode(s, validate=True)
    if len(raw) != 32:
        raise PdslxError("INVALID_KEY", f"Ed25519 public key must be 32 bytes, got {len(raw)}")
    return Ed25519PublicKey.from_public_bytes(raw)


def _assert_safe_path(entry_name: str) -> None:
    if not entry_name or len(entry_name) > 200:
        raise PdslxError("INVALID_PATH", f"Illegal archive path length: {entry_name}")
    if "\0" in entry_name or "\\" in entry_name or entry_name.startswith("/"):
        raise PdslxError("PATH_TRAVERSAL", f"Unsafe archive path rejected: {entry_name}")
    for seg in entry_name.split("/"):
        if not seg or seg in (".", ".."):
            raise PdslxError("PATH_TRAVERSAL", f"Path traversal rejected: {entry_name}")


def _parse_semver(ver: str) -> tuple[int, int, int, str | None] | None:
    m = SEMVER_RE.match(ver.strip())
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)), m.group(4))


def _cmp_semver(a: str, b: str) -> int:
    pa, pb = _parse_semver(a), _parse_semver(b)
    if not pa or not pb:
        return -1 if a < b else (1 if a > b else 0)
    if pa[:3] != pb[:3]:
        return -1 if pa[:3] < pb[:3] else 1
    if pa[3] == pb[3]:
        return 0
    if pa[3] is None:
        return 1
    if pb[3] is None:
        return -1
    return -1 if pa[3] < pb[3] else 1


def satisfies_semver_range(version: str, range_expr: str) -> bool:
    if not _parse_semver(version):
        return False
    expr = range_expr.strip()
    if not expr or expr == "*":
        return True
    for tok in expr.split():
        if tok.startswith(">="):
            if _cmp_semver(version, tok[2:]) < 0:
                return False
        elif tok.startswith("<="):
            if _cmp_semver(version, tok[2:]) > 0:
                return False
        elif tok.startswith(">"):
            if _cmp_semver(version, tok[1:]) <= 0:
                return False
        elif tok.startswith("<"):
            if _cmp_semver(version, tok[1:]) >= 0:
                return False
        elif tok.startswith("="):
            if _cmp_semver(version, tok[1:]) != 0:
                return False
        elif tok.startswith("^"):
            base = _parse_semver(tok[1:])
            if not base or _cmp_semver(version, tok[1:]) < 0:
                return False
            upper = (
                f"{base[0] + 1}.0.0"
                if base[0] > 0
                else (f"0.{base[1] + 1}.0" if base[1] > 0 else f"0.0.{base[2] + 1}")
            )
            if _cmp_semver(version, upper) >= 0:
                return False
        elif tok.startswith("~"):
            base = _parse_semver(tok[1:])
            if not base or _cmp_semver(version, tok[1:]) < 0:
                return False
            if _cmp_semver(version, f"{base[0]}.{base[1] + 1}.0") >= 0:
                return False
        else:
            if not _parse_semver(tok) or _cmp_semver(version, tok) != 0:
                return False
    return True


def _canonical_cert_message(cert: dict[str, Any]) -> bytes:
    text = "\n".join(
        [
            "PERIO-DSL-EXT-CERT-V1",
            f"keyId={cert['keyId']}",
            f"rootKeyId={cert['rootKeyId']}",
            f"algorithm={cert['algorithm']}",
            f"publicKey={cert['publicKey']}",
            f"notBefore={cert['notBefore']}",
            f"notAfter={cert['notAfter']}",
        ]
    )
    return text.encode("utf-8")


def _parse_iso_utc(raw: str) -> datetime:
    s = raw.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def _resolve_signing_key(
    sig: dict[str, Any],
    *,
    trusted_pubkeys: dict[str, str] | None = None,
    trusted_root_pubkeys: dict[str, str] | None = None,
    extra_trusted_pubkeys: dict[str, str] | None = None,
    revoked_key_ids: set[str] | None = None,
    now: datetime | None = None,
) -> tuple[Ed25519PublicKey, str]:
    key_id = sig.get("keyId")
    if not isinstance(key_id, str) or not key_id.strip():
        raise PdslxError("INVALID_SIGNATURE", "Missing signature keyId")
    if sig.get("algorithm") != "Ed25519":
        raise PdslxError("INVALID_SIGNATURE", "Unsupported signature algorithm")

    revoked = REVOKED_EXTENSION_KEY_IDS if revoked_key_ids is None else revoked_key_ids
    if key_id in revoked:
        raise PdslxError("KEY_REVOKED", f'Signing key "{key_id}" has been revoked')

    roots = {**TRUSTED_EXTENSION_ROOT_PUBKEYS, **(trusted_root_pubkeys or {})}
    official = {**TRUSTED_EXTENSION_PUBKEYS, **(trusted_pubkeys or {})}
    custom = (
        parse_extra_pubkeys(settings.PERIO_EXTRA_EXT_PUBKEYS)
        if extra_trusted_pubkeys is None
        else extra_trusted_pubkeys
    )
    cur_now = now or datetime.now(timezone.utc)

    cert = sig.get("keyCert")
    if cert is not None:
        if not isinstance(cert, dict):
            raise PdslxError("INVALID_CERT", "keyCert must be an object")
        if cert.get("schemaVersion") != 1 or cert.get("algorithm") != "Ed25519":
            raise PdslxError("INVALID_CERT", "Unsupported certificate format")
        if cert.get("keyId") != key_id:
            raise PdslxError("INVALID_CERT", "Certificate keyId mismatch")
        root_key_id = cert.get("rootKeyId")
        if not isinstance(root_key_id, str) or root_key_id in revoked:
            raise PdslxError("KEY_REVOKED", "Certificate root key is missing or revoked")
        try:
            nb = _parse_iso_utc(str(cert["notBefore"]))
            na = _parse_iso_utc(str(cert["notAfter"]))
        except Exception as exc:
            raise PdslxError("INVALID_CERT", "Invalid certificate validity timestamps") from exc
        if cur_now < nb or cur_now > na:
            raise PdslxError("CERT_EXPIRED", f'Subkey certificate "{key_id}" expired or not yet valid')
        root_encoded = roots.get(root_key_id)
        if not root_encoded:
            raise PdslxError("UNTRUSTED_KEY", f'Unknown master root keyId "{root_key_id}"')
        root_pub = _decode_pubkey(root_encoded)
        try:
            cert_sig = base64.b64decode(str(cert["rootSignatureBase64"]).strip(), validate=True)
            root_pub.verify(cert_sig, _canonical_cert_message(cert))
        except (InvalidSignature, ValueError, KeyError) as exc:
            raise PdslxError("INVALID_SIGNATURE", "Subkey certificate root signature verification failed") from exc
        return (_decode_pubkey(str(cert["publicKey"])), "official")

    if key_id in official:
        return (_decode_pubkey(official[key_id]), "official")
    if key_id in custom:
        return (_decode_pubkey(custom[key_id]), "custom")
    raise PdslxError("UNTRUSTED_KEY", f'Unknown or untrusted signing keyId "{key_id}"')


def verify_pdslx_bytes(
    archive_bytes: bytes,
    *,
    trusted_pubkeys: dict[str, str] | None = None,
    trusted_root_pubkeys: dict[str, str] | None = None,
    extra_trusted_pubkeys: dict[str, str] | None = None,
    revoked_key_ids: set[str] | None = None,
    now: datetime | None = None,
) -> VerifiedPdslx:
    if len(archive_bytes) > MAX_ARCHIVE_BYTES:
        raise PdslxError("ARCHIVE_TOO_LARGE", f"Package exceeds {MAX_ARCHIVE_BYTES} bytes limit")
    if len(archive_bytes) < 22:
        raise PdslxError("INVALID_ZIP", "Archive too small to be a valid .pdslx file")

    package_sha256 = hashlib.sha256(archive_bytes).hexdigest()

    try:
        zf = zipfile.ZipFile(io.BytesIO(archive_bytes), mode="r")
    except zipfile.BadZipFile as exc:
        raise PdslxError("INVALID_ZIP", f"Corrupted .pdslx archive: {exc}") from exc

    with zf:
        infos = zf.infolist()
        if len(infos) > MAX_ENTRIES:
            raise PdslxError("ZIP_LIMIT_EXCEEDED", f"Too many archive entries ({len(infos)} > {MAX_ENTRIES})")

        seen: set[str] = set()
        total_declared = 0
        files_map: dict[str, bytes] = {}
        for info in infos:
            name = info.filename
            if name.endswith("/"):
                _assert_safe_path(name[:-1])
                continue
            _assert_safe_path(name)
            if name in seen:
                raise PdslxError("DUPLICATE_ENTRY", f'Duplicate archive entry "{name}"')
            seen.add(name)

            unix_mode = (info.external_attr >> 16) & 0o170000
            if unix_mode == stat.S_IFLNK:
                raise PdslxError("SYMLINK_FORBIDDEN", f'Symlink entry rejected: "{name}"')
            if info.file_size > MAX_SINGLE_FILE_BYTES:
                raise PdslxError("ZIP_BOMB", f'Entry "{name}" exceeds single file size limit')
            if info.compress_size > 0 and info.file_size / info.compress_size > MAX_COMPRESSION_RATIO:
                raise PdslxError("ZIP_BOMB", f'Entry "{name}" compression ratio exceeds {MAX_COMPRESSION_RATIO}:1')
            if info.compress_size == 0 and info.file_size > 0:
                raise PdslxError("ZIP_BOMB", f'Entry "{name}" suspicious 0-byte compressed size')
            total_declared += info.file_size
            if total_declared > MAX_TOTAL_UNCOMPRESSED_BYTES:
                raise PdslxError("ZIP_BOMB", "Total declared uncompressed size exceeds 8 MB limit")

            # Read capped bytes to guard against spoofed headers.
            with zf.open(info, "r") as stream:
                data = stream.read(MAX_SINGLE_FILE_BYTES + 1)
            if len(data) > MAX_SINGLE_FILE_BYTES:
                raise PdslxError("ZIP_BOMB", f'Actual inflated size of "{name}" exceeds 4 MB')
            if info.compress_size > 0 and len(data) / info.compress_size > MAX_COMPRESSION_RATIO:
                raise PdslxError("ZIP_BOMB", f'Actual compression ratio of "{name}" exceeds {MAX_COMPRESSION_RATIO}:1')
            files_map[name] = data

        if sum(len(v) for v in files_map.values()) > MAX_TOTAL_UNCOMPRESSED_BYTES:
            raise PdslxError("ZIP_BOMB", "Actual uncompressed total exceeds 8 MB limit")

    manifest_bytes = files_map.get("manifest.json")
    sig_bytes = files_map.get("signature.sig")
    if manifest_bytes is None or sig_bytes is None:
        raise PdslxError("MISSING_REQUIRED_FILE", "Archive must contain manifest.json and signature.sig")

    try:
        sig_obj = json.loads(sig_bytes.decode("utf-8"))
    except Exception as exc:
        raise PdslxError("INVALID_SIGNATURE", "signature.sig is not valid UTF-8 JSON") from exc
    if not isinstance(sig_obj, dict):
        raise PdslxError("INVALID_SIGNATURE", "signature.sig must be a JSON object")

    pub_key, trust_level = _resolve_signing_key(
        sig_obj,
        trusted_pubkeys=trusted_pubkeys,
        trusted_root_pubkeys=trusted_root_pubkeys,
        extra_trusted_pubkeys=extra_trusted_pubkeys,
        revoked_key_ids=revoked_key_ids,
        now=now,
    )
    try:
        raw_sig = base64.b64decode(str(sig_obj.get("signatureBase64", "")).strip(), validate=True)
        pub_key.verify(raw_sig, manifest_bytes)
    except (InvalidSignature, ValueError) as exc:
        raise PdslxError("INVALID_SIGNATURE", "Ed25519 signature verification failed") from exc

    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except Exception as exc:
        raise PdslxError("INVALID_MANIFEST", "manifest.json is not valid UTF-8 JSON") from exc
    if not isinstance(manifest, dict):
        raise PdslxError("INVALID_MANIFEST", "manifest.json must be a JSON object")

    if manifest.get("schemaVersion") != 1:
        raise PdslxError("INVALID_MANIFEST", f"Unsupported schemaVersion: {manifest.get('schemaVersion')}")
    ext_id = str(manifest.get("id", ""))
    version = str(manifest.get("version", ""))
    _assert_safe_id_and_version(ext_id, version)
    if manifest.get("extApiVersion") != HOST_EXT_API_VERSION:
        raise PdslxError("EXTENSION_INCOMPATIBLE", f"Unsupported extApiVersion: {manifest.get('extApiVersion')}")
    core_range = manifest.get("coreVersionRange")
    if not isinstance(core_range, str) or not satisfies_semver_range(CORE_HOST_VERSION, core_range):
        raise PdslxError("EXTENSION_INCOMPATIBLE", f'core v{CORE_HOST_VERSION} does not satisfy "{core_range}"')
    runtime = manifest.get("runtime")
    if runtime not in ("wasm-v1", "declarative-v1"):
        raise PdslxError("INVALID_MANIFEST", f"Unsupported runtime: {runtime}")
    caps = manifest.get("capabilities")
    if not isinstance(caps, list) or not caps:
        raise PdslxError("INVALID_MANIFEST", "capabilities must be a non-empty array")
    for cap in caps:
        if not isinstance(cap, str) or cap not in KNOWN_CAPABILITIES:
            raise PdslxError("EXTENSION_INCOMPATIBLE", f'Unknown capability "{cap}"')
    if manifest.get("riskLevel") not in ("low", "medium", "high"):
        raise PdslxError("INVALID_MANIFEST", "Invalid riskLevel")
    if manifest.get("clinicalDataImpact") not in ("none", "derived", "synthetic"):
        raise PdslxError("INVALID_MANIFEST", "Invalid clinicalDataImpact")
    manifest_files = manifest.get("files")
    if not isinstance(manifest_files, dict):
        raise PdslxError("INVALID_MANIFEST", "manifest.files must be an object")

    for rel, digest in manifest_files.items():
        _assert_safe_path(rel)
        if rel in ("manifest.json", "signature.sig"):
            raise PdslxError("INVALID_MANIFEST", f'manifest.files must not include "{rel}"')
        if not isinstance(digest, str) or not SHA256_HEX_RE.match(digest):
            raise PdslxError("INVALID_MANIFEST", f'Invalid SHA-256 hex for "{rel}"')

    actual_payload = sorted(k for k in files_map.keys() if k not in ("manifest.json", "signature.sig"))
    expected_payload = sorted(manifest_files.keys())
    extra = set(actual_payload) - set(expected_payload)
    if extra:
        raise PdslxError("UNMANIFESTED_FILE", f"Unregistered extra file(s): {', '.join(sorted(extra))}")
    for rel in expected_payload:
        if rel not in files_map:
            raise PdslxError("MISSING_REQUIRED_FILE", f'Manifest file missing: "{rel}"')
        got = hashlib.sha256(files_map[rel]).hexdigest()
        if got != manifest_files[rel]:
            raise PdslxError("HASH_MISMATCH", f'SHA-256 mismatch for "{rel}"')

    if "LICENSE" not in files_map:
        raise PdslxError("MISSING_REQUIRED_FILE", "Archive must include LICENSE")
    if runtime == "wasm-v1" and "payload/module.wasm" not in files_map:
        raise PdslxError("MISSING_REQUIRED_FILE", "wasm-v1 package missing payload/module.wasm")
    if runtime == "declarative-v1" and "payload/rules.json" not in files_map:
        raise PdslxError("MISSING_REQUIRED_FILE", "declarative-v1 package missing payload/rules.json")

    return VerifiedPdslx(
        manifest=manifest,
        package_sha256=package_sha256,
        trust_level=trust_level,
        signing_key_id=str(sig_obj["keyId"]),
    )


def persist_verified_package(extension_id: str, version: str, archive_bytes: bytes) -> Path:
    dest = package_file_path(extension_id, version)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(archive_bytes)
    return dest


def delete_package_dir(extension_id: str) -> None:
    if not EXTENSION_ID_RE.match(extension_id):
        return
    pkg_dir = extensions_base_dir() / "packages" / extension_id
    if pkg_dir.is_dir():
        for child in pkg_dir.iterdir():
            if child.is_file():
                child.unlink(missing_ok=True)
        try:
            pkg_dir.rmdir()
        except OSError:
            pass


async def download_package_bytes(url: str, *, timeout_seconds: float = 30.0) -> bytes:
    if not (url.startswith("https://") or url.startswith("http://")):
        raise PdslxError("INVALID_URL", "Download URL must use http:// or https://")
    total = 0
    chunks: list[bytes] = []
    async with httpx.AsyncClient(timeout=timeout_seconds, follow_redirects=True) as client:
        async with client.stream("GET", url) as resp:
            if resp.status_code != 200:
                raise PdslxError("DOWNLOAD_FAILED", f"HTTP {resp.status_code} from {url}")
            cl = resp.headers.get("content-length")
            if cl and cl.isdigit() and int(cl) > MAX_ARCHIVE_BYTES:
                raise PdslxError("ARCHIVE_TOO_LARGE", f"Remote package exceeds {MAX_ARCHIVE_BYTES} bytes")
            async for chunk in resp.aiter_bytes():
                total += len(chunk)
                if total > MAX_ARCHIVE_BYTES:
                    raise PdslxError("ARCHIVE_TOO_LARGE", f"Streamed package exceeds {MAX_ARCHIVE_BYTES} bytes")
                chunks.append(chunk)
    return b"".join(chunks)
