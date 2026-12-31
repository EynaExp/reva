<p align="center">
  <img src="docs/reva-logo-white.png#gh-dark-mode-only" alt="REVA" width="440" />
  <img src="docs/reva-logo-black.png#gh-light-mode-only" alt="REVA" width="440" />
</p>

<h1 align="center">REVA — Reverse Anything</h1>

<p align="center">
  A self-hosted reverse engineering workbench with an AI analyst, a per-file Docker sandbox and the REA MCP toolchain.
</p>

<p align="center"><sub><b>v1.2.3</b></sub></p>

Upload a binary, firmware, package, script or archive. REVA opens it in an isolated sandbox, runs real reverse-engineering tools against it, and lets an AI model drive those tools: decompile, disassemble, map functions, find xrefs, search strings, check protections, inspect crypto, uncover vulnerabilities, and keep the evidence and findings in one workspace.

## Screenshots

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/workbench.webp" alt="REVA workbench with chat, files and analysis" /><br /><sub><b>Workbench</b> — chat, files and live analysis.</sub></td>
    <td width="33%"><img src="docs/screenshots/inspector.webp" alt="Pseudocode and assembly in the workspace inspector" /><br /><sub><b>Inspector</b> — pseudocode, assembly and linked code.</sub></td>
    <td width="33%"><img src="docs/screenshots/graph.webp" alt="Call graph and function relationships" /><br /><sub><b>Graph</b> — callers, callees and control flow.</sub></td>
  </tr>
  <tr>
    <td width="33%"><img src="docs/screenshots/activity.webp" alt="Live thinking and tool activity" /><br /><sub><b>Activity</b> — thinking, tool calls and evidence.</sub></td>
    <td width="33%"><img src="docs/screenshots/entropy.webp" alt="Entropy graph from the uploaded bytes" /><br /><sub><b>Charts</b> — measured entropy and other data.</sub></td>
    <td width="33%"><img src="docs/screenshots/sign-in.webp" alt="REVA sign-in screen" /><br /><sub><b>Sign in</b> — a local admin account.</sub></td>
  </tr>
</table>

## What it can do

- **Analyse real files safely.** Single files, folders, or password-free ZIP/RAR packages. Every session gets its own Docker sandbox with no network and no host mount by default.
- **Reverse engineer with real tools.** REA MCP tools for binary sessions, functions, decompilation, disassembly, xrefs, strings, decryption, crypto, region classification, audits, SBOM, unpacking and emulation.
- **Use a CLI-style RE toolbox.** `leanrea_*` tools for inventory, checksec, strings, hex, disassembly, grep, ROPgadget, one_gadget, binwalk and entropy graphs.
- **Let an AI analyst do the work.** Tool calling, multi-step investigation, live reasoning and tool activity in the activity card, goal checking, evidence citations and honest uncertainty instead of guesses. A failed turn stays in the conversation with its logs and a retry action.
- **Explore in a workspace.** Pseudocode, assembly, hex/data, strings and functions; call graphs, control flow, coverage, bookmarks, rename suggestions and feature finding.
- **Keep findings and map them.** Save evidence-backed findings and map them to MITRE ATT&CK Enterprise techniques; export JSON, Markdown or SARIF.
- **Run guided goals.** Turn a task into a checklist the agent verifies with evidence before marking it complete.
- **Administer the instance.** Full-screen admin panel for users and model policies (including per-account personal providers), AI providers and models, agent skills, MCP servers, sandbox settings and the audit log.
- **Pick models quickly.** The header model picker is height-bounded and searchable when a provider exposes many models, and **Detect models** repairs a provider default that was renamed or retired.
- **Extend when needed.** Optional Zword decompiler, third-party MCP servers, and CTF images for web, crypto, Windows and Android work.

## Supported formats

Uploaded files are inspected automatically; the AI can also call the right inspector on demand.

| Platform | Formats | What REVA uses |
| --- | --- | --- |
| Linux / Unix | ELF (x86, x64, ARM, AArch64), shell scripts, raw binaries | REA ELF analysis, DWARF, `leanrea_checksec`, `leanrea_strings`, `leanrea_ropgadget` |
| Windows | PE / PE+ (`.exe`, `.dll`, `.sys`), .NET / CIL, MS-DOS MZ, PDB symbols, coredumps | REA PE analysis, `inspect_dotnet`, `inspect_dos`, `inspect_pdb`, `inspect_coredump` |
| macOS | Mach-O, DWARF, `.plist` | REA Mach-O analysis, `inspect_dwarf`, `inspect_plist` |
| Android / mobile | APK, DEX, Flutter, `resources.arsc`, AXML, `.plist` | `inspect_android`, `inspect_flutter`, `inspect_arsc`, `inspect_plist` |
| Web / JavaScript | `.js`, `.mjs`, `.cjs`, Electron ASAR, source maps, WebAssembly | `analyze_javascript`, `inspect_sourcemap`, `inspect_wasm` |
| Firmware / embedded | `.bin`, `.img`, SquashFS, firmware dumps | `analyze_firmware`, `leanrea_binwalk`, `leanrea_entropy`, entropy graphs |
| Artifacts / data | SQLite, PCAP / PCAPNG / HAR, GGUF, SafeTensors, Godot `.pck`, Java `.class` / `.jar` | `inspect_sqlite`, `inspect_capture`, `inspect_model_artifact`, `inspect_godot`, `inspect_java` |
| Packages | Password-free ZIP and RAR archives, folders, mixed multi-file packages | Archive extraction and per-file manifest, each file reaches the sandbox |

Anything unknown still gets generic REA analysis plus `leanrea_*` recon.

## Tools in the framework

| Layer | Tools | Purpose |
| --- | --- | --- |
| **REA MCP** (primary) | `open_binary`, `binary_session`, `list_functions`, `decompile_function`, `disasm_function`, `find_xrefs`, `search_strings`, `decrypt_strings`, `inspect_crypto`, `classify_regions`, `audit`, `run_rules`, `get_sbom`, `emulate`, `unpack` | Binary sessions, decompilation, disassembly, references, strings, crypto, audits, SBOM, emulation and unpacking |
| **Format inspectors** | `inspect_android`, `inspect_flutter`, `inspect_arsc`, `analyze_javascript`, `inspect_sourcemap`, `inspect_wasm`, `inspect_sqlite`, `inspect_capture`, `inspect_model_artifact`, `inspect_godot`, `inspect_plist`, `inspect_java`, `inspect_pdb`, `inspect_coredump`, `analyze_firmware`, `inspect_go`, `inspect_dotnet`, `inspect_dos`, `inspect_dwarf` | Format-aware analysis that runs automatically after upload |
| **leanrea CLI recon** | `leanrea_files`, `leanrea_inventory`, `leanrea_checksec`, `leanrea_strings`, `leanrea_xxd`, `leanrea_disasm`, `leanrea_grep`, `leanrea_ropgadget`, `leanrea_one_gadget`, `leanrea_binwalk`, `leanrea_entropy` | File inventory, protections, strings, bytes, disassembly, gadget search, binwalk and entropy graphs |
| **Zword** (optional) | `zword_inspect`, `zword_find_function`, `zword_decompile`, `zword_xrefs`, `zword_find_string` | Alternative decompiler offered on request or as a REA fallback; build with `npm run build:zword` |
| **Sandbox** (opt-in) | `sandbox_exec`, `sandbox_exec_start`, `sandbox_exec_poll`, `sandbox_exec_kill`, `sandbox_install`, `sandbox_share`, `sandbox_fetch`, `sandbox_diff`, `sandbox_ps`, `sandbox_kill`, `sandbox_ports` | Run gdb, radare2, pwntools, angr, build keygens, share artifacts |
| **Optional MCP servers** | radare2, MDB/gdb, CyberChef, Frida, Ghidra | Extra tools pulled on demand and merged into the model's tool list |

## How it works

```mermaid
flowchart LR
  U[User] -->|upload file, folder or archive| APP[REVA app]
  APP -->|create| SBX[Docker sandbox<br/>/workspace/input]
  APP -->|start| MCP[REA MCP container<br/>rea mcp]
  MCP -->|read| SBX
  SBX -->|bytes| MCP
  APP -->|tool calls| MCP
  AI[AI model] -->|plan and call tools| APP
  MCP -->|functions, decompilation, xrefs, strings, audit| APP
  APP -->|run commands| SANDBOX[Sandbox tools<br/>opt-in]
  SANDBOX -->|commands| SBX
  SBX -->|output| SANDBOX
  APP -->|answer, evidence, findings| U
```

Each session gets its own sandbox and MCP container. The model never touches the host: it sees the package through the sandbox and calls real tools on the real bytes.

## Quick start

Requires Docker with Compose v2.17+ and Bash.

Public repository:

```bash
curl -fsSL https://raw.githubusercontent.com/EynaExp/reva/master/install.sh | bash -s -- 8080
```

Private repository (sign in with `gh auth login` first):

```bash
gh api repos/EynaExp/reva/contents/install.sh -H 'Accept: application/vnd.github.raw' | bash -s -- 8080
```

Unattended install with a chosen admin password:

```bash
export ADMIN_PASSWORD='use-a-long-random-password'
curl -fsSL https://raw.githubusercontent.com/EynaExp/reva/master/install.sh | bash -s -- 8080
```

Then open `http://127.0.0.1:8080` and sign in as `admin`.

Without `ADMIN_PASSWORD`, read the generated password:

```bash
cd ~/reva
docker compose exec -T reva cat /app/data/bootstrap-admin-password
```

Add an AI provider under **Admin panel → AI models** to enable the conversational analyst. Without one, REVA still runs local REA analysis and deterministic tool routing. Regular users can also save their own private endpoint under **My model provider** when the account policy allows own keys; admins can disable that per account.

## Install packages

Prebuilt 1.2.3 packages are attached to the [v1.2.3 release](https://github.com/EynaExp/reva/releases/tag/v1.2.3).

**Linux (.deb)** — installs to `/opt/reva`, links `/usr/bin/reva` and adds the desktop client entry:

```bash
sudo apt install ./dist/reva_1.2.3_amd64.deb
reva web
```

If you used `dpkg -i`, run `sudo apt-get -f install` to resolve the declared Node.js 22.13+, GTK 3 and WebKit2GTK dependencies. Docker must be installed and running for sandbox analysis.

**Linux (tarball)** — installs under `~/.local` by default, or `PREFIX=/usr/local` with `sudo`:

```bash
tar -xzf dist/reva-1.2.3-linux-x86_64.tar.gz
bash reva-1.2.3-linux-x86_64/install.sh
```

**Windows (client zip)** — standalone desktop client; connect it to a REVA team server:

```powershell
Expand-Archive dist/reva-1.2.3-windows-x64.zip
.\reva-1.2.3-windows-x64\reva-client.exe
```

Keep `WebView2Loader.dll` beside `reva-client.exe` and install the Microsoft Edge WebView2 Runtime if it is missing.

## Run modes

REVA is one installable app with three modes:

```bash
npm start                    # reva web: web interface + team server
node bin/reva.js server      # team server for browsers and desktop clients
npm run client:build         # build the native client from a checkout
node bin/reva.js client      # native REVA Client window
npm run package:windows      # Windows x64 client zip (cross-build or native)
```

The native client opens a lightweight desktop window that displays the exact REVA web interface served by the team server. Its first screen signs in directly with the server address, username and password, then opens the workspace without showing the browser login or captcha. Tick **Save login on this computer** to store the login config privately, or use **Import config** / **Export config** (or `reva client --config <file>`) to move a JSON login config between machines. The browser login and captcha are unchanged. On Linux the client uses GTK 3 and WebKit2GTK 4.0/4.1 at runtime; on Windows it uses Microsoft Edge WebView2 (included with current Windows 10/11) and stores its config at `%APPDATA%\reva-client\config.json` (fallback `%USERPROFILE%\AppData\Roaming\reva-client\config.json`). On Linux `reva client` launches the window in the background and returns the shell prompt immediately; pass `--foreground` (or `--debug`) to keep it attached for development, and GTK/GDK warnings are suppressed. Page zoom uses the webview's native shortcuts: `Ctrl` `+`, `Ctrl` `-` and `Ctrl` `0` (or `Cmd` on macOS), with no extra client UI. Running from source or the Linux packages requires Node.js 22.13+; the Windows zip is a standalone client and connects to a team server.

`reva web` and `reva server` create the first admin account before accepting logins (interactive on a TTY, or via `--admin-password` / `ADMIN_PASSWORD`), and both serve the team API and web UI. `reva server` runs in the foreground; use `reva server start [options]` to launch it detached in the background and print its `Service ID`, team server address, data directory, account status and log path. `reva server status [id]` shows running background servers and `reva server stop [id]` stops one (the id may be omitted when only one is running). State and log files live under `$XDG_STATE_HOME/reva/services` / `~/.local/state/reva/services` (`%LOCALAPPDATA%\reva\services` on Windows) and can be overridden with `REVA_SERVER_STATE_DIR`. Team data defaults to `<app>/data` when that directory is writable, or to `$XDG_DATA_HOME/reva` (normally `~/.local/share/reva`) for read-only system installs. Build a Linux package containing the server, CLI and native client with `npm run package:linux`; it writes both a tarball and a `.deb` installer to `dist/`. Run `npm run package:windows` to build `dist/reva-<version>-windows-x64.zip` containing `reva-client.exe`, `WebView2Loader.dll` and documentation (cross-compile from Linux with Rust's `x86_64-pc-windows-gnu` target and MinGW-w64).

## Documentation

- [Full guide](docs/GUIDE.md)
- [Changelog — what's new in 1.2](CHANGELOG.md)
- [Remote API](docs/API.md)
- [Security review](docs/SECURITY-REVIEW.md)
- [Production UI audit](docs/PRODUCTION-UI-AUDIT.md)

## License

[MIT](LICENSE) © EynaExp

REVA is designed to run locally. Do not expose it directly to the internet; put it behind an HTTPS reverse proxy and remember that the Docker socket gives root-equivalent host access.
