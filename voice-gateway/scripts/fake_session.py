"""End-to-end check without a browser or a phone.

    python scripts/fake_session.py --app https://tellyourjourney.com --assistant demo-voice-ai-assistant
    python scripts/fake_session.py --app http://localhost:3000 --gateway ws://localhost:8080 --twilio

1. POST <app>/api/voice/session  (same call the website makes)
2. Open the gateway: /web (browser protocol) or /stream (Twilio protocol, --twilio)
3. Send silence, collect the agent's greeting audio + transcript, write fake_session_agent.wav

PASS means: app → Firestore session → gateway → backend setup → Gemini Live → audio back.
"""
import argparse
import asyncio
import audioop
import base64
import json
import urllib.request
import wave

import websockets


def create_session(app: str, assistant: str) -> dict:
    req = urllib.request.Request(
        app.rstrip("/") + "/api/voice/session",
        data=json.dumps({"assistantId": assistant, "metadata": {"userName": "Test Caller"}}).encode(),
        headers={"Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


async def main(a) -> None:
    s = create_session(a.app, a.assistant)
    print("session:", s["sessionId"][:8], "agent:", s.get("agentName"))
    ws_url = s["wsUrl"]
    if a.gateway:
        ws_url = a.gateway.rstrip("/") + "/web?session=" + s["sessionId"]
    rate = 8000 if a.twilio else 24000
    agent = bytearray()
    events = []

    if a.twilio:
        url = ws_url.split("/web?")[0] + "/stream"
        async with websockets.connect(url, max_size=None) as ws:
            await ws.send(json.dumps({"event": "start", "start": {
                "streamSid": "MZfake", "customParameters": {"session_id": s["sessionId"], "caller_id": "fakecall"}}}))
            silence = audioop.lin2ulaw(b"\x00\x00" * 160, 2)

            async def send():
                for _ in range(int(a.secs / 0.02)):
                    await ws.send(json.dumps({"event": "media", "streamSid": "MZfake",
                                              "media": {"payload": base64.b64encode(silence).decode()}}))
                    await asyncio.sleep(0.02)
                await ws.send(json.dumps({"event": "stop"}))

            async def recv():
                async for raw in ws:
                    msg = json.loads(raw)
                    if msg.get("event") == "media":
                        agent.extend(audioop.ulaw2lin(base64.b64decode(msg["media"]["payload"]), 2))
            await _run(send, recv, a.secs)
    else:
        async with websockets.connect(ws_url, max_size=None) as ws:
            silence = b"\x00\x00" * 320  # 20 ms at 16 kHz

            async def send():
                for _ in range(int(a.secs / 0.02)):
                    await ws.send(silence)
                    await asyncio.sleep(0.02)
                await ws.send(json.dumps({"type": "stop"}))

            async def recv():
                async for raw in ws:
                    if isinstance(raw, bytes):
                        agent.extend(raw)
                    else:
                        ev = json.loads(raw)
                        events.append(ev)
                        if ev.get("type") in ("transcript", "error", "status"):
                            print("event:", ev)
            await _run(send, recv, a.secs)

    with wave.open("fake_session_agent.wav", "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        wf.writeframes(bytes(agent))
    seconds = len(agent) / (rate * 2)
    print(f"agent audio: {seconds:.1f}s -> fake_session_agent.wav")
    print("PASS: greeting received" if seconds > 1 else "FAIL: no agent audio — check gateway logs")


async def _run(send, recv, secs):
    sender = asyncio.create_task(send())
    try:
        await asyncio.wait_for(recv(), timeout=secs + 10)
    except (asyncio.TimeoutError, websockets.ConnectionClosed):
        pass
    sender.cancel()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--app", required=True, help="Voice AI Admin base URL")
    p.add_argument("--assistant", default="demo-voice-ai-assistant")
    p.add_argument("--gateway", default="", help="override gateway base ws(s):// URL")
    p.add_argument("--secs", type=float, default=12)
    p.add_argument("--twilio", action="store_true", help="use the Twilio media-stream protocol")
    asyncio.run(main(p.parse_args()))
