# Fraud Shield: Kavach Voice

Built for **PromptWars x Quad Bengaluru — Fraud Shield Track**.

- **Live Demo:** https://hackathon-test-rouge.vercel.app
- **Core Mission:** Stopping Stage 02 ("The Hook") AI voice-cloning relative scams in India before an irreversible UPI transfer happens.

---

## The Problem & Why Existing Tools Fail

Fraudsters increasingly clone a child's or close relative's voice using short social-media or voicemail samples to manufacture a **10-second panic window**: *"I met with an accident, I'm at the hospital with the police, send money via UPI right now, and don't tell anyone at home."*

Existing solutions fall short in the moment that actually matters:
- **Post-scam reporting** (cybercrime portals, bank chargebacks) begins *after* instant UPI funds have already left the account.
- **Technical cybersecurity dashboards** show jittery graphs, threat scores, and security jargon that overwhelm panicked, non-tech-savvy elderly parents whose hands are shaking.

Kavach Voice (rendered in the call helper UI as **VoiceGuard**) is designed to intervene inside that 0-to-5-second panic window with calm, ultra-legible, zero-jargon guidance.

---

## Honest UX Reality & Real-World Workflow (Browser Constraints vs. Production)

A realistic anti-scam product must acknowledge real mobile OS constraints honestly:
- A panicked elderly user on an active cellular phone call will **not** minimize their phone dialer, open Chrome, and navigate to a website mid-crisis.
- Mobile web browsers strictly **sandbox** web apps from drawing system-wide overlays over other apps or tapping directly into cellular call audio streams.

### Where This Web MVP Works Today
1. **Asynchronous WhatsApp Voice-Note Scams:** Scammers frequently send panicked cloned voice notes on WhatsApp, where the device microphone is not locked by an active cellular call. Users can upload `.mp3`, `.wav`, `.ogg`, or `.m4a` clips directly for instant acoustic and AI verification.
2. **Household "Second Pair of Hands" & Pre-Transfer Circuit Breaker:** When a parent puts a suspicious call on speakerphone, a spouse or family member nearby can tap **`TAP & PUT CALL ON SPEAKER`** on a second phone—or the user can tap a one-tap home-screen shortcut before opening GPay, PhonePe, or Paytm.
3. **Built-In 1-Click Judge Demos:** Two synthesized audio demos (**`Demo: Cloned Son Accident Scam`** and **`Demo: Normal Family Call`**) generate real Web Audio waveforms and synced scripts routed through the exact same `AnalyserNode`, PCM capture, transcript scanner, and `/api/analyze` pipeline so judges can test the full `0s → 2s → 5s` flow without needing a second phone.

### Production Roadmap
Wrap this exact 3-speed detection engine inside a native Android application using:
- **`CallScreeningService`** (and call-state audio inspection where permitted) for zero-tap background call monitoring.
- **`SYSTEM_ALERT_WINDOW`** to surface the calm **"PAUSE. DO NOT SEND MONEY YET."** Memory Trap banner and Active Intervention Screen automatically over the incoming call or dialer before a UPI app is ever opened.

---

## 3-Speed Detection Architecture

Kavach Voice pairs instant psychological friction with progressive acoustic and multimodal AI verification:

### 1. Layer 1 (0 Seconds — Psychological Brake)
The instant monitoring or file analysis starts, the app displays an unmistakable high-contrast amber banner—**`PAUSE. DO NOT SEND MONEY YET.`**—alongside a randomized, rotatable personal **Memory Trap** question (e.g., *"Ask them: What did we eat together last Sunday?"* or *"Ask them: What is our family nickname for your cousin?"*) to break emotional tunnel vision and expose AI voice clones that cannot answer unscripted family memories.

### 2. Layer 2 (1–2 Seconds — Zero-Latency Local Telemetry)
Running completely locally in the browser every `250ms` via the **Web Audio API** (`AnalyserNode` + `AudioWorkletNode`) and **Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition` configured for `en-IN`):
- **Digital Silence Floor (`silenceFloorPct`):** Measures the percentage of post-speech pause frames dropping below `0.0009` RMS (near-zero digital silence typical of synthetic TTS chunks vs. natural room/line noise).
- **Unnatural AI Pause Latency (`unnaturalPauseCount`, `maxPauseGapMs`):** Counts abrupt mid-speech digital-zero turn-taking gaps lasting `>= 500ms`.
- **Vocal Energy Flatness (`energyFlatnessPct`):** Measures low dynamic amplitude variance (coefficient of variation across active speech frames) instead of natural human emotional tremor.
- **Stage 02 Hook Phrase Scanner:** Scans live speech transcripts for coercion and payment triggers including `"accident"`, `"hospital"`, `"police"`, `"don't tell anyone"`, `"keep it secret"`, `"stay on the line"`, `"UPI"` (plus GPay/PhonePe/Paytm), `"send money right now"`, and `"urgent"`, driving a live 3-state Risk Meter (**Safe** / **Caution** / **High Risk**).

### 3. Layer 3 (5 Seconds — Multimodal Gemini Verification)
After 5 seconds of live/demo capture (encoded as a 16kHz mono `audio/wav` clip via an inline `AudioWorklet` downsampler, or immediately upon WhatsApp file upload with oversized files trimmed/downsampled to keep payloads fast), the frontend sends the base64 audio, computed telemetry metrics, and transcript via `POST /api/analyze`.
- `api/analyze.js` invokes **Gemini `gemini-2.5-flash`** over REST with a strict JSON `responseSchema` returning `{ riskLevel, confidence, plainEnglishReason, detectedHookTactics, acousticFlags, recommendedTrapQuestion }`.
- **Automatic Resilient Fallback:** If `GEMINI_API_KEY` is missing, the request times out (`14s` `AbortController`), or the network/API fails, both `api/analyze.js` (`runLocalFallback`) and `index.html` (`buildClientFallbackResult`) seamlessly fall back to the deterministic local acoustic + hook scoring engine and display a clear status badge (`Verified by Gemini 2.5 Flash`, `Local Shield Mode (API Key Missing)`, or `Local Shield Mode (Offline Fallback)`).

### 4. Active Intervention Screen (Triggers on Caution / High Risk)
Automatically opens a calm, full-screen safety card containing:
- **Plain-English Verdict:** **`LIKELY SCAM / CLONED VOICE`** (or `SUSPICIOUS CALL — VERIFY FIRST` on Caution) with a calm 1–2 sentence explanation.
- **Highlighted Memory Trap Box:** **`ASK THIS TRAP QUESTION NOW`** with a button to cycle questions.
- **3-Step Physical Checklist:** `1. Do NOT transfer money.`, `2. Hang up now.`, `3. Call your relative back on their saved number.`
- **One-Tap Family Escalation:** **`Alert Family on WhatsApp`** (`https://wa.me/?text=...`) prefilled with an urgent check-in message and flagged phrases.
- **Collapsible `"Why AI Flagged This"` Drawer:** Shows confidence score, verification engine badge, exact silence/pause/flatness measurements, caught Hook phrases, and captured transcript words.

---

## Tech Stack, Security & Privacy

- **Zero-Build 2-File Architecture:**
  - `index.html`: Self-contained single-file web application (HTML, Tailwind CSS via CDN, Atkinson Hyperlegible & Outfit fonts, Web Audio API, `AudioWorklet` WAV encoder, Web Speech API, and all UI/fallback logic).
  - `api/analyze.js`: CommonJS Vercel Serverless Function using native Node `fetch` with **zero external npm dependencies** and zero build step.
- **Server-Side API Key Security:** `GEMINI_API_KEY` is read exclusively inside `api/analyze.js` via `process.env.GEMINI_API_KEY` (Vercel Environment Variables) and is never exposed in client-side code.
- **Privacy-First by Design:** No login, no accounts, no database, and zero server-side audio storage or retention—audio bytes exist strictly in memory during the stateless verification request.

---

## How to Test in 10 Seconds

1. Open the live deployment at **https://hackathon-test-rouge.vercel.app**.
2. Click **`Demo: Cloned Son Accident Scam`** to watch the real-time `0s → 2s → 5s` pipeline: immediate **`PAUSE. DO NOT SEND MONEY YET.`** brake + Memory Trap at `0s`, live acoustic silence/flatness flags + highlighted Hook phrases at `1–2s`, and the full **Active Intervention Screen** with **`Why AI Flagged This`** metrics at `5s`.
3. Click **`Check Another Call`**, then click **`Demo: Normal Family Call`** to verify that natural speech with healthy ambient background noise stays **`Safe`** and finishes with **`Voice Looks Natural — Likely Safe`** without triggering a false scam alarm.
