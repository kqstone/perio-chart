"""Patient-level web edit lease.

Opening a patient acquires the lease; the holder may write anything
inside the patient (basic info, charts, PRA), other sessions of the
same owner open read-only. Frontend heartbeats every ~10s, the lease
dies after 90s without one. A read-only session may force-takeover a
live lease after explicit confirmation; the previous holder learns on
its next heartbeat (or refused write) and flips to read-only. Writes are refused (409 PATIENT_LOCKED)
only while a *different* holder's lease is live: with no live lease
the optimistic-lock version check is the guard, which keeps batch
operations and lock-unaware clients working.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import flush_patient_buffers, record_event, safe_audit, summarize
from app.db_compat import ensure_aware_utc
from app.models import PatientEditLock

LOCK_TTL_SECONDS = 90


def lock_conflict(lock: PatientEditLock) -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={
            "code": "PATIENT_LOCKED",
            "message": "该患者正在被其他设备编辑，当前为只读",
            "expires_at": lock.expires_at.isoformat(),
        },
    )


def lock_body(
    lock: PatientEditLock, *, took_over: bool = False, forced: bool = False
) -> dict:
    return {
        "locked": True,
        "holder_id": lock.holder_id,
        "expires_at": lock.expires_at.isoformat(),
        "ttl_seconds": LOCK_TTL_SECONDS,
        "took_over": took_over,
        "forced": forced,
    }


async def live_lock(db: AsyncSession, patient_id: uuid.UUID) -> Optional[PatientEditLock]:
    lock = await db.get(PatientEditLock, patient_id)
    if lock is not None and ensure_aware_utc(lock.expires_at) <= datetime.now(timezone.utc):
        await db.delete(lock)
        await db.flush()
        return None
    return lock


async def assert_lock_holder(
    db: AsyncSession, patient_id: uuid.UUID, holder_id: Optional[str]
) -> None:
    """Refuse a patient-internal write while another session holds the
    live lease. No live lease (or we are the holder) passes."""
    lock = await live_lock(db, patient_id)
    if lock is not None and lock.holder_id != holder_id:
        raise lock_conflict(lock)


async def acquire_lock(
    db: AsyncSession, *, patient, user, holder_id: str, request=None,
    force: bool = False,
) -> tuple[PatientEditLock, bool, bool]:
    """Acquire or renew the lease; 409 PATIENT_LOCKED if another live
    session holds it (the caller then opens read-only), unless force
    is set, which transfers a live lease to this session. Taking over
    (expired or forced) flushes the previous session's audit buffer
    and records a lock.takeover event. Returns (lock, took_over,
    forced)."""
    now = datetime.now(timezone.utc)
    existing = await db.get(PatientEditLock, patient.id)
    expired_other = (
        existing is not None
        and ensure_aware_utc(existing.expires_at) <= now
        and existing.holder_id != holder_id
    )
    lock = await live_lock(db, patient.id)
    forced = bool(
        force and lock is not None and lock.holder_id != holder_id
    )
    if lock is not None and lock.holder_id != holder_id and not force:
        raise lock_conflict(lock)
    takeover_from = (
        existing.holder_id if existing is not None and (expired_other or forced)
        else None
    )
    if lock is None:
        lock = PatientEditLock(
            patient_id=patient.id,
            owner_id=user.id,
            holder_id=holder_id,
            acquired_at=now,
            heartbeat_at=now,
            expires_at=now + timedelta(seconds=LOCK_TTL_SECONDS),
        )
        db.add(lock)
    else:
        if forced:
            lock.holder_id = holder_id
            lock.owner_id = user.id
            lock.acquired_at = now
        lock.heartbeat_at = now
        lock.expires_at = now + timedelta(seconds=LOCK_TTL_SECONDS)
    if takeover_from:
        async with safe_audit(db):
            await flush_patient_buffers(db, patient.id, user=user, request=request)
            await record_event(
                db, owner_id=user.id, user=user, entity_type="lock",
                entity_id=patient.id, action="lock.takeover",
                patient_id=patient.id,
                summary=summarize("lock.takeover", []),
                metadata={"previous_holder": takeover_from, "forced": forced},
                request=request,
            )
    await db.commit()
    await db.refresh(lock)
    return lock, takeover_from is not None, forced


async def heartbeat_lock(
    db: AsyncSession, *, patient_id: uuid.UUID, holder_id: str
) -> PatientEditLock:
    # Revive our own expired lease: background-tab timer throttling or
    # sleep can stall heartbeats past the TTL while nobody else took
    # over. Only a missing row or a different holder means the lock is
    # truly lost (the frontend then re-acquires to tell "nobody holds
    # it" apart from "another session holds it").
    lock = await db.get(PatientEditLock, patient_id)
    if lock is None or lock.holder_id != holder_id:
        raise HTTPException(
            status_code=409,
            detail={"code": "PATIENT_LOCK_LOST", "message": "编辑锁已失效"},
        )
    now = datetime.now(timezone.utc)
    lock.heartbeat_at = now
    lock.expires_at = now + timedelta(seconds=LOCK_TTL_SECONDS)
    await db.commit()
    await db.refresh(lock)
    return lock


async def release_lock(
    db: AsyncSession, *, patient_id: uuid.UUID, holder_id: str, user, request=None
) -> None:
    lock = await db.get(PatientEditLock, patient_id)
    if lock is not None and lock.holder_id == holder_id:
        await db.delete(lock)
        async with safe_audit(db):
            await flush_patient_buffers(db, patient_id, user=user, request=request)
        await db.commit()
