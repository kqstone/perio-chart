"""Setup wizard access control: loopback-only, token, gate, closure.

Uses a minimal app (wizard router + gate) so peer addresses can be
faked through the ASGI transport client tuple. The full standalone
process flow is covered by apps/windows-server/smoke_test.py.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient


def _build_app(tmp_path, initialized=False):
    from app.setup_wizard import SetupState, UninitializedGate, build_setup_router

    app = FastAPI()

    @app.get("/api/health")
    async def health():
        return {"ok": True}

    @app.get("/api/patients")
    async def patients():
        return {"items": []}

    state = SetupState(
        tmp_path, initialized=initialized, listen_host="127.0.0.1", listen_port=8080
    )
    if not initialized:
        state.issue_token()
    app.include_router(build_setup_router(state))
    app.add_middleware(UninitializedGate, state=state)
    return app, state


def _client(app, peer):
    transport = ASGITransport(app=app, client=peer)
    return AsyncClient(transport=transport, base_url="http://127.0.0.1:8080")


async def test_remote_peer_cannot_reach_setup(tmp_path, migrated_db):
    app, _state = _build_app(tmp_path)
    async with _client(app, ("192.168.1.50", 12345)) as client:
        res = await client.get("/setup")
        assert res.status_code == 403
        res = await client.get("/api/setup/status")
        assert res.status_code == 403
        # Remote page visits get the notice, API gets the gate code.
        res = await client.get("/")
        assert res.status_code == 503
        assert "首次设置" in res.text
        res = await client.get("/api/patients")
        assert res.status_code == 503
        assert res.json()["detail"]["code"] == "SYSTEM_NOT_INITIALIZED"
        res = await client.get("/api/health")
        assert res.status_code == 200


async def test_local_peer_setup_page_and_gate(tmp_path, migrated_db):
    app, _state = _build_app(tmp_path)
    async with _client(app, ("127.0.0.1", 12345)) as client:
        res = await client.get("/setup")
        assert res.status_code == 200
        assert "首次设置" in res.text
        res = await client.get("/", follow_redirects=False)
        assert res.status_code == 307
        assert res.headers["location"].endswith("/setup")
        # Foreign Host (DNS rebinding) is refused even from loopback.
        res = await client.get("/setup", headers={"Host": "evil.example.com"})
        assert res.status_code == 403
        # Proxy headers are refused: standalone has no trusted proxy.
        res = await client.get("/setup", headers={"X-Forwarded-For": "1.2.3.4"})
        assert res.status_code == 403


async def test_initialized_closes_wizard(tmp_path, migrated_db):
    app, _state = _build_app(tmp_path, initialized=True)
    async with _client(app, ("127.0.0.1", 12345)) as client:
        res = await client.get("/setup")
        assert res.status_code == 404
        res = await client.get("/api/setup/status")
        assert res.status_code == 404
        res = await client.get("/api/patients")
        assert res.status_code == 200


def test_token_check_and_consume(tmp_path):
    from app.setup_wizard import SetupState

    state = SetupState(tmp_path, initialized=False, listen_host="127.0.0.1", listen_port=8080)
    token = state.issue_token()
    assert (tmp_path / "setup.token").read_text(encoding="utf-8").strip() == token
    assert state.check_token(token)
    assert not state.check_token("wrong")
    assert not state.check_token("")
    state.consume_token()
    assert not state.check_token(token)
    assert not (tmp_path / "setup.token").exists()
