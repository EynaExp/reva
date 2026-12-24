# REVA roadmap

## Review fixes — November 2026

- [x] Preserve the previous answer during failed regeneration; selectable answer versions
- [x] Abort deleted-session jobs, reject late writes, persist interrupted/completed outcomes
- [x] Stable event IDs for live SSE, snapshots and polling; refresh reconnects active work
- [x] Normalize empty provider responses; diagnostics and opt-in policy-aware fallback
- [x] Persist actual model, aggregate usage, timings, evidence and user-verified findings
- [x] Fix mobile header/composer overlap; serve all UI dependencies locally
- [x] Render and sanitize full Markdown, including tables, lists, headings and code
- [x] SQLite session migration, bounded log tails/rotation and consistent database backups
- [x] Recreate missing sandbox/MCP containers; preserve private upload recovery copies on app data
- [x] Restore saved sandboxes after container and Docker file-volume removal
- [x] Keep uploaded/recovery files readable to the sandbox user; report failed disassembly dumps honestly
- [x] Lifecycle/provider/storage/API regressions, authenticated browser tests and real-model fixtures

Decisions from review: fix tooling first (P0), then UI/UX (P1), then MCPs —
**lightweight only, lazy-pulled** (P2). Sandbox hardening/gVisor is parked (P3).

---

## P0 — Tools (fix)

### 1.1 Async `sandbox_exec` (long-running commands) — done
- [x] Add `sandbox_exec_start` → returns `runId` (docker exec -d writing to
      `/workspace/work/.runs/<id>.{out,err,exit}`)
- [x] Add `sandbox_exec_poll` (tail output, exit code when done)
- [x] Add `sandbox_exec_kill`
- [x] Keep `sandbox_exec` as the sync fast path (30 s default, 120 s max)
- [x] Cap stored output on disk (1 MB stdout / 512 KB stderr) plus 60 KB / 30 KB reply tails
- Files: `server/leanreaTools.js`, `server/qa.js` (tool routing), `README.md`
- Done when: `angr` / `gdb` / `hashcat`-length command can run past 120 s and
  the model can poll it to completion.

### 1.2 Persistent work dir — done
- [x] Create `reva-work-<id>` volume, mount at `/workspace/work`
- [x] Survives container restart; only `/workspace/input` stays user-uploaded
- [x] `sandbox_exec` cwd = `/workspace/work`, uploaded files remain at
      `/workspace/input` (read-only hint in the prompt)
- [x] Recreate volume/containers for old sessions on demand
- Files: `server/container.js`, `server/leanreaTools.js`
- Done when: install a venv + tools, restart the app, they are still there.

### 1.3 Structured exec results — done
- [x] Return JSON-ish block: `exit`, `stdout`, `stderr`, `durationMs`, `truncated`
- [x] Human-readable block with exit code, duration, separated stdout/stderr
- Files: `server/leanreaTools.js`
- Done when: a failing command is distinguishable from a successful one without
  guessing from text.

### 1.4 `sandbox_fetch` — done
- [x] Download a URL into `/workspace/work` (needs network opt-in)
- [x] Size cap + content-type/sha256 echo
- Files: `server/leanreaTools.js`
- Done when: the agent can pull a wordlist or a tool without apt/pip.

### 1.5 Sharing: multi-file + diff — done
- [x] `sandbox_share` accepts `path` or `paths[]` → zip when >1
- [x] `sandbox_diff(original, patched)` → unified diff, shared as `.patch`
- [x] Artifact list shows size + sha256 (already stored)
- Files: `server/leanreaTools.js`, `server/index.js`, `public/app.js`
- Done when: a keygen + patch + notes can be handed over as one download.

### 1.6 Process/port helpers — done
- [x] `sandbox_ps`, `sandbox_kill`
- [x] `sandbox_ports` (list listening ports; optional publish for web challenges)
- Files: `server/leanreaTools.js`
- Done when: a listener started by the agent is visible/killable.

---

## P0 — Reliability bug

### 5.1 Recover raw XML tool calls — done
- [x] After a response with no `tool_calls`, detect `<invoke name=` /
      `<function=` / ```xml tool blocks in the content
- [x] Parse name + params, execute through the normal router, continue the loop
- [x] If parsing fails: one retry with "use the tool API, not XML", then a clear
      error instead of a silent no-op
- [x] Add a regression fixture for the DeepSeek-V4.1-Flash failure
- Files: `server/qa.js`
- Done when: the DeepSeek output that previously did nothing now runs the tool.

---

## P1 — UI/UX (nice)

### 4.1 Streaming — done
- [x] SSE endpoint `GET /api/sessions/:id/jobs/:jobId/stream`
- [x] Replace the 3 s poll with `EventSource` (keep poll as fallback)
- Files: `server/index.js`, `public/app.js`

### 4.2 Code blocks — done
- [x] Copy button on every `<pre><code>` (with "Copied" state)
- [x] Syntax highlighting, vendored locally (Prism core + c/asm/python/js/json/bash)
- [x] No CDN dependency (app must work offline)
- Files: `public/app.js`, `public/index.html`, `public/vendor/`

### 4.3 Artifacts — done
- [x] Preview text/image/hex in a modal
- [x] "Download all" as zip
- [x] Empty state + delete confirmation
- Files: `public/app.js`, `server/index.js`

### 4.4 Session tools — done
- [x] Export transcript (Markdown incl. tool calls) — useful for writeups
- [x] Retry/regenerate the last answer (endpoint exists, no button)
- [x] Collapsible tool-call timeline with per-step duration
- Files: `public/app.js`, `server/index.js`

### 4.5 Polish — done
- [x] ⌘K command palette (sessions, admin, new session)
- [x] Cross-session search (server-side, not just title filter)
- [x] Keyboard: ⌘/Ctrl+Enter send, Esc stop
- Files: `public/app.js`, `server/index.js`

---

## P2 — MCPs (light only)

Constraint: base images must not grow. Each MCP is a separate, small image,
pulled on demand, opt-in per session.

### 2.1 Registry — done
- [x] Admin → MCP servers: name, image/command, env, tool allowlist, network
      policy, enabled toggle
- [x] Per-session opt-in; only listed tools are injected into the prompt
- [x] Health check + tool discovery on start
- Files: `server/index.js`, `server/auth.js`, `public/index.html`, `public/app.js`

### 2.2 Candidates (small first)
- [x] `radareorg/radare2-mcp` — C, needs r2 (~50 MB), static analysis (definition only, added from the admin Quick-add presets)
- [x] `smadi0x86/MDB-MCP` — Python, uses the gdb already in the sandbox (definition only, added from the admin Quick-add presets)
- [x] CyberChef MCP (Node) — data transforms, optional (definition only, added from the admin Quick-add presets)
- [x] `dnakov/frida-mcp` — Python, dynamic instrumentation, optional (definition only, added from the admin Quick-add presets)
- [x] Ghidra MCP — **separate optional image** (~1.5 GB), never default (definition only, added from the admin Quick-add presets)
- [x] Reversecore_MCP — evaluate after the registry exists (definition only, added from the admin Quick-add presets)

### 2.3 Guardrails — done
- [x] Per-MCP memory/CPU caps and timeouts
- [x] Tool output size cap (same as sandbox)
- [x] Audit-log every tool call (agent loop and direct tool API)

---

## P3 — Sandbox hardening

- [x] gVisor (`runsc`) runtime selection, detection and fallback to runc
  - BLOCKED on this host: uid 1000 with no sudo, and `runsc` is not registered with Docker.
    Install steps are in README; the switch works once an admin registers the runtime.
- [x] Read-only rootfs + tmpfs, custom seccomp deny-list (ptrace allowed)
- [x] Egress allowlist proxy with logging (port 3128, data/egress.log)
- [x] Specialized optional images: `ctf-crypto` (SageMath), `ctf-windows` (wine,
      floss, mono), `ctf-android` (jadx, apktool), `ctf-web`; selectable per session
- [x] Extra tools in base: binwalk, foremost, john, hashcat, qemu-user

---

## Done

- [x] `sandbox_exec` / `sandbox_install` opt-in tools
- [x] `sandbox_share` + artifact download endpoint + chat links + file panel
- [x] `busy`/`mcp` no longer persisted (no stuck sessions after restart)
- [x] RE/CTF toolchain in `Dockerfile.sandbox` (z3, capstone, lief, unicorn, gdb, …)
