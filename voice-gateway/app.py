"""Voice gateway for Voice AI Admin: Gemini Live for phone calls and the website.

POST /answer  — Twilio "A call comes in" webhook (inbound); returns TwiML that opens /stream
GET  /stream  — Twilio media stream WebSocket (inbound and outbound calls)
GET  /web     — browser WebSocket: ?session=<id from POST /api/voice/session on the app>
GET  /health  — readiness / config sanity (no secrets)
"""
import re
import sys

from aiohttp import web

from gateway import backend, config, telephony
from gateway.pipeline import phone_handler, web_handler

# Windows consoles default to cp1252 and crash on non-ASCII log lines.
for stream in (sys.stdout, sys.stderr):
    if hasattr(stream, "reconfigure"):
        stream.reconfigure(encoding="utf-8", errors="replace")


def _ws_base(request: web.Request) -> str:
    if config.PUBLIC_URL:
        return re.sub(r"^http", "ws", config.PUBLIC_URL) + "/stream"
    # Behind Cloud Run / ngrok the app sees plain HTTP; trust the proxy headers.
    proto = request.headers.get("X-Forwarded-Proto", "https" if request.secure else "http")
    host = request.headers.get("X-Forwarded-Host") or request.host
    return f"{'wss' if proto == 'https' else 'ws'}://{host}/stream"


async def answer(request: web.Request) -> web.Response:
    phone = telephony.get_provider()
    form = await request.post()
    caller = str(form.get("From") or form.get("CallerName") or "unknown")
    caller = re.sub(r"[^0-9A-Za-z_+\-]", "", caller.split("sip:")[-1].split("@")[0])
    print(f"[answer] provider={phone.name} caller={caller}", flush=True)
    return web.Response(text=phone.answer_xml(_ws_base(request), caller or "unknown"),
                        content_type="text/xml")


async def health(request: web.Request) -> web.Response:
    return web.json_response({
        "status": "ok",
        "provider": config.TELEPHONY_PROVIDER,
        "model": config.DEFAULT_MODEL,
        "gemini_key_set": bool(config.GEMINI_API_KEY),
        "app_url": config.APP_URL,
        "gateway_secret_set": bool(config.GATEWAY_SECRET),
        "public_url": config.PUBLIC_URL,
        "recording": config.RECORD_CALLS,
    })


async def _on_cleanup(app: web.Application) -> None:
    await backend.close()


def make_app() -> web.Application:
    app = web.Application()
    app.router.add_post("/answer", answer)
    app.router.add_get("/stream", phone_handler)
    app.router.add_get("/web", web_handler)
    app.router.add_get("/health", health)
    app.on_cleanup.append(_on_cleanup)
    return app


if __name__ == "__main__":
    missing = [n for n, v in (("GEMINI_API_KEY", config.GEMINI_API_KEY), ("APP_URL", config.APP_URL),
                              ("VOICE_GATEWAY_SECRET", config.GATEWAY_SECRET)) if not v]
    if missing:
        print(f"WARNING: missing {', '.join(missing)} — conversations will fail", flush=True)
    print(f"voice-gateway listening on :{config.PORT}", flush=True)
    web.run_app(make_app(), port=config.PORT, print=None)
