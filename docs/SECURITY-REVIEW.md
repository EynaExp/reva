# REVA security review — OWASP Top 10:2025

Date: 2026-12-06. Scope: this workspace, isolated local HTTP tests, browser tests,
direct npm dependencies, and deployment configuration. No third-party scanning,
credential cracking, or destructive testing of stored user sessions was performed.
This is a targeted code review and regression assessment, not a penetration-test
certification or a guarantee that the application is free of vulnerabilities.

## Confirmed issues and remediation

- **High — personal-provider SSRF:** ordinary accounts allowed to configure their
  provider could reach local/private/metadata services. Personal endpoints now
  require HTTPS and public addresses by default. Connection-time DNS resolution
  rejects private/mixed answers and pins the selected public address. Redirects
  are rejected. Administrator-approved exact origins can support trusted local
  providers. Arbitrary personal endpoints do not inherit workspace API keys.
- **High — identity-store recovery failed open:** malformed users JSON was treated
  as missing storage and could cause a new bootstrap administrator to be written.
  Corrupt/unreadable/invalid identity and settings storage now prevents startup.
  Fresh installations still bootstrap normally.
- **Medium — browser policy gaps:** added script-restrictive CSP, Permissions Policy,
  same-origin resource/opener policies, conditional HTTPS HSTS, no-store for API
  responses, and disabled Express fingerprinting. Moved theme initialization out
  of inline JavaScript. Artifact downloads retain their more restrictive policy.
- **Medium — weak password lifecycle:** account creation and password resets now
  enforce 12–1024 characters. Existing passwords still authenticate. Password
  fields are masked. Invalid account checks perform a dummy password verification;
  lockout keys normalize username case.
- **Medium — request and error handling:** cross-origin browser writes, including
  login, are rejected; CSRF validation remains enabled. Rate limits run before JSON
  parsing. Malformed/oversized bodies receive bounded 4xx errors; unhandled failures
  no longer expose exception messages. File ownership is checked before parsing
  another user's upload. Multipart fields and parts are bounded.
- **Medium — deployment exposure:** Compose defaults to loopback binding rather
  than all host interfaces. Explicit public binding remains possible.
- **Defense in depth:** upgraded Multer 1.x to 2.5.x, hardened egress IPv4/IPv6
  special-range classification, rejected AI-provider redirects, added bounded
  CSRF/origin/rate-limit/captcha audit events, and limited proxy trust to one hop
  when explicitly enabled.

## Coverage by category

| OWASP 2025 category | Checks and changes | Remaining limitations |
| --- | --- | --- |
| A01 Broken Access Control | Foreign-session read/export/artifact/upload rejection; admin authorization; CSRF/origin checks; SSRF and DNS tests; API-token ownership tests | Administrators intentionally have broad sandbox/provider privileges. |
| A02 Security Misconfiguration | CSP verified by real inline-script injection test; response policies; reduced proxy trust; loopback Compose default | TLS and reverse-proxy configuration must be deployed by the operator. |
| A03 Software Supply Chain Failures | npm lockfile audit; Multer upgrade; locked dependencies | Container OS, 7z, Docker, images, external MCP tools and downloaded binaries were not exhaustively scanned or provenance-verified. |
| A04 Cryptographic Failures | Existing salted scrypt and hashed API tokens reviewed; credential isolation regression; secure-cookie option and HSTS | Provider credentials are still stored as plaintext in mode-0600 configuration. Use encrypted disks/backups and restrict volume access; encryption-at-rest/key management is not implemented here. |
| A05 Injection | Browser Markdown/finding HTML injection tests; CSP; parameterized SQLite and argument-array process calls reviewed; traversal/archive tests | Authorized sandbox execution and third-party tool code are intentionally powerful; not every tool implementation was fuzzed. |
| A06 Insecure Design | Sandbox quotas, archive limits, multipart limits, rate limits and SSRF trust boundaries | Resource exhaustion beyond the tested bounds, prompt injection and malicious container/7z exploits need separate threat modeling. |
| A07 Authentication Failures | Password rules, normalized lockout, dummy verification, revocation and expiry tests | No MFA; memory-based auth sessions/rate limits are not distributed across replicas. |
| A08 Software or Data Integrity Failures | Corrupt identity-store fail-closed regression; existing archive-link/path rejection and backup tests | Image signing, immutable image digests and signed updates remain operator responsibilities. |
| A09 Security Logging and Alerting Failures | Login/CSRF/origin/rate-limit events; bounded log fields; no password logging regression | Logs remain local. No external alerting, tamper-proof storage or monitoring integration was added. |
| A10 Mishandling of Exceptional Conditions | Parser 4xx handling; masked global 500s; corrupt-store startup failure; malformed upload tests | Some provider/tool errors are intentionally displayed for diagnostics; a full secret-redaction review of every external error is still needed. |

## Verification

New regressions: `test/security.test.mjs`.
Run `npm test`, `npm run build:assets`, `npm run test:browser`, and `npm audit`.
Baseline security suite: 1 passed, 7 failed. After remediation, the expanded suite
and existing application tests pass: **77 server tests, 143 browser assertions,
zero reported npm advisories**. Compose configuration validation confirms the
default published address is `127.0.0.1`. Detailed run artifacts are saved under
`/tmp/opencode/reva-owasp-*` on the machine where this review ran.

## Deployment and residual risks

1. Rebuild/redeploy the app image to activate server/dependency fixes. Updating the
   workspace or mounted public assets alone does **not** patch an existing image.
2. Recreate Compose containers to activate loopback binding. An already-running
   container keeps its old public port mapping until recreated.
3. The app container mounts `/var/run/docker.sock`; compromise of its server/admin
   plane can compromise the host. Run REVA on a dedicated, disposable host or VM,
   never beside sensitive workloads. Non-root sandboxes do not remove this risk.
4. Use TLS and `REVA_FORCE_SECURE_COOKIES=1` in production. `TRUST_PROXY=1` assumes
   exactly one trusted proxy and no direct bypass; keep the application port private.
5. Keep `REVA_DISABLE_CSRF`, `REVA_DISABLE_RATE_LIMIT`, and `REVA_DISABLE_CAPTCHA`
   unset in production. Apply strong admin passwords and rotate exposed secrets.
6. Review approved personal-provider origins carefully. Each entry deliberately
   permits server-side access to that origin, including private addresses/HTTP.
7. Configure encrypted storage, tested backups, external audit monitoring, regular
   dependency/container scans, and an independent assessment before Internet exposure.

Reference: https://top10.owasp.org/2025/
