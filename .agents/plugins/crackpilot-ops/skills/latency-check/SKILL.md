---
name: latency-check
description: Use when diagnosing audio lag, late voice detection, or slow AI answers, and verifying the 300ms-500ms response target.
---

# Audio & API Latency Check

## Steps
1. Inspect `GET /api/health` and `GET /api/live-qa/status` to confirm which providers (`deepgram`, `groq`, `openai`, `gemini`) are active and measure endpoint RTT.
2. Check `/api/logs?category=latency` (with admin auth) to inspect recent STT, Groq, Gemini, and Firestore timings.
3. Verify `src/lib/transcriptionPipeline.ts` adaptive fast-endpointing settings (`DEEPGRAM_ENDPOINTING_MS`, `FAST_COMPLETE_QUESTION_TRIGGER_MS`, `SILENCE_TRIGGER_AFTER_SPEECH_FINAL_MS`) and `src/lib/humanStyle.ts` zero-hold streaming cleaner.
4. Run `npm run test:smoke` (includes live `/api/incoming-question` and `/api/health` timing checks).
5. Report exact ms breakdown: Audio buffer -> STT final -> Pre-LLM gate -> LLM first token -> UI render.
