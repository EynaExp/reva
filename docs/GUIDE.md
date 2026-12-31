# REVA — Reverse Anything

<p align="center">
  <img src="reva-logo-white.png#gh-dark-mode-only" alt="REVA" width="520" />
  <img src="reva-logo-black.png#gh-light-mode-only" alt="REVA" width="520" />
</p>

Upload one file **or a whole package** → REVA puts the files in their **own isolated Docker
sandbox container**, starts the **REA MCP server in a separate analyzer container** that mounts
that sandbox's volume, and lets you ask an AI model questions about the package. The model calls
all REA MCP tools (decompile, disassemble, xrefs, strings, crypto, audit, emulate, …) on the real
files.

## What's new in 1.2.3

- The Linux and Windows desktop clients minimize to the system tray on close; reopen from the tray menu and quit from the tray menu.
- Client downloads open a native Save dialog so you choose the folder and filename.
- Stop analysis survives network disconnects: cancellation retries until the server confirms it.
- Long analyses condense older tool evidence iteratively and retry with smaller context instead of stopping when the model's context window fills.
- Long tool loops get progress checkpoints, and sandbox package installs persist across restarts.

See the full [CHANGELOG](../CHANGELOG.md) for every addition and fix. Highlights of 1.2:

- Windows WebView2 desktop client plus `npm run package:windows`
- Background team-server commands: `reva server start`, `status` and `stop`
- Native client detached launch and `Ctrl` `+` / `-` / `0` zoom
- Personal providers enabled by default; **Detect models** repairs stale defaults
- Idle-based model timeout that resets while the model streams reasoning
- Live thinking text in the activity card; failed turns stay with logs and retry
- Searchable, height-bounded model picker

## Architecture

```
Browser
  │ upload file
  ▼
Node server (host)
  │ 1. write staging file → docker cp into sandbox volume → delete staging file
  │ 2. create containers
  ▼
┌───────────────────────────────────┐      ┌───────────────────────────────────┐
│ reva-sbx-<id>  (sandbox)          │      │ reva-mcp-<id>  (analyzer)         │
│ image: reva-sandbox               │      │ image: reva-mcp (contains rea)    │
│ /workspace/input  ← volume        │◄────►│ /workspace/input  ← same volume   │
│ network: none                     │      │ network: none                     │
│ caps: all dropped                 │      │ caps: all dropped                 │
│ mem 512m / 1 cpu / no-new-privs   │      │ mem 1g / 2 cpu / no-new-privs     │
└───────────────────────────────────┘      └───────────────┬───────────────────┘
                                                           │ `rea mcp` over stdio
                                                           ▼
                                                AI model (OpenAI-compatible)
                                                → tool calls → answers
```

Key points:

- **Files never stay on the host.** They are copied into a Docker volume owned by the
  sandbox container; staging files are deleted immediately afterwards. No host bind mount.
- **The sandbox is the isolation boundary**: no network by default, all capabilities dropped,
  `no-new-privileges`, memory/CPU/PID limits, non-root user. It ships a small RE/CTF toolchain
  (python3 + z3/capstone/pefile/lief/unicorn/pwntools/volatility3, gcc, binutils, gdb + PEDA/GEF,
  radare2, ROPgadget, ropper, one_gadget, binwalk, upx, hexdump, file, xxd) that is only
  reachable by the model when an admin enables **Agent sandbox tools**.
- **REA MCP runs in its own container** (`reva-mcp`) with the same volume mounted, so every
  analysis/tool call operates on the sample inside the sandbox. The server talks to it with
  `docker exec -i reva-mcp-<id> rea mcp`.
- Deleting the session removes both containers and the volume.

## One-line GitHub install

Install Bash, tar and Docker with Compose v2.17 or newer. Start Docker and make
sure your account can run `docker info`.

Public repository — this downloads `install.sh`, installs into `~/reva` and starts it:

```bash
curl -fsSL https://raw.githubusercontent.com/EynaExp/reva/master/install.sh | bash -s -- 8080
```

Private repository — sign in once with `gh auth login`, then:

```bash
gh api repos/EynaExp/reva/contents/install.sh -H 'Accept: application/vnd.github.raw' | bash -s -- 8080
```

Set the admin password in the same shell before running either command for an
unattended install:

```bash
export ADMIN_PASSWORD='use-a-long-random-password'
curl -fsSL https://raw.githubusercontent.com/EynaExp/reva/master/install.sh | bash -s -- 8080
```

Open `http://127.0.0.1:8080`. The first build can take several minutes. For a
new installation, log in as `admin`. If `ADMIN_PASSWORD` was omitted, read the
generated password from the checkout:

```bash
cd ~/reva
docker compose exec -T reva cat /app/data/bootstrap-admin-password
```

`REVA_DIR` chooses another install directory and `REVA_BRANCH` another branch
(default `master`). The installer starts the stack and keeps `data/` in the
`reva-data` Compose volume.

## Start and stop

Run the scripts from the REVA directory. Docker supplies Node.js and the
repository includes the REA binary.

```bash
cd ~/reva
./start.sh             # http://127.0.0.1:3000
./start.sh 8080        # move this deployment to port 8080
./stop.sh              # stop this Compose deployment on its current port
./stop.sh 8080         # stop only when the port matches
```

`./start.sh --port 8080` and `PORT=8080 ./start.sh` also work. Choose an available
TCP port from 1 to 65535. Starting on another port reuses the same data volume.
Stopping preserves accounts, settings and saved analyses. Run `./deploy.sh logs`
to see startup logs.

For an existing standalone container named `reva-app-PORT` that mounts this
checkout's `public` directory, use the explicit port with both commands, for
example `./start.sh 3002` and `./stop.sh 3002`.

`./install.sh [PORT]` uses the current checkout. When run from standard input,
the installer downloads a GitHub archive into `~/reva` or fast-forwards an existing
Git checkout. Set `REVA_DIR` to choose another directory and `REVA_BRANCH` to choose
a branch for a fresh install (default `master`). Without a signed-in GitHub CLI,
the installer uses Git with your configured repository access.

## Run locally with Node.js 22.13+

Docker is also required for the session sandboxes.

```bash
npm install
npm run build:assets # rebuild local CSS, Markdown parser and sanitizer after UI changes
npm start        # builds reva-sandbox and reva-mcp images on first run
# open http://localhost:3000
```

`npm run build:images` rebuilds both images manually.

### Run modes and desktop client

The single app has three entry points through `bin/reva.js`:

```bash
node bin/reva.js web        # web interface + team server (default, same as npm start)
node bin/reva.js server     # team server for browsers and desktop clients
node bin/reva.js server start --port 3001 --data-dir /opt/reva/data
node bin/reva.js server status
node bin/reva.js server stop
npm run client:build        # build the native client from a checkout
node bin/reva.js client     # native desktop shell
```

`web` and `server` share the same API and web UI, so the native client works against
either one. On first start the CLI asks for an admin password on a TTY (or uses
`ADMIN_PASSWORD` / `--admin-password`; `REVA_ADMIN_USER` / `--admin-user` chooses the
username). Use `--host`, `--port`, `--data-dir`, and optionally
`--tls-cert`/`--tls-key` for HTTPS. Binding a non-loopback address without TLS prints
a warning. Team data defaults to `<app>/data` when writable (checkout, Docker and
tarball installs) and to `$XDG_DATA_HOME/reva` / `~/.local/share/reva` when the app
prefix is read-only (system `.deb` installs).

`server` without an action runs in the foreground as before. `server start` launches
the same team server detached in the background and prints its ready summary:

```text
REVA server mode is ready.
  Service ID:  3f2a1b4c
  Team server: http://127.0.0.1:3001
  Data:        /opt/reva/data
  Accounts:    existing team accounts
  Log:         /root/.local/state/reva/services/3f2a1b4c.log
```

`server start` accepts the same `--host`, `--port`, `--data-dir`, `--tls-cert`,
`--tls-key`, `--admin-user` and `--admin-password` options as the foreground mode,
plus `--id <id>` to choose a service id (otherwise a short id is generated).
`server status` lists every running background server with its id, PID, address,
data directory, account state and log path; pass an id to show one service.
`server stop [id]` stops the service with that id, or the single running service
when no id is given. When several are running, stop requires an id. State and log
files live under `$XDG_STATE_HOME/reva/services` / `~/.local/state/reva/services`
(or `%LOCALAPPDATA%\reva\services` on Windows) and can be overridden with
`REVA_SERVER_STATE_DIR`. Only services started with `server start` are managed this
way; `reva web` and foreground `reva server` stay in the terminal.

`node bin/reva.js client` launches a thin native window that connects to the same
team server and displays its exact REVA web interface (workspace, Inspector and
admin panel). On Linux it is a small GTK 3 window using the system WebKit2GTK
4.0/4.1 runtime; on Windows it uses Microsoft Edge WebView2. Its native first screen
asks for the server address, username and password and signs in directly, then shows
the workspace without displaying the browser login or captcha. The web mode still
shows the normal login and captcha unchanged. On Linux `reva client` (and a direct
`reva-client`) detaches from the terminal so the shell prompt returns and GTK/GDK
warnings stay out of the console; pass `--foreground` or `--debug` to keep it
attached for development. Page zoom uses the webview's native shortcuts
(`Ctrl` `+`, `Ctrl` `-`, `Ctrl` `0`, or `Cmd` on macOS) between 50% and 200%,
with no custom scale menu or extra UI.

Tick **Save login on this computer** to store the login in
`$XDG_CONFIG_HOME/reva-client/config.json` (normally `~/.config/reva-client/config.json`)
on Linux, or `%APPDATA%\reva-client\config.json` (fallback
`%USERPROFILE%\AppData\Roaming\reva-client\config.json`) on Windows. On Linux the
file is written with owner-only permissions. The file contains `server`, `username`,
and optionally `password`; the client signs in automatically when a saved password is
present. Use **Import config...** / **Export config...** in the client to move this
JSON file from any folder, or pass `reva client --config <file>` /
`--server http://host:3000`. Set `REVA_CLIENT_CONFIG` to override the config path.
Login sessions otherwise live in WebKit's (Linux) or WebView2's (Windows) cookie
store. Downloads from the web UI open a native **Save** dialog so you can choose the
folder and filename. It starts in `~/Downloads` on Linux and
`%USERPROFILE%\Downloads` on Windows (`REVA_CLIENT_DOWNLOADS_DIR` overrides the
latter). Cancelling the dialog cancels the download. Closing the client window
hides it in the system tray (Windows notification area or the Linux status bar
via StatusNotifierItem/AppIndicator); use **Open REVA** and **Quit REVA** from
the tray menu to restore or fully exit.

To build a Linux installer that includes the Node app, server CLI and native
`reva-client` binary (plus a desktop entry), run:

```bash
npm run package:linux
```

This writes `dist/reva-<version>-linux-<arch>.tar.gz` (with an `install.sh`) and,
when `dpkg-deb` is available, `dist/reva_<version>_<arch>.deb`. Both include the
server, CLI, native client, sandbox seccomp profile, Dockerfiles and the bundled
`rea` analyzer so installed servers can build and start their own sandboxes.
Node.js 22.13+ is required at runtime. The Rust client
builds without WebKit/GTK development headers because it loads the desktop
libraries at runtime; end users need GTK 3 and WebKit2GTK 4.0/4.1 installed.
The packages install the REVA Client logo in the hicolor icon theme, add an
application-menu entry, and place a launcher shortcut on the installing user's
desktop when a Desktop directory exists.

To build the Windows x64 client package, run:

```bash
npm run package:windows
```

This writes `dist/reva-<version>-windows-x64.zip` containing `reva-client.exe`,
`WebView2Loader.dll` and documentation. Cross-compiling from Linux requires Rust
with the `x86_64-pc-windows-gnu` target and MinGW-w64 (`gcc-mingw-w64-x86-64`);
the script uses that target by default and honors `REVA_WINDOWS_TARGET` and
`REVA_SKIP_CLIENT_BUILD=1`. The zip is a standalone desktop client that connects to
a team server started with `reva web` or `reva server`; it reuses the same
`/api/auth/client/login` endpoint, JSON login config and `--server` / `--config` /
`REVA_CLIENT_CONFIG` options as the Linux client. End users need Windows 10/11 with
the Microsoft Edge WebView2 Runtime, which is included with current Windows
releases (install the Evergreen WebView2 Runtime if it is missing).

### Zword and REA

Build the optional Zword engine with `npm run build:zword`, then restart REVA.
The source is pinned to commit `13399e63690f8a15fdede1657a841b2aa420dcf6`.
For a local checkout, set `REVA_ZWORD_SOURCE=/path/to/zword`. An already-built
executable can be packaged with `REVA_ZWORD_BINARY=/path/to/zword` and the matching
`REVA_ZWORD_SOURCE` checkout for its license files. The image build checks the
executable's reported source revision. Source builds require Rust 1.98.1 inside
the builder image; the host does not need Rust or Docker Buildx.

REA is the primary engine for inspection, function lookup, decompilation, references,
string searches, and specialist analysis. It also runs the initial analysis on upload.
Installing Zword does not change that default. Its tools are offered when you explicitly
ask for Zword, or as a fallback after a REA tool fails. An explicit REA request keeps
the task on REA. Local answers without a configured model use Zword only on request.

Each session starts a Zword worker on demand and reuses it for later calls,
avoiding repeated container startup. Workers have no network, a read-only root
filesystem and input mount, dropped capabilities, and 512 MiB / one CPU limits.
Their analysis cache persists in the session's work volume. Stopping or deleting
a session removes its worker. Zword's partial-analysis and inferred-type warnings
remain part of its evidence, even when the pseudocode itself is complete.

Set `REVA_ZWORD_ENABLED=0` to disable Zword, or `REVA_ZWORD_IMAGE` to select a
different engine image.

## App update notifications

REVA checks `EynaExp/reva` on GitHub 15 seconds after launch and then every 24 hours. When the
default branch gets a new commit, a notification appears under the header bell with a link to the
commit. Admin users can force a check from the user menu → **Check for updates**.

Local deployments authenticate with `gh auth token`; the Docker launcher passes `GITHUB_TOKEN`
into the container (from your logged-in `gh` CLI). Set `REVA_REPO=owner/repo` to track a fork.
Checks are read-only and fail silently if GitHub is unreachable.

Local deployments bind to `127.0.0.1` by default. Do **not** expose port 3000 directly to the
internet. Put an HTTPS reverse proxy in front, for example Caddy:

```caddyfile
reva.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

or nginx with `proxy_pass http://127.0.0.1:3000;` and your TLS certificate. The Compose
deployment sets `HOST=0.0.0.0` only inside its container and publishes the port on the host;
restrict it with a firewall or proxy rules. Remember the Docker socket gives root-equivalent
host access — keep this local or use a TLS-secured remote daemon for shared hosting.

## Keeping REA in sync

```bash
./update-rea.sh      # or: npm run rea:update
```

It compares the bundled `bin/rea --version` with the latest GitHub release of
`mytechnotalent/rea`. If a newer version exists, it builds it from source with
`cargo build --release -p rea`, replaces `bin/rea`, and rebuilds `reva-mcp:latest`.
`deploy.sh` runs this check at startup (non-fatal); set `REVA_SKIP_REA_CHECK=1` to skip it.
Existing sandboxes keep their old REA binary until their session is deleted and recreated.

### Security controls

The security review and test coverage are documented in [docs/SECURITY-REVIEW.md](docs/SECURITY-REVIEW.md).
The production UI/UX audit and open follow-ups are tracked in
[docs/PRODUCTION-UI-AUDIT.md](docs/PRODUCTION-UI-AUDIT.md).
New or reset passwords require 12–1024 characters; existing passwords are not silently changed.
Personal model endpoints use HTTPS and public IPs by default. To permit a trusted local provider,
set `REVA_PERSONAL_LLM_ALLOWED_ORIGINS` to a comma-separated list of exact origins, for example
`http://host.docker.internal:11434`. This is an administrator-level network trust exception; never
allow untrusted hosts. Provider redirects are rejected; configure the final endpoint directly.
Compose now binds to `127.0.0.1` by default. Put TLS in front of it and set
`REVA_FORCE_SECURE_COOKIES=1` for HTTPS deployments. Set `BIND_ADDRESS` only when intentional.

Login requires a generated **text captcha**. State-changing API calls require a **CSRF token**
(double-submit cookie + `x-csrf-token` header, handled automatically by the UI), and all API
routes have basic per-IP rate limits. Every mutating request is appended to `data/audit.log`;
admins can view it under **Admin panel → Audit log**. For automation only you can set
`REVA_DISABLE_CAPTCHA=1`, `REVA_DISABLE_CSRF=1`, and `REVA_DISABLE_RATE_LIMIT=1`.

While a question is running, the loading indicator has a **■ Stop** button that aborts the
agent mid-tool-loop. Past chat messages can be **edited** with the ✎ button (user and assistant
messages); edits are persisted to the session. Admins can also view **token usage** in the
answer header and force **Check for updates** from the user menu.

## Deployment (one command)

```bash
./deploy.sh              # local: npm install + npm start
./deploy.sh --docker     # full app in Docker Compose (recommended)
./deploy.sh --stop       # stop the Compose deployment
```

Compose runs the web app in a container, mounts the Docker socket so it can create **sibling**
sandbox containers, persists `data/` in the project's `reva-data` volume, mounts your OpenCode
config read-only when available, and uses `host.docker.internal` so the in-container agent can reach
host-local AI endpoints. File sandboxes stay isolated (`network=none`, caps dropped).

Set `ADMIN_PASSWORD` explicitly for unattended deployments, for example
`PORT=4000 ADMIN_PASSWORD='use-a-long-random-value' ./deploy.sh --docker`. If it is omitted on a
fresh data volume, REVA generates a random bootstrap password and writes it with mode `0600` to
`data/bootstrap-admin-password` (inside Compose: `docker compose exec reva cat /app/data/bootstrap-admin-password`).
Change it under **Password** immediately after the first login.

Other commands: `./deploy.sh status`, `./deploy.sh logs`, `./deploy.sh version`.

### Backup / restore

```bash
./backup.sh [output.tar.gz]        # backs up data/ (users, sessions, chats, AI configs, audit)
./restore.sh backup.tar.gz         # restores and restarts the app
```

`backup.sh`/`restore.sh` work against the Docker volume when Compose is running, or the local
`data/` directory otherwise.

## AI model settings

REVA automatically reuses the **9router** provider from your OpenCode config
(`~/.config/opencode/opencode.json`): base URL, API key and preferred Gemini model
(`ag/gemini-3.8-flash-high`). The key stays server-side; the browser only receives the
model name.

You can override it per browser in **Settings**, or via server environment variables:

```bash
LLM_PROVIDER=9router \
LLM_BASE_URL=http://localhost:20128/v1 \
LLM_API_KEY=sk-... \
LLM_MODEL=ag/gemini-3.8-flash-high \
npm start
```

Precedence: env → `config.local.json` (`{"llm":{...}}`, gitignored) → OpenCode config.

Each model request includes the latest **50 messages** from the current session
(roughly 25 question-and-answer exchanges), plus the current question. Older
messages remain saved in the session. Set `REVA_CHAT_HISTORY_MESSAGES=100` to
include more history; positive whole numbers are supported up to 200, and invalid
values fall back to 50. Rebuild and recreate the app container after updating the
server or its environment. Longer histories consume more model context, can cost
more, and must fit the selected model's context window. A compatibility retry for
Responses endpoints that reject prior turns uses a shorter, condensed transcript.

REVA bounds each provider request with `REVA_LLM_CONTEXT_TOKENS` (default 30000,
roughly 105000 characters). When a long analysis or conversation approaches that
budget, older tool results are condensed into evidence references while full
outputs remain saved in the session, and a provider context-length rejection
triggers a tighter condensation and retry instead of stopping the answer. Lower
this value for models with smaller context windows.

A slow model is not treated as a stalled one: `REVA_LLM_IDLE_TIMEOUT_MS` (default
300000, or `REVA_LLM_TIMEOUT_MS` for the older name) aborts only when the provider
sends nothing for that long, and every streamed chunk resets it. Reasoning tokens,
reasoning summaries and keep-alive frames therefore do not count toward the timeout.
`REVA_LLM_MAX_TIMEOUT_MS` (default 30 minutes) caps one provider request even while
it keeps streaming, so a genuinely stuck request still ends.

| Field | Notes |
|---|---|
| Provider | OpenAI, OpenRouter, Groq, DeepSeek, 9router, Ollama, LM Studio, Custom |
| Base URL | API root for the selected type. Use the provider’s URL without the chat operation path |
| API Key | browser key is stored in `localStorage` and sent per request; server key is never exposed |
| Model | Enter the exact model ID, or use **Load models** where offered |

**Test connection** performs a minimal completion. Without a model the app falls back to
deterministic local REA routing and shows a banner.

Examples:

- 9router: `http://localhost:20128/v1`, `ag/gemini-3.8-flash-high` (auto-detected)
- OpenAI: `https://api.openai.com/v1`, `gpt-4o-mini`
- OpenRouter: `https://openrouter.ai/api/v1`, `openai/gpt-4o-mini`
- Groq: `https://api.groq.com/openai/v1`, `llama-3.3-70b-versatile`
- DeepSeek: `https://api.deepseek.com/v1`, `deepseek-chat`
- Ollama: `http://localhost:11434/v1`, key optional
- LM Studio: `http://localhost:1234/v1`, key optional

Choose **API type** under **Admin panel → AI models**, or **My model provider**. Enter the provider’s API key and exact model ID. Use **Detect models**
to fetch the provider's model list, then **Test** to verify chat before selecting the model in
the chat header.

| API type | Example base URL | Providers and model IDs |
|---|---|---|
| OpenAI-compatible Chat Completions | `https://api.openai.com/v1` | OpenAI, OpenRouter, Groq, DeepSeek, Together, vLLM, LM Studio, and compatible gateways |
| OpenAI Responses | `https://api.openai.com/v1` | OpenAI or a Responses-compatible endpoint. Use the Xingchi base URL and `gpt-6.1-sol` for Xingchi |
| Anthropic Messages | `https://api.anthropic.com/v1` | Use a Claude model ID |
| Google Gemini | `https://generativelanguage.googleapis.com/v1beta` | Use a Gemini model ID and a Gemini API key |
| Ollama (native) | `http://localhost:11434` | Use a locally installed model and tag, such as `llama3.2:latest`. The key is optional |
| Azure OpenAI v1 Chat Completions or Responses | `https://RESOURCE.openai.azure.com/openai/v1` | Use the Azure resource key and deployment name |

If a Responses endpoint rejects a transcript after a model switch with an upstream request error,
REVA retries once with prior assistant turns folded into text context so the new model can continue
without incompatible tool-continuation items. Other errors are reported unchanged.

If your provider has no model-list endpoint, enter the model ID manually. Providers with
other protocols can connect through a gateway that exposes one of the supported APIs.
**Detect models** also repairs a default model the provider no longer reports: when the
configured default is missing from the returned list, the first detected model becomes
the new default so chat does not keep calling a renamed or retired model ID.
Regular users can select assigned models and save their own endpoint and API type under
**My model provider**. Personal providers are enabled for regular users by default; an admin
can disable one account by unchecking **own key** in its policy. REVA stores personal provider keys on the server.


### Isolation and egress

- every sandbox and analyzer container runs with all capabilities dropped, no-new-privileges,
  a custom seccomp deny-list (`security/seccomp-reva.json`, ptrace stays allowed for gdb), and
  small tmpfs mounts for `/tmp` and the agent's home;
- sandboxes **without network** get a read-only root filesystem; network-enabled ones keep a
  writable root so `apt` works;
- network-enabled sandboxes receive `HTTP_PROXY`/`HTTPS_PROXY` pointing at REVA's allowlist
  proxy on port 3128. Under Compose, port 3128 is published because sandboxes are sibling
  containers that reach the proxy through `host.docker.internal`; set `EGRESS_BIND` (for example
  to the Docker bridge gateway) and firewall the port if the host is untrusted. The proxy still
  enforces the allowlist and refuses private/loopback targets. Every allowed, denied and failed
  request is logged to `data/egress.log` and visible in Admin → Global model. This is
  application-level control: direct connections from tools that ignore proxy environment
  variables are not blocked at kernel level;
- Admin → Global model can switch new sandboxes to **gVisor** (`runsc`) via `sandboxRuntime`.
  The Docker daemon must have `runsc` registered first:

  ```sh
  # as root on the Docker host
  install -m 0755 runsc /usr/local/bin/runsc
  # add to /etc/docker/daemon.json: "runtimes": {"runsc": {"path": "/usr/local/bin/runsc"}}
  systemctl restart docker
  ```

  Without it REVA falls back to runc and reports the available runtimes in the admin UI.

### Specialized sandbox images

The default `reva-sandbox:latest` stays reasonably small. Optional images can be built with
`npm run build:ctf` (or `bash build-ctf-images.sh web|crypto|windows|android`) and selected in
Admin → Global model → *Sandbox image* for newly created sessions:

| Image | Contents |
| --- | --- |
| `reva-ctf-web:latest` | Node, Python, curl, jq, dig, requests, pycryptodome |
| `reva-ctf-crypto:latest` | SageMath, sympy, gmpy2, z3, pycryptodome, ecdsa (large) |
| `reva-ctf-windows:latest` | wine, mono, flare-floss, pefile, capstone |
| `reva-ctf-android:latest` | jadx, apktool, JDK, Python |

The default image also ships `binwalk`, `foremost`, `john`, `hashcat` and `qemu-user`.

### Agent skills

Admin → **Skills** manages reusable instruction packs for REVA's AI agents in a searchable
table with add, edit, enable/disable and delete actions. Each skill has a short name
(e.g. `Android-Analysis`), an optional description, instructions, an enabled switch and one or
more assigned agents:

- **REVA chat analyst** — the main conversational reverse-engineering agent;
- **Inspector assistant** — Explain, Summarize, rename suggestions and feature lookup;
- **MITRE mapper** — maps saved findings to MITRE ATT&CK Enterprise techniques.

Only enabled skills assigned to an agent are added to that agent's system prompt. Changes apply
to the next request and do not restart running sandboxes or sessions. Up to 50 skills can be
configured (name 80 characters, description 300, instructions 8000); skills are saved in
`data/settings.json`. Skill instructions are sent to the configured AI provider, so never put
API keys or other secrets in them. Built-in safety, truthfulness and evidence rules still take
precedence over admin skills.

A first run (or an older install with no skills key yet) seeds five concise starter skills for
the core REVA workflow: `RE-Triage`, `Static-Analysis`, `Dynamic-Analysis`, `Patch-Diff` and
`Malware-Triage`. They are normal editable skills assigned to the chat
analyst. Deleting them is respected across restarts; **Quick add** in the Skills tab loads any
preset into the editor for review before saving. Untouched copies of the older long preset
names are renamed to these short names on startup; admin-edited skills keep their own names.

The preset catalogue is grouped by field: the five seeded starters plus opt-in presets for
firmware and embedded, Android and mobile, web/JavaScript/Electron/WASM, .NET and Java, crypto
and data formats, network protocols, obfuscation and CTF, and the original Windows kernel and
driver skills (EDR/AV driver hunting, driver attack surface, IOCTL review, IRP lifecycle and
kernel crash triage). Only starter presets are seeded automatically. Enabled skills share a
12,000-character prompt budget per agent and skills beyond that budget are omitted, so add the
fields you actually use.

Everyone using the chat sees a **skills** button beside the upload control. It opens a small
searchable box listing only enabled skills by their short name; hover a row with a mouse, or
press and hold it on touch, to read its description. Selecting up to 20 adds them to the next
request and stores the choice per account and session (the button shows a count badge). Clear
removes the selection, and the chosen skills are saved on the sent message so **Regenerate**
reuses the same set. Selected skills are an explicit request, so REVA applies them even when
they are not assigned to the chat agent by default.

### Optional MCP servers

Admin → **MCP servers** keeps a registry of extra stdio MCP servers. Each entry has a Docker
image, a command, memory limit, optional network and environment, and is off until enabled:

- images are **pulled on demand** (Pull button), never baked into the base images;
- **Test** starts a throwaway container and lists its tools before you enable it;
- enabled servers start alongside each session sandbox, share its file volume, and their tools
  are merged into the model's tool list; calls are routed to the owning MCP client;
- disabled/deleted servers are removed from new sessions; stopped sessions release them.

The registry is empty by default, so the base image stays small. **Quick add** presets prefill
the form for lightweight candidates; images are never pulled until you click Pull/Test.
Candidates:
`radareorg/radare2-mcp`, `smadi0x86/MDB-MCP` (uses the gdb already in the sandbox),
CyberChef MCP, `dnakov/frida-mcp`. Ghidra should be a separate opt-in image (~1.5 GB).

### Chat / UI

Unsent drafts are stored separately per account and session in the current browser.
Inspector attachments stay in the current tab across reloads and chat switches.
Sending the question, removing the attachment or closing the tab clears the saved selection.
Quick prompts and **Run goals** preserve the question you are typing.

- job events stream over SSE with polling as a fallback; every tool call is written to the audit log;
- code blocks have Inspect and Copy buttons and local Prism highlighting (no CDN dependency).
- shared files can be previewed (text, image or hex dump), downloaded individually or as a zip,
  and their links can be removed;
- conversations export to Markdown, answers can be regenerated, and tool calls are listed in a
  collapsible timeline with per-call durations;
- clicking the **model pill** in the header opens a model picker: admins get the models of the
  configured AI providers plus a **Manage AI models** shortcut, other users get the models their
  administrator allowed, labelled **MODELS ALLOWED FOR YOUR ACCOUNT**, plus **Use account
  default**; a permitted user can also switch to their own personal provider. The list is
  height-bounded and has a search box when a provider exposes many models. The chosen model is
  applied to the next question;
- when the answer model changes mid-conversation, a thin divider with the new model name is shown
  in the chat, both live and after reopening the session;
- if a provider request fails, the question and a failed activity card stay in the conversation
  with the provider error and the captured steps, instead of disappearing after the job ends;
- edit a previous user message with the ✎ action to branch the conversation: later turns are
  replaced and a fresh answer is generated from the edited question;
- uploads show a live percentage progress bar for both new sessions and added files, exposed as an
  accessible `progressbar` with the current value;
- when Gemini blocks a prompt, REVA reports the provider's reason and suggests rephrasing or
  choosing another model instead of showing a confusing “no message” error;
- admins get one **AI models** tab in Administration: every provider is shown with its models,
  endpoint and controls to add, test, detect, activate, edit or delete a provider, while each
  model can be added, renamed, moved between providers, disabled or deleted; changes stay
  synchronized to the providers' model lists and the chat model picker;
- admins get an **Agent skills** tab in Administration (also in the command palette): reusable
  instruction packs use a short name (e.g. `Android-Analysis`) plus an optional description, and
  can be created, edited, enabled, disabled, deleted and assigned to any
  combination of the REVA chat analyst, Inspector assistant and MITRE mapper agents. Enabled
  skills are added to the matching agents' prompts on their next request. A first run seeds
  five core starter skills (triage and evidence, static analysis, dynamic analysis and
  emulation, patch diffing, and malware triage), while **Quick add** offers grouped presets
  for firmware, Android, web/JavaScript/WASM, .NET/Java, crypto and formats, network
  protocols, obfuscation/CTF and Windows kernel drivers;
- the composer has a **skills** button beside upload: it opens a searchable list of the enabled
  skills and lets a user select up to 20 for the next request. The selection is saved per
  account and session, shown as a badge, applies only to chat, and is stored on the sent
  message so regenerating an answer reuses it;
- `⌘/Ctrl+K` opens a command palette with cross-session message search; `⌘/Ctrl+Enter` sends.

Run unit and HTTP integration tests with `npm test`. `npm run test:browser` runs an authenticated
Chrome flow against a temporary local app, mock provider and disposable real sandbox (requires
Docker, `cc`, and Chrome; set `CHROME_BIN` if needed). It tests refresh recovery, deleted-container
and file-volume recovery, failed/successful regeneration, versions, evidence, findings, Markdown and
layout with the CDN blocked.

`npm run eval:analysis` evaluates the configured model on known-answer debug and stripped ELF
fixtures using real sandbox tools. It makes real provider requests and reports both successes
and failures, then removes its test sandboxes. Set `REVA_EVAL_OUTPUT` to choose the JSON report path.

If a model prints a tool call as text (`<invoke name="...">` / `<parameter>`), REVA recovers it,
runs the tool and continues the loop; if recovery fails it asks the model once to use the
tool-calling API instead of silently returning the XML.

If a gateway returns HTTP 200 with **no message**, null content, or empty content without tool
calls, REVA retries once with tools enabled and records the response shape and `finish_reason`.
Unknown reasons are shown as unknown; an empty reply alone does not establish a safety rejection.
Admin → Global model → **Automatic model fallback** can enable up to three fallback model IDs
configured on AI providers. Fallback preserves completed tool evidence, applies each user's model
policy, and shows the actual answering model. It is off by default. Failed regeneration keeps
the previous answer. Token usage is accumulated across successful provider responses in the run.

### Analysis workspace

Use **Workspace** in the header or press `Alt+I`. The arrow opens a view directly.
Use the left and right arrow keys on the tabs to switch views. Clicking a linked address,
function or quoted string in an answer opens that reference directly. **Inspect output**
opens a saved tool result. Inspector replaces the Files sidebar while open and fills
the screen on smaller devices. Drag the divider or focus it and use the arrow keys.
Press `Esc` to return to chat.

- Switch between **Pseudocode**, **Assembly**, **Hex / data**, **Strings** and **Functions**.
  Choose an uploaded file in the file picker. Hex uses file offsets into the original upload.
  The source label distinguishes chat code, saved evidence, live previews and fresh REA results.
- **Follow agent** shows new tool results as they arrive. It starts off, and selecting code
  or navigating manually pauses it. A marker beside a referenced line returns to the answer.
- Select text or click a line number. Shift-click or use Shift with the arrow keys to extend
  a range. **Ask REVA**, **Explain** and **Summarize** attach the selection to an editable
  question. Expand the attachment to review the file, line range, text and nearby lines before
  sending. Use **Copy** for the selected text alone.
- **Bookmark** saves a location and optional note for this account and session.
  The bookmark icon opens saved locations. The history icon shows the last 100 changes
  to names and bookmarks. Undo one change or restore the state after a past edit.
- Right-click a selection, use `Shift+F10`, or tap **More** for context actions. Add a
  comment as a bookmark note, save a goal, convert an integer or follow a function.
- In **Pseudocode**, open **Names** to request suggested function and variable names.
  Accept, reject or undo individual changes. Function aliases appear on linked chat
  references. Variable names are local to the function. **Original**, **My names**,
  **Readable** and **Explanation** let you compare the source with your edits and AI
  interpretations. The model sees the displayed evidence when you request assistance.
- **Graph** shows direct callers and callees from REA. Select a name to inspect it,
  expand a branch with **+**, or follow the arrow to recenter the graph. Drag to pan,
  use the zoom controls, collapse a branch or draft a question about the visible group.
  **Control flow** splits the assembly listing into collapsible blocks. Follow the
  colored branch links or select an instruction to compare it with pseudocode.
  Indirect targets and instructions absent from a partial listing can remain unresolved.
- **Pair** shows pseudocode and assembly together. Only unique matching instruction
  comments are linked. These matches are inferred. Click the source indicator to
  compare an interpretation or an accepted name against the original evidence.
- Open multiple functions in **Inspect**. Drag tabs or use `Alt+Left` and `Alt+Right`
  to reorder them. The tab menu can pin or close tabs. **Reopen** recovers a closed tab.
  Use `Ctrl+Shift+F` to search saved sources, bookmarks, names and chat across files.
  Hover over a linked function to preview available code and calls.
- **Find feature** ranks saved names, strings and code for the selected file. Local
  keyword results remain available if the model is unavailable. For deeper analysis,
  **Ask REVA to investigate** prepares an editable question in chat.
- **Coverage** counts known functions opened here or inspected in saved tool results.
  REA may only list a subset of the file's functions. Click a filter to browse the
  matching functions. REVA saves names, visits and bookmarks per account and session
  in SQLite. Existing browser data is imported when there is no saved workspace.
  Graph and search state stay in memory while switching views. Long pseudocode is
  sent in sections for AI assistance. AI previews are cached in memory for this session.
- **Session summary** shows recent work, saved findings and open goals. **Continue**
  prepares an editable question without sending it.

### Graphs in chat

Ask, for example, **“Show the entropy graph for this file”** or **“Compare these measured section sizes as a bar chart.”**
The model can include line and grouped bar charts directly in its answer. Charts use local SVG rendering,
match the chat theme, scroll within the message on narrow screens, and offer **View data** for the exact values.
They remain available when reopening a saved conversation; Markdown exports retain the chart data block.

`leanrea_entropy` reads the uploaded file inside its existing sandbox without executing the sample or
using the network. It reports overall Shannon entropy, SHA-256, and contiguous windows covering every
byte, including the final partial window. The default window is 4096 bytes; it increases when needed to
keep the graph within 128 points. The model should report the actual window size. The vertical scale is
fixed at 0–8 bits per byte. High entropy alone does not prove encryption or packing. Empty files report
undefined entropy, and files over 256 MiB report the analysis limit rather than a partial result.

Models receive the chart format in their system instructions: a fenced `reva-chart` JSON block with
`type` (`line` or `bar`), `title`, `xLabel`, `yLabel`, and `series: [{name, points: [[x, y], ...]}]`.
Line x values must be strictly increasing numbers; bar categories can be short strings and must align
across series. Optional `xFormat: "hex"`, `yMin`, and `yMax` control the axes; bar axes always include zero.
Charts accept up to four series, 256 points per line or 64 per bar series, and 512 points total.
Only measured data should be plotted. Invalid blocks remain readable code. Labels are treated as text;
arbitrary scripts, HTML, URLs, and chart-library options are never executed.

### Agent sandbox tools (CTF / crackme work)

By default the AI cannot execute commands and sandboxes have `--network=none`.
For CTF/crackme tasks an admin can enable **Admin → Global model → Agent sandbox tools**:

- **Allow agent to run commands in sandbox** exposes the sandbox tools to the model, so it can compile patches, build keygens, and run local tools.
- **Allow sandbox network** gives *newly created* sandbox containers bridge networking so `pip`/`apt` installs work. The analyzer container stays network-isolated; all capabilities remain dropped and `no-new-privileges` is kept. Existing sessions keep their original network mode — start a new session after changing this.

The sandbox image already includes `python3` with `z3-solver`, `capstone`, `pyelftools`,
`pycryptodome`, `pefile`, `lief`, `unicorn`, `requests`, `pwntools`, `ROPgadget`, `ropper` and
`volatility3`, plus `gcc`, `binutils`, `gdb` (with `gdb-gef` and `gdb-peda` wrappers),
`radare2` (`r2`), `one_gadget` (Ruby CLI), `nasm`, `file`, `xxd`, `hexdump`, `patchelf`,
`strace`, `binwalk`, `foremost`, `upx`, `checksec`, `john`, `hashcat` and `git`; heavier tools such
as `angr` can be added with `sandbox_install` when network is enabled, and Ghidra remains an optional MCP preset.

Each session has two volumes:

- `/workspace/input` — the files the user uploaded (read them, copy them out).
- `/workspace/work` — the agent's persistent scratch space. `pip --user` installs, cloned
  tools, gdb scripts and build output live here and survive container and app restarts.

`sandbox_exec` runs synchronously in `/workspace/work` (default 30 s, max 120 s) and returns
`exit=<code>`, stdout and stderr separately. For anything longer — gdb sessions, angr, hashcat,
fuzzing, a local server — the model uses:

| Tool | Purpose |
| --- | --- |
| `sandbox_exec_start` | start a detached run, returns a `runId` (optional timeout, default 600 s) |
| `sandbox_exec_poll` | read state (`running`/`exited`), exit code, elapsed time and the tail of both streams |
| `sandbox_exec_kill` | kill the whole process group; the run reports exit 143 |

Polling auto-kills a run that exceeds its timeout. Runs write to `/workspace/work/.runs`.

When the model produces something the user should keep — a keygen, a patched binary, a notes
file — it calls **`sandbox_share`**. That registers the file as a session artifact and returns a
download link, which the model includes in its answer as a Markdown link. Shared files are also
listed under **Shared files** in the session's file panel, and downloads are served by
`GET /api/sessions/:id/artifacts/:artifactId` with the original filename.

Other sandbox tools:

| Tool | Purpose |
| --- | --- |
| `sandbox_fetch` | download a public http(s) URL into `/workspace/work` (private/loopback hosts are refused), with size cap and sha256 |
| `sandbox_share` | one file, or `paths: [...]` bundled into a zip; both `/workspace/input` and `/workspace/work` are accepted |
| `sandbox_diff` | unified diff of two files, shared as a `.patch` download and returned as text |
| `sandbox_ps` / `sandbox_kill` / `sandbox_ports` | inspect and control processes and listening TCP ports inside the sandbox |

Both switches are off by default and must be enabled explicitly.

If the model does not support tool calling, REVA detects the error and answers from the
pre-computed analysis context instead. Streaming (`text/event-stream`) responses are
assembled automatically.

## Appearance

Use **user menu → Appearance** to switch between dark and light mode. The theme is saved in
`localStorage`. In light mode the app surfaces turn light, the REVA wordmark is inverted to black,
and the session sidebar stays dark with white text in both themes.

## Authentication & model policies

The app starts with an admin account. On a fresh data volume, use `ADMIN_PASSWORD` or read the
generated password from `data/bootstrap-admin-password`:

```
username: admin
password: (generated once, or the value of ADMIN_PASSWORD)
```

Change it under **Password** after logging in. Sessions are httpOnly cookies (7 days); passwords are
scrypt-hashed in `data/users.json` (gitignored). Login is rate-limited.

The top-right user menu has one **Admin panel** entry that opens the full-screen administration
page with a section sidebar (Users, AI models, Skills, Audit log, MCP servers, Global model).
The admin panel can:
- create users with `user` or `admin` role
- change or reset any user's password, change roles, delete users (self / last admin protected)
- set the **global default model** — used by all `inherit` users and impossible for them to change
### AI server storage

Admin panel → **AI models** manages providers and their models together.
Each provider stores an OpenAI-compatible endpoint (name, provider, API type, base URL, key,
model list, default model), and **Detect models** fills its model list from the provider's
model endpoint. One provider is marked **active** and supplies the default credentials/model.
A user assigned a `forced` or `allowed` model is automatically routed to the provider that
lists that model — even if another provider is active. When creating or editing a user, the
model policy fields offer the already-added models directly: the forced/default model has a
type-ahead list, and the `allowed` policy is a searchable checklist of configured models
instead of a comma-separated text field. Each provider card has **Detect models**,
**Test**, **Activate**, **Edit**, **Delete** and its nested model rows. The store is seeded from
your OpenCode 9router config on first run and lives in `data/ai_servers.json` (gitignored).

## Multi-file packages

The upload zone accepts **multiple regular files, a whole folder, a drag-and-dropped folder tree, or
one password-free ZIP/RAR archive**. Upload an archive by itself; archives cannot be mixed with
other files in the same upload. ZIP/RAR entries are extracted on the app server and added as normal
session files. Encrypted archives, path-traversal entries, symlinks/special files, and archives that
exceed the session limits are rejected. The app image includes the local `7z` extractor; no external
archive service or network access is used. In an existing session, drag files or one archive onto
the **Files** panel, or use **+ Add** / **+ Folder**.

A dragged folder is walked in the browser (`webkitGetAsEntry`, then the File System Access handle
API, then the flat file list) so every file inside it is uploaded with its relative path — nesting
is preserved rather than flattened, and the folder name becomes the top-level directory. **Choose
folder…** does the same through the `webkitdirectory` picker. Folders larger than the per-upload
file cap are refused with a message instead of being silently truncated.

Every resulting file is copied into the same sandbox volume under
`/workspace/input` (multi-file uploads are staged and copied in one `docker cp`). The **primary
target** is a known entry point (`package.json`, `main.rs`, `index.js`, `README.md`, …) if the
package has one, otherwise the largest file. Subdirectories are preserved and sanitized; duplicate
names get `-2`, `-3`, … suffixes; a session can hold up to 1000 files (200 MB each, 2 GB total).

The agent sees the full package manifest (`leanrea_files` also lists it at runtime) and can call
`open_binary` on any file to switch the active target. The `leanrea_*` tools accept an optional
`path` so strings/disassembly/grep/checksec can be run per file. `leanrea_checksec` uses the
analyzer's existing `readelf` to report static ELF PIE, NX, RELRO, stack-canary and Fortify
indicators; it does not execute the file, and missing indicators are not proof that a protection is
absent. `leanrea_ropgadget` searches for ROP/JOP gadgets, `leanrea_one_gadget` finds libc one-shot
`execve("/bin/sh")` gadgets, `leanrea_binwalk` scans (and optionally extracts into `/workspace/work`)
embedded firmware/file signatures, and `leanrea_xxd` dumps a bounded hex range; all are static tools
shown to the model alongside the other `leanrea_*` tools. Use **+ Files** in the session header to add more files later; the Raw Analysis drawer has a
**Files** tab with every path and size.

## Saved sessions & resource limits

Each analysis is saved in `data/sessions.sqlite` with its chat history, per-answer model/usage,
tool evidence, answer versions, findings, job status and container metadata. Existing
`data/sessions.json` is migrated once on startup and kept unchanged as a recovery copy; subsequent
saves go to SQLite. Node.js 22.13+ is required for the built-in SQLite API. `backup.sh` uses a
consistent SQLite snapshot so an active WAL is not copied mid-write.

Uploaded session files also receive mode-restricted recovery copies under `data/session-files/` on
the persistent app-data volume. If Docker has removed a sandbox container, REVA recreates it using
the surviving file volume. If Docker has removed both the containers and that file volume, REVA
rebuilds the sandbox from the recovery copy. Deleting a session removes its recovery copies too.
Back up the app data volume along with Docker volumes; older sessions created before recovery
copies were added can only be rebuilt if their Docker file volume or an external original-file
backup still exists.

`docker cp` preserves host ownership and mode, and the hardened sandbox's root user cannot chmod
host-owned files. REVA therefore makes staging/recovery files readable before copying them into
`/workspace/input`, and repairs older unreadable files in a saved volume by copying each affected
file out, fixing its mode, and copying it back. `leanrea_disasm` now reports failure when the dump
contains an error instead of marking a permission denial as a successful analysis.

The left sidebar lists your saved analyses (searchable, renameable, with Markdown export) — click
one to continue where you left off. Containers and volumes are kept across server restarts; on
boot, REVA reconnects MCP to every container that is still running. The user menu has
**Upgrade sandbox REA** to recreate that session's MCP container with the latest REA binary.

Refreshing restores the selected session and reconnects to its active job. Server restarts mark
unfinished jobs **interrupted** with a retry action; completed outcomes are retained (up to 20
job summaries per session). Cancelling or deleting aborts the AI request; deletion prevents late
results from recreating the session. A tool already executing may finish its current operation.

**Regenerate** preserves the old answer while working and adds a selectable version on success.
Every answer retains its actual model, usage, tool arguments, timings and bounded tool output.
**View evidence** citations open that exact output. A finding can be saved from evidence as a
hypothesis or explicitly verified by the user; the latest 30 findings are available to future
questions. User verification is an annotation, not an automatic proof of correctness.

Findings are mapped to MITRE ATT&CK Enterprise techniques automatically on save and can be
tagged in bulk from the **MITRE** workspace tab. Asking in chat to **map to MITRE** tags any
untagged findings and saves each mapped technique row from the answer as a finding with its
ATT&CK ID, so the result appears in the findings list and MITRE matrix.

Markdown answers support headings, nested lists, tables, links, quotes and fenced code with
copy/highlighting. HTML is sanitized, and remote images are blocked. CSS, Markdown dependencies
and highlighting load locally. On mobile, session actions and Appearance are in the account menu.

Audit and egress logs rotate at 5 MB with three backups; log viewing reads bounded tails.

Admin → **Global model** tab can enable limits:
- **max sessions per user**
- **max total sessions**

It can also enable **Auto-stop idle sandboxes** with an idle timeout in minutes (default 30).
When a session has been inactive for that long, REVA stops its containers (keeping the volume,
analysis, and chat). Clicking the session in the sidebar or sending a new question restarts the
containers and reconnects MCP automatically. The header **Stop Sandbox** button does the same
thing manually.

When a limit is reached, new uploads are rejected with `409` until an old session is deleted or an
admin raises the limit. Deleting a session removes its containers and volume.

- assign per-user policies:
  - `inherit` — global model, locked
  - `forced` — one specific model, locked to that user unless **own key** is enabled
  - `allowed` — user picks from a checklist of models already added under **AI models**
  - `own key` — enabled by default for regular users; lets that user supply a custom endpoint/key from **My model provider**. Uncheck it to disable personal providers for that account.

Each user only sees their own sandbox sessions; the admin can see all. The server re-validates
the model on every question, so a user cannot override a locked model by sending a custom
`llmConfig`.

## How a question is answered

1. The model receives the analysis digest (format, arch, mitigations, functions, audit…)
   and the live MCP tool schemas.
2. It decides which REA tool to call, e.g. `decompile_function {"symbol":"main"}`.
3. The server executes that tool inside `reva-mcp-<id>` via MCP and returns the result.
4. The model works toward the requested deliverable: inspect, act, check, and revise. Tools remain
   available for up to 128 analysis turns and 128 tool calls by default. Failed calls receive
   corrective feedback; repeated identical results trigger a request to change approach. Continued
   repetition stops the run with an explicit incomplete result and saved evidence. During long
   tool loops, periodic progress checkpoints ask for a draft and have the reviewer redirect
   stalled approaches before the turn budget runs out; follow-up questions also carry saved
   evidence from the previous answer so they continue instead of restarting inspections.
5. A separate model call checks each proposed answer against the original request, recent conversation,
   analysis context, and tool evidence. It can accept the answer, identify a concrete blocker, or send
   specific missing work back into the loop (up to 6 review calls). Passwords/solutions need a concrete
   candidate and verification; requested artifacts need creation, checking, and a download link.
   An invalid review or an exhausted budget produces an explicit incomplete answer. The review is
   a model assessment, not a guarantee of correctness. Completion status and review diagnostics are
   saved with the answer, and review token usage is included in totals. Provider failures still need
   a working model or configured fallback.
6. The green loading dot and elapsed timer open a live **analysis progress** panel automatically.
   It shows public progress summaries, tool checks, results, and verification updates while work runs.
   Providers with streaming support also stream their thinking text into the AI thinking row, so you
   can see the model reasoning live; the latest line is also shown next to the header while it works.
   Partial tool arguments stay hidden until the call is complete. Other providers show request status
   and periodic waiting updates, and record any thinking text they return in the same row. You can
   collapse or reopen the panel at any time; the completed answer keeps its progress history
   collapsed under **Analysis progress**.
7. Open **Goals** under Export and above Files to add a checklist for the conversation.
   Add, edit, or remove goals; they are saved with the conversation. Checkboxes display
   REVA's verified completion status and cannot be toggled by users.
   Active goals guide every new request. Choose **Run goals** to start working through the
   checklist directly. REVA works through goals in order, verifying and checking off each
   one against the answer and evidence before moving to the next. Status updates live
   during analysis. Unfinished or blocked goals stay open, and
   verified goals appear in the saved analysis progress. Goal editing pauses during analysis.

Server environment variables `REVA_AGENT_MAX_TURNS`, `REVA_AGENT_MAX_TOOL_CALLS`, and
`REVA_AGENT_MAX_REVIEWS` configure these budgets (maximums: 384, 384, and 12). They apply across
fallback models within one question, so switching providers does not reset the budget. Review calls
are separate from analysis turns. Stop still cancels the active request; intermediate drafts do not
replace saved answers.

## API

Remote applications authenticate with personal Bearer tokens from **User menu →
API access**. Tokens expire, can be revoked, and retain the user's ownership,
model policy and sandbox limits. See [the remote API documentation](docs/API.md)
for setup, uploads, asynchronous jobs/streams, downloads, errors and working examples.
The document is also available at authenticated `GET /api/docs` in the app.

Admins can set **Max online sandboxes** when creating or editing a user. It
limits simultaneous running/starting sandboxes; stopped analyses keep their files
and history without using a slot. `0` means unlimited. The cap applies to creation,
resume and automatic restarts from chat/tools, independently of saved-session limits.

- `POST /api/sessions` — multipart `file` → creates sandbox + analyzer + analysis
- `GET /api/sessions/:id` — session, analysis, live container status
- `GET /api/sessions/:id/sandbox` — container status only
- `POST /api/sessions/:id/ask` — synchronous `{ question, llmConfig }` → answer
- `POST /api/sessions/:id/ask/async` — starts a question, returns `jobId`
- `GET /api/sessions/:id/jobs/:jobId` — live process events + final answer
- `GET /api/sessions/:id/jobs/:jobId/stream` — SSE snapshot, stable event IDs, final outcome
- `POST /api/sessions/:id/jobs/:jobId/stop` — cancel the active request
- `POST /api/sessions/:id/regenerate` — regenerate `{ messageIndex, llmConfig }` without losing the prior answer
- `PATCH /api/sessions/:id/answers/:index/version` — select `{ version }`
- `GET /api/sessions/:id/evidence/:evidenceId` — saved tool evidence (ownership enforced)
- `POST /api/sessions/:id/findings` — save `{ text, evidenceId, status, severity, confidence, location, reproduction, cwe }`
- `GET /api/sessions/:id/findings/export?format=json|markdown|sarif` — export bounded session findings (JSON is the default); includes evidence references, not raw evidence contents
- `DELETE /api/sessions/:id/findings/:findingId` — remove a saved finding
- `POST /api/sessions/:id/tool` — `{ tool, args }` → raw MCP result
- `DELETE /api/sessions/:id` — stops MCP, removes containers and volume
- `POST /api/llm/models` — list models for the given endpoint
- `POST /api/llm/test` — verify key + model
- `GET /api/health`
