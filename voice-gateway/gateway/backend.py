"""Calls from the gateway to the Voice AI Admin app (Next.js), authenticated with
X-Voice-Gateway-Secret. The app owns agents, tools (calendar) and post-call work."""
import aiohttp

from gateway import config

_session: aiohttp.ClientSession | None = None


def _http() -> aiohttp.ClientSession:
    global _session
    if _session is None or _session.closed:
        _session = aiohttp.ClientSession(headers={"X-Voice-Gateway-Secret": config.GATEWAY_SECRET})
    return _session


class BackendError(RuntimeError):
    pass


async def _get(path: str, params: dict, timeout: float) -> dict:
    async with _http().get(config.APP_URL + path, params=params,
                           timeout=aiohttp.ClientTimeout(total=timeout)) as r:
        data = await r.json(content_type=None)
        if r.status != 200:
            raise BackendError(f"{path} -> {r.status}: {data}")
        return data


async def _post(path: str, body: dict, timeout: float) -> dict:
    async with _http().post(config.APP_URL + path, json=body,
                            timeout=aiohttp.ClientTimeout(total=timeout)) as r:
        data = await r.json(content_type=None)
        if r.status != 200:
            raise BackendError(f"{path} -> {r.status}: {data}")
        return data


async def session_setup(session_id: str) -> dict:
    return await _get("/api/voice/gateway/session", {"id": session_id}, 15)


async def inbound_setup(caller_id: str) -> dict:
    return await _get("/api/voice/gateway/session", {"inbound": "1", "from": caller_id}, 15)


async def run_tool(session_id: str, name: str, args: dict, caller_id: str) -> dict:
    data = await _post("/api/voice/gateway/tool",
                       {"sessionId": session_id, "name": name, "args": args, "callerId": caller_id}, 25)
    return data.get("result") or {"success": False, "error": "empty tool result"}


async def call_ended(report: dict) -> dict:
    return await _post("/api/voice/gateway/call-ended", report, 120)


async def close() -> None:
    if _session and not _session.closed:
        await _session.close()
