# Crackpilot Ops Plugin

This plugin bundles 5 specialized engineering agents and 4 operational skills for Crackpilot:

## Agents
1. `crackpilot-developer` — Full-stack, Electron, and 300–500ms low-latency audio/LLM developer
2. `crackpilot-reviewer` — Senior code reviewer for correctness, parity, and leaks
3. `crackpilot-security` — Anti-hack / penetration testing & auth/quota/CSRF/CORS auditor
4. `crackpilot-tester` — Automated unit, API latency, build, and smoke testing engineer
5. `crackpilot-release` — Git pre-flight, CI/CD, runtime logs, and permission-gated release manager

## Skills
- `latency-check` — Audit audio capture, STT endpointing, and LLM TTFW latency
- `security-audit` — Run anti-hack security verification checks
- `smoke-deploy` — Run full smoke tests and permission-gated deploy workflow
- `git-preflight` — Check git status, untracked/missing files, secret safety, and pull/push sync
