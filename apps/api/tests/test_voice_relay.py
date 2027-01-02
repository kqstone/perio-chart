"""Tests for server-managed WebSocket ASR relay, quotas, D3A no-BYOK, D4A sync-token auth, D7C whitelist, and /admin/ UI.

Uses a local loopback mock Bailian WebSocket server (`websockets.serve`) and an
ephemeral `uvicorn.Server` on 127.0.0.1:0 — ZERO real Bailian calls.
"""

from __future__ import annotations

import asyncio
import json
import socket
import uuid
from datetime import datetime, timedelta, timezone

import pytest
import uvicorn
import websockets
from account_kit.config import get_config
from httpx import AsyncClient
from sqlalchemy import select

from app.config import settings
from app.db import async_session_maker
from app.main import app as fastapi_app
from app.models import AuditEvent, SyncDevice, VoiceAsrDailyUsage, VoiceAsrGrant
from app.routers import voice as voice_router
from app.sync_auth import issue_sync_access_token
from tests.conftest import auth, login

ADMIN_USER = "admin"
ADMIN_PW = "AdminPass1!"
USER_PW = "UserPass1!"


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


async def _register_user(client: AsyncClient, username: str) -> tuple[str, str, str]:
    """Return (user_id, token, username)."""
    cfg = get_config()
    prev = cfg.register_email_code_required
    cfg.register_email_code_required = False
    try:
        res = await client.post(
            "/api/v1/auth/register",
            json={
                "username": username,
                "email": f"{username}@example.com",
                "password": USER_PW,
            },
        )
    finally:
        cfg.register_email_code_required = prev
    assert res.status_code == 200, res.text
    token = await login(client, username, USER_PW)
    me = await client.get("/api/v1/auth/me", headers=auth(token))
    assert me.status_code == 200, me.text
    return me.json()["id"], token, username


async def _start_mock_upstream():
    """Start local loopback mock Bailian WS upstream."""
    recorded: dict = {
        "auth_headers": [],
        "run_tasks": [],
        "finish_tasks": [],
        "binary_bytes": 0,
    }

    async def handler(ws):
        recorded["auth_headers"].append(ws.request.headers.get("Authorization", ""))
        try:
            async for msg in ws:
                if isinstance(msg, str):
                    data = json.loads(msg)
                    action = (data.get("header") or {}).get("action")
                    if action == "run-task":
                        recorded["run_tasks"].append(data)
                        await ws.send(json.dumps({"header": {"event": "task-started"}}))
                    elif action == "finish-task":
                        recorded["finish_tasks"].append(data)
                        await ws.send(json.dumps({"header": {"event": "task-finished"}}))
                elif isinstance(msg, (bytes, bytearray)):
                    recorded["binary_bytes"] += len(msg)
                    await ws.send(
                        json.dumps(
                            {
                                "header": {"event": "result-generated"},
                                "payload": {
                                    "output": {
                                        "sentence": {
                                            "text": "右上六 323",
                                            "sentence_end": True,
                                        }
                                    }
                                },
                            },
                            ensure_ascii=False,
                        )
                    )
        except websockets.ConnectionClosed:
            pass

    server = await websockets.serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    return server, f"ws://127.0.0.1:{port}/inference", recorded


async def _start_api_server():
    port = _free_port()
    config = uvicorn.Config(
        fastapi_app,
        host="127.0.0.1",
        port=port,
        log_level="error",
        lifespan="off",
    )
    server = uvicorn.Server(config)
    task = asyncio.create_task(server.serve())
    while not server.started:
        await asyncio.sleep(0.02)
    return server, task, f"ws://127.0.0.1:{port}"


@pytest.fixture
def voice_settings(monkeypatch):
    monkeypatch.setattr(settings, "VOICE_ASR_RELAY_ENABLED", False)
    monkeypatch.setattr(settings, "DASHSCOPE_API_KEY", "")
    monkeypatch.setattr(settings, "VOICE_ASR_MAX_CONCURRENCY", 1)
    monkeypatch.setattr(settings, "VOICE_ASR_MAX_SESSION_SECONDS", 1800)
    monkeypatch.setattr(settings, "VOICE_ASR_DAILY_MINUTES_LIMIT", 30)
    monkeypatch.setattr(settings, "VOICE_ASR_IDLE_TIMEOUT_SECONDS", 45)
    monkeypatch.setattr(settings, "VOICE_ASR_TICKET_TTL_SECONDS", 30)
    voice_router._tickets.clear()
    voice_router._active_sessions.clear()
    yield settings
    voice_router._tickets.clear()
    voice_router._active_sessions.clear()


async def test_config_hides_voice_until_enabled_and_key_set(client: AsyncClient, voice_settings):
    r1 = await client.get("/api/config")
    assert r1.status_code == 200
    assert r1.json()["voiceAsrAvailable"] is False
    assert "DASHSCOPE_API_KEY" not in r1.text

    voice_settings.VOICE_ASR_RELAY_ENABLED = True
    r2 = await client.get("/api/config")
    assert r2.json()["voiceAsrAvailable"] is False

    voice_settings.DASHSCOPE_API_KEY = "mock-secret-server-key-never-leak"
    r3 = await client.get("/api/config")
    assert r3.json()["voiceAsrAvailable"] is True
    assert "mock-secret-server-key-never-leak" not in r3.text


async def test_whitelist_default_off_admin_toggle_and_role_guards(
    client: AsyncClient, voice_settings
):
    voice_settings.VOICE_ASR_RELAY_ENABLED = True
    voice_settings.DASHSCOPE_API_KEY = "mock-server-key"
    admin_token = await login(client, ADMIN_USER, ADMIN_PW)
    uid, user_token, _ = await _register_user(client, "voice_u1")

    # Admin blocked from workbench voice endpoints (role domain separation).
    r_adm_status = await client.get("/api/v1/voice/status", headers=auth(admin_token))
    assert r_adm_status.status_code == 403
    r_adm_ticket = await client.post("/api/v1/voice/asr-ticket", headers=auth(admin_token))
    assert r_adm_ticket.status_code == 403

    # Normal user blocked from admin whitelist endpoints.
    r_usr_adm = await client.get("/api/admin/voice/whitelist", headers=auth(user_token))
    assert r_usr_adm.status_code == 403
    r_usr_put = await client.put(
        f"/api/admin/voice/users/{uid}",
        json={"enabled": True},
        headers=auth(user_token),
    )
    assert r_usr_put.status_code == 403

    # D7C: Default OFF — non-whitelisted user sees available=False & gets 403 on ticket.
    st0 = await client.get("/api/v1/voice/status", headers=auth(user_token))
    assert st0.status_code == 200
    assert st0.json()["available"] is False
    assert st0.json()["whitelisted"] is False
    tk0 = await client.post("/api/v1/voice/asr-ticket", headers=auth(user_token))
    assert tk0.status_code == 403
    assert tk0.json()["detail"]["code"] == "VOICE_NOT_WHITELISTED"

    # Admin enables user -> audit event recorded & user can issue ticket.
    put_on = await client.put(
        f"/api/admin/voice/users/{uid}",
        json={"enabled": True},
        headers=auth(admin_token),
    )
    assert put_on.status_code == 200
    assert put_on.json() == {"ok": True, "userId": uid, "enabled": True}

    wl = await client.get("/api/admin/voice/whitelist", headers=auth(admin_token))
    assert wl.status_code == 200
    assert uid in wl.json()["whitelistedUserIds"]

    async with async_session_maker() as db:
        ev = (
            await db.execute(
                select(AuditEvent).where(AuditEvent.action == "voice.whitelist_update")
            )
        ).scalars().first()
        assert ev is not None

    st1 = await client.get("/api/v1/voice/status", headers=auth(user_token))
    assert st1.json()["available"] is True
    assert st1.json()["whitelisted"] is True

    # D3A: BYOK client-submitted api_key must be rejected (extra="forbid").
    byok = await client.post(
        "/api/v1/voice/asr-ticket",
        json={"api_key": "sk-client-byok-forbidden"},
        headers=auth(user_token),
    )
    assert byok.status_code == 422

    # Admin page contains voice whitelist UI controls.
    adm_html = await client.get("/admin/")
    assert adm_html.status_code == 200
    assert "/api/admin/voice/whitelist" in adm_html.text
    assert "开通语音" in adm_html.text


async def test_relay_full_duplex_ticket_once_and_usage_persistence(
    client: AsyncClient, voice_settings, monkeypatch
):
    upstream_srv, upstream_url, recorded = await _start_mock_upstream()
    api_srv, api_task, api_ws_origin = await _start_api_server()
    try:
        voice_settings.VOICE_ASR_RELAY_ENABLED = True
        voice_settings.DASHSCOPE_API_KEY = "mock-bailian-relay-key"
        voice_settings.VOICE_ASR_UPSTREAM_URL = upstream_url
        admin_token = await login(client, ADMIN_USER, ADMIN_PW)
        uid, user_token, _ = await _register_user(client, "voice_relay_u")
        await client.put(
            f"/api/admin/voice/users/{uid}",
            json={"enabled": True},
            headers=auth(admin_token),
        )

        # Missing / bad ticket rejected before WebSocket upgrade (HTTP 403).
        with pytest.raises(websockets.exceptions.InvalidStatus) as exc_bad:
            async with websockets.connect(f"{api_ws_origin}/api/v1/voice/asr?ticket=nope", proxy=None) as ws:
                await ws.recv()
        assert exc_bad.value.response.status_code == 403

        # Issue valid ticket and relay full-duplex frames.
        tk_res = await client.post("/api/v1/voice/asr-ticket", headers=auth(user_token))
        assert tk_res.status_code == 200
        ticket = tk_res.json()["ticket"]
        ws_url = f"{api_ws_origin}/api/v1/voice/asr?ticket={ticket}"

        async with websockets.connect(ws_url, proxy=None) as ws:
            # Ticket is one-shot: reuse rejected before upgrade (HTTP 403).
            with pytest.raises(websockets.exceptions.InvalidStatus) as exc_reuse:
                async with websockets.connect(ws_url, proxy=None) as ws2:
                    await ws2.recv()
            assert exc_reuse.value.response.status_code == 403

            # Concurrency=1 blocks second ticket while session is active.
            tk2 = await client.post("/api/v1/voice/asr-ticket", headers=auth(user_token))
            assert tk2.status_code == 429
            assert tk2.json()["detail"]["code"] == "VOICE_CONCURRENCY_LIMIT"

            # Client attempts to spoof model/vocab — server must override!
            await ws.send(
                json.dumps(
                    {
                        "header": {"action": "run-task", "task_id": "t1", "streaming": "duplex"},
                        "payload": {
                            "model": "evil-model",
                            "parameters": {"vocabulary_id": "evil-vocab"},
                        },
                    }
                )
            )
            started = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
            assert started["header"]["event"] == "task-started"

            await ws.send(b"\x01\x00" * 1600)
            seg = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
            assert seg["header"]["event"] == "result-generated"
            assert seg["payload"]["output"]["sentence"]["text"] == "右上六 323"

            await ws.send(
                json.dumps({"header": {"action": "finish-task", "task_id": "t1", "streaming": "duplex"}})
            )
            fin = json.loads(await asyncio.wait_for(ws.recv(), timeout=3))
            assert fin["header"]["event"] == "task-finished"

        # Upstream received server key, enforced model & hotword v4, and intact PCM bytes.
        assert recorded["auth_headers"][0] == "Bearer mock-bailian-relay-key"
        assert recorded["run_tasks"][0]["payload"]["model"] == "paraformer-realtime-v2"
        assert (
            recorded["run_tasks"][0]["payload"]["parameters"]["vocabulary_id"]
            == settings.VOICE_ASR_VOCABULARY_ID
        )
        assert recorded["binary_bytes"] == 3200

        # Active session count cleaned up and daily usage persisted.
        await asyncio.sleep(0.1)
        assert uuid.UUID(uid) not in voice_router._active_sessions
        async with async_session_maker() as db:
            usage = (
                await db.execute(
                    select(VoiceAsrDailyUsage).where(VoiceAsrDailyUsage.user_id == uuid.UUID(uid))
                )
            ).scalars().first()
            assert usage is not None
            assert usage.used_seconds >= 1
    finally:
        api_srv.should_exit = True
        await api_task
        upstream_srv.close()
        await upstream_srv.wait_closed()


async def test_relay_quotas_idle_timeout_and_desktop_sync_token(
    client: AsyncClient, voice_settings
):
    upstream_srv, upstream_url, _ = await _start_mock_upstream()
    api_srv, api_task, api_ws_origin = await _start_api_server()
    try:
        voice_settings.VOICE_ASR_RELAY_ENABLED = True
        voice_settings.DASHSCOPE_API_KEY = "mock-key"
        voice_settings.VOICE_ASR_UPSTREAM_URL = upstream_url
        voice_settings.VOICE_ASR_IDLE_TIMEOUT_SECONDS = 1
        voice_settings.SYNC_ENABLED = True

        admin_token = await login(client, ADMIN_USER, ADMIN_PW)
        uid, user_token, _ = await _register_user(client, "voice_quota_u")
        user_uuid = uuid.UUID(uid)
        await client.put(
            f"/api/admin/voice/users/{uid}",
            json={"enabled": True},
            headers=auth(admin_token),
        )

        # Idle silence timeout closes WS with IDLE_TIMEOUT / 4408.
        tk = (await client.post("/api/v1/voice/asr-ticket", headers=auth(user_token))).json()["ticket"]
        async with websockets.connect(f"{api_ws_origin}/api/v1/voice/asr?ticket={tk}", proxy=None) as ws:
            msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=4))
            assert msg["header"]["error_code"] == "IDLE_TIMEOUT"
            with pytest.raises(websockets.ConnectionClosed) as exc_idle:
                await asyncio.wait_for(ws.recv(), timeout=2)
            assert exc_idle.value.rcvd.code == 4408

        # Expired ticket (>TTL) rejected before upgrade (HTTP 403).
        voice_settings.VOICE_ASR_TICKET_TTL_SECONDS = 1
        tk_exp = (await client.post("/api/v1/voice/asr-ticket", headers=auth(user_token))).json()["ticket"]
        await asyncio.sleep(1.1)
        with pytest.raises(websockets.exceptions.InvalidStatus) as exc_exp:
            async with websockets.connect(
                f"{api_ws_origin}/api/v1/voice/asr?ticket={tk_exp}", proxy=None
            ) as ws:
                await ws.recv()
        assert exc_exp.value.response.status_code == 403
        voice_settings.VOICE_ASR_TICKET_TTL_SECONDS = 30

        # Daily quota exhausted blocks ticket with 429.
        async with async_session_maker() as db:
            today = datetime.now(timezone.utc).date()
            usage = await db.get(VoiceAsrDailyUsage, (user_uuid, today))
            if usage is None:
                db.add(VoiceAsrDailyUsage(user_id=user_uuid, usage_date=today, used_seconds=1800))
            else:
                usage.used_seconds = 1800
            await db.commit()
        r_quota = await client.post("/api/v1/voice/asr-ticket", headers=auth(user_token))
        assert r_quota.status_code == 429
        assert r_quota.json()["detail"]["code"] == "VOICE_DAILY_QUOTA_EXCEEDED"

        # Reset usage, verify D4A desktop sync_access token works & revoked device is rejected.
        async with async_session_maker() as db:
            today = datetime.now(timezone.utc).date()
            usage = await db.get(VoiceAsrDailyUsage, (user_uuid, today))
            usage.used_seconds = 0
            dev_id = uuid.uuid4()
            db.add(
                SyncDevice(
                    id=dev_id,
                    owner_id=user_uuid,
                    client_id="perio-chart-desktop",
                    device_name="test-pc",
                    platform="win32",
                    app_version="0.1.0",
                )
            )
            await db.commit()

        sync_tok, _ = issue_sync_access_token(
            owner_id=user_uuid, device_id=dev_id, scope="sync:read sync:write"
        )
        st_sync = await client.get("/api/v1/voice/status", headers=auth(sync_tok))
        assert st_sync.status_code == 200
        assert st_sync.json()["available"] is True

        async with async_session_maker() as db:
            dev = await db.get(SyncDevice, dev_id)
            dev.revoked_at = datetime.now(timezone.utc)
            await db.commit()
        st_revoked = await client.get("/api/v1/voice/status", headers=auth(sync_tok))
        assert st_revoked.status_code == 401
    finally:
        api_srv.should_exit = True
        await api_task
        upstream_srv.close()
        await upstream_srv.wait_closed()
