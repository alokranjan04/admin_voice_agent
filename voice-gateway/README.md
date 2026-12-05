# voice-gateway

Gemini Live voice for Voice AI Admin: website voice widgets and Twilio phone calls, built on the
`telephony-voice-agent` skill template.

```
Browser ──WSS /web?session=…──┐                                   ┌── /api/voice/gateway/session  (prompt, voice, tools)
                              ├─▶ voice-gateway ◀──▶ Gemini Live   ├── /api/voice/gateway/tool     (calendar)
Twilio  ──WSS /stream─────────┘   (Cloud Run)     ──HTTPS──▶ app ─┴── /api/voice/gateway/call-ended (summary, email, Firestore)
```

The Next.js app owns the agents (`voice_agents` in Firestore) and creates a short-lived session per
conversation (`voice_sessions`). The gateway only ever receives a session id, so prompts and keys
never reach the browser.

| Endpoint | Who calls it |
|---|---|
| `POST /answer` | Twilio number → "A call comes in" webhook (inbound calls use the agent in `voice_settings/inbound`) |
| `GET /stream` | Twilio media stream (inbound, and outbound calls placed by `/api/voice/call`) |
| `GET /web?session=` | `public/voice-client.js` in the browser |
| `GET /health` | config check, no secrets |

## Environment

| Variable | Gateway | App | Notes |
|---|---|---|---|
| `GEMINI_API_KEY` | yes | yes (summaries) | must open a Live session; check with `scripts/fake_session.py` |
| `VOICE_GATEWAY_SECRET` | yes | yes | same random string on both services |
| `APP_URL` | yes | – | e.g. `https://tellyourjourney.com` |
| `VOICE_GATEWAY_URL` | – | yes | e.g. `https://voice-gateway-376408342239.us-central1.run.app` |
| `PUBLIC_URL` | yes | – | the gateway's own URL (used in the inbound TwiML) |
| `GEMINI_LIVE_MODEL` | optional | optional | default `models/gemini-3.1-flash-live-preview` |

CI (`.github/workflows/deploy.yml`, job `deploy-gateway`) ships code only. Set the secrets once;
Cloud Run keeps them across deploys:

```bash
gcloud run services update voice-gateway  --region us-central1 --project incident-to-fix \
  --update-env-vars GEMINI_API_KEY=…,VOICE_GATEWAY_SECRET=…
gcloud run services update voice-ai-admin --region us-central1 --project incident-to-fix \
  --update-env-vars GEMINI_API_KEY=…,VOICE_GATEWAY_SECRET=…
```

## Local test

```bash
cp .env.example .env    # fill it
python app.py           # :8080 (PORT=8090 if 8080 is taken)
python scripts/fake_session.py --app http://localhost:3000 --gateway ws://localhost:8080
python scripts/fake_session.py --app http://localhost:3000 --gateway ws://localhost:8080 --twilio
```

`PASS: greeting received` means app → session → gateway → Gemini Live → audio all work.
For a real phone test see the skill's `references/troubleshooting.md`; set `RECORD_CALLS=1`
(and optionally `GCS_RECORDINGS_BUCKET`) to get stereo recordings for `scripts/analyze_recording.py`.
