"""Download listing/serving tests (no DB needed: router mounted alone)."""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.config import settings
from app.routers import downloads


@pytest.fixture()
def client(tmp_path, monkeypatch):
    (tmp_path / "PerioChart-0.1.0-build.14-setup.exe").write_bytes(b"exe-old")
    (tmp_path / "PerioChart-0.1.0-build.15-setup.exe").write_bytes(b"exe-new!")
    (tmp_path / "perio-chart-0.1.0-build.20.apk").write_bytes(b"apk-bytes")
    (tmp_path / "notes.txt").write_bytes(b"ignore me")
    (tmp_path / "periochart-hospital-extension.zip").write_bytes(b"zip-bytes")
    import os
    import time

    now = time.time()
    os.utime(tmp_path / "PerioChart-0.1.0-build.14-setup.exe", (now - 100, now - 100))
    os.utime(tmp_path / "PerioChart-0.1.0-build.15-setup.exe", (now, now))
    monkeypatch.setattr(settings, "DOWNLOAD_PATH", str(tmp_path))
    app = FastAPI()
    app.include_router(downloads.router)
    return TestClient(app)


def test_list_returns_latest_per_kind(client):
    resp = client.get("/api/downloads")
    assert resp.status_code == 200
    items = {i["kind"]: i for i in resp.json()["items"]}
    assert set(items) == {"desktop", "android", "extension"}
    assert items["desktop"]["filename"] == "PerioChart-0.1.0-build.15-setup.exe"
    assert items["desktop"]["version"] == "0.1.0-build.15"
    assert items["desktop"]["size"] == 8
    assert items["android"]["version"] == "0.1.0-build.20"
    assert items["android"]["url"].endswith(".apk")
    assert items["extension"]["filename"] == "periochart-hospital-extension.zip"


def test_download_serves_file(client):
    resp = client.get("/api/downloads/perio-chart-0.1.0-build.20.apk")
    assert resp.status_code == 200
    assert resp.content == b"apk-bytes"
    assert "attachment" in resp.headers["content-disposition"]


def test_download_serves_extension_zip(client):
    resp = client.get("/api/downloads/periochart-hospital-extension.zip")
    assert resp.status_code == 200
    assert resp.content == b"zip-bytes"
    assert resp.headers["content-type"].startswith("application/zip")


def test_traversal_and_non_whitelist_rejected(client):
    for path in (
        "/api/downloads/..%2Fnotes.txt",
        "/api/downloads/notes.txt",
        "/api/downloads/missing.exe",
    ):
        assert client.get(path).status_code == 404, path
