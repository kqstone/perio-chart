"""PERIO_REQUIRE_EMAIL_CODE: Docker/intranet default off (no code needed,
email still required); public deployment on (code enforced)."""

from __future__ import annotations

import pytest
from account_kit.config import get_config

from app.config import settings
from tests.conftest import login

USER_PW = "UserPass1!"


@pytest.fixture
def email_code_required():
    """Toggle both the kit switch and the /api/config flag, restore after."""

    def set_required(value: bool) -> None:
        get_config().register_email_code_required = value
        settings.PERIO_REQUIRE_EMAIL_CODE = value

    yield set_required
    set_required(False)


async def test_register_without_code_when_not_required(client, email_code_required):
    email_code_required(False)
    res = await client.get("/api/config")
    assert res.json()["emailCodeRequired"] is False
    res = await client.post(
        "/api/v1/auth/register",
        json={
            "username": "intranet_user",
            "email": "intranet@example.com",
            "password": USER_PW,
        },
    )
    assert res.status_code == 200, res.text
    token = await login(client, "intranet_user", USER_PW)
    assert token


async def test_register_rejected_without_code_when_required(
    client, email_code_required
):
    email_code_required(True)
    res = await client.get("/api/config")
    assert res.json()["emailCodeRequired"] is True
    res = await client.post(
        "/api/v1/auth/register",
        json={
            "username": "public_user",
            "email": "public@example.com",
            "password": USER_PW,
        },
    )
    assert res.status_code in (400, 422), res.text
