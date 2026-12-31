#!/usr/bin/env python3
"""Reusable edge-tts helper for website video scripts.

Supports environment proxy variables (HTTP_PROXY/HTTPS_PROXY socks5h:// via
aiohttp-socks, or HTTP proxy via --proxy / EDGE_TTS_PROXY) and respects
SSL_CERT_FILE when present.
"""
import asyncio
import os
import ssl
import subprocess
import aiohttp

VOICE = "zh-CN-XiaoxiaoNeural"


def _patch_edge_tts():
    import edge_tts.communicate as ec

    cafile = os.environ.get("SSL_CERT_FILE")
    if cafile and os.path.exists(cafile):
        ec.SSL_CTX = ssl.create_default_context(cafile=cafile)

    proxy_url = (
        os.environ.get("EDGE_TTS_PROXY")
        or os.environ.get("SOCKS_PROXY_URL")
        or os.environ.get("HTTP_PROXY")
        or os.environ.get("http_proxy")
    )
    if proxy_url and proxy_url.startswith("socks5"):
        from aiohttp_socks import ProxyConnector

        normalized = proxy_url.replace("socks5h://", "socks5://")
        orig_cs = aiohttp.ClientSession

        def patched_cs(*args, **kwargs):
            kwargs["connector"] = ProxyConnector.from_url(
                normalized, rdns=True, ssl=ec.SSL_CTX
            )
            return orig_cs(*args, **kwargs)

        ec.aiohttp.ClientSession = patched_cs
        return ec, None
    return ec, proxy_url


def probe_duration(path: str) -> float:
    out = subprocess.check_output(
        [
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            path,
        ]
    )
    return float(out.strip())


async def synth_batch(items: list[tuple[str, str]], rate: str = "+0%", concurrency: int = 3):
    """Synthesize list of (text, out_mp3_path) pairs with retry."""
    ec, http_proxy = _patch_edge_tts()
    sem = asyncio.Semaphore(concurrency)

    async def one(text: str, out_path: str):
        if os.path.exists(out_path) and os.path.getsize(out_path) > 1000:
            return
        async with sem:
            last_err = None
            for attempt in range(4):
                try:
                    comm = ec.Communicate(
                        text,
                        VOICE,
                        rate=rate,
                        proxy=http_proxy,
                        connect_timeout=10,
                        receive_timeout=20,
                    )
                    await asyncio.wait_for(comm.save(out_path), timeout=30)
                    if os.path.getsize(out_path) > 500:
                        return
                except Exception as exc:  # noqa: BLE001
                    last_err = exc
                    await asyncio.sleep(1.0 * (attempt + 1))
            raise RuntimeError(f"TTS failed for {out_path}: {last_err}")

    await asyncio.gather(*(one(t, p) for t, p in items))


def synth_batch_sync(items: list[tuple[str, str]], rate: str = "+0%", concurrency: int = 3):
    asyncio.run(synth_batch(items, rate=rate, concurrency=concurrency))
