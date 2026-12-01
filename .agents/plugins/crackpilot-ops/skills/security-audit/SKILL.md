---
name: security-audit
description: Use when testing Crackpilot against hacking, unauthorized admin access, quota/credit tampering, payment bypass, CORS/CSRF exploits, or secret leakage.
---

# Security & Anti-Hack Audit

## Steps
1. Run `npm run test:security` to execute automated exploit simulations against auth, quota, payment, admin, agent, portal, and input-validation guards.
2. Verify `server.ts` and `api/*.ts` enforce:
   - Signed HttpOnly admin cookies + `X-Requested-With` CSRF + strict Origin validation (no arbitrary origin reflection with credentials).
   - No unauthenticated credit/plan/token self-minting (`/api/checkout/apply`, `/api/token/sync`, `/api/session/start`).
   - Rate limiting on auth/verify/payment/AI endpoints.
   - Secure headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`).
3. Report any failing check immediately as a release blocker.
