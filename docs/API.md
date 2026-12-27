# REVA remote API

Remote apps use the same `/api` endpoints as the web workbench. Requests keep the
account's session ownership, admin permissions, model policy, and sandbox limits.
Use the REVA installation URL as the base URL, for example `https://reva.example.com`.
Use HTTPS when connecting over a network. JSON requests use `Content-Type: application/json`;
file uploads use multipart form data. Responses are JSON except streams and downloads.

## Get a token

1. Sign in to the web app and open the user menu → **API access**.
2. Enter a token name and expiry (1–365 days; default 90), then select **Create token**.
3. Copy the token, which is displayed only once, into your remote app's secret storage.

Every authenticated request sends `Authorization: Bearer <token>`. Tokens are stored
as SHA-256 hashes, survive app restarts, and expire or can be revoked immediately.
Each account can have up to 20 active tokens. Tokens have the account's full permissions;
an admin token includes admin access. They are not scoped to individual sessions.
Password changes/resets revoke all of that account's API tokens and browser sessions.
Logging out of the browser does not revoke API tokens. Deleting a user revokes access.

Bearer requests need no cookies or CSRF token. Cookie-authenticated writes still need
the `reva_csrf` cookie and matching `x-csrf-token` header. An invalid Authorization
header returns 401 even if a valid session cookie is present. Tokens are accepted
only in the Authorization header, never in URLs. Use a backend proxy for browser
integrations on another origin; REVA does not enable cross-origin CORS access.

```sh
export REVA_URL='https://reva.example.com'
# Set REVA_TOKEN to the token copied from API access.
curl --fail-with-body "$REVA_URL/api/auth/me" \
  -H "Authorization: Bearer $REVA_TOKEN"
```

`GET /api/auth/me` returns `{ "user": { "id", "username", "role", "policy",
"maxSandboxes", "createdAt" }, "model": { "model", "locked", "allowedModels", "mode" } }`.
This notation lists field names; actual responses contain their values.

| Method | Endpoint | Body / result |
| --- | --- | --- |
| GET | `/api/account/tokens` | `{ tokens: [{ id, name, createdAt, expiresAt }] }`; no secrets or hashes |
| POST | `/api/account/tokens` | `{ name, expiresInDays? }` → 201 `{ token, apiToken: { id, name, createdAt, expiresAt } }`; browser cookie + CSRF required, Bearer access denied |
| DELETE | `/api/account/tokens/:tokenId` | 200 `{ revoked: true }`; own tokens only, including the calling token |
| GET | `/api/docs` | This document as Markdown; authentication required |

`GET /api/server/info` is public and reports `{ name, version, mode, web, clientLogin, captcha }`.
For the native desktop client, `POST /api/auth/client/login` with `{ username, password }`
returns `{ token, user }` without setting a cookie or requiring the interactive captcha; the
per-account attempt throttle and request rate limits still apply. The 64-hex token is sent as
`Authorization: Bearer <token>` like an API token, is invalidated by logout, and cannot create
long-lived API tokens. The browser route `POST /api/auth/login` is unchanged and still requires
the captcha challenge from `GET /api/auth/captcha` when captcha is enabled. Changing the password
with a client-session bearer token returns a replacement `{ token }` and invalidates the old one.

## Upload and create a session

`POST /api/sessions` accepts multipart `file` (one file) or repeated `files`
fields. Optional `paths` is a JSON array of relative paths in upload order.
The request creates and analyzes a sandbox before returning 201. Set the client's
timeout to accommodate Docker startup and analysis. Check existing sessions before
retrying a timed-out creation: creation has no idempotency key.

```sh
curl --fail-with-body "$REVA_URL/api/sessions" \
  -H "Authorization: Bearer $REVA_TOKEN" \
  -F 'files=@./program.bin' \
  -F 'files=@./README.txt' \
  -F 'paths=["program.bin","notes/README.txt"]'
```

Alternatively upload one password-free ZIP or RAR by itself. Encrypted archives,
archive/file mixtures, unsafe paths, symbolic links and special files are rejected.
Each uploaded file is limited to 200 MB, each request to 1000 files, and the session
package to 2 GB. Archive extraction also enforces file-count and expanded-size limits.
Do not set the multipart Content-Type header yourself; let the HTTP client add its boundary.

The session response includes `id`, `filename`, `size`, `ownerId`, `createdAt`,
`updatedAt`, `files`, `fileCount`, `container`, `analysis`, `availableTools`,
`chatHistory`, `artifacts`, `findings`, `busy`, `activeJobId`, and `latestJob`.
Container details are diagnostic metadata; use `id` to address the session.
`GET /api/sessions/:id` adds live Docker `status`, including `status.running`.

## Sessions and sandbox limits

| Method | Endpoint | Body / result |
| --- | --- | --- |
| GET | `/api/sessions` | `{ sessions, limit, used, sandboxQuota: { online, max } }`; own sessions, or all sessions for admins |
| GET | `/api/sessions/:id` | Session details, conversation, evidence, findings and live status |
| PATCH | `/api/sessions/:id` | `{ filename }` → `{ ok: true, filename }`; changes the display title |
| PATCH | `/api/sessions/:id/goals` | `{ action: "add", text }`, `{ action: "edit", id, text }`, or `{ action: "remove", id }` → `{ goals }`; unavailable while analysis runs; completion marks are controlled by REVA's verification loop |
| GET | `/api/sessions/:id/sandbox` | Live status and container details |
| POST | `/api/sessions/:id/resume` | Starts/reconnects the sandbox → session plus status |
| POST | `/api/sessions/:id/stop` | `{ stopped: true, status }`; preserves files and conversation |
| POST | `/api/sessions/:id/files` | Multipart `file`/`files` and optional `paths`; adds to the package |
| DELETE | `/api/sessions/:id/files` | `{ relPath }`; cannot remove the final file |
| DELETE | `/api/sessions/:id` | `{ deleted: true, id }`; cancels jobs and removes the sandbox, recovery files and history |
| GET | `/api/search?q=term` | `{ results }`; searches accessible session names and messages |

An admin sets **Max online sandboxes** when creating/editing a user, or sends
top-level `maxSandboxes` to the admin user API. Valid values are integers 0–100;
**0 means unlimited** and is the default for existing accounts. This limit applies
independently of the global saved-session limits in Administration.

Online sandboxes have an active MCP connection; starts in progress also reserve a
slot. Stopped sessions do not use a slot. Concurrent creates/resumes cannot claim
the same capacity. Chat, tools and runtime upgrades enforce the owner's cap when
they start a stopped sandbox, including when an admin acts on that user's session.
Resuming an already online sandbox does not consume another slot. Reducing a cap
does not stop running work; it blocks further starts until usage falls below the cap.
`sandboxQuota` reports usage for the caller, including pending starts. Global
`limit`/`used` count saved sessions and may independently prevent session creation.

When full, a direct create/resume/upgrade returns 409 with, for example:

```json
{
  "error": "Online sandbox limit reached (2/2). Stop another sandbox or ask an admin to raise your limit.",
  "code": "SANDBOX_LIMIT_REACHED"
}
```

Chat/tool auto-resume returns 409 with the limit explanation in `error`.
Stop another sandbox before retrying. Stopping a busy sandbox returns 409;
cancel its active job first and wait for the job to finish cancellation.

## Ask, poll, stream and cancel

Use the asynchronous endpoint for remote integrations:

```sh
export SESSION_ID='session-id-from-upload'
curl --fail-with-body "$REVA_URL/api/sessions/$SESSION_ID/ask/async" \
  -H "Authorization: Bearer $REVA_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"question":"Explain the file format and main functions."}'
```

`POST /api/sessions/:id/ask/async` accepts a nonempty `question` string, optional
`llmConfig`, optional boolean `decisionMode`, and an optional `selectedSkills`
array of enabled skill IDs (up to 20). Selected skills are applied to that
request and stored on the user message, so regenerating that answer reuses the
same selection. Unknown or disabled IDs are ignored. It returns 202
`{ "jobId": "...", "sessionId": "..." }`. Only one question can run per session.
Stopped sandboxes resume automatically, subject to the online cap.

`llmConfig: { model: "assigned-model-id" }` requests a model. Use
`GET /api/llm/config` or `/api/auth/me` to inspect assigned models. Forced and
inherited policies remain enforced unless the account policy allows a personal
provider (`allowOwnKey: true`); tokens cannot bypass that check. Permitted users
can select their saved personal provider with
`llmConfig: { usePersonalProvider: true }`, including when the account is on a
forced model; uncheck **own key** to lock the account strictly to the forced
model.
Omitting `llmConfig` uses the account/workspace configuration. Stored model IDs
route through the configured AI server and its saved credentials.

```sh
export JOB_ID='job-id-from-ask'
curl --fail-with-body "$REVA_URL/api/sessions/$SESSION_ID/jobs/$JOB_ID" \
  -H "Authorization: Bearer $REVA_TOKEN"
```

Job responses include `id`, `status`, `question`, `createdAt`, `updatedAt`, `events`
and optional `replaceIndex`. Status is `running`, `done`, `error`, `cancelled`,
or `interrupted`. A completed job includes `answer`, `message`, `model`, `usage`,
`toolCalls`, `thinking` and `evidence` when available. Failures include `error`.
Poll at a reasonable interval (for example once per second); stop polling when
status is no longer `running`. A server restart marks unfinished jobs `interrupted`.
Recent job records are retained per session (up to 20); conversation history holds answers.

For live output, stream with an HTTP client that supports Authorization headers:

```sh
curl --fail-with-body -N "$REVA_URL/api/sessions/$SESSION_ID/jobs/$JOB_ID/stream" \
  -H "Authorization: Bearer $REVA_TOKEN"
```

The response is `text/event-stream` with named events:

| Event | Data |
| --- | --- |
| `snapshot` | `{ events, status }`, sent on every connection |
| `log` | A process event with a stable `id`, timestamp `at`, and event-specific fields |
| `final` | Final job payload; the connection then closes |

Reconnect by reading the new snapshot and deduplicating event IDs. The stream
does not implement `Last-Event-ID` replay; only the latest 200 events are retained.
Browser `EventSource` cannot set a Bearer header; use `fetch` streaming or your backend.

Cancel with `POST /api/sessions/:id/jobs/:jobId/stop` (no body required), which
returns `{ stopped: true }`. Cancellation is asynchronous; poll for terminal status.
Closing the stream alone does not cancel the job. Cancellation of a terminal job returns 409.

| Method | Endpoint | Body / result |
| --- | --- | --- |
| POST | `/api/sessions/:id/ask` | Same question/config and `selectedSkills?`; synchronous answer JSON; prefer async for long analyses |
| POST | `/api/sessions/:id/regenerate` | `{ messageIndex, llmConfig? }`; zero-based assistant index → 202 `{ jobId, sessionId, question }`; reuses the skills stored on the question being regenerated |
| POST | `/api/sessions/:id/edit-question/async` | `{ messageIndex, question, llmConfig?, selectedSkills? }`; zero-based user index; branches from the edited question → 202 job |
| PATCH | `/api/sessions/:id/answers/:index/version` | `{ version }`; zero-based saved answer version |
| POST | `/api/sessions/:id/tool` | `{ tool, args }` → raw result; names/schemas from session `availableTools` |
| POST | `/api/sessions/:id/inspect` | `{ relPath, view, location?, offset? }` → code, a listing or original bytes from an uploaded file |

Execution and network features remain controlled by admin settings. Remote access
does not enable them. Only submit artifacts you own or are authorized to analyze.

## Inspector

`GET /api/sessions/:id` includes the caller's `workspace` with `revision` and
optional `state`. An empty workspace starts at revision 0. Save changes with
`PUT /api/sessions/:id/workspace` and `{ revision, state: { files, bookmarks, history } }`.
File entries contain `path`, `names` and `visits`. History holds up to 100 changes.
The server accepts at most 1 MiB and returns the new revision. A stale revision
returns 409. Each account has its own workspace, including administrators.

Use the exact `relPath` from the session's `files` list. Cookie-authenticated requests
need the same CSRF header as other POST requests. Each REA lookup opens the selected
file in a separate reader in the running sandbox, leaving the chat agent's target intact.

| `view` | Input | Response fields in addition to `view` and `relPath` |
| --- | --- | --- |
| `pseudocode`, `assembly` | `location` as a function name or hexadecimal address | `text`, `symbol`, `truncated` |
| `functions`, `strings` | Optional `location` string filter for `strings` | `text`, `truncated` |
| `hex` | `offset` as a zero-based integer file offset, default 0 | `offset`, total `size`, and up to 1,024 bytes encoded as `hex` |

`location` accepts up to 256 characters. Text previews are capped at 131,072 characters.
An unmatched function or unavailable original upload returns 404. An out-of-range offset
returns 416. A stopped reader or concurrent Inspector lookup in the same session returns 409.

`POST /api/sessions/:id/inspect/assist` accepts `{ relPath, action, source, selection?, llmConfig? }`.
Pass up to 24,000 characters of evidence and up to 1,000 characters of selection.
For `feature`, supply a numbered candidate list starting at zero and the query in
`selection`. The response contains `items` with `index` and `reason`. For `rename`,
`items` contain `from`, `to` and `reason`. `readable` and `explanation` return `text`.
The call uses the account's model policy and shares the chat rate limit. It does
not start tools, append chat messages or check goals. Concurrent assistance on
the same session returns 409. Unusable model responses return 502.

## Evidence, findings and downloads

| Method | Endpoint | Result |
| --- | --- | --- |
| GET | `/api/sessions/:id/evidence/:evidenceId` | Stored tool evidence, including text and metadata |
| POST | `/api/sessions/:id/findings` | Saves a finding → 201 `{ finding, findings }` |
| DELETE | `/api/sessions/:id/findings/:findingId` | Updated `{ findings }` |
| GET | `/api/sessions/:id/findings/export?format=json` | Findings report; format also accepts `markdown`, `md`, `sarif` |
| GET | `/api/sessions/:id/export.md` | Conversation as a Markdown download |
| GET | `/api/sessions/:id/artifacts/:artifactId` | Attachment download, using an ID from `session.artifacts` |
| GET | `/api/sessions/:id/artifacts.zip` | ZIP of generated artifacts |
| DELETE | `/api/sessions/:id/artifacts/:artifactId` | Deletes an artifact |

A finding body accepts `text` (required, 1–2000 characters), optional `evidenceId`,
`status`, `severity`, `confidence`, `location`, `reproduction`, and `cwe`.
Severity is `info`, `low`, `medium`, `high`, `critical`, or `unknown`; confidence
is numeric 0–100; location is up to 200 characters; reproduction up to 4000;
CWE uses an identifier such as `CWE-120`. A session holds at most 100 findings.
`status: "verified"` requires an existing evidence reference; otherwise status
is `hypothesis`. This records a user's assessment, not independent verification.
Findings reports include evidence references, without raw evidence contents.

```sh
curl --fail-with-body "$REVA_URL/api/sessions/$SESSION_ID/findings" \
  -H "Authorization: Bearer $REVA_TOKEN" -H 'Content-Type: application/json' \
  -d '{"text":"Possible unchecked copy; confirm with a local reproducer.","severity":"medium","confidence":60,"cwe":"CWE-120"}'

curl --fail-with-body "$REVA_URL/api/sessions/$SESSION_ID/findings/export?format=sarif" \
  -H "Authorization: Bearer $REVA_TOKEN" -o findings.sarif

curl --fail-with-body -X POST "$REVA_URL/api/sessions/$SESSION_ID/stop" \
  -H "Authorization: Bearer $REVA_TOKEN"
```

## Admin user API

These routes require an admin cookie or admin Bearer token.

| Method | Endpoint | Body / result |
| --- | --- | --- |
| GET | `/api/admin/users` | `{ users }` with safe user fields |
| POST | `/api/admin/users` | `{ username, password, role, policy?, maxSandboxes? }` → 201 `{ user }` |
| PATCH | `/api/admin/users/:id` | Partial `{ role?, password?, policy?, maxSandboxes? }` → `{ user }` |
| DELETE | `/api/admin/users/:id` | Deletes a user; cannot delete self or the last admin |

`role` is `user` or `admin`. `policy` contains `mode` (`inherit`, `forced`,
`allowed`), `model`, `allowedModels` (array of IDs), and `allowOwnKey` (boolean, default
`true` for regular users; send an explicit `false` to disable personal providers).
When updating policy, send the full desired policy object. An omitted
`maxSandboxes` keeps its current value on updates; 0 removes the online cap.
The admin UI fills `allowedModels` from a checklist of models already added
under AI models, and offers the same list as type-ahead suggestions for the
single forced/default model.

## Agent skills

| Method | Endpoint | Body / result |
| --- | --- | --- |
| GET | `/api/skills` | `{ skills }` with the enabled skills any signed-in user can select for a chat request (`id`, `name`, `description`, `agents`) |

The composer's skills button uses this list. Send a selection with
`selectedSkills: ["skill-id", ...]` on an ask request. Disabled skills never
appear here and are rejected if submitted. The picker shows each skill's short
`name` (for example `Android-Analysis`) and reveals its `description` on hover
or press-and-hold. Full instructions stay server-side;
the model receives them only when the skill is applied.

## Admin agent skills API

These routes require an admin cookie or admin Bearer token and are audited.

| Method | Endpoint | Body / result |
| --- | --- | --- |
| GET | `/api/admin/skills` | `{ skills, agents }` with available agent targets |
| GET | `/api/admin/skill-presets` | `{ presets }` with curated REVA-native skills (`key`, `category`, `starter`, `agents`, `instructions`) |
| POST | `/api/admin/skills` | `{ name, description?, instructions, agents, enabled? }` → 201 `{ skill }` |
| PATCH | `/api/admin/skills/:id` | Partial update of any skill field → `{ skill }` |
| DELETE | `/api/admin/skills/:id` | Deletes the skill → `{ skills }` |

`agents` is a non-empty array chosen from `chat`, `inspector` and `mitre`. A skill's `name`
is limited to 80 characters and should be short and recognizable (`Android-Analysis`,
`Patch-Diff`), `description` to 300 and `instructions` to 8000. Up to 50 skills
can be stored. Each preset returned by `/api/admin/skill-presets` carries `key`, `name`,
`description`, `category`, `starter`, `agents` and `instructions`. A first run seeds only
presets with `starter: true`; deleting every skill stores an empty array so presets are not
re-seeded automatically. Optional presets are added through `POST /api/admin/skills` or the
Skills tab **Quick add** picker. Enabled skills are injected into the matching agent prompts;
instructions are sent to the configured AI provider, so do not include
secrets. Missing skills return 404; invalid fields, unknown agents or an empty agent list
return 400.

## Errors and retries

Request errors use `{ "error": "Human-readable explanation" }`, sometimes with
a machine-readable `code`. Inspect both the HTTP status and JSON body. Job-level
provider errors are represented by a terminal job status and its `error` field.

| HTTP status | Meaning |
| --- | --- |
| 400 | Invalid input, archive, finding or missing required field |
| 401 | Missing, expired, revoked or invalid authentication |
| 403 | Wrong owner, insufficient role, invalid CSRF, or Bearer token creation attempt |
| 404 | Session, job, evidence, artifact or own token does not exist |
| 409 | Online/saved-session limit, busy session, lifecycle operation in progress or completed job cancellation |
| 413 | Upload/session size limit |
| 429 | Rate limit; honor `Retry-After` seconds |
| 500 | Container, tool, provider or server failure; inspect the explanation |

Limits are per client IP: session-list/create requests 20/minute, question requests
30/minute, job polling/stream requests 600/minute, most other requests 300/minute.
Routes in each group share a bucket. These limits may be disabled by deployment
configuration. Authentication endpoints have their own limits.

Retry reads after transient network errors with backoff. Do not blindly retry
writes: session creation, questions, token creation and findings are not idempotent.
Check the session or job first to avoid duplicate work. A model answer remains a
lead until evidence and a reproducer substantiate it.
