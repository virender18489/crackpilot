# Crackpilot Project Engineering & Agent Guide

This repository uses 5 dedicated Antigravity subagents bundled in `.agents/plugins/crackpilot-ops/`:
- `crackpilot-developer` — Feature work, bug fixes, Electron/audio/API latency optimization (<300–500ms TTFW)
- `crackpilot-reviewer` — Code review, race-condition/memory-leak inspection, Express + Vercel parity
- `crackpilot-security` — Security & anti-hack testing (auth, quota/payment integrity, CORS/CSRF, rate limits)
- `crackpilot-tester` — Unit tests, live API smoke tests, latency SLA verification, build & lint
- `crackpilot-release` — Git pre-flight (untracked/missing files, secret scan), CI/CD, logs, permission-gated deploy

## Mandatory Gates Before Any Push or Deploy
1. `npm run lint` (`tsc --noEmit`)
2. `npm run build` (`vite build`)
3. `npm test`
4. `npm run test:security`
5. `npm run test:smoke`
6. Explicit user approval before `git push` or production deployment.
