"""Bridge one conversation to one Gemini Live session.

Two kinds of "leg" carry the caller's audio:

  PhoneLeg  Twilio/Vobiz media stream:  mu-law 8 kHz ─ulaw2lin─▶ PCM16 8k ─ratecv─▶ 16k ─▶ Gemini
                                        Gemini PCM16 24k ─ratecv─▶ 8k ─lin2ulaw─▶ phone
  WebLeg    browser WebSocket:          binary PCM16 16 kHz mono ─▶ Gemini
                                        Gemini PCM16 24 kHz ─▶ binary frames to the browser
                                        JSON text frames for transcripts, status, typed messages

Everything else (greeting guard, tool guard, barge-in clear, hang-up after the goodbye) is
shared and follows the telephony-voice-agent skill's pipeline. ratecv keeps filter state
between chunks; one state per direction per call avoids clicks at chunk boundaries.
"""
import asyncio
import audioop
import base64
import json
import re
import time
import traceback

import websockets
from aiohttp import WSMsgType, web

from gateway import backend, config, telephony
from gateway.recorder import CallRecorder

GREETING_GUARD_MAX_SECS = 20   # release caller audio even if the greeting never completes
POST_END_MAX_SECS = 30         # hang up even if the goodbye never arrives
HANGUP_PAD_SECS = 0.8          # let the caller hear the end of the goodbye
SAFE_ID = re.compile(r"[^0-9A-Za-z_+\-]")


# --------------------------------------------------------------------------- legs

class PhoneLeg:
    kind = "phone"

    def __init__(self, ws: web.WebSocketResponse, provider, recorder: CallRecorder | None):
        self.ws, self.provider, self.recorder = ws, provider, recorder
        self.stream_id = ""
        self._up = None
        self._down = None

    async def frames(self):
        async for msg in self.ws:
            if msg.type != WSMsgType.TEXT:
                continue
            kind, payload = self.provider.parse(json.loads(msg.data))
            if kind == "start":
                self.stream_id = payload.get("streamId", self.stream_id)
            elif kind == "stop":
                return
            elif kind == "media":
                pcm8 = audioop.ulaw2lin(payload, 2)
                if self.recorder is not None:
                    self.recorder.add_caller(pcm8)
                pcm16, self._up = audioop.ratecv(pcm8, 2, 1, 8000, 16000, self._up)
                yield "audio", pcm16

    async def play(self, pcm24: bytes) -> float:
        pcm8, self._down = audioop.ratecv(pcm24, 2, 1, 24000, 8000, self._down)
        if self.recorder is not None:
            self.recorder.add_agent(pcm8)
        if not self.ws.closed:
            await self.ws.send_str(json.dumps(self.provider.play(audioop.lin2ulaw(pcm8, 2), self.stream_id)))
        return len(pcm8) / 16000

    async def clear(self) -> None:
        if not self.ws.closed:
            await self.ws.send_str(json.dumps(self.provider.clear(self.stream_id)))
        if self.recorder is not None:
            self.recorder.clear_agent()

    async def emit(self, event: dict) -> None:
        pass  # the phone has no side channel


class WebLeg:
    kind = "web"

    def __init__(self, ws: web.WebSocketResponse):
        self.ws = ws

    async def frames(self):
        async for msg in self.ws:
            if msg.type == WSMsgType.BINARY:
                yield "audio", msg.data
            elif msg.type == WSMsgType.TEXT:
                try:
                    data = json.loads(msg.data)
                except ValueError:
                    continue
                if data.get("type") == "text" and str(data.get("text", "")).strip():
                    yield "text", str(data["text"])[:2000]
                elif data.get("type") == "stop":
                    return

    async def play(self, pcm24: bytes) -> float:
        if not self.ws.closed:
            await self.ws.send_bytes(pcm24)
        return len(pcm24) / 48000

    async def clear(self) -> None:
        await self.emit({"type": "clear"})

    async def emit(self, event: dict) -> None:
        if not self.ws.closed:
            try:
                await self.ws.send_str(json.dumps(event))
            except ConnectionResetError:
                pass


# --------------------------------------------------------------------------- state

class Conversation:
    def __init__(self, leg, caller_id: str):
        self.leg = leg
        self.caller_id = caller_id
        self.t0 = time.time()
        self.setup: dict = {}
        self.session_id = ""
        self.transcript: list[dict] = []
        self.heard_buf = ""
        self.said_buf = ""
        self.greeting_done = False
        self.tool_running = False
        self.closing = False
        self.end_after_turn = False      # end_call succeeded
        self.end_requested_at = 0.0
        self.audio_since_end = 0.0
        self.agent_play_end = 0.0        # wall time when queued agent audio finishes playing
        self.tool_calls: list[dict] = []

    def log(self, msg: str) -> None:
        sid = self.session_id[:8] or "-"
        print(f"[{time.strftime('%H:%M:%S')}] {self.leg.kind} session={sid} caller={self.caller_id} | {msg}", flush=True)

    async def flush(self) -> None:
        for role, attr in (("user", "heard_buf"), ("model", "said_buf")):
            text = getattr(self, attr).strip()
            if text:
                self.transcript.append({"role": role, "text": text})
                self.log(f"{'Caller' if role == 'user' else 'Agent'}: {text}")
                await self.leg.emit({"type": "transcript", "role": role, "text": text})
                setattr(self, attr, "")


def _setup_message(setup: dict) -> dict:
    msg = {
        "model": setup.get("model") or config.DEFAULT_MODEL,
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {
                "voiceName": setup.get("voiceName") or "Aoede"}}},
        },
        "inputAudioTranscription": {},
        "outputAudioTranscription": {},
        "systemInstruction": {"parts": [{"text": setup.get("systemInstruction", "")}]},
    }
    if setup.get("tools"):
        msg["tools"] = setup["tools"]
    return {"setup": msg}


def _transcription(data: dict, sc: dict, kind: str) -> str:
    for key in (f"{kind}Transcription", f"{kind}AudioTranscription"):
        t = sc.get(key) or data.get(key)
        if t and t.get("text"):
            return t["text"]
    return ""


# --------------------------------------------------------------------------- handlers

async def phone_handler(request: web.Request) -> web.WebSocketResponse:
    """Twilio (or Vobiz) media stream. Outbound calls carry session_id; inbound calls carry
    caller_id + token from our /answer TwiML."""
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=0)
    await ws.prepare(request)
    provider = telephony.get_provider()
    params = dict(request.query)
    leg = PhoneLeg(ws, provider, CallRecorder() if config.RECORD_CALLS else None)

    if provider.needs_start:  # Twilio: parameters and streamSid arrive in the start event
        start = await _wait_for_start(ws, provider)
        if start is None:
            await ws.close()
            return ws
        leg.stream_id = start.get("streamId", "")
        params.update(start.get("customParameters") or {})

    conv = Conversation(leg, SAFE_ID.sub("", str(params.get("caller_id", "unknown"))) or "unknown")
    session_id = str(params.get("session_id", ""))
    try:
        if session_id:
            conv.setup = await backend.session_setup(session_id)
        elif params.get("token") == config.STREAM_TOKEN and config.STREAM_TOKEN:
            conv.setup = await backend.inbound_setup(conv.caller_id)
        else:
            conv.log("stream without session id or valid token — rejecting")
            await ws.close()
            return ws
    except Exception as e:
        conv.log(f"could not load session: {e}")
        await ws.close()
        return ws
    await _run(conv, ws)
    return ws


async def web_handler(request: web.Request) -> web.WebSocketResponse:
    origin = (request.headers.get("Origin") or "").rstrip("/")
    if config.ALLOWED_ORIGINS and origin not in config.ALLOWED_ORIGINS:
        return web.Response(status=403, text="origin not allowed")
    ws = web.WebSocketResponse(heartbeat=20, max_msg_size=4 * 1024 * 1024)
    await ws.prepare(request)
    leg = WebLeg(ws)
    conv = Conversation(leg, "web")
    try:
        conv.setup = await backend.session_setup(str(request.query.get("session", "")))
    except Exception as e:
        conv.log(f"could not load session: {e}")
        await leg.emit({"type": "error", "message": "This voice session has expired. Please start again."})
        await ws.close()
        return ws
    await _run(conv, ws)
    return ws


async def _wait_for_start(ws, provider, timeout: float = 10.0):
    try:
        async with asyncio.timeout(timeout):
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    kind, payload = provider.parse(json.loads(msg.data))
                    if kind == "start":
                        return payload
    except TimeoutError:
        pass
    return None


async def _run(conv: Conversation, ws: web.WebSocketResponse) -> None:
    conv.session_id = conv.setup.get("sessionId", "")
    conv.log(f"start agent={conv.setup.get('agentName')} voice={conv.setup.get('voiceName')}")
    await conv.leg.emit({"type": "status", "status": "connecting"})
    try:
        async with websockets.connect(config.GEMINI_WS_URL, open_timeout=15, ping_interval=20,
                                      ping_timeout=20, max_size=None) as gem:
            await gem.send(json.dumps(_setup_message(conv.setup)))
            first = json.loads(await asyncio.wait_for(gem.recv(), timeout=10))
            if "setupComplete" not in first:
                raise RuntimeError(f"Gemini setup rejected: {first}")
            await conv.leg.emit({"type": "status", "status": "connected"})
            # The instructions tell the model what to say when it sees this.
            await gem.send(json.dumps({"realtimeInput": {"text": "[CALL_STARTED]"}}))

            jobs = [asyncio.create_task(_caller_to_gemini(gem, conv)),
                    asyncio.create_task(_gemini_to_caller(gem, conv)),
                    asyncio.create_task(_watchdog(ws, conv))]
            done, pending = await asyncio.wait(jobs, return_when=asyncio.FIRST_COMPLETED)
            for job in pending:
                job.cancel()
            for job in done:
                if job.exception():
                    conv.log(f"task error: {job.exception()!r}")
    except websockets.ConnectionClosed as e:
        # Invalid key (1007) and depleted credits (1011) surface here, not at connect.
        conv.log(f"Gemini closed the session: code={e.code} reason={e.reason}")
        await conv.leg.emit({"type": "error", "message": "The voice service is unavailable right now."})
    except Exception:
        conv.log("pipeline error:\n" + traceback.format_exc())
        await conv.leg.emit({"type": "error", "message": "The voice service hit an error."})
    finally:
        conv.closing = True
        await conv.flush()
        await conv.leg.emit({"type": "ended"})
        if not ws.closed:
            await ws.close()
        conv.log(f"ended after {time.time() - conv.t0:.0f}s")
        await _after(conv)


async def _caller_to_gemini(gem, conv: Conversation) -> None:
    async for kind, data in conv.leg.frames():
        if kind == "text":
            # Typed chat message (web): no audio guard, the model answers it directly.
            await conv.flush()
            conv.transcript.append({"role": "user", "text": data})
            conv.log(f"Caller (typed): {data}")
            await gem.send(json.dumps({"realtimeInput": {"text": data}}))
            continue
        # Greeting guard: noise during the greeting makes Gemini interrupt itself.
        # Tool guard: audio during a tool call can trigger an interrupt that cuts the answer.
        if not conv.greeting_done and time.time() - conv.t0 > GREETING_GUARD_MAX_SECS:
            conv.greeting_done = True
        if not conv.greeting_done or conv.tool_running or conv.closing:
            continue
        await gem.send(json.dumps({"realtimeInput": {"audio": {
            "data": base64.b64encode(data).decode(), "mimeType": "audio/pcm;rate=16000"}}}))


async def _gemini_to_caller(gem, conv: Conversation) -> None:
    async for raw in gem:
        data = json.loads(raw)
        sc = data.get("serverContent", {})

        heard = _transcription(data, sc, "input")
        if heard:
            conv.heard_buf += heard
        said = _transcription(data, sc, "output")
        if said:
            if conv.heard_buf.strip():
                await conv.flush()
            conv.said_buf += said

        for part in sc.get("modelTurn", {}).get("parts", []):
            inline = part.get("inlineData")
            if not inline or conv.closing:
                continue
            secs = await conv.leg.play(base64.b64decode(inline["data"]))
            conv.agent_play_end = max(conv.agent_play_end, time.time()) + secs
            if conv.end_after_turn:
                conv.audio_since_end += secs

        if sc.get("interrupted") and not conv.end_after_turn:
            await conv.leg.clear()  # caller barged in: drop audio queued on their side
            conv.agent_play_end = time.time()

        if sc.get("turnComplete"):
            await conv.flush()
            conv.greeting_done = True
            if conv.end_after_turn and conv.audio_since_end > 0:
                delay = max(0.0, conv.agent_play_end - time.time()) + HANGUP_PAD_SECS
                conv.log(f"goodbye spoken — ending in {delay:.1f}s")
                await asyncio.sleep(delay)
                return

        if "toolCall" in data:
            await _run_tools(gem, data["toolCall"], conv)

        if "goAway" in data:
            conv.log(f"Gemini goAway: {data['goAway']}")


async def _run_tools(gem, tool_call: dict, conv: Conversation) -> None:
    responses = []
    ending = set(conv.setup.get("callEndingTools") or [])
    for fc in tool_call.get("functionCalls", []):
        name, args = fc.get("name", ""), fc.get("args") or {}
        conv.log(f"tool call {name} {json.dumps(args, ensure_ascii=False)}")
        await conv.leg.emit({"type": "tool", "name": name})
        conv.tool_running = True
        try:
            if name == "end_call":
                result = {"success": True}
            else:
                result = await backend.run_tool(conv.session_id, name, args, conv.caller_id)
        except Exception as e:  # tell the model so it can tell the caller
            result = {"success": False, "error": str(e)[:300]}
        finally:
            conv.tool_running = False
        ok = bool(result.get("success", "error" not in result))
        conv.tool_calls.append({"name": name, "args": args, "success": ok})
        conv.log(f"tool result {name}: {json.dumps(result, ensure_ascii=False)[:300]}")
        if ok and name in ending and not conv.end_after_turn:
            conv.end_after_turn = True
            conv.end_requested_at = time.time()
            # The goodbye was usually spoken before end_call: allow hanging up once it has played.
            conv.audio_since_end = max(conv.audio_since_end, 0.001)
        responses.append({"id": fc.get("id"), "name": name, "response": {"result": result}})
    if responses:
        await gem.send(json.dumps({"toolResponse": {"functionResponses": responses}}))


async def _watchdog(ws, conv: Conversation) -> None:
    while not ws.closed:
        await asyncio.sleep(1)
        if conv.end_after_turn and time.time() - conv.end_requested_at > POST_END_MAX_SECS:
            conv.log("no turnComplete after end_call — ending")
            return
        if conv.end_after_turn and conv.agent_play_end and time.time() > conv.agent_play_end + 3:
            # end_call came after the goodbye and the model has nothing more to say.
            conv.log("goodbye played — ending")
            return


async def _after(conv: Conversation) -> None:
    """Hand the transcript to the app: summary, email and dashboard record happen there."""
    recording_uri = ""
    recorder = getattr(conv.leg, "recorder", None)
    if recorder:
        try:
            recording_uri = await asyncio.to_thread(_save_recording, recorder, conv)
        except Exception as e:
            conv.log(f"recording failed: {e!r}")
    if not conv.session_id:
        return
    try:
        await backend.call_ended({
            "sessionId": conv.session_id,
            "transcript": conv.transcript,
            "durationSec": round(time.time() - conv.t0),
            "callerId": conv.caller_id,
            "recordingUri": recording_uri,
            "toolCalls": conv.tool_calls,
        })
        conv.log("post-call report delivered")
    except Exception as e:
        conv.log(f"post-call report failed: {e!r}")


def _save_recording(recorder: CallRecorder, conv: Conversation) -> str:
    config.RECORDINGS_DIR.mkdir(exist_ok=True)
    name = f"{conv.caller_id}_{time.strftime('%Y%m%d_%H%M%S', time.localtime(conv.t0))}.wav"
    path = config.RECORDINGS_DIR / name
    recorder.write_wav(path)
    if not config.GCS_BUCKET:
        return str(path)
    from google.cloud import storage
    blob_name = f"recordings/{time.strftime('%Y-%m-%d')}/{name}"
    storage.Client().bucket(config.GCS_BUCKET).blob(blob_name).upload_from_filename(str(path), content_type="audio/wav")
    path.unlink(missing_ok=True)
    return f"gs://{config.GCS_BUCKET}/{blob_name}"
