# Crackpilot Engineering Rules

- Always run `npm run lint` (`tsc --noEmit`) and `npm run build` after code changes.
- Preserve Express (`server.ts`) and Vercel serverless (`api/*.ts`) parity on all API changes.
- Keep live audio/STT/LLM Time-To-First-Word within 300ms–500ms; never introduce serial DB blocking or multi-second debounce delays before streaming answers.
- Never commit `.env`, private keys, or runtime `server/data/*.json` files.
- Never run `git push` or production deployments without explicit user permission.
