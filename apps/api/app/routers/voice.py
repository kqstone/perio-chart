"""Server-managed WebSocket ASR relay, quotas, and admin whitelist (D3A + D4A + D7C + D9A).

Key guarantees:
- D3A: Server `.env` `DASHSCOPE_API_KEY` ONLY. No BYOK; client-submitted keys are rejected.
- D4A: Accepts Web workbench JWTs AND Desktop `sync_access` JWTs (with `sync:read` scope).
- D7C: Per-user admin whitelist (default OFF) + concurrency / max-session / daily / idle quotas.
- Privacy: Pure in-memory forwarding. Zero audio disk writes, zero transcript/key/ticket logging.
- Auth: Browser WS authenticates via 30s one-shot ticket (SHA-256 hashed in memory), never JWT in URL.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import math
import secrets
import struct
import time
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timezone
from typing import Optional

import websockets
from account_kit.approval import assert_login_allowed
from account_kit.deps import require_admin, user_from_access_token
from account_kit.i18n import AccountError
from account_kit.service import get_user_by_id
from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.audit import record_event, safe_audit
from app.config import settings
from app.db import async_session_maker, get_db
from app.models import VoiceAsrDailyUsage, VoiceAsrGrant
from app.role_guard import assert_not_admin
from app.sync_auth import _validate_sync_token

logger = logging.getLogger(__name__)
router = APIRouter(tags=["voice"])

_ASR_MODEL = "paraformer-realtime-v2"
_SPEECH_RMS_THRESHOLD = 0.015
_ALLOWED_CLIENT_ACTIONS = frozenset({"run-task", "finish-task"})


@dataclass
class _TicketEntry:
    user_id: uuid.UUID
    expires_at: float  # time.monotonic()


# In-memory single-process ticket store (SHA-256(ticket) -> entry) & concurrency tracker.
_tickets: dict[str, _TicketEntry] = {}
_active_sessions: dict[uuid.UUID, int] = {}
_state_lock = asyncio.Lock()


def _hash_ticket(raw: str) -> str:
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _prune_expired_tickets(now_mono: float) -> None:
    expired = [k for k, v in _tickets.items() if v.expires_at <= now_mono]
    for k in expired:
        _tickets.pop(k, None)


def _today_utc() -> date:
    return datetime.now(timezone.utc).date()


def _now_utc() -> datetime:
    return datetime.now(timezone.utc)


def _daily_limit_seconds() -> int:
    return max(0, int(settings.VOICE_ASR_DAILY_MINUTES_LIMIT)) * 60


def _sampled_pcm16_rms(frame: bytes) -> float:
    """Fast sampled RMS on 16-bit LE mono PCM without keeping audio buffers."""
    sample_count = len(frame) // 2
    if sample_count <= 0:
        return 0.0
    step = max(1, sample_count // 128)
    sum_sq = 0.0
    n = 0
    for idx in range(0, sample_count, step):
        val = struct.unpack_from("<h", frame, idx * 2)[0] / 32768.0
        sum_sq += val * val
        n += 1
    return math.sqrt(sum_sq / n) if n else 0.0


def _error_frame(code: str, message: str) -> str:
    return json.dumps(
        {
            "header": {
                "event": "task-failed",
                "error_code": code,
                "error_message": message,
            }
        },
        ensure_ascii=False,
    )


def _extract_bearer(request: Request) -> str:
    auth = request.headers.get("authorization") or ""
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    return ""


async def _require_voice_user(request: Request, db: AsyncSession):
    """Accept Web workbench JWT OR Desktop sync_access JWT (with sync:read)."""
    raw = _extract_bearer(request)
    if not raw:
        raise HTTPException(status_code=401, detail="未登录或缺少认证令牌")

    try:
        user = await user_from_access_token(db, raw)
        assert_login_allowed(user)
        assert_not_admin(user)
        return user
    except AccountError:
        pass

    if settings.SYNC_ENABLED:
        ctx = await _validate_sync_token(db, raw)
        if "sync:read" not in ctx.scopes:
            raise HTTPException(
                status_code=403,
                detail={"code": "INSUFFICIENT_SCOPE", "message": "缺少必要权限: sync:read"},
            )
        return ctx.user

    raise HTTPException(status_code=401, detail="无效的认证令牌")


async def _is_user_whitelisted(db: AsyncSession, user_id: uuid.UUID) -> bool:
    row = await db.get(VoiceAsrGrant, user_id)
    return bool(row and row.enabled)


async def _get_daily_used_seconds(db: AsyncSession, user_id: uuid.UUID) -> int:
    row = await db.get(VoiceAsrDailyUsage, (user_id, _today_utc()))
    return int(row.used_seconds) if row else 0


async def _add_daily_usage_seconds(user_id: uuid.UUID, elapsed_seconds: int) -> None:
    if elapsed_seconds <= 0:
        return
    today = _today_utc()
    now = _now_utc()
    async with async_session_maker() as db:
        row = await db.get(VoiceAsrDailyUsage, (user_id, today))
        if row is None:
            db.add(
                VoiceAsrDailyUsage(
                    user_id=user_id,
                    usage_date=today,
                    used_seconds=elapsed_seconds,
                    updated_at=now,
                )
            )
        else:
            row.used_seconds = int(row.used_seconds) + elapsed_seconds
            row.updated_at = now
        await db.commit()


def _sanitize_client_text_frame(raw: str) -> Optional[str]:
    """Allow only run-task / finish-task and server-enforce model & hotword v4."""
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(parsed, dict):
        return None
    header = parsed.get("header")
    if not isinstance(header, dict):
        return None
    action = header.get("action")
    if action not in _ALLOWED_CLIENT_ACTIONS:
        return None
    if action == "run-task":
        payload = parsed.setdefault("payload", {})
        if not isinstance(payload, dict):
            return None
        payload["model"] = _ASR_MODEL
        params = payload.setdefault("parameters", {})
        if not isinstance(params, dict):
            return None
        params["format"] = "pcm"
        params["sample_rate"] = 16000
        params["vocabulary_id"] = settings.VOICE_ASR_VOCABULARY_ID
    return json.dumps(parsed, ensure_ascii=False)


def _upstream_has_text(raw: str) -> bool:
    try:
        parsed = json.loads(raw)
    except ValueError:
        return False
    if not isinstance(parsed, dict):
        return False
    header = parsed.get("header")
    if not isinstance(header, dict) or header.get("event") != "result-generated":
        return False
    sentence = ((parsed.get("payload") or {}).get("output") or {}).get("sentence")
    return isinstance(sentence, dict) and bool(str(sentence.get("text") or "").strip())


# --- Workbench / Desktop-relay endpoints -----------------------------------


@router.get("/api/v1/voice/status")
async def voice_status(request: Request, db: AsyncSession = Depends(get_db)):
    user = await _require_voice_user(request, db)
    relay_enabled = bool(settings.VOICE_ASR_RELAY_ENABLED)
    key_configured = bool(settings.DASHSCOPE_API_KEY.strip())
    whitelisted = await _is_user_whitelisted(db, user.id)
    daily_limit = _daily_limit_seconds()
    daily_used = await _get_daily_used_seconds(db, user.id)
    daily_remaining = max(0, daily_limit - daily_used)

    available = relay_enabled and key_configured and whitelisted
    reason = ""
    if not relay_enabled:
        reason = "服务端未开启语音中继"
    elif not key_configured:
        reason = "服务端未配置百炼 API Key"
    elif not whitelisted:
        reason = "当前账号尚未加入语音白名单，请联系管理员开通"

    return {
        "available": available,
        "relayEnabled": relay_enabled,
        "keyConfigured": key_configured,
        "whitelisted": whitelisted,
        "reason": reason,
        "dailyLimitSeconds": daily_limit,
        "dailyUsedSeconds": daily_used,
        "dailyRemainingSeconds": daily_remaining,
        "maxSessionSeconds": int(settings.VOICE_ASR_MAX_SESSION_SECONDS),
        "idleTimeoutSeconds": int(settings.VOICE_ASR_IDLE_TIMEOUT_SECONDS),
    }


class TicketRequestPayload(BaseModel):
    # D3A: forbid extra fields so client-submitted API keys (BYOK) are rejected.
    model_config = ConfigDict(extra="forbid")


@router.post("/api/v1/voice/asr-ticket")
async def issue_asr_ticket(
    request: Request,
    _payload: Optional[TicketRequestPayload] = None,
    db: AsyncSession = Depends(get_db),
):
    user = await _require_voice_user(request, db)
    if not settings.VOICE_ASR_RELAY_ENABLED:
        raise HTTPException(
            status_code=503,
            detail={"code": "VOICE_RELAY_DISABLED", "message": "服务端未开启语音中继"},
        )
    if not settings.DASHSCOPE_API_KEY.strip():
        raise HTTPException(
            status_code=503,
            detail={"code": "VOICE_KEY_MISSING", "message": "服务端未配置百炼 API Key"},
        )
    if not await _is_user_whitelisted(db, user.id):
        raise HTTPException(
            status_code=403,
            detail={"code": "VOICE_NOT_WHITELISTED", "message": "当前账号未开通语音权限"},
        )

    daily_limit = _daily_limit_seconds()
    daily_used = await _get_daily_used_seconds(db, user.id)
    daily_remaining = max(0, daily_limit - daily_used)
    if daily_remaining <= 0:
        raise HTTPException(
            status_code=429,
            detail={"code": "VOICE_DAILY_QUOTA_EXCEEDED", "message": "今日语音识别额度已用完"},
        )

    async with _state_lock:
        now_mono = time.monotonic()
        _prune_expired_tickets(now_mono)
        if _active_sessions.get(user.id, 0) >= max(1, int(settings.VOICE_ASR_MAX_CONCURRENCY)):
            raise HTTPException(
                status_code=429,
                detail={
                    "code": "VOICE_CONCURRENCY_LIMIT",
                    "message": "当前已有进行中的语音会话，请先暂停或结束",
                },
            )
        raw_ticket = secrets.token_urlsafe(32)
        ttl = max(1, int(settings.VOICE_ASR_TICKET_TTL_SECONDS))
        _tickets[_hash_ticket(raw_ticket)] = _TicketEntry(
            user_id=user.id,
            expires_at=now_mono + ttl,
        )

    return {
        "ticket": raw_ticket,
        "expires_in": ttl,
        "ws_path": "/api/v1/voice/asr",
        "max_session_seconds": int(settings.VOICE_ASR_MAX_SESSION_SECONDS),
        "daily_remaining_seconds": daily_remaining,
        "idle_timeout_seconds": int(settings.VOICE_ASR_IDLE_TIMEOUT_SECONDS),
    }


@router.websocket("/api/v1/voice/asr")
async def voice_asr_relay(websocket: WebSocket):
    raw_ticket = (websocket.query_params.get("ticket") or "").strip()
    if not raw_ticket:
        await websocket.close(code=4401, reason="missing ticket")
        return

    ticket_hash = _hash_ticket(raw_ticket)
    async with _state_lock:
        now_mono = time.monotonic()
        _prune_expired_tickets(now_mono)
        entry = _tickets.pop(ticket_hash, None)

    if entry is None or entry.expires_at <= time.monotonic():
        await websocket.close(code=4401, reason="invalid or expired ticket")
        return

    user_id = entry.user_id

    if not settings.voice_asr_available:
        await websocket.close(code=4503, reason="voice relay unavailable")
        return

    # Re-verify whitelist & daily quota atomically right before opening upstream.
    async with async_session_maker() as db:
        if not await _is_user_whitelisted(db, user_id):
            await websocket.close(code=4403, reason="not whitelisted")
            return
        daily_limit = _daily_limit_seconds()
        daily_used = await _get_daily_used_seconds(db, user_id)
        daily_remaining = max(0, daily_limit - daily_used)

    if daily_remaining <= 0:
        await websocket.close(code=4429, reason="daily quota exceeded")
        return

    async with _state_lock:
        cur = _active_sessions.get(user_id, 0)
        if cur >= max(1, int(settings.VOICE_ASR_MAX_CONCURRENCY)):
            await websocket.close(code=4429, reason="concurrency limit")
            return
        _active_sessions[user_id] = cur + 1

    started_mono = time.monotonic()
    last_activity_mono = started_mono
    idle_timeout = max(1, int(settings.VOICE_ASR_IDLE_TIMEOUT_SECONDS))
    max_session = max(1, min(int(settings.VOICE_ASR_MAX_SESSION_SECONDS), daily_remaining))
    stop_reason: Optional[tuple[int, str, str]] = None

    await websocket.accept()
    api_key = settings.DASHSCOPE_API_KEY.strip()
    upstream_url = settings.VOICE_ASR_UPSTREAM_URL.strip()

    try:
        async with websockets.connect(
            upstream_url,
            additional_headers={"Authorization": f"Bearer {api_key}"},
            open_timeout=10,
            ping_interval=20,
            ping_timeout=20,
            max_size=2 * 1024 * 1024,
        ) as upstream:

            async def client_to_upstream() -> None:
                nonlocal last_activity_mono
                while True:
                    msg = await websocket.receive()
                    mtype = msg.get("type")
                    if mtype == "websocket.disconnect":
                        return
                    if msg.get("text") is not None:
                        sanitized = _sanitize_client_text_frame(msg["text"])
                        if sanitized is not None:
                            await upstream.send(sanitized)
                    elif msg.get("bytes") is not None:
                        data = msg["bytes"]
                        if _sampled_pcm16_rms(data) >= _SPEECH_RMS_THRESHOLD:
                            last_activity_mono = time.monotonic()
                        # Pure in-memory relay: never written to disk or logged.
                        await upstream.send(data)

            async def upstream_to_client() -> None:
                nonlocal last_activity_mono
                async for message in upstream:
                    if isinstance(message, str):
                        if _upstream_has_text(message):
                            last_activity_mono = time.monotonic()
                        await websocket.send_text(message)
                    elif isinstance(message, (bytes, bytearray)):
                        await websocket.send_bytes(bytes(message))

            async def watchdog() -> None:
                nonlocal stop_reason
                while True:
                    await asyncio.sleep(0.25)
                    now = time.monotonic()
                    if now - started_mono >= max_session:
                        stop_reason = (4429, "QUOTA_LIMIT", "已达单次或今日语音时长上限")
                        return
                    if now - last_activity_mono >= idle_timeout:
                        stop_reason = (4408, "IDLE_TIMEOUT", "静默超时已自动断开语音连接")
                        return

            tasks = [
                asyncio.create_task(client_to_upstream()),
                asyncio.create_task(upstream_to_client()),
                asyncio.create_task(watchdog()),
            ]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            for t in done:
                exc = t.exception()
                if exc and not isinstance(exc, (WebSocketDisconnect, websockets.ConnectionClosed)):
                    logger.warning("voice relay task ended with %s", type(exc).__name__)

            if stop_reason is not None:
                code, err_code, err_msg = stop_reason
                try:
                    await websocket.send_text(_error_frame(err_code, err_msg))
                except Exception:
                    pass
                try:
                    await websocket.close(code=code, reason=err_code)
                except Exception:
                    pass
    except WebSocketDisconnect:
        pass
    except Exception as exc:
        logger.warning("voice relay upstream error: %s", type(exc).__name__)
        try:
            await websocket.send_text(_error_frame("UPSTREAM_ERROR", "云端语音服务连接失败"))
        except Exception:
            pass
        try:
            await websocket.close(code=4502, reason="upstream error")
        except Exception:
            pass
    finally:
        elapsed = max(1, int(math.ceil(time.monotonic() - started_mono)))
        async with _state_lock:
            remaining = _active_sessions.get(user_id, 1) - 1
            if remaining <= 0:
                _active_sessions.pop(user_id, None)
            else:
                _active_sessions[user_id] = remaining
        try:
            await _add_daily_usage_seconds(user_id, elapsed)
        except Exception:
            logger.exception("failed to persist voice daily usage")


# --- Admin whitelist endpoints ---------------------------------------------


class VoiceWhitelistPayload(BaseModel):
    enabled: bool


@router.get("/api/admin/voice/whitelist")
async def admin_voice_whitelist(
    _admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    grants = (
        await db.execute(select(VoiceAsrGrant).where(VoiceAsrGrant.enabled.is_(True)))
    ).scalars().all()
    today = _today_utc()
    usage_rows = (
        await db.execute(
            select(VoiceAsrDailyUsage).where(VoiceAsrDailyUsage.usage_date == today)
        )
    ).scalars().all()
    return {
        "relayEnabled": bool(settings.VOICE_ASR_RELAY_ENABLED),
        "keyConfigured": bool(settings.DASHSCOPE_API_KEY.strip()),
        "available": settings.voice_asr_available,
        "dailyMinutesLimit": int(settings.VOICE_ASR_DAILY_MINUTES_LIMIT),
        "maxSessionSeconds": int(settings.VOICE_ASR_MAX_SESSION_SECONDS),
        "idleTimeoutSeconds": int(settings.VOICE_ASR_IDLE_TIMEOUT_SECONDS),
        "maxConcurrency": int(settings.VOICE_ASR_MAX_CONCURRENCY),
        "whitelistedUserIds": [str(g.user_id) for g in grants],
        "usageByUserId": {str(u.user_id): int(u.used_seconds) for u in usage_rows},
    }


@router.put("/api/admin/voice/users/{user_id}")
async def admin_set_user_voice_whitelist(
    user_id: uuid.UUID,
    payload: VoiceWhitelistPayload,
    request: Request,
    admin=Depends(require_admin),
    db: AsyncSession = Depends(get_db),
):
    user = await get_user_by_id(db, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="用户不存在")
    if bool(user.is_admin):
        raise HTTPException(status_code=400, detail="管理员账号不能开通工作台语音")

    now = _now_utc()
    row = await db.get(VoiceAsrGrant, user_id)
    if row is None:
        db.add(
            VoiceAsrGrant(
                user_id=user_id,
                enabled=payload.enabled,
                granted_by=admin.id,
                created_at=now,
                updated_at=now,
            )
        )
    else:
        row.enabled = payload.enabled
        row.granted_by = admin.id
        row.updated_at = now
    await db.commit()

    try:
        async with safe_audit(db):
            await record_event(
                db,
                owner_id=admin.id,
                user=admin,
                entity_type="voice_whitelist",
                entity_id=user_id,
                action="voice.whitelist_update",
                summary=f"{'开通' if payload.enabled else '关闭'}用户语音白名单 {user.username}",
                metadata={"target_user_id": str(user_id), "enabled": payload.enabled},
                request=request,
            )
        await db.commit()
    except Exception:
        logger.exception("voice whitelist audit failed")
        try:
            await db.rollback()
        except Exception:
            pass

    return {"ok": True, "userId": str(user_id), "enabled": payload.enabled}
