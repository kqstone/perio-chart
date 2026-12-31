"""Tests for `.pdslx` DSL extension API, admin permissions, 6B consent, and 5B audit."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import zipfile
from datetime import datetime, timezone

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from httpx import AsyncClient
from sqlalchemy import text

from app import dsl_ext_service
from app.config import settings
from app.db import async_session_maker
from tests.conftest import auth, login


def _build_signed_pdslx(
    priv: Ed25519PrivateKey,
    *,
    key_id: str,
    ext_id: str = "test-api-ext",
    version: str = "1.0.0",
    tamper_payload: bool = False,
    traversal_entry: bool = False,
    extra_sig_fields: dict | None = None,
    consent_version: int = 1,
    risk_level: str = "high",
    clinical_data_impact: str = "synthetic",
) -> bytes:
    rules_bytes = json.dumps({"schemaVersion": 1}).encode("utf-8")
    license_bytes = b"MIT License"
    files_map = {
        "payload/rules.json": hashlib.sha256(rules_bytes).hexdigest(),
        "LICENSE": hashlib.sha256(license_bytes).hexdigest(),
    }
    manifest = {
        "schemaVersion": 1,
        "id": ext_id,
        "version": version,
        "extApiVersion": 1,
        "coreVersionRange": ">=2.0.0 <3.0.0",
        "name": {"zh": "API 测试扩展", "en": "API Test Extension"},
        "description": {"zh": "测试用", "en": "Test"},
        "author": "Test",
        "license": "MIT",
        "runtime": "declarative-v1",
        "capabilities": ["value_expr"],
        "riskLevel": risk_level,
        "clinicalDataImpact": clinical_data_impact,
        "consentVersion": consent_version,
        "riskSummary": {"zh": "非临床模拟数据", "en": "Non-clinical"},
        "files": files_map,
    }
    manifest_bytes = json.dumps(manifest, ensure_ascii=False).encode("utf-8")
    sig_b64 = base64.b64encode(priv.sign(manifest_bytes)).decode("ascii")
    sig_payload = {
        "keyId": key_id,
        "algorithm": "Ed25519",
        "signatureBase64": sig_b64,
        "signedAt": datetime.now(timezone.utc).isoformat(),
    }
    if extra_sig_fields:
        sig_payload.update(extra_sig_fields)
    sig_bytes = json.dumps(sig_payload).encode("utf-8")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", manifest_bytes)
        zf.writestr("signature.sig", sig_bytes)
        zf.writestr("payload/rules.json", b"{}" if tamper_payload else rules_bytes)
        zf.writestr("LICENSE", license_bytes)
        if traversal_entry:
            zf.writestr("../evil.txt", b"nope")
    return buf.getvalue()


@pytest.mark.asyncio
async def test_dsl_extension_lifecycle_permissions_and_audit(client: AsyncClient, tmp_path, monkeypatch):
    # Configure isolated temp extension storage and runtime-generated test Ed25519 keypair.
    priv = Ed25519PrivateKey.generate()
    pub_raw = priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    pub_b64 = base64.b64encode(pub_raw).decode("ascii")

    monkeypatch.setattr(settings, "PERIO_DSL_EXT_DIR", str(tmp_path / "dsl-ext"))
    monkeypatch.setattr(dsl_ext_service, "TRUSTED_EXTENSION_PUBKEYS", {"test-key-1": pub_b64})
    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", set())

    admin_token = await login(client, "admin", "AdminPass1!")

    # Provision two normal workbench users via admin endpoint.
    u1_res = await client.post(
        "/api/admin/users",
        headers=auth(admin_token),
        json={"username": "dsldoc1", "email": "dsldoc1@example.com", "password": "DocPassword1!"},
    )
    assert u1_res.status_code in (200, 201), u1_res.text
    u1_id = u1_res.json()["id"]
    u2_res = await client.post(
        "/api/admin/users",
        headers=auth(admin_token),
        json={"username": "dsldoc2", "email": "dsldoc2@example.com", "password": "DocPassword1!"},
    )
    assert u2_res.status_code in (200, 201), u2_res.text

    u1_token = await login(client, "dsldoc1", "DocPassword1!")
    u2_token = await login(client, "dsldoc2", "DocPassword1!")

    # 1. Normal users get 403 on admin endpoints; admin gets 403 on workbench endpoints.
    assert (await client.get("/api/admin/dsl-extensions", headers=auth(u1_token))).status_code == 403
    assert (await client.get("/api/dsl-extensions/available", headers=auth(admin_token))).status_code == 403
    assert (await client.get("/api/patients", headers=auth(admin_token))).status_code == 403

    # 2. Tampered, path-traversal, and revoked-key packages must be rejected.
    tampered = _build_signed_pdslx(priv, key_id="test-key-1", tamper_payload=True)
    r_bad = await client.post(
        "/api/admin/dsl-extensions/upload",
        headers=auth(admin_token),
        files={"file": ("bad.pdslx", tampered, "application/octet-stream")},
    )
    assert r_bad.status_code == 400
    assert r_bad.json()["detail"]["code"] == "HASH_MISMATCH"

    traversal = _build_signed_pdslx(priv, key_id="test-key-1", traversal_entry=True)
    r_trav = await client.post(
        "/api/admin/dsl-extensions/upload",
        headers=auth(admin_token),
        files={"file": ("trav.pdslx", traversal, "application/octet-stream")},
    )
    assert r_trav.status_code == 400
    assert r_trav.json()["detail"]["code"] == "PATH_TRAVERSAL"

    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", {"test-key-1"})
    valid_v1 = _build_signed_pdslx(priv, key_id="test-key-1", version="1.0.0")
    r_rev = await client.post(
        "/api/admin/dsl-extensions/upload",
        headers=auth(admin_token),
        files={"file": ("rev.pdslx", valid_v1, "application/octet-stream")},
    )
    assert r_rev.status_code == 400
    assert r_rev.json()["detail"]["code"] == "KEY_REVOKED"
    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", set())

    # 3. Upload valid v1.0.0 package (starts disabled, scope=selected_users).
    r_up = await client.post(
        "/api/admin/dsl-extensions/upload",
        headers=auth(admin_token),
        files={"file": ("ext-1.0.0.pdslx", valid_v1, "application/octet-stream")},
    )
    assert r_up.status_code == 200, r_up.text
    info = r_up.json()
    assert info["extension_id"] == "test-api-ext"
    assert info["enabled"] is False
    assert info["scope"] == "selected_users"
    assert info["trust_level"] == "official"

    # 4. Enabling requires consent_accepted=True (Decision 6B: single checkbox).
    fake_hash = "a" * 64
    r_no_consent = await client.post(
        "/api/admin/dsl-extensions/test-api-ext/enable",
        headers=auth(admin_token),
        json={"consent_accepted": False, "consent_text_sha256": fake_hash},
    )
    assert r_no_consent.status_code == 400

    r_en = await client.post(
        "/api/admin/dsl-extensions/test-api-ext/enable",
        headers=auth(admin_token),
        json={"consent_accepted": True, "consent_text_sha256": fake_hash},
    )
    assert r_en.status_code == 200, r_en.text

    # 5. Default selected_users allowlist: neither user sees it before grant.
    assert (await client.get("/api/dsl-extensions/available", headers=auth(u1_token))).json()["items"] == []
    assert (await client.get("/api/dsl-extensions/test-api-ext/package", headers=auth(u1_token))).status_code == 403

    # Grant dsldoc1 only.
    r_scope = await client.put(
        "/api/admin/dsl-extensions/test-api-ext/scope",
        headers=auth(admin_token),
        json={"scope": "selected_users", "user_ids": [u1_id]},
    )
    assert r_scope.status_code == 200, r_scope.text

    avail1 = (await client.get("/api/dsl-extensions/available", headers=auth(u1_token))).json()["items"]
    assert len(avail1) == 1 and avail1[0]["consented"] is False
    assert (await client.get("/api/dsl-extensions/available", headers=auth(u2_token))).json()["items"] == []
    assert (await client.get("/api/dsl-extensions/test-api-ext/package", headers=auth(u2_token))).status_code == 403

    # dsldoc1 signs user-side consent and downloads package.
    r_uc = await client.post(
        "/api/dsl-extensions/test-api-ext/consent",
        headers=auth(u1_token),
        json={"consent_accepted": True, "consent_text_sha256": "b" * 64},
    )
    assert r_uc.status_code == 200
    r_pkg = await client.get("/api/dsl-extensions/test-api-ext/package", headers=auth(u1_token))
    assert r_pkg.status_code == 200
    assert r_pkg.content == valid_v1

    # 6. Upgrade to v1.1.0 -> version_changed flagged to dsldoc1, rollback restores v1.0.0.
    valid_v11 = _build_signed_pdslx(priv, key_id="test-key-1", version="1.1.0")
    r_up2 = await client.post(
        "/api/admin/dsl-extensions/upload",
        headers=auth(admin_token),
        files={"file": ("ext-1.1.0.pdslx", valid_v11, "application/octet-stream")},
    )
    assert r_up2.status_code == 200
    assert r_up2.json()["can_rollback"] is True
    avail1_after = (await client.get("/api/dsl-extensions/available", headers=auth(u1_token))).json()["items"]
    assert avail1_after[0]["version"] == "1.1.0"
    assert avail1_after[0]["version_changed"] is True

    r_rb = await client.post(
        "/api/admin/dsl-extensions/test-api-ext/rollback",
        headers=auth(admin_token),
    )
    assert r_rb.status_code == 200
    assert r_rb.json()["version"] == "1.0.0"

    # 7. Switch scope to all_users -> dsldoc2 can now see and download it.
    assert (
        await client.put(
            "/api/admin/dsl-extensions/test-api-ext/scope",
            headers=auth(admin_token),
            json={"scope": "all_users", "user_ids": []},
        )
    ).status_code == 200
    avail2 = (await client.get("/api/dsl-extensions/available", headers=auth(u2_token))).json()["items"]
    assert len(avail2) == 1

    # 8. Decision 5B: charts table has NO extension_tags column; chart.dsl_apply persists
    #    extensions_used and synthetic_data in audit metadata only.
    async with async_session_maker() as db:
        if db.bind.dialect.name == "sqlite":
            cols = [row[1] for row in (await db.execute(text("PRAGMA table_info(charts)"))).all()]
        else:
            cols = [
                row[0]
                for row in (
                    await db.execute(
                        text(
                            "SELECT column_name FROM information_schema.columns "
                            "WHERE table_name = 'charts'"
                        )
                    )
                ).all()
            ]
        assert "extension_tags" not in cols

    pat = await client.post(
        "/api/patients",
        headers=auth(u1_token),
        json={"name": "测试患者脱敏", "record_no": "SYN-EXT-001", "gender": "male"},
    )
    assert pat.status_code == 201, pat.text
    ch = await client.post(
        f"/api/patients/{pat.json()['id']}/charts",
        headers=auth(u1_token),
        json={"chart_date": "2026-12-30", "data": {}},
    )
    assert ch.status_code == 201, ch.text
    cid = ch.json()["id"]

    upd = await client.put(
        f"/api/charts/{cid}",
        headers=auth(u1_token),
        json={
            "data": {
                "16": {
                    "tooth_type": "natural",
                    "probing_depth_buccal": [4, 3, 5],
                    "probing_depth_lingual": [3, 2, 3],
                }
            },
            "audit_source": "dsl",
            "dsl_meta": {
                "dsl_version": 2,
                "dsl_source": "manual",
                "patch_count": 6,
                "extensions_used": [
                    {
                        "id": "test-api-ext",
                        "version": "1.0.0",
                        "impact": "synthetic",
                        "patch_count": 6,
                    }
                ],
                "synthetic_data": True,
            },
        },
    )
    assert upd.status_code == 200, upd.text

    audit_res = await client.get(f"/api/charts/{cid}/audit", headers=auth(u1_token))
    assert audit_res.status_code == 200
    dsl_events = [e for e in audit_res.json()["items"] if e["action"] == "chart.dsl_apply"]
    assert len(dsl_events) == 1
    meta = dsl_events[0]["metadata"]
    assert meta["synthetic_data"] is True
    assert meta["extensions_used"][0]["id"] == "test-api-ext"

    # 9. Uninstall removes package row but keeps consent history intact.
    assert (
        await client.delete("/api/admin/dsl-extensions/test-api-ext", headers=auth(admin_token))
    ).status_code == 200
    async with async_session_maker() as db:
        consent_count = (
            await db.execute(text("SELECT COUNT(*) FROM dsl_extension_consents WHERE extension_id = 'test-api-ext'"))
        ).scalar_one()
        assert consent_count >= 2


def test_dsl_extension_plan_b_signing_verification(monkeypatch):
    """Plan B single-key verification, rotation coexistence, revocation, custom keys, and strict schema."""
    assert not hasattr(dsl_ext_service, "TRUSTED_EXTENSION_ROOT_PUBKEYS")

    def _gen_pair():
        priv = Ed25519PrivateKey.generate()
        pub_b64 = base64.b64encode(
            priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
        ).decode("ascii")
        return priv, pub_b64

    priv_a, pub_a = _gen_pair()
    priv_b, pub_b = _gen_pair()
    priv_org, pub_org = _gen_pair()

    monkeypatch.setattr(
        dsl_ext_service,
        "TRUSTED_EXTENSION_PUBKEYS",
        {"release-2026-a": pub_a, "release-2026-b": pub_b},
    )
    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", set())
    monkeypatch.setattr(settings, "PERIO_EXTRA_EXT_PUBKEYS", json.dumps({"org-key-1": pub_org}))

    # Single-key official + dual concurrent keyIds for rotation
    pkg_a = _build_signed_pdslx(priv_a, key_id="release-2026-a")
    verified_a = dsl_ext_service.verify_pdslx_bytes(pkg_a)
    assert verified_a.trust_level == "official"
    assert verified_a.signing_key_id == "release-2026-a"

    pkg_b = _build_signed_pdslx(priv_b, key_id="release-2026-b")
    verified_b = dsl_ext_service.verify_pdslx_bytes(pkg_b)
    assert verified_b.trust_level == "official"
    assert verified_b.signing_key_id == "release-2026-b"

    # Unknown keyId rejected
    pkg_unknown = _build_signed_pdslx(priv_org, key_id="unknown-key")
    with pytest.raises(dsl_ext_service.PdslxError) as exc_unknown:
        dsl_ext_service.verify_pdslx_bytes(pkg_unknown)
    assert exc_unknown.value.code == "UNTRUSTED_KEY"

    # Revoked official keyId rejected
    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", {"release-2026-a"})
    with pytest.raises(dsl_ext_service.PdslxError) as exc_revoked:
        dsl_ext_service.verify_pdslx_bytes(pkg_a)
    assert exc_revoked.value.code == "KEY_REVOKED"
    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", set())

    # Custom org key accepted as trust_level="custom", rejected if revoked
    pkg_org = _build_signed_pdslx(priv_org, key_id="org-key-1")
    verified_org = dsl_ext_service.verify_pdslx_bytes(pkg_org)
    assert verified_org.trust_level == "custom"

    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", {"org-key-1"})
    with pytest.raises(dsl_ext_service.PdslxError) as exc_org_rev:
        dsl_ext_service.verify_pdslx_bytes(pkg_org)
    assert exc_org_rev.value.code == "KEY_REVOKED"
    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", set())

    # Legacy keyCert and unknown signature fields strictly rejected
    pkg_key_cert = _build_signed_pdslx(
        priv_a,
        key_id="release-2026-a",
        extra_sig_fields={"keyCert": {"schemaVersion": 1}},
    )
    with pytest.raises(dsl_ext_service.PdslxError) as exc_cert:
        dsl_ext_service.verify_pdslx_bytes(pkg_key_cert)
    assert exc_cert.value.code == "INVALID_SIGNATURE"
    assert "keyCert" in exc_cert.value.message

    pkg_extra_field = _build_signed_pdslx(
        priv_a,
        key_id="release-2026-a",
        extra_sig_fields={"unexpectedField": "boom"},
    )
    with pytest.raises(dsl_ext_service.PdslxError) as exc_extra:
        dsl_ext_service.verify_pdslx_bytes(pkg_extra_field)
    assert exc_extra.value.code == "INVALID_SIGNATURE"
    assert "unexpectedField" in exc_extra.value.message


@pytest.mark.asyncio
async def test_dsl_extension_registry_catalog_upgrade_downgrade_and_revocation(
    client: AsyncClient, tmp_path, monkeypatch
):
    priv = Ed25519PrivateKey.generate()
    pub_b64 = base64.b64encode(
        priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    ).decode("ascii")

    monkeypatch.setattr(settings, "PERIO_DSL_EXT_DIR", str(tmp_path / "dsl-ext-reg"))
    monkeypatch.setattr(dsl_ext_service, "TRUSTED_EXTENSION_PUBKEYS", {"reg-key": pub_b64})
    monkeypatch.setattr(dsl_ext_service, "REVOKED_EXTENSION_KEY_IDS", set())

    def sign_reg(obj: dict) -> tuple[bytes, bytes]:
        reg_bytes = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        sig = {
            "keyId": "reg-key",
            "algorithm": "Ed25519",
            "signatureBase64": base64.b64encode(priv.sign(reg_bytes)).decode("ascii"),
            "signedAt": obj["generatedAt"],
        }
        return reg_bytes, json.dumps(sig).encode("utf-8")

    pkg_v10 = _build_signed_pdslx(
        priv, key_id="reg-key", ext_id="cat-ext", version="1.0.0",
        consent_version=1, risk_level="low", clinical_data_impact="none",
    )
    pkg_v11 = _build_signed_pdslx(
        priv, key_id="reg-key", ext_id="cat-ext", version="1.1.0",
        consent_version=1, risk_level="low", clinical_data_impact="none",
    )
    pkg_v12 = _build_signed_pdslx(
        priv, key_id="reg-key", ext_id="cat-ext", version="1.2.0",
        consent_version=2, risk_level="high", clinical_data_impact="synthetic",
    )

    state = {
        "files": {},
        "nas_down": False,
        "fetch_calls": 0,
    }

    async def fake_stream_get(url: str, *, max_bytes: int, timeout_seconds: float) -> bytes:
        state["fetch_calls"] += 1
        if state["nas_down"] and "periochart.gingiva.top" in url:
            raise dsl_ext_service.PdslxError("DOWNLOAD_FAILED", "NAS down")
        if url not in state["files"]:
            raise dsl_ext_service.PdslxError("DOWNLOAD_FAILED", f"404 {url}")
        data = state["files"][url]
        if len(data) > max_bytes:
            raise dsl_ext_service.PdslxError("ARCHIVE_TOO_LARGE", "too large")
        return data

    monkeypatch.setattr(dsl_ext_service, "_stream_get_capped", fake_stream_get)

    nas_reg = "https://periochart.gingiva.top:18443/api/downloads/extensions-registry.json"
    nas_sig = "https://periochart.gingiva.top:18443/api/downloads/extensions-registry.sig"
    gh_reg = "https://github.com/kqstone/perio-chart/releases/download/dsl-ext-registry/extensions-registry.json"
    gh_sig = "https://github.com/kqstone/perio-chart/releases/download/dsl-ext-registry/extensions-registry.sig"
    pkg_nas_url = "https://periochart.gingiva.top:18443/api/downloads/cat-ext.pdslx"
    pkg_gh_url = "https://github.com/kqstone/perio-chart/releases/download/tag/cat-ext.pdslx"

    def set_remote_registry(version: str, pkg_bytes: bytes, *, generated_at: str, consent_ver: int, risk: str, impact: str, revoked=None, sha_override=None, tamper_sig=False):
        obj = {
            "schemaVersion": 1,
            "generatedAt": generated_at,
            "extensions": [
                {
                    "id": "cat-ext",
                    "version": version,
                    "extApiVersion": 1,
                    "coreVersionRange": ">=2.0.0 <3.0.0",
                    "name": {"zh": "目录测试扩展", "en": "Cat Ext"},
                    "description": {"zh": "测试", "en": "Test"},
                    "riskLevel": risk,
                    "clinicalDataImpact": impact,
                    "consentVersion": consent_ver,
                    "sizeBytes": len(pkg_bytes),
                    "sha256": sha_override or hashlib.sha256(pkg_bytes).hexdigest(),
                    "urls": [pkg_gh_url, pkg_nas_url],  # intentionally reversed to verify 2B reordering
                }
            ],
        }
        if revoked is not None:
            obj["revokedExtensions"] = revoked
        rb, sb = sign_reg(obj)
        if tamper_sig:
            rb = rb + b" "
        state["files"][nas_reg] = rb
        state["files"][nas_sig] = sb
        state["files"][gh_reg] = rb
        state["files"][gh_sig] = sb
        state["files"][pkg_nas_url] = pkg_bytes
        state["files"][pkg_gh_url] = pkg_bytes

    admin_token = await login(client, "admin", "AdminPass1!")
    u_res = await client.post(
        "/api/admin/users",
        headers=auth(admin_token),
        json={"username": "catdoc", "email": "catdoc@example.com", "password": "DocPassword1!"},
    )
    assert u_res.status_code in (200, 201)
    u_id = u_res.json()["id"]
    u_token = await login(client, "catdoc", "DocPassword1!")

    # Normal user gets 403 on new admin registry endpoints
    assert (await client.get("/api/admin/dsl-extensions/registry", headers=auth(u_token))).status_code == 403
    assert (
        await client.post(
            "/api/admin/dsl-extensions/install-registry",
            headers=auth(u_token),
            json={"extension_id": "cat-ext"},
        )
    ).status_code == 403

    # 1. NAS down -> falls back to GitHub; cache hits on second non-refresh request
    set_remote_registry("1.0.0", pkg_v10, generated_at="2026-12-31T01:00:00Z", consent_ver=1, risk="low", impact="none")
    state["nas_down"] = True
    r1 = await client.get("/api/admin/dsl-extensions/registry?refresh=0", headers=auth(admin_token))
    assert r1.status_code == 200
    d1 = r1.json()
    assert d1["source_url"] == gh_reg
    assert d1["from_cache"] is False
    assert d1["items"][0]["status"] == "not_installed"

    calls_before = state["fetch_calls"]
    r2 = await client.get("/api/admin/dsl-extensions/registry?refresh=0", headers=auth(admin_token))
    assert r2.status_code == 200 and r2.json()["from_cache"] is True
    assert state["fetch_calls"] == calls_before
    state["nas_down"] = False

    # 2. Tampered remote registry rejected with verification_failed=True, falls back to valid cache
    set_remote_registry("1.0.0", pkg_v10, generated_at="2026-12-31T02:00:00Z", consent_ver=1, risk="low", impact="none", tamper_sig=True)
    r_bad = await client.get("/api/admin/dsl-extensions/registry?refresh=1", headers=auth(admin_token))
    assert r_bad.status_code == 200
    assert r_bad.json()["verification_failed"] is True
    assert r_bad.json()["from_cache"] is True

    # 3. Timestamp rollback rejected
    set_remote_registry("1.0.0", pkg_v10, generated_at="2026-12-30T00:00:00Z", consent_ver=1, risk="low", impact="none")
    r_rb = await client.get("/api/admin/dsl-extensions/registry?refresh=1", headers=auth(admin_token))
    assert r_rb.json()["verification_failed"] is True
    assert r_rb.json()["error_code"] == "REGISTRY_ROLLBACK_REJECTED"

    # 4. SHA-256 mismatch on install-registry rejected
    set_remote_registry(
        "1.0.0", pkg_v10, generated_at="2026-12-31T03:00:00Z",
        consent_ver=1, risk="low", impact="none", sha_override="0" * 64,
    )
    await client.get("/api/admin/dsl-extensions/registry?refresh=1", headers=auth(admin_token))
    r_hash = await client.post(
        "/api/admin/dsl-extensions/install-registry",
        headers=auth(admin_token),
        json={"extension_id": "cat-ext"},
    )
    assert r_hash.status_code == 400
    assert r_hash.json()["detail"]["code"] == "HASH_MISMATCH"

    # 5. Install v1.0.0 from registry (NAS first), enable, grant user
    set_remote_registry("1.0.0", pkg_v10, generated_at="2026-12-31T04:00:00Z", consent_ver=1, risk="low", impact="none")
    await client.get("/api/admin/dsl-extensions/registry?refresh=1", headers=auth(admin_token))
    r_inst = await client.post(
        "/api/admin/dsl-extensions/install-registry",
        headers=auth(admin_token),
        json={"extension_id": "cat-ext", "expected_version": "1.0.0"},
    )
    assert r_inst.status_code == 200, r_inst.text
    assert r_inst.json()["version"] == "1.0.0"
    assert (
        await client.post(
            "/api/admin/dsl-extensions/cat-ext/enable",
            headers=auth(admin_token),
            json={"consent_accepted": True, "consent_text_sha256": "a" * 64},
        )
    ).status_code == 200
    await client.put(
        "/api/admin/dsl-extensions/cat-ext/scope",
        headers=auth(admin_token),
        json={"scope": "selected_users", "user_ids": [u_id]},
    )
    await client.post(
        "/api/dsl-extensions/cat-ext/consent",
        headers=auth(u_token),
        json={"consent_accepted": True, "consent_text_sha256": "b" * 64},
    )

    # 6. Regular update v1.0.0 -> v1.1.0 keeps enabled=True (6B)
    set_remote_registry("1.1.0", pkg_v11, generated_at="2026-12-31T05:00:00Z", consent_ver=1, risk="low", impact="none")
    cat11 = (await client.get("/api/admin/dsl-extensions/registry?refresh=1", headers=auth(admin_token))).json()
    assert cat11["items"][0]["update_status"] == "available"
    assert cat11["items"][0]["reconsent_on_update"] is False
    r_u11 = await client.post(
        "/api/admin/dsl-extensions/install-registry",
        headers=auth(admin_token),
        json={"extension_id": "cat-ext", "expected_version": "1.1.0"},
    )
    assert r_u11.status_code == 200
    assert r_u11.json()["enabled"] is True
    assert r_u11.json()["reconsent_required"] is False

    # 7. Downgrade upload v1.0.0 over v1.1.0 rejected
    r_down = await client.post(
        "/api/admin/dsl-extensions/upload",
        headers=auth(admin_token),
        files={"file": ("cat-1.0.0.pdslx", pkg_v10, "application/octet-stream")},
    )
    assert r_down.status_code == 400
    assert r_down.json()["detail"]["code"] == "DOWNGRADE_REJECTED"

    # 8. Escalation update v1.1.0 -> v1.2.0 auto-pauses (6B)
    set_remote_registry("1.2.0", pkg_v12, generated_at="2026-12-31T06:00:00Z", consent_ver=2, risk="high", impact="synthetic")
    cat12 = (await client.get("/api/admin/dsl-extensions/registry?refresh=1", headers=auth(admin_token))).json()
    assert cat12["items"][0]["reconsent_on_update"] is True
    r_u12 = await client.post(
        "/api/admin/dsl-extensions/install-registry",
        headers=auth(admin_token),
        json={"extension_id": "cat-ext", "expected_version": "1.2.0"},
    )
    assert r_u12.status_code == 200
    assert r_u12.json()["enabled"] is False
    assert r_u12.json()["reconsent_required"] is True

    # Re-enable as admin -> workbench user must also re-consent because consentVersion bumped
    assert (
        await client.post(
            "/api/admin/dsl-extensions/cat-ext/enable",
            headers=auth(admin_token),
            json={"consent_accepted": True, "consent_text_sha256": "c" * 64},
        )
    ).status_code == 200
    avail_u = (await client.get("/api/dsl-extensions/available", headers=auth(u_token))).json()["items"]
    assert len(avail_u) == 1 and avail_u[0]["consented"] is False

    # 9. Revoke v1.2.0 in registry -> hidden from workbench, package download 403, admin enable blocked
    set_remote_registry(
        "1.2.0", pkg_v12, generated_at="2026-12-31T07:00:00Z",
        consent_ver=2, risk="high", impact="synthetic",
        revoked=[{"id": "cat-ext", "version": "1.2.0", "reason": {"zh": "严重缺陷"}, "revokedAt": "2026-12-31T07:00:00Z"}],
    )
    cat_rev = (await client.get("/api/admin/dsl-extensions/registry?refresh=1", headers=auth(admin_token))).json()
    assert cat_rev["items"][0]["status"] == "revoked"
    assert (await client.get("/api/dsl-extensions/available", headers=auth(u_token))).json()["items"] == []
    assert (await client.get("/api/dsl-extensions/cat-ext/package", headers=auth(u_token))).status_code == 403
    r_en_rev = await client.post(
        "/api/admin/dsl-extensions/cat-ext/enable",
        headers=auth(admin_token),
        json={"consent_accepted": True, "consent_text_sha256": "d" * 64},
    )
    assert r_en_rev.status_code == 400
    assert r_en_rev.json()["detail"]["code"] == "EXTENSION_REVOKED"

    # Cleanup
    assert (await client.delete("/api/admin/dsl-extensions/cat-ext", headers=auth(admin_token))).status_code == 200
