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
import ipaddress
import json
import os
import re
import stat
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from app.config import settings

# Plan B (single CI Secret Ed25519): official release public keys (keyId -> pubkey).
# Multiple keyIds may coexist during rotation transitions.
# TODO: inject production Ed25519 public keys before release.
TRUSTED_EXTENSION_PUBKEYS: dict[str, str] = {
    "release-2026": "I43ljuZuDkVIOKkISzYVYp1oOKVnYEaX7v5Z78BQDUM=",
}

# Revoked signing key IDs.
REVOKED_EXTENSION_KEY_IDS: set[str] = set()

ALLOWED_SIGNATURE_FIELDS = frozenset({"keyId", "algorithm", "signatureBase64", "signedAt"})

CORE_HOST_VERSION = "2.0.0"
HOST_EXT_API_VERSION = 1

MAX_ARCHIVE_BYTES = 2 * 1024 * 1024
MAX_TOTAL_UNCOMPRESSED_BYTES = 8 * 1024 * 1024
MAX_SINGLE_FILE_BYTES = 4 * 1024 * 1024
MAX_COMPRESSION_RATIO = 20
MAX_ENTRIES = 20

# Signed registry limits & cache policy (Decisions 2B, 3A, 6B).
DEFAULT_REGISTRY_URLS: tuple[str, ...] = (
    "https://periochart.gingiva.top:18443/api/downloads/extensions-registry.json",
    "https://github.com/kqstone/perio-chart/releases/download/dsl-ext-registry/extensions-registry.json",
)
MAX_REGISTRY_BYTES = 512 * 1024
MAX_SIG_BYTES = 16 * 1024
REGISTRY_CACHE_TTL_SECONDS = 300
REGISTRY_STALE_SECONDS = 7 * 24 * 3600

RISK_RANK = {"low": 0, "medium": 1, "high": 2}
IMPACT_RANK = {"none": 0, "derived": 1, "synthetic": 2}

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


@dataclass
class VerifiedRegistry:
    registry: dict[str, Any]
    signature: dict[str, Any]
    trust_level: str  # "official" | "custom"
    signing_key_id: str
    registry_bytes: bytes


@dataclass
class RegistryFetchResult:
    registry: dict[str, Any] | None
    source_url: str | None
    fetched_at: str | None
    from_cache: bool
    stale: bool
    verification_failed: bool
    error_code: str | None
    error_message: str | None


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


def _resolve_signing_key(
    sig: dict[str, Any],
    *,
    trusted_pubkeys: dict[str, str] | None = None,
    extra_trusted_pubkeys: dict[str, str] | None = None,
    revoked_key_ids: set[str] | None = None,
) -> tuple[Ed25519PublicKey, str]:
    unknown_keys = sorted(set(sig.keys()) - ALLOWED_SIGNATURE_FIELDS)
    if unknown_keys:
        raise PdslxError(
            "INVALID_SIGNATURE",
            f"Unexpected field(s) in signature.sig: {', '.join(unknown_keys)}",
        )
    key_id = sig.get("keyId")
    if not isinstance(key_id, str) or not key_id.strip():
        raise PdslxError("INVALID_SIGNATURE", "Missing signature keyId")
    if sig.get("algorithm") != "Ed25519":
        raise PdslxError("INVALID_SIGNATURE", "Unsupported signature algorithm")
    sig_b64 = sig.get("signatureBase64")
    if not isinstance(sig_b64, str) or not sig_b64.strip():
        raise PdslxError("INVALID_SIGNATURE", "Missing signatureBase64")
    signed_at = sig.get("signedAt")
    if not isinstance(signed_at, str) or not signed_at.strip():
        raise PdslxError("INVALID_SIGNATURE", "Missing signedAt")

    revoked = REVOKED_EXTENSION_KEY_IDS if revoked_key_ids is None else revoked_key_ids
    if key_id in revoked:
        raise PdslxError("KEY_REVOKED", f'Signing key "{key_id}" has been revoked')

    official = {**TRUSTED_EXTENSION_PUBKEYS, **(trusted_pubkeys or {})}
    custom = (
        parse_extra_pubkeys(settings.PERIO_EXTRA_EXT_PUBKEYS)
        if extra_trusted_pubkeys is None
        else extra_trusted_pubkeys
    )

    if key_id in official:
        return (_decode_pubkey(official[key_id]), "official")
    if key_id in custom:
        return (_decode_pubkey(custom[key_id]), "custom")
    raise PdslxError("UNTRUSTED_KEY", f'Unknown or untrusted signing keyId "{key_id}"')


def verify_pdslx_bytes(
    archive_bytes: bytes,
    *,
    trusted_pubkeys: dict[str, str] | None = None,
    extra_trusted_pubkeys: dict[str, str] | None = None,
    revoked_key_ids: set[str] | None = None,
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
        extra_trusted_pubkeys=extra_trusted_pubkeys,
        revoked_key_ids=revoked_key_ids,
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


def compare_semver(a: str, b: str) -> int:
    return _cmp_semver(a, b)


def requires_reconsent_on_upgrade(prev_manifest: dict[str, Any] | None, next_manifest: dict[str, Any]) -> bool:
    """Decision 6B: pause & require re-consent only on consentVersion bump or risk/impact escalation."""
    if not prev_manifest:
        return False
    prev_consent = int(prev_manifest.get("consentVersion", 1) or 1)
    next_consent = int(next_manifest.get("consentVersion", 1) or 1)
    if next_consent > prev_consent:
        return True
    if RISK_RANK.get(str(next_manifest.get("riskLevel", "low")), 0) > RISK_RANK.get(
        str(prev_manifest.get("riskLevel", "low")), 0
    ):
        return True
    if IMPACT_RANK.get(str(next_manifest.get("clinicalDataImpact", "none")), 0) > IMPACT_RANK.get(
        str(prev_manifest.get("clinicalDataImpact", "none")), 0
    ):
        return True
    return False


def derive_signature_url(registry_url: str) -> str:
    trimmed = registry_url.strip()
    if "?" in trimmed:
        base, query = trimmed.split("?", 1)
        query = f"?{query}"
    else:
        base, query = trimmed, ""
    if base.endswith(".json"):
        return f"{base[:-5]}.sig{query}"
    return f"{base}.sig{query}"


def configured_registry_urls() -> list[str]:
    raw = settings.PERIO_DSL_EXT_REGISTRY_URLS.strip()
    if not raw:
        return list(DEFAULT_REGISTRY_URLS)
    if raw.lower() in ("none", "off", "disabled"):
        return []
    return [u.strip() for u in raw.split(",") if u.strip()]


def prioritize_package_urls(urls: list[str]) -> list[str]:
    """Decision 2B: domestic NAS mirror first, GitHub Release fallback, then others."""
    nas: list[str] = []
    github: list[str] = []
    other: list[str] = []
    seen: set[str] = set()
    for raw in urls:
        u = str(raw or "").strip()
        if not u or u in seen:
            continue
        seen.add(u)
        parsed = urlparse(u)
        host = (parsed.hostname or "").lower()
        path = parsed.path or ""
        if "periochart.gingiva.top" in host or path.startswith("/api/downloads/"):
            nas.append(u)
        elif host == "github.com" or host.endswith(".github.com") or host.endswith(".githubusercontent.com"):
            github.append(u)
        else:
            other.append(u)
    return nas + github + other


def find_revocation_match(
    revoked_list: list[dict[str, Any]] | None,
    *,
    ext_id: str,
    version: str | None = None,
    sha256: str | None = None,
) -> dict[str, Any] | None:
    if not revoked_list:
        return None
    sha_norm = sha256.lower() if sha256 else None
    for rec in revoked_list:
        if not isinstance(rec, dict) or rec.get("id") != ext_id:
            continue
        rec_sha = rec.get("sha256")
        if rec_sha:
            if sha_norm and str(rec_sha).lower() == sha_norm:
                return rec
            continue
        rec_ver = rec.get("version")
        if rec_ver:
            if version and str(rec_ver) == version:
                return rec
            continue
        return rec
    return None


def is_registry_entry_compatible(entry: dict[str, Any]) -> tuple[bool, str | None]:
    ext_api = entry.get("extApiVersion")
    if ext_api != HOST_EXT_API_VERSION:
        return (
            False,
            f"需要扩展接口 v{ext_api}（当前宿主为 v{HOST_EXT_API_VERSION}），请升级应用或使用兼容版本的扩展包",
        )
    core_range = entry.get("coreVersionRange")
    if not isinstance(core_range, str) or not satisfies_semver_range(CORE_HOST_VERSION, core_range):
        return (
            False,
            f"需要 PerioDSL 核心 {core_range}（当前为 v{CORE_HOST_VERSION}）",
        )
    return (True, None)


def registry_cache_path() -> Path:
    return extensions_base_dir() / "registry-cache.json"


def verify_signed_registry_bytes(
    registry_bytes: bytes,
    signature_obj: dict[str, Any],
    *,
    trusted_pubkeys: dict[str, str] | None = None,
    extra_trusted_pubkeys: dict[str, str] | None = None,
    revoked_key_ids: set[str] | None = None,
) -> VerifiedRegistry:
    if not isinstance(signature_obj, dict):
        raise PdslxError("INVALID_SIGNATURE", "extensions-registry.sig must be a JSON object")
    pub_key, trust_level = _resolve_signing_key(
        signature_obj,
        trusted_pubkeys=trusted_pubkeys,
        extra_trusted_pubkeys=extra_trusted_pubkeys,
        revoked_key_ids=revoked_key_ids,
    )
    try:
        raw_sig = base64.b64decode(str(signature_obj.get("signatureBase64", "")).strip(), validate=True)
        pub_key.verify(raw_sig, registry_bytes)
    except (InvalidSignature, ValueError) as exc:
        raise PdslxError("INVALID_SIGNATURE", "Registry Ed25519 signature verification failed") from exc

    try:
        parsed = json.loads(registry_bytes.decode("utf-8"))
    except Exception as exc:
        raise PdslxError("INVALID_REGISTRY", "extensions-registry.json is not valid UTF-8 JSON") from exc

    if (
        not isinstance(parsed, dict)
        or parsed.get("schemaVersion") != 1
        or not isinstance(parsed.get("generatedAt"), str)
        or not parsed["generatedAt"].strip()
        or not isinstance(parsed.get("extensions"), list)
    ):
        raise PdslxError("INVALID_REGISTRY", "Malformed extensions-registry.json")
    revoked = parsed.get("revokedExtensions")
    if revoked is not None:
        if not isinstance(revoked, list):
            raise PdslxError("INVALID_REGISTRY", "revokedExtensions must be an array")
        for rec in revoked:
            if (
                not isinstance(rec, dict)
                or not isinstance(rec.get("id"), str)
                or not isinstance(rec.get("reason"), dict)
                or not isinstance(rec["reason"].get("zh"), str)
                or not isinstance(rec.get("revokedAt"), str)
            ):
                raise PdslxError("INVALID_REGISTRY", "Malformed revokedExtensions entry")
    return VerifiedRegistry(
        registry=parsed,
        signature=signature_obj,
        trust_level=trust_level,
        signing_key_id=str(signature_obj["keyId"]),
        registry_bytes=registry_bytes,
    )


def _parse_iso_ts(value: str | None) -> float | None:
    if not value or not isinstance(value, str):
        return None
    try:
        s = value.strip()
        if s.endswith("Z"):
            s = s[:-1] + "+00:00"
        dt = datetime.fromisoformat(s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp()
    except Exception:
        return None


def save_cached_registry(registry_bytes: bytes, signature_obj: dict[str, Any], source_url: str) -> None:
    path = registry_cache_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "registry_text": registry_bytes.decode("utf-8"),
        "signature": signature_obj,
        "fetched_at": datetime.now(timezone.utc).isoformat(),
        "source_url": source_url,
    }
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def load_cached_registry(
    *,
    trusted_pubkeys: dict[str, str] | None = None,
    extra_trusted_pubkeys: dict[str, str] | None = None,
    revoked_key_ids: set[str] | None = None,
) -> dict[str, Any] | None:
    path = registry_cache_path()
    if not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        reg_text = raw["registry_text"]
        sig_obj = raw["signature"]
        fetched_at = str(raw.get("fetched_at") or "")
        source_url = str(raw.get("source_url") or "")
        verified = verify_signed_registry_bytes(
            reg_text.encode("utf-8"),
            sig_obj,
            trusted_pubkeys=trusted_pubkeys,
            extra_trusted_pubkeys=extra_trusted_pubkeys,
            revoked_key_ids=revoked_key_ids,
        )
    except Exception:
        return None
    fetched_ts = _parse_iso_ts(fetched_at) or 0.0
    age_seconds = max(0.0, datetime.now(timezone.utc).timestamp() - fetched_ts)
    return {
        "verified": verified,
        "fetched_at": fetched_at,
        "source_url": source_url,
        "age_seconds": age_seconds,
        "stale": age_seconds > REGISTRY_STALE_SECONDS,
    }


def _assert_safe_download_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise PdslxError("INVALID_URL", "Download URL must use http:// or https://")
    host = parsed.hostname
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return
    # Block link-local / cloud metadata endpoints while keeping RFC1918 intranet usable.
    if ip.is_link_local:
        raise PdslxError("INVALID_URL", f"Blocked link-local metadata address: {host}")


async def _stream_get_capped(url: str, *, max_bytes: int, timeout_seconds: float) -> bytes:
    _assert_safe_download_url(url)
    total = 0
    chunks: list[bytes] = []
    async with httpx.AsyncClient(
        timeout=timeout_seconds, follow_redirects=True, max_redirects=5, trust_env=False
    ) as client:
        async with client.stream("GET", url) as resp:
            if resp.status_code != 200:
                raise PdslxError("DOWNLOAD_FAILED", f"HTTP {resp.status_code} from {url}")
            cl = resp.headers.get("content-length")
            if cl and cl.isdigit() and int(cl) > max_bytes:
                raise PdslxError("ARCHIVE_TOO_LARGE", f"Remote response exceeds {max_bytes} bytes")
            async for chunk in resp.aiter_bytes():
                total += len(chunk)
                if total > max_bytes:
                    raise PdslxError("ARCHIVE_TOO_LARGE", f"Streamed response exceeds {max_bytes} bytes")
                chunks.append(chunk)
    return b"".join(chunks)


async def fetch_registry_with_fallback(
    *,
    force_refresh: bool = False,
    timeout_seconds: float = 10.0,
) -> RegistryFetchResult:
    cached = load_cached_registry()
    if (
        not force_refresh
        and cached is not None
        and cached["age_seconds"] < REGISTRY_CACHE_TTL_SECONDS
    ):
        return RegistryFetchResult(
            registry=cached["verified"].registry,
            source_url=cached["source_url"],
            fetched_at=cached["fetched_at"],
            from_cache=True,
            stale=cached["stale"],
            verification_failed=False,
            error_code=None,
            error_message=None,
        )

    urls = configured_registry_urls()
    if not urls:
        if cached is not None:
            return RegistryFetchResult(
                registry=cached["verified"].registry,
                source_url=cached["source_url"],
                fetched_at=cached["fetched_at"],
                from_cache=True,
                stale=cached["stale"],
                verification_failed=False,
                error_code="REGISTRY_DISABLED",
                error_message="已关闭外网扩展目录拉取，当前显示本地缓存",
            )
        return RegistryFetchResult(
            registry=None,
            source_url=None,
            fetched_at=None,
            from_cache=False,
            stale=False,
            verification_failed=False,
            error_code="REGISTRY_DISABLED",
            error_message="已关闭外网扩展目录拉取，可使用离线上传或手动 URL 安装",
        )

    min_ts = (
        _parse_iso_ts(cached["verified"].registry.get("generatedAt"))
        if cached is not None
        else None
    )
    errors: list[str] = []
    verification_failed = False
    last_verify_code: str | None = None

    for reg_url in urls:
        sig_url = derive_signature_url(reg_url)
        try:
            reg_bytes = await _stream_get_capped(
                reg_url, max_bytes=MAX_REGISTRY_BYTES, timeout_seconds=timeout_seconds
            )
            sig_bytes = await _stream_get_capped(
                sig_url, max_bytes=MAX_SIG_BYTES, timeout_seconds=timeout_seconds
            )
        except Exception as exc:
            errors.append(f"{reg_url}: {exc}")
            continue

        try:
            sig_obj = json.loads(sig_bytes.decode("utf-8"))
            verified = verify_signed_registry_bytes(reg_bytes, sig_obj)
        except PdslxError as exc:
            verification_failed = True
            last_verify_code = exc.code
            errors.append(f"{reg_url}: {exc.code} ({exc.message})")
            continue
        except Exception as exc:
            verification_failed = True
            last_verify_code = "INVALID_SIGNATURE"
            errors.append(f"{reg_url}: INVALID_SIGNATURE ({exc})")
            continue

        next_ts = _parse_iso_ts(verified.registry.get("generatedAt"))
        if min_ts is not None and (next_ts is None or next_ts < min_ts):
            verification_failed = True
            last_verify_code = "REGISTRY_ROLLBACK_REJECTED"
            errors.append(
                f"{reg_url}: REGISTRY_ROLLBACK_REJECTED ({verified.registry.get('generatedAt')})"
            )
            continue

        save_cached_registry(reg_bytes, sig_obj, reg_url)
        return RegistryFetchResult(
            registry=verified.registry,
            source_url=reg_url,
            fetched_at=datetime.now(timezone.utc).isoformat(),
            from_cache=False,
            stale=False,
            verification_failed=False,
            error_code=None,
            error_message=None,
        )

    err_code = last_verify_code if verification_failed else "REGISTRY_OFFLINE"
    err_msg = (
        f"远端扩展目录签名校验失败（{'；'.join(errors)}）"
        if verification_failed
        else f"无法连接扩展目录源（{'；'.join(errors)}）"
    )
    if cached is not None:
        return RegistryFetchResult(
            registry=cached["verified"].registry,
            source_url=cached["source_url"],
            fetched_at=cached["fetched_at"],
            from_cache=True,
            stale=cached["stale"],
            verification_failed=verification_failed,
            error_code=err_code,
            error_message=err_msg,
        )
    return RegistryFetchResult(
        registry=None,
        source_url=None,
        fetched_at=None,
        from_cache=False,
        stale=False,
        verification_failed=verification_failed,
        error_code=err_code,
        error_message=err_msg,
    )


async def download_package_bytes(url: str, *, timeout_seconds: float = 30.0) -> bytes:
    return await _stream_get_capped(url, max_bytes=MAX_ARCHIVE_BYTES, timeout_seconds=timeout_seconds)


async def download_package_with_fallback(
    urls: list[str],
    *,
    expected_sha256: str | None = None,
    timeout_seconds: float = 15.0,
) -> tuple[bytes, str]:
    ordered = prioritize_package_urls(urls)
    if not ordered:
        raise PdslxError("NO_SOURCE_URL", "扩展条目未配置下载地址")
    errors: list[str] = []
    for url in ordered:
        try:
            data = await download_package_bytes(url, timeout_seconds=timeout_seconds)
        except Exception as exc:
            errors.append(f"{url}: {exc}")
            continue
        if expected_sha256:
            got = hashlib.sha256(data).hexdigest()
            if got != expected_sha256.lower():
                raise PdslxError(
                    "HASH_MISMATCH",
                    f"扩展包 SHA-256 与签名目录不一致（expected {expected_sha256.lower()}, got {got}）",
                )
        return (data, url)
    raise PdslxError("ALL_SOURCES_FAILED", f"所有扩展源下载失败（{'；'.join(errors)}）")
