---
name: git-preflight
description: Use when checking git status, preparing git pull/push, verifying no files are missed or untracked, and preventing secret leaks before committing or pushing.
---

# Git Pre-Flight & Safe Sync

## Steps
1. Check if git is initialized (`git status`). If not initialized, inspect `.gitignore` first before `git init`.
2. Run `git status --short --untracked-files=all` and list every modified, staged, and untracked file.
3. Verify `.gitignore` blocks `.env`, `.env.*` (except `.env.example`), `node_modules/`, `dist/`, `release/`, `logs/`, and `server/data/*.json` runtime files.
4. Scan staged/changed files for accidental API keys (`sk-`, `gsk_`, `AIza`, `BEGIN PRIVATE KEY`).
5. Run `npm run lint`, `npm run build`, `npm test`, `npm run test:security`, and `npm run test:smoke`.
6. Check `git fetch` and ahead/behind count vs upstream before pulling or pushing.
7. **STOP and ask explicit user permission** before running `git push` or force-modifying history.
