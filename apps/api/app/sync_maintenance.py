"""Sync changelog compaction, retention pruning, and expired-record cleanup."""

from __future__ import annotations

import copy
import time
import uuid
from collections.abc import Collection, Sequence
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from sqlalchemy import BigInteger, and_, bindparam, delete, func, select, text, update
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db_compat import insert_on_conflict_do_nothing, is_postgresql
from app.models import (
    OAuthAuthCode,
    SyncChangelog,
    SyncIdempotencyKey,
    SyncOwnerCounter,
    SyncRefreshToken,
)
from app.settings_store import get_sync_changelog_retention_days


# Keep each IN (...) delete batch well below PostgreSQL's 32767 bind-parameter limit.
_SEQ_BATCH_SIZE = 5000


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _not_in_seqs_clause(db: AsyncSession, seqs: Collection[int]):
    """Exclude seqs from a dry-run query.

    PostgreSQL: single-parameter BIGINT[] unnest, safe for >32767 seqs
    (hashed SubPlan). SQLite has no arrays/unnest: chunked NOT IN lists
    (ANDed). Only dry-run queries exclude seqs this way, and a
    standalone database large enough to overflow SQLite's bound
    variables here would need the exclusion pushed into a temp table.
    """
    if is_postgresql(db):
        return SyncChangelog.seq.not_in(
            select(
                func.unnest(
                    bindparam(
                        "excluded_seqs",
                        value=list(seqs),
                        type_=ARRAY(BigInteger),
                        unique=True,
                    )
                )
            )
        )
    seq_list = [int(s) for s in seqs]
    return and_(
        *(
            SyncChangelog.seq.not_in(seq_list[i : i + _SEQ_BATCH_SIZE])
            for i in range(0, len(seq_list), _SEQ_BATCH_SIZE)
        )
    )


async def _delete_changelog_seqs(
    db: AsyncSession,
    owner_id: uuid.UUID,
    seqs: Sequence[int],
) -> None:
    """Delete SyncChangelog rows for owner_id in chunks of at most _SEQ_BATCH_SIZE."""
    if not seqs:
        return
    seq_list = [int(s) for s in seqs]
    for i in range(0, len(seq_list), _SEQ_BATCH_SIZE):
        chunk = seq_list[i : i + _SEQ_BATCH_SIZE]
        await db.execute(
            delete(SyncChangelog).where(
                SyncChangelog.owner_id == owner_id,
                SyncChangelog.seq.in_(chunk),
            ),
            execution_options={"synchronize_session": False},
        )


async def _try_advisory_xact_lock(db: AsyncSession, key: str) -> bool:
    if not is_postgresql(db):
        # SQLite standalone is single-process; the write lock taken by
        # the maintenance writes themselves serialises against sync
        # writers, so there is no cross-process lock to contend for.
        return True
    locked = (
        await db.execute(
            text("SELECT pg_try_advisory_xact_lock(hashtext(:k))"),
            {"k": key},
        )
    ).scalar_one()
    return bool(locked)


async def _compact_and_prune_owner(
    db: AsyncSession,
    *,
    owner_id: uuid.UUID,
    now: datetime,
    retention_days: int,
    compact_after_hours: int,
    max_rows_per_owner: int,
    dry_run: bool,
    force_compact: bool,
) -> dict[str, Any]:
    locked = await _try_advisory_xact_lock(db, f"sync_maint:{owner_id}")
    if not locked:
        await db.rollback()
        return {
            "owner_id": str(owner_id),
            "skipped": True,
            "reason": "locked",
        }

    try:
        # Step 1: Forward coalescing within window (or all rows if force_compact).
        window_filters = [SyncChangelog.owner_id == owner_id]
        if not force_compact:
            compact_cutoff = now - timedelta(hours=compact_after_hours)
            window_filters.append(SyncChangelog.created_at < compact_cutoff)

        dup_groups = (
            await db.execute(
                select(SyncChangelog.entity_type, SyncChangelog.entity_id)
                .where(*window_filters)
                .group_by(SyncChangelog.entity_type, SyncChangelog.entity_id)
                .having(func.count() >= 2)
            )
        ).all()

        compacted_groups = 0
        compacted_removed_seqs: set[int] = set()
        for etype, eid in dup_groups:
            group_rows = list(
                (
                    await db.scalars(
                        select(SyncChangelog)
                        .where(
                            *window_filters,
                            SyncChangelog.entity_type == etype,
                            SyncChangelog.entity_id == eid,
                        )
                        .order_by(SyncChangelog.seq.asc())
                    )
                ).all()
            )
            if len(group_rows) < 2:
                continue
            compacted_groups += 1
            keep_row = group_rows[-1]
            old_rows = group_rows[:-1]
            old_seqs = [int(r.seq) for r in old_rows]
            compacted_removed_seqs.update(old_seqs)

            if not dry_run:
                if keep_row.op == "upsert":
                    merged: dict[str, Any] = {}
                    for r in group_rows:
                        if r.op == "delete":
                            merged = {}
                        elif r.changed_fields:
                            merged.update(copy.deepcopy(r.changed_fields))
                    keep_row.changed_fields = merged
                    keep_row.is_conflict_copy = any(r.is_conflict_copy for r in group_rows)
                await _delete_changelog_seqs(db, owner_id, old_seqs)

        if not dry_run and compacted_removed_seqs:
            await db.flush()

        compacted_rows_removed = len(compacted_removed_seqs)

        # Step 2: Retention pruning.
        retention_cutoff = now - timedelta(days=retention_days)
        expired_query = select(SyncChangelog.seq).where(
            SyncChangelog.owner_id == owner_id,
            SyncChangelog.created_at < retention_cutoff,
        )
        if dry_run and compacted_removed_seqs:
            expired_query = expired_query.where(
                _not_in_seqs_clause(db, compacted_removed_seqs)
            )
        expired_seqs = [int(s) for s in (await db.scalars(expired_query)).all()]
        pruned_expired_rows = len(expired_seqs)
        max_pruned_seq = max(expired_seqs) if expired_seqs else None

        if not dry_run and expired_seqs:
            await _delete_changelog_seqs(db, owner_id, expired_seqs)
            await db.flush()

        # Step 3: Hard row cap pruning (SYNC_CHANGELOG_MAX_ROWS_PER_OWNER).
        removed_so_far = compacted_removed_seqs | set(expired_seqs)
        count_stmt = (
            select(func.count())
            .select_from(SyncChangelog)
            .where(SyncChangelog.owner_id == owner_id)
        )
        if dry_run and removed_so_far:
            count_stmt = count_stmt.where(_not_in_seqs_clause(db, removed_so_far))
        remaining_count = int((await db.execute(count_stmt)).scalar_one())

        pruned_overflow_rows = 0
        if remaining_count > max_rows_per_owner:
            excess = remaining_count - max_rows_per_owner
            overflow_stmt = (
                select(SyncChangelog.seq)
                .where(SyncChangelog.owner_id == owner_id)
                .order_by(SyncChangelog.seq.asc())
                .limit(excess)
            )
            if dry_run and removed_so_far:
                overflow_stmt = overflow_stmt.where(_not_in_seqs_clause(db, removed_so_far))
            overflow_seqs = [int(s) for s in (await db.scalars(overflow_stmt)).all()]
            pruned_overflow_rows = len(overflow_seqs)
            if overflow_seqs:
                ov_max = max(overflow_seqs)
                max_pruned_seq = ov_max if max_pruned_seq is None else max(max_pruned_seq, ov_max)
                if not dry_run:
                    await _delete_changelog_seqs(db, owner_id, overflow_seqs)
                    await db.flush()

        # Step 4: Advance min_available_seq & maintenance timestamps.
        counter = await db.get(SyncOwnerCounter, owner_id)
        if counter is not None:
            cur_seq = int(counter.current_seq)
            old_min = int(counter.min_available_seq)
        else:
            cur_seq = int(
                (
                    await db.execute(
                        select(func.coalesce(func.max(SyncChangelog.seq), 0)).where(
                            SyncChangelog.owner_id == owner_id
                        )
                    )
                ).scalar_one()
            )
            if max_pruned_seq is not None and max_pruned_seq > cur_seq:
                cur_seq = max_pruned_seq
            old_min = 0

        candidate_min = old_min
        if max_pruned_seq is not None:
            candidate_min = max(old_min, min(cur_seq, int(max_pruned_seq)))

        if dry_run:
            await db.rollback()
        else:
            if counter is None:
                await db.execute(
                    insert_on_conflict_do_nothing(
                        db,
                        SyncOwnerCounter,
                        {
                            "owner_id": owner_id,
                            "current_seq": cur_seq,
                            "min_available_seq": candidate_min,
                            "last_compacted_at": now,
                            "last_pruned_at": now,
                            "updated_at": now,
                        },
                        [SyncOwnerCounter.owner_id],
                    )
                )
            else:
                # greatest/least are PostgreSQL names; SQLite's scalar
                # equivalents are max/min (multi-argument forms).
                greatest, least = (
                    (func.greatest, func.least)
                    if is_postgresql(db)
                    else (func.max, func.min)
                )
                await db.execute(
                    update(SyncOwnerCounter)
                    .where(SyncOwnerCounter.owner_id == owner_id)
                    .values(
                        min_available_seq=greatest(
                            SyncOwnerCounter.min_available_seq,
                            least(SyncOwnerCounter.current_seq, candidate_min),
                        ),
                        last_compacted_at=now,
                        last_pruned_at=now,
                    )
                )
            await db.commit()

        return {
            "owner_id": str(owner_id),
            "skipped": False,
            "compacted_groups": compacted_groups,
            "compacted_rows_removed": compacted_rows_removed,
            "pruned_expired_rows": pruned_expired_rows,
            "pruned_overflow_rows": pruned_overflow_rows,
            "previous_min_available_seq": old_min,
            "new_min_available_seq": candidate_min,
        }
    except Exception:
        await db.rollback()
        raise


async def _global_cleanup(
    db: AsyncSession,
    *,
    now: datetime,
    dry_run: bool,
) -> dict[str, int]:
    locked = await _try_advisory_xact_lock(db, "sync_maint:global")
    if not locked:
        await db.rollback()
        return {
            "idempotency_keys_deleted": 0,
            "oauth_auth_codes_deleted": 0,
            "grace_responses_cleared": 0,
            "refresh_tokens_deleted": 0,
            "skipped": 1,
        }

    rt_cutoff = now - timedelta(days=7)
    try:
        if dry_run:
            idem_cnt = int(
                (
                    await db.execute(
                        select(func.count())
                        .select_from(SyncIdempotencyKey)
                        .where(SyncIdempotencyKey.expires_at <= now)
                    )
                ).scalar_one()
            )
            code_cnt = int(
                (
                    await db.execute(
                        select(func.count())
                        .select_from(OAuthAuthCode)
                        .where(OAuthAuthCode.expires_at <= now)
                    )
                ).scalar_one()
            )
            grace_cnt = int(
                (
                    await db.execute(
                        select(func.count())
                        .select_from(SyncRefreshToken)
                        .where(
                            SyncRefreshToken.grace_expires_at <= now,
                            SyncRefreshToken.grace_response_enc.is_not(None),
                        )
                    )
                ).scalar_one()
            )
            rt_cnt = int(
                (
                    await db.execute(
                        select(func.count())
                        .select_from(SyncRefreshToken)
                        .where(SyncRefreshToken.expires_at <= rt_cutoff)
                    )
                ).scalar_one()
            )
            await db.rollback()
        else:
            idem_res = await db.execute(
                delete(SyncIdempotencyKey).where(SyncIdempotencyKey.expires_at <= now)
            )
            code_res = await db.execute(
                delete(OAuthAuthCode).where(OAuthAuthCode.expires_at <= now)
            )
            grace_res = await db.execute(
                update(SyncRefreshToken)
                .where(
                    SyncRefreshToken.grace_expires_at <= now,
                    SyncRefreshToken.grace_response_enc.is_not(None),
                )
                .values(grace_response_enc=None, grace_expires_at=None)
            )
            rt_res = await db.execute(
                delete(SyncRefreshToken).where(SyncRefreshToken.expires_at <= rt_cutoff)
            )
            idem_cnt = int(idem_res.rowcount or 0)
            code_cnt = int(code_res.rowcount or 0)
            grace_cnt = int(grace_res.rowcount or 0)
            rt_cnt = int(rt_res.rowcount or 0)
            await db.commit()

        return {
            "idempotency_keys_deleted": idem_cnt,
            "oauth_auth_codes_deleted": code_cnt,
            "grace_responses_cleared": grace_cnt,
            "refresh_tokens_deleted": rt_cnt,
        }
    except Exception:
        await db.rollback()
        raise


async def run_sync_maintenance(
    db: AsyncSession,
    *,
    owner_id: Optional[uuid.UUID] = None,
    dry_run: bool = False,
    force_compact: bool = False,
) -> dict[str, Any]:
    """Run changelog compaction, retention pruning, row-cap pruning, and global cleanup."""
    started = time.monotonic()
    now = _now()
    retention_days = await get_sync_changelog_retention_days(db)
    compact_after_hours = int(settings.SYNC_CHANGELOG_COMPACT_AFTER_HOURS)
    max_rows_per_owner = int(settings.SYNC_CHANGELOG_MAX_ROWS_PER_OWNER)

    if owner_id is not None:
        owner_ids = [owner_id]
    else:
        counter_ids = set(
            (await db.scalars(select(SyncOwnerCounter.owner_id))).all()
        )
        log_ids = set(
            (await db.scalars(select(SyncChangelog.owner_id).distinct())).all()
        )
        owner_ids = sorted(counter_ids | log_ids, key=str)

    # End the initial read transaction cleanly before per-owner advisory-locked transactions.
    await db.rollback()

    owner_results: list[dict[str, Any]] = []
    for oid in owner_ids:
        res = await _compact_and_prune_owner(
            db,
            owner_id=oid,
            now=now,
            retention_days=retention_days,
            compact_after_hours=compact_after_hours,
            max_rows_per_owner=max_rows_per_owner,
            dry_run=dry_run,
            force_compact=force_compact,
        )
        owner_results.append(res)

    global_res = await _global_cleanup(db, now=now, dry_run=dry_run)
    elapsed_ms = int((time.monotonic() - started) * 1000)

    return {
        "dry_run": dry_run,
        "force_compact": force_compact,
        "retention_days": retention_days,
        "compact_after_hours": compact_after_hours,
        "max_rows_per_owner": max_rows_per_owner,
        "owners": owner_results,
        "global_cleanup": global_res,
        "elapsed_ms": elapsed_ms,
    }
