"""Configuration from the environment (.env locally, Cloud Run env vars in production).

Agent definitions (prompt, voice, tools) are NOT configured here: they live in the Next.js
app (Firestore voice_agents) and arrive per conversation from /api/voice/gateway/session.
"""
import os
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent

# Load ONLY .env. A second env file full of placeholders once silently replaced real keys
# in production (see the telephony-voice-agent skill) — keep exactly one source.
load_dotenv(ROOT / ".env")


def env(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


GEMINI_API_KEY = env("GEMINI_API_KEY")
GEMINI_WS_URL = (
    "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage"
    ".v1beta.GenerativeService.BidiGenerateContent?key=" + GEMINI_API_KEY
)  # contains the key — never log it
DEFAULT_MODEL = env("GEMINI_LIVE_MODEL", "models/gemini-3.1-flash-live-preview")

# The Voice AI Admin (Next.js) app: session setup, tool execution, post-call handling.
APP_URL = env("APP_URL").rstrip("/")
GATEWAY_SECRET = env("VOICE_GATEWAY_SECRET")

TELEPHONY_PROVIDER = env("TELEPHONY_PROVIDER", "twilio").lower()
PUBLIC_URL = env("PUBLIC_URL").rstrip("/")
# Inbound phone streams (no session id) must carry this token, which /answer puts in the TwiML.
STREAM_TOKEN = env("STREAM_TOKEN") or GATEWAY_SECRET
PORT = int(env("PORT", "8080"))

# Browser origins allowed to open /web. Empty = any (sessions are already unguessable ids).
ALLOWED_ORIGINS = [o.strip().rstrip("/") for o in env("ALLOWED_ORIGINS").split(",") if o.strip()]

RECORD_CALLS = env("RECORD_CALLS", "0") == "1"
RECORDINGS_DIR = ROOT / "recordings"
GCS_BUCKET = env("GCS_RECORDINGS_BUCKET")
