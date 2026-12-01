---
name: smoke-deploy
description: Use when running full smoke tests, verifying CI/CD readiness, and performing a permission-gated deployment.
---

# Smoke Test & Permission-Gated Deploy

## Steps
1. Run `npm run lint`, `npm run build`, `npm test`, `npm run test:security`, and `npm run test:smoke`.
2. Inspect `GET /api/logs` and `logs/crackpilot.log` for any runtime warnings or uncaught errors.
3. Verify `.github/workflows/ci.yml` and `.github/workflows/build-exe.yml` match current scripts.
4. Present a concise release summary (checks passed, files changed, target URL/branch) and **request explicit user permission** before running any deploy (`vercel --prod`, `git push`, or release tag).
