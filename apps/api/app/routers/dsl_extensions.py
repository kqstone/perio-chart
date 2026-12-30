"""Admin and workbench endpoints for `.pdslx` DSL extensions.

Access control (Decisions 4A, 5B, 6B):
- Admin routes (`/api/admin/dsl-extensions/*`): `Depends(require_admin)`.
  Normal workbench accounts always get 403.
- Workbench routes (`/api/dsl-extensions/*`): `Depends(require_workbench_user)`.
  Admins cannot enter the workbench or read patient data.
- Default scope is `selected_users` (allowlist); admin may toggle `all_users`.
- Decision 6B: single-checkbox consent recorded in append-only
  `dsl_extension_consents` and business `audit_events`.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Depends, File, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from account_kit.deps import require_admin
from app.audit import record_event, safe_audit
from app.db import get_db
from app.dsl_ext_service import (
    MAX_ARCHIVE_BYTES,
    PdslxError,
    delete_package_dir,
    download_package_bytes,
    package_file_path,
    persist_verified_package,
    verify_pdslx_bytes,
)
from app.models import DslExtensionConsent, DslExtensionGrant, DslExtensionPackage
from app.role_guard import require_workbench_user

router = APIRouter(tags=["dsl-extensions"])


class InstallUrlPayload(BaseModel):
    url: str = Field(min_length=8, max_length=1024)


class ConsentEnablePayload(BaseModel):
    consent_accepted: bool
    consent_text_sha256: str = Field(pattern=r"^[0-9a-fA-F]{64}$")


class ScopeUpdatePayload(BaseModel):
    scope: Literal["selected_users", "all_users"]
    user_ids: list[uuid.UUID] = Field(default_factory=list)


def _client_ip(request: Request) -> str:
    return (request.client.host if request.client else "") or ""


async def _audit_ext(
    db: AsyncSession,
    actor,
    action: str,
    summary: str,
    metadata: dict,
    request: Request,
    *,
    role: str = "admin",
) -> None:
    async with safe_audit(db):
        await record_event(
            db,
            owner_id=actor.id,
            user=actor,
            entity_type="dsl_extension",
            entity_id=None,
            action=action,
            summary=summary,
            metadata=metadata,
            request=request,
        )


def _serialize_admin_row(
    row: DslExtensionPackage,
    granted_user_ids: list[str],
    latest_consent_version: str | None,
) -> dict:
    return {
        "id": str(row.id),
        "extension_id": row.extension_id,
        "version": row.version,
        "previous_version": row.previous_version,
        "manifest": row.manifest_json,
        "package_sha256": row.package_sha256,
        "trust_level": row.trust_level,
        "signing_key_id": row.signing_key_id,
        "enabled": bool(row.enabled),
        "scope": row.scope,
        "granted_user_ids": granted_user_ids,
        "admin_consented_version": latest_consent_version,
        "can_rollback": bool(
            row.previous_version
            and package_file_path(row.extension_id, row.previous_version).is_file()
        ),
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


async def _upsert_verified_package(
    db: AsyncSession,
    admin,
    raw_bytes: bytes,
    request: Request,
    *,
    source: str,
) -> dict:
    try:
        verified = verify_pdslx_bytes(raw_bytes)
    except PdslxError as exc:
        await _audit_ext(
            db,
            admin,
            "dsl_ext.verify_failed",
            f"扩展包校验失败：{exc.code}",
            {"code": exc.code, "reason": exc.message, "source": source},
            request,
        )
        await db.commit()
        raise HTTPException(
            status_code=400,
            detail={"code": exc.code, "message": exc.message},
        ) from exc

    ext_id = str(verified.manifest["id"])
    version = str(verified.manifest["version"])
    persist_verified_package(ext_id, version, raw_bytes)

    existing = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    now = datetime.now(timezone.utc)
    if existing is None:
        row = DslExtensionPackage(
            extension_id=ext_id,
            version=version,
            previous_version=None,
            manifest_json=verified.manifest,
            package_sha256=verified.package_sha256,
            previous_package_sha256=None,
            trust_level=verified.trust_level,
            signing_key_id=verified.signing_key_id,
            enabled=False,
            scope="selected_users",
            installed_by=admin.id,
            created_at=now,
            updated_at=now,
        )
        db.add(row)
    else:
        if existing.version != version:
            existing.previous_version = existing.version
            existing.previous_package_sha256 = existing.package_sha256
        existing.version = version
        existing.manifest_json = verified.manifest
        existing.package_sha256 = verified.package_sha256
        existing.trust_level = verified.trust_level
        existing.signing_key_id = verified.signing_key_id
        existing.updated_at = now
        row = existing

    await _audit_ext(
        db,
        admin,
        "dsl_ext.install",
        f"安装 DSL 扩展 {ext_id} v{version}",
        {
            "extension_id": ext_id,
            "extension_version": version,
            "package_sha256": verified.package_sha256,
            "trust_level": verified.trust_level,
            "signing_key_id": verified.signing_key_id,
            "risk_level": verified.manifest.get("riskLevel"),
            "clinical_data_impact": verified.manifest.get("clinicalDataImpact"),
            "source": source,
        },
        request,
    )
    await db.commit()
    await db.refresh(row)

    grants = (
        await db.execute(
            select(DslExtensionGrant.user_id).where(DslExtensionGrant.extension_id == ext_id)
        )
    ).scalars().all()
    latest_consent = (
        await db.execute(
            select(DslExtensionConsent.extension_version)
            .where(
                DslExtensionConsent.actor_type == "admin",
                DslExtensionConsent.extension_id == ext_id,
            )
            .order_by(DslExtensionConsent.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    return _serialize_admin_row(row, [str(uid) for uid in grants], latest_consent)


@router.get("/api/admin/dsl-extensions")
async def list_admin_extensions(
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    rows = (
        await db.execute(select(DslExtensionPackage).order_by(DslExtensionPackage.extension_id))
    ).scalars().all()
    grants = (await db.execute(select(DslExtensionGrant))).scalars().all()
    grants_by_ext: dict[str, list[str]] = {}
    for g in grants:
        grants_by_ext.setdefault(g.extension_id, []).append(str(g.user_id))
    consents = (
        await db.execute(
            select(DslExtensionConsent)
            .where(DslExtensionConsent.actor_type == "admin")
            .order_by(DslExtensionConsent.created_at.desc())
        )
    ).scalars().all()
    latest_by_ext: dict[str, str] = {}
    for c in consents:
        latest_by_ext.setdefault(c.extension_id, c.extension_version)
    return {
        "items": [
            _serialize_admin_row(
                row,
                grants_by_ext.get(row.extension_id, []),
                latest_by_ext.get(row.extension_id),
            )
            for row in rows
        ]
    }


@router.post("/api/admin/dsl-extensions/upload")
async def upload_extension(
    request: Request,
    file: UploadFile = File(...),
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    raw = await file.read(MAX_ARCHIVE_BYTES + 1)
    if len(raw) > MAX_ARCHIVE_BYTES:
        raise HTTPException(
            status_code=400,
            detail={"code": "ARCHIVE_TOO_LARGE", "message": "扩展包超过 2 MB 上限"},
        )
    return await _upsert_verified_package(db, admin, raw, request, source="offline_upload")


@router.post("/api/admin/dsl-extensions/install-url")
async def install_extension_from_url(
    payload: InstallUrlPayload,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    try:
        raw = await download_package_bytes(payload.url.strip())
    except PdslxError as exc:
        raise HTTPException(
            status_code=400,
            detail={"code": exc.code, "message": exc.message},
        ) from exc
    return await _upsert_verified_package(db, admin, raw, request, source=payload.url.strip())


@router.post("/api/admin/dsl-extensions/{ext_id}/enable")
async def enable_extension(
    ext_id: str,
    payload: ConsentEnablePayload,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    if not payload.consent_accepted:
        raise HTTPException(
            status_code=400,
            detail={"code": "CONSENT_REQUIRED", "message": "须勾选知情同意后方可开启扩展"},
        )
    row = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="扩展不存在")

    now = datetime.now(timezone.utc)
    consent = DslExtensionConsent(
        actor_type="admin",
        actor_id=admin.id,
        extension_id=row.extension_id,
        extension_version=row.version,
        package_sha256=row.package_sha256,
        consent_version=int(row.manifest_json.get("consentVersion", 1)),
        consent_text_sha256=payload.consent_text_sha256.lower(),
        ip=_client_ip(request),
        created_at=now,
    )
    db.add(consent)
    row.enabled = True
    row.updated_at = now
    await _audit_ext(
        db,
        admin,
        "dsl_ext.enable",
        f"开启 DSL 扩展 {row.extension_id} v{row.version}",
        {
            "extension_id": row.extension_id,
            "extension_version": row.version,
            "package_sha256": row.package_sha256,
            "scope": row.scope,
            "consent_version": consent.consent_version,
            "consent_text_sha256": consent.consent_text_sha256,
        },
        request,
    )
    await db.commit()
    return {"ok": True, "enabled": True, "extension_id": row.extension_id, "version": row.version}


@router.post("/api/admin/dsl-extensions/{ext_id}/disable")
async def disable_extension(
    ext_id: str,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    row = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="扩展不存在")
    row.enabled = False
    row.updated_at = datetime.now(timezone.utc)
    await _audit_ext(
        db,
        admin,
        "dsl_ext.disable",
        f"停用 DSL 扩展 {row.extension_id} v{row.version}",
        {
            "extension_id": row.extension_id,
            "extension_version": row.version,
            "package_sha256": row.package_sha256,
        },
        request,
    )
    await db.commit()
    return {"ok": True, "enabled": False, "extension_id": row.extension_id}


@router.put("/api/admin/dsl-extensions/{ext_id}/scope")
async def update_extension_scope(
    ext_id: str,
    payload: ScopeUpdatePayload,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    row = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="扩展不存在")

    scope_before = row.scope
    row.scope = payload.scope
    row.updated_at = datetime.now(timezone.utc)
    await db.execute(
        delete(DslExtensionGrant).where(DslExtensionGrant.extension_id == ext_id)
    )
    dedup_ids = list(dict.fromkeys(payload.user_ids))
    if payload.scope == "selected_users":
        for uid in dedup_ids:
            db.add(
                DslExtensionGrant(
                    extension_id=ext_id,
                    user_id=uid,
                    granted_by=admin.id,
                )
            )
    await _audit_ext(
        db,
        admin,
        "dsl_ext.scope_update",
        f"更新扩展作用域 {ext_id}: {scope_before} -> {payload.scope}",
        {
            "extension_id": ext_id,
            "scope_before": scope_before,
            "scope_after": payload.scope,
            "granted_count": len(dedup_ids) if payload.scope == "selected_users" else None,
        },
        request,
    )
    await db.commit()
    return {
        "ok": True,
        "extension_id": ext_id,
        "scope": row.scope,
        "granted_user_ids": [str(u) for u in dedup_ids] if payload.scope == "selected_users" else [],
    }


@router.post("/api/admin/dsl-extensions/{ext_id}/rollback")
async def rollback_extension(
    ext_id: str,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    row = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="扩展不存在")
    if not row.previous_version:
        raise HTTPException(status_code=400, detail="没有可回滚的上一版本")
    prev_path = package_file_path(ext_id, row.previous_version)
    if not prev_path.is_file():
        raise HTTPException(status_code=400, detail="上一版本包文件不存在")

    prev_bytes = prev_path.read_bytes()
    try:
        verified = verify_pdslx_bytes(prev_bytes)
    except PdslxError as exc:
        raise HTTPException(status_code=400, detail={"code": exc.code, "message": exc.message}) from exc

    old_ver = row.version
    row.version = row.previous_version
    row.package_sha256 = verified.package_sha256
    row.manifest_json = verified.manifest
    row.trust_level = verified.trust_level
    row.signing_key_id = verified.signing_key_id
    row.previous_version = None
    row.previous_package_sha256 = None
    row.updated_at = datetime.now(timezone.utc)
    await _audit_ext(
        db,
        admin,
        "dsl_ext.rollback",
        f"回滚 DSL 扩展 {ext_id}: {old_ver} -> {row.version}",
        {
            "extension_id": ext_id,
            "from_version": old_ver,
            "to_version": row.version,
            "package_sha256": row.package_sha256,
        },
        request,
    )
    await db.commit()
    return {"ok": True, "extension_id": ext_id, "version": row.version}


@router.delete("/api/admin/dsl-extensions/{ext_id}")
async def uninstall_extension(
    ext_id: str,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    row = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="扩展不存在")

    ver = row.version
    sha = row.package_sha256
    delete_package_dir(ext_id)
    await db.execute(
        delete(DslExtensionGrant).where(DslExtensionGrant.extension_id == ext_id)
    )
    await db.delete(row)
    # Historical consent rows in `dsl_extension_consents` are intentionally kept!
    await _audit_ext(
        db,
        admin,
        "dsl_ext.uninstall",
        f"卸载 DSL 扩展 {ext_id} v{ver}",
        {"extension_id": ext_id, "extension_version": ver, "package_sha256": sha},
        request,
    )
    await db.commit()
    return {"ok": True, "extension_id": ext_id}


# --- Workbench user routes (admins get 403 via require_workbench_user) ------


async def _user_is_authorized(db: AsyncSession, user_id: uuid.UUID, row: DslExtensionPackage) -> bool:
    if not row.enabled:
        return False
    if row.scope == "all_users":
        return True
    hit = (
        await db.execute(
            select(DslExtensionGrant.id).where(
                DslExtensionGrant.extension_id == row.extension_id,
                DslExtensionGrant.user_id == user_id,
            )
        )
    ).scalar_one_or_none()
    return hit is not None


@router.get("/api/dsl-extensions/available")
async def list_available_extensions(
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    rows = (
        await db.execute(
            select(DslExtensionPackage)
            .where(DslExtensionPackage.enabled.is_(True))
            .order_by(DslExtensionPackage.extension_id)
        )
    ).scalars().all()
    if not rows:
        return {"items": []}

    user_grants = set(
        (
            await db.execute(
                select(DslExtensionGrant.extension_id).where(
                    DslExtensionGrant.user_id == user.id
                )
            )
        ).scalars().all()
    )
    user_consents = (
        await db.execute(
            select(DslExtensionConsent)
            .where(
                DslExtensionConsent.actor_type == "user",
                DslExtensionConsent.actor_id == user.id,
            )
            .order_by(DslExtensionConsent.created_at.desc())
        )
    ).scalars().all()
    consented_map: dict[str, str] = {}
    for c in user_consents:
        consented_map.setdefault(c.extension_id, c.extension_version)

    items = []
    for row in rows:
        if row.scope != "all_users" and row.extension_id not in user_grants:
            continue
        consented_ver = consented_map.get(row.extension_id)
        items.append(
            {
                "extension_id": row.extension_id,
                "version": row.version,
                "manifest": row.manifest_json,
                "package_sha256": row.package_sha256,
                "trust_level": row.trust_level,
                "consented": consented_ver is not None,
                "consented_version": consented_ver,
                "version_changed": consented_ver is not None and consented_ver != row.version,
            }
        )
    return {"items": items}


@router.post("/api/dsl-extensions/{ext_id}/consent")
async def record_user_consent(
    ext_id: str,
    payload: ConsentEnablePayload,
    request: Request,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    if not payload.consent_accepted:
        raise HTTPException(
            status_code=400,
            detail={"code": "CONSENT_REQUIRED", "message": "须勾选知情同意后方可使用扩展"},
        )
    row = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    if row is None or not await _user_is_authorized(db, user.id, row):
        raise HTTPException(status_code=403, detail="您未获授权使用此扩展")

    consent = DslExtensionConsent(
        actor_type="user",
        actor_id=user.id,
        extension_id=row.extension_id,
        extension_version=row.version,
        package_sha256=row.package_sha256,
        consent_version=int(row.manifest_json.get("consentVersion", 1)),
        consent_text_sha256=payload.consent_text_sha256.lower(),
        ip=_client_ip(request),
        created_at=datetime.now(timezone.utc),
    )
    db.add(consent)
    await _audit_ext(
        db,
        user,
        "dsl_ext.consent_signed",
        f"签署 DSL 扩展使用知情同意 {row.extension_id} v{row.version}",
        {
            "extension_id": row.extension_id,
            "extension_version": row.version,
            "package_sha256": row.package_sha256,
            "consent_version": consent.consent_version,
            "consent_text_sha256": consent.consent_text_sha256,
        },
        request,
        role="user",
    )
    await db.commit()
    return {"ok": True, "extension_id": row.extension_id, "consented_version": row.version}


@router.get("/api/dsl-extensions/{ext_id}/package")
async def download_authorized_package(
    ext_id: str,
    user=Depends(require_workbench_user),
    db: AsyncSession = Depends(get_db),
):
    row = (
        await db.execute(
            select(DslExtensionPackage).where(DslExtensionPackage.extension_id == ext_id)
        )
    ).scalar_one_or_none()
    if row is None or not await _user_is_authorized(db, user.id, row):
        raise HTTPException(status_code=403, detail="您未获授权下载此扩展")
    path = package_file_path(row.extension_id, row.version)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="扩展包文件不存在")
    return FileResponse(
        path,
        media_type="application/vnd.periochart.dsl-extension+zip",
        filename=f"{row.extension_id}-{row.version}.pdslx",
    )
