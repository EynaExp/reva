# Changelog

## 1.2.3 — 2026-12-31

### Added

- **System tray for the desktop clients**: closing the Linux or Windows client window hides it in the system tray instead of quitting. The tray menu has **Open REVA** and **Quit REVA**; the Linux client uses StatusNotifierItem/AppIndicator when `libayatana-appindicator3` (or `libappindicator3`) is available, and Windows uses the notification area with left-click reopen and right-click menu. If no tray is available the close button quits normally.
- Includes the 1.2.2 fixes: native Save dialog for client downloads, long-analysis loop checkpoints, persistent sandbox package installs, and reliable stop/context recovery.

### Packages

- `reva-1.2.3-linux-x86_64.tar.gz` — full Linux app with `install.sh`
- `reva_1.2.3_amd64.deb` — Debian package (`/opt/reva`, desktop entry and icon)
- `reva-1.2.3-windows-x64.zip` — standalone Windows client + `WebView2Loader.dll`

## 1.2.2 — 2026-12-29

### Fixed

- **Native Save dialog for client downloads**: shared files, **Download all (.zip)** and exports open a file chooser starting in `~/Downloads` / `%USERPROFILE%\Downloads` with the suggested filename; saving writes the chosen path with overwrite confirmation and cancelling cancels the download.
- **Long analyses reach the deliverable**: 128-turn default budget, progress checkpoints with reviewer redirection, timing-insensitive loop detection, saved-evidence follow-ups, and `.NET` tool/library guidance.
- **Sandbox package installs persist**: `sandbox_install` installs pip/apt packages into the container filesystem so they survive idle sandbox restarts; Compose publishes the allowlist egress proxy on port 3128.
- **Reliable stop and context recovery**: stop retries across network disconnects and long conversations compact/retry within the model context window.

### Packages

- `reva-1.2.2-linux-x86_64.tar.gz` — full Linux app with `install.sh`
- `reva_1.2.2_amd64.deb` — Debian package (`/opt/reva`, desktop entry and icon)
- `reva-1.2.2-windows-x64.zip` — standalone Windows client + `WebView2Loader.dll`

## 1.2.1 — 2026-12-29

### Fixed

- **Client downloads open a native Save dialog**: clicking a shared file, **Download all (.zip)** or an export in the Linux or Windows desktop client opens a file chooser starting in `~/Downloads` / `%USERPROFILE%\Downloads` with the suggested filename. Choosing a folder and filename saves the file there (with overwrite confirmation), and cancelling cancels the download instead of silently saving or failing.
- **Long analyses stop looping and reach the deliverable**: the default analysis budget is now 128 turns (maximum 384), long tool loops get periodic progress checkpoints reviewed against the request with concrete redirection when an approach only produces minor variations, repeated identical results ignore volatile timing text, and follow-up questions carry saved evidence from the previous answer. `.NET` prompts point to `inspect_dotnet`/disassembly tools and existing libraries instead of hand-written metadata parsers.
- **Sandbox package installs work and persist**: `sandbox_install` now installs pip and apt packages into the container filesystem as root, so packages survive idle sandbox stop/start instead of being lost with the home tmpfs. Compose publishes REVA's allowlist egress proxy on port 3128 so sibling sandbox containers can reach it; install failures explain proxy reachability separately from disabled networking.
- **Stop analysis across network disconnects**: the Stop button keeps its cancellation intent when the `/stop` request fails due to a dropped connection, retries automatically with backoff and immediately on reconnect, and waits for the server to record `cancelled` before refreshing the UI. Transient failures while refreshing job state retry instead of removing the Stop button.
- **Context-window overflow no longer stops an answer**: long tool loops and long conversations are bounded with `REVA_LLM_CONTEXT_TOKENS` (default 30000). Older tool outputs are condensed iteratively into evidence references (`[evidence:ID]`) while full outputs stay in the saved session, assistant `tool_calls` stay paired with their `tool_call_id` results, and the current question is preserved. Provider context-length rejections condense the live conversation progressively and retry through smaller budgets until the model accepts it, so multi-turn analyses continue to a complete answer instead of failing mid-run. If even the minimum context cannot fit, the error explains how to adjust `REVA_LLM_CONTEXT_TOKENS`, shorten the question, or choose a larger-context model.

### Packages

- `reva-1.2.1-linux-x86_64.tar.gz` — full Linux app with `install.sh`
- `reva_1.2.1_amd64.deb` — Debian package (`/opt/reva`, desktop entry and icon)
- `reva-1.2.1-windows-x64.zip` — standalone Windows client + `WebView2Loader.dll`

## 1.2.0 — 2026-12-28

### Added

- **Windows desktop client**: a WebView2-based native shell that connects to the same REVA team server as the browser and Linux client. Includes direct sign-in without the browser captcha, config save / import / export, native file dialogs, `%USERPROFILE%\Downloads` handling, embedded icon, and `npm run package:windows` producing `dist/reva-<version>-windows-x64.zip` with `reva-client.exe` and `WebView2Loader.dll`.
- **Background team server controls**: `reva server start [options]`, `reva server status [id]` and `reva server stop [id]`. A started server gets a short service ID (or `--id`), runs detached, and writes state/log files under `$XDG_STATE_HOME/reva/services` / `%LOCALAPPDATA%\reva\services` (`REVA_SERVER_STATE_DIR` overrides it). The ready summary prints the Service ID, team server URL, data directory, account state and log path.
- **Personal model providers for regular users**: enabled by default with a one-time migration; admins can opt an account out with `allowOwnKey: false`. A configured personal endpoint bypasses forced/inherit model policies only when it has an actual `baseUrl` and `model`.
- **Live reasoning in the activity card**: streaming reasoning text and summaries appear in the AI thinking row while the model works, with a live preview in the header, plus saved steps after completion.
- **Searchable model picker**: the header model list is height-bounded and has a search box when a provider exposes many models.
- **Native client zoom**: `Ctrl` `+`, `Ctrl` `-` and `Ctrl` `0` (or `Cmd` on macOS) use the webview's native page zoom between 50% and 200%, with no extra client UI. Linux also detaches from the terminal and suppresses GTK/GDK warnings.
- **Changelog and updated documentation** covering all 1.2 features, build requirements and packages.

### Changed

- Version bumped to **1.2.0** across the Node app, Rust client, UI version display and packages.
- Model request timeouts are now idle-based: `REVA_LLM_IDLE_TIMEOUT_MS` (default 300000, `REVA_LLM_TIMEOUT_MS` accepted as the old name) resets on every streamed provider chunk, so thinking time does not count as a timeout. `REVA_LLM_MAX_TIMEOUT_MS` (default 30 minutes) caps a single request even while it keeps streaming.
- **Detect models** repairs a default model that the provider has renamed or retired; stale saved admin model selections fall back to the active server's current default.
- Linux packages bundle the sandbox runtime files and `bin/rea` analyzer so installed servers can build and start their own sandboxes.
- Admin panel readability improved in light mode.

### Fixed

- Failed chat turns no longer disappear: the question and a failed activity card stay in the conversation with the provider error, captured steps and a retry action.
- Expired sessions no longer paint a dead disabled personal-provider dialog over the sign-in screen.
- Browser layout assertions are stabilized against sub-pixel scrollbar differences and panel-open timing.
- Native client launches return the shell prompt immediately instead of holding the terminal or printing GTK cursor-theme warnings.

### Packages

- `reva-1.2.0-linux-x86_64.tar.gz` — full Linux app with `install.sh`
- `reva_1.2.0_amd64.deb` — Debian package (`/opt/reva`, desktop entry and icon)
- `reva-1.2.0-windows-x64.zip` — standalone Windows client + `WebView2Loader.dll`

Requires Docker for sandboxed analysis, Node.js 22.13+ for Linux packages, and the Microsoft Edge WebView2 Runtime for the Windows client.
