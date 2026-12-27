#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

#[cfg(not(windows))]
mod ffi;
#[cfg(windows)]
mod windows_client;

use std::env;
#[cfg(not(windows))]
use std::ffi::{CStr, CString};
use std::fs;
use std::io::Write;
#[cfg(not(windows))]
use std::os::raw::{c_char, c_int, c_void};
use std::path::{Path, PathBuf};
#[cfg(not(windows))]
use std::process::Command;
#[cfg(not(windows))]
use std::ptr;
use std::time::Duration;

use serde_json::Value;

#[cfg(not(windows))]
use ffi::Api;

const DEFAULT_SERVER: &str = "http://127.0.0.1:3000";

// The desktop client signs in natively, so the web login and captcha view must
// never be visible inside the client window. showLogin() adds `is-entering` to
// the login panel whenever the web app falls back to the signed-out state.
const CLIENT_STYLE_SHEET: &str = r#"#loginView { display: none !important; }
#userMenu .reva-scale-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
#userMenu .reva-scale-item-value { margin-left: auto; opacity: .72; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; }
html.light #userMenu .reva-scale-item-value { opacity: .72; }
.reva-scale-overlay { position: fixed; inset: 0; z-index: 2147483000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(0,0,0,.55); backdrop-filter: blur(2px); -webkit-backdrop-filter: blur(2px); }
.reva-scale-overlay[hidden] { display: none; }
.reva-scale-panel { box-sizing: border-box; width: 340px; max-width: calc(100vw - 32px); padding: 20px; border: 1px solid #27272a; border-radius: 14px; background: #18181b; color: #e4e4e7; box-shadow: 0 24px 64px rgba(0,0,0,.55); }
.reva-scale-panel-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.reva-scale-panel-title { color: #f4f4f5; font-size: 13px; font-weight: 600; }
.reva-scale-close { width: 26px; height: 26px; border: 0; border-radius: 6px; background: transparent; color: #a1a1aa; font-size: 16px; line-height: 1; cursor: pointer; }
.reva-scale-close:hover { background: #27272a; color: #fafafa; }
.reva-scale-value-row { display: flex; align-items: baseline; justify-content: space-between; margin-bottom: 10px; }
.reva-scale-panel-value { color: #f4f4f5; font: 26px/1 ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; }
.reva-scale-hint { color: #71717a; font-size: 10px; }
.reva-scale-slider { width: 100%; margin: 0; accent-color: #34d399; cursor: pointer; }
.reva-scale-preview { display: flex; align-items: center; height: 46px; margin: 12px 0 0; padding: 0 10px; overflow: hidden; border: 1px solid #27272a; border-radius: 8px; background: #09090b; color: #d4d4d8; font-size: 12px; }
.reva-scale-preview-text { display: inline-block; transform-origin: left center; white-space: nowrap; }
.reva-scale-presets { display: flex; gap: 6px; margin-top: 14px; }
.reva-scale-preset { flex: 1; padding: 6px 0; border: 1px solid #3f3f46; border-radius: 6px; background: transparent; color: #d4d4d8; font: 10px ui-monospace, SFMono-Regular, Menlo, monospace; cursor: pointer; }
.reva-scale-preset:hover, .reva-scale-preset.is-active { border-color: #71717a; background: #27272a; color: #fff; }
.reva-scale-input-row { display: flex; align-items: center; gap: 8px; margin-top: 14px; }
.reva-scale-number { width: 100%; min-width: 0; box-sizing: border-box; padding: 6px 8px; border: 1px solid #27272a; border-radius: 6px; background: #09090b; color: #e4e4e7; font: 11px ui-monospace, SFMono-Regular, Menlo, monospace; }
.reva-scale-number:focus { outline: none; border-color: #52525b; }
.reva-scale-reset { flex: none; padding: 6px 10px; border: 1px solid #3f3f46; border-radius: 6px; background: transparent; color: #d4d4d8; font-size: 11px; cursor: pointer; }
.reva-scale-reset:hover { border-color: #71717a; color: #fafafa; }
.reva-scale-done { width: 100%; margin-top: 14px; padding: 8px; border: 0; border-radius: 8px; background: #e4e4e7; color: #09090b; font-size: 12px; font-weight: 600; cursor: pointer; }
.reva-scale-done:hover { background: #fff; }
html.light .reva-scale-overlay { background: rgba(24,24,27,.32); }
html.light .reva-scale-panel { background: #ffffff; border-color: #e4e4e7; color: #18181b; box-shadow: 0 24px 64px rgba(24,24,27,.22); }
html.light .reva-scale-panel-title { color: #18181b; }
html.light .reva-scale-close { color: #71717a; }
html.light .reva-scale-close:hover { background: #e4e4e7; color: #09090b; }
html.light .reva-scale-panel-value { color: #18181b; }
html.light .reva-scale-hint { color: #71717a; }
html.light .reva-scale-preview { background: #fafafa; border-color: #e4e4e7; color: #3f3f46; }
html.light .reva-scale-preset { border-color: #d4d4d8; color: #52525b; }
html.light .reva-scale-preset:hover, html.light .reva-scale-preset.is-active { border-color: #71717a; background: #e4e4e7; color: #09090b; }
html.light .reva-scale-number { background: #fff; border-color: #d4d4d8; color: #18181b; }
html.light .reva-scale-reset { border-color: #d4d4d8; color: #3f3f46; }
html.light .reva-scale-reset:hover { border-color: #71717a; color: #18181b; }
html.light .reva-scale-done { background: #18181b; color: #fff; }
"#;

const LOGIN_WATCH_SCRIPT: &str = r#"(function(){
  if (window.__revaClientLoginWatch) return;
  window.__revaClientLoginWatch = true;
  var marked = false;
  var check = function(){
    if (marked) return;
    var view = document.getElementById('loginView');
    if (!view || view.classList.contains('hidden')) return;
    var panel = view.querySelector('.login-panel');
    if (!panel || !panel.classList.contains('is-entering')) return;
    marked = true;
    document.title = 'REVA_SIGN_IN_REQUIRED';
  };
  var observe = function(){
    if (marked) return;
    if (document.documentElement) {
      new MutationObserver(check).observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['class'] });
      check();
    } else {
      document.addEventListener('DOMContentLoaded', observe, { once: true });
    }
  };
  observe();
})();"#;

// Client-only page scale control: a Scale group in the user menu plus
// Ctrl+plus / Ctrl- / Ctrl+0, wired to the native webview zoom level.
const CLIENT_SCALE_SCRIPT: &str = r#"(function(){
  if (window.__revaClientScale) return;
  window.__revaClientScale = true;
  var KEY = 'reva_client_scale';
  var MIN = 50, MAX = 200, STEP = 5;
  var PRESETS = [75, 100, 125, 150];
  var saved = 100, current = 100;
  try {
    var stored = parseInt(window.localStorage.getItem(KEY), 10);
    if (isFinite(stored) && stored >= MIN && stored <= MAX) { saved = stored; current = stored; }
  } catch (error) {}
  var clamp = function(value){ value = Math.round(Number(value)); if (!isFinite(value)) value = 100; return Math.min(MAX, Math.max(MIN, value)); };
  var percent = function(){ return current + '%'; };
  var send = function(){
    try {
      if (window.chrome && window.chrome.webview && typeof window.chrome.webview.postMessage === 'function') {
        window.chrome.webview.postMessage(JSON.stringify({ type: 'zoom', level: current / 100 }));
        return;
      }
    } catch (error) {}
    try {
      var previous = document.title;
      document.title = 'REVA_ZOOM:' + (current / 100);
      setTimeout(function(){ if (document.title.indexOf('REVA_ZOOM:') === 0) document.title = previous; }, 0);
    } catch (error) {}
  };
  var overlay, item, itemValue, panelValue, slider, number, previewText, presets = [];
  var syncInputs = function(){
    if (itemValue) itemValue.textContent = percent();
    if (panelValue) panelValue.textContent = percent();
    if (slider && Number(slider.value) !== current) slider.value = String(current);
    if (number && Number(number.value) !== current) number.value = String(current);
    if (previewText) previewText.style.transform = 'scale(' + (current / 100) + ')';
    presets.forEach(function(button){ button.classList.toggle('is-active', Number(button.dataset.scale) === current); });
  };
  var preview = function(value){ current = clamp(value); syncInputs(); };
  var commit = function(value){
    saved = clamp(value); current = saved;
    try { window.localStorage.setItem(KEY, String(saved)); } catch (error) {}
    send(); syncInputs();
  };
  var closePanel = function(){ if (overlay) overlay.hidden = true; if (item) item.setAttribute('aria-expanded', 'false'); };
  var openPanel = function(){
    if (!overlay) return;
    preview(saved);
    overlay.hidden = false;
    if (item) item.setAttribute('aria-expanded', 'true');
    if (slider) slider.focus();
  };
  var buildPanel = function(){
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.className = 'reva-scale-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Interface scale');
    overlay.addEventListener('click', function(event){ if (event.target === overlay) closePanel(); });
    var panel = document.createElement('div');
    panel.className = 'reva-scale-panel';
    var head = document.createElement('div');
    head.className = 'reva-scale-panel-head';
    var title = document.createElement('span');
    title.className = 'reva-scale-panel-title';
    title.textContent = 'Interface scale';
    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'reva-scale-close';
    close.title = 'Close';
    close.setAttribute('aria-label', 'Close scale panel');
    close.textContent = '×';
    close.addEventListener('click', closePanel);
    head.appendChild(title);
    head.appendChild(close);
    var valueRow = document.createElement('div');
    valueRow.className = 'reva-scale-value-row';
    panelValue = document.createElement('span');
    panelValue.className = 'reva-scale-panel-value';
    panelValue.textContent = percent();
    var hint = document.createElement('span');
    hint.className = 'reva-scale-hint';
    hint.textContent = 'Ctrl + / Ctrl - / Ctrl 0';
    valueRow.appendChild(panelValue);
    valueRow.appendChild(hint);
    slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'reva-scale-slider';
    slider.min = String(MIN);
    slider.max = String(MAX);
    slider.step = String(STEP);
    slider.value = String(current);
    slider.setAttribute('aria-label', 'Scale percentage');
    slider.addEventListener('input', function(){ preview(slider.value); });
    slider.addEventListener('change', function(){ commit(slider.value); });
    var previewBox = document.createElement('div');
    previewBox.className = 'reva-scale-preview';
    previewText = document.createElement('span');
    previewText.className = 'reva-scale-preview-text';
    previewText.textContent = 'REVA · Reverse Anything · 0x401010';
    previewBox.appendChild(previewText);
    var presetRow = document.createElement('div');
    presetRow.className = 'reva-scale-presets';
    PRESETS.forEach(function(value){
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'reva-scale-preset';
      button.dataset.scale = String(value);
      button.textContent = value + '%';
      button.addEventListener('mouseenter', function(){ preview(value); });
      button.addEventListener('mouseleave', function(){ preview(saved); });
      button.addEventListener('click', function(){ commit(value); });
      presets.push(button);
      presetRow.appendChild(button);
    });
    var inputRow = document.createElement('div');
    inputRow.className = 'reva-scale-input-row';
    number = document.createElement('input');
    number.type = 'number';
    number.className = 'reva-scale-number';
    number.min = String(MIN);
    number.max = String(MAX);
    number.step = String(STEP);
    number.value = String(current);
    number.setAttribute('aria-label', 'Scale percentage');
    number.addEventListener('input', function(){ preview(number.value); });
    number.addEventListener('change', function(){ commit(number.value); });
    number.addEventListener('keydown', function(event){ if (event.key === 'Enter') commit(number.value); });
    var reset = document.createElement('button');
    reset.type = 'button';
    reset.className = 'reva-scale-reset';
    reset.textContent = 'Reset';
    reset.addEventListener('click', function(){ commit(100); });
    inputRow.appendChild(number);
    inputRow.appendChild(reset);
    var done = document.createElement('button');
    done.type = 'button';
    done.className = 'reva-scale-done';
    done.textContent = 'Done';
    done.addEventListener('click', closePanel);
    panel.appendChild(head);
    panel.appendChild(valueRow);
    panel.appendChild(slider);
    panel.appendChild(previewBox);
    panel.appendChild(presetRow);
    panel.appendChild(inputRow);
    panel.appendChild(done);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
  };
  var install = function(){
    var menu = document.getElementById('userMenu');
    if (!menu || document.getElementById('revaScaleItem')) return;
    buildPanel();
    item = document.createElement('button');
    item.type = 'button';
    item.id = 'revaScaleItem';
    item.className = 'menu-item reva-scale-item';
    item.setAttribute('aria-haspopup', 'dialog');
    item.setAttribute('aria-expanded', 'false');
    var label = document.createElement('span');
    label.textContent = 'Scale';
    itemValue = document.createElement('span');
    itemValue.className = 'reva-scale-item-value';
    itemValue.textContent = percent();
    item.appendChild(label);
    item.appendChild(itemValue);
    item.addEventListener('click', function(event){
      event.preventDefault();
      event.stopPropagation();
      var open = overlay && !overlay.hidden;
      if (open) { closePanel(); return; }
      menu.classList.add('hidden');
      var menuBtn = document.getElementById('userMenuBtn');
      if (menuBtn) menuBtn.setAttribute('aria-expanded', 'false');
      openPanel();
    });
    var logout = document.getElementById('menuLogoutBtn');
    var separator = logout ? logout.previousElementSibling : null;
    if (separator && separator.classList && separator.classList.contains('border-t')) menu.insertBefore(item, separator);
    else menu.appendChild(item);
    syncInputs();
  };
  document.addEventListener('keydown', function(event){
    if (event.key === 'Escape') { closePanel(); return; }
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    var code = event.code || '';
    var key = event.key || '';
    if (code === 'NumpadAdd' || key === '+' || key === '=') { event.preventDefault(); event.stopPropagation(); commit((saved || 100) + 10); }
    else if (code === 'NumpadSubtract' || key === '-' || key === '_') { event.preventDefault(); event.stopPropagation(); commit((saved || 100) - 10); }
    else if (code === 'Numpad0' || key === '0') { event.preventDefault(); event.stopPropagation(); commit(100); }
  }, true);
  window.addEventListener('resize', function(){ if (overlay && !overlay.hidden) syncInputs(); });
  var observer = new MutationObserver(function(){ install(); });
  if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true });
  install();
  setTimeout(function(){ commit(current); }, 50);
})();
"#;

#[derive(Debug, Default, PartialEq, Eq)]
struct CliOptions {
    server: Option<String>,
    config: Option<String>,
    debug: bool,
    foreground: bool,
    help: bool,
    version: bool,
}

fn usage(version: &str) -> String {
    format!(
        "REVA Client {version} — native desktop shell for REVA team servers\n\
         \n\
         Usage:\n\
         \x20 reva-client [options]\n\
         \n\
         Options:\n\
         \x20 --server <url>   Start with this server address\n\
         \x20 --config <file>  Import login config (server, username, password)\n\
         \x20 --debug          Enable webview developer tools\n\
         \x20 --foreground     Stay attached to this terminal\n\
         \x20 --help           Show this help\n\
         \x20 --version        Show the version\n\
         \n\
         The client signs in directly with a server address, username and\n\
         password, then opens the exact REVA web interface hosted by your team\n\
         server without showing the browser login or captcha screen. Tick\n\
         \"Save login on this computer\" to store the login config locally, or\n\
         use Import/Export to move a login config file from any folder.\n"
    )
}

fn parse_cli(args: &[String]) -> Result<CliOptions, String> {
    let mut options = CliOptions::default();
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        match arg.as_str() {
            "--help" | "-h" => options.help = true,
            "--version" | "-V" => options.version = true,
            "--debug" => options.debug = true,
            "--foreground" => options.foreground = true,
            "--server" | "-s" => {
                let value = args
                    .get(index + 1)
                    .ok_or_else(|| "Option --server needs a value.".to_string())?;
                if value.starts_with('-') {
                    return Err("Option --server needs a value.".to_string());
                }
                options.server = Some(value.clone());
                index += 1;
            }
            _ if arg.starts_with("--server=") => {
                let value = arg.trim_start_matches("--server=");
                if value.is_empty() {
                    return Err("Option --server needs a value.".to_string());
                }
                options.server = Some(value.to_string());
            }
            "--config" | "-c" => {
                let value = args
                    .get(index + 1)
                    .ok_or_else(|| "Option --config needs a value.".to_string())?;
                if value.starts_with('-') {
                    return Err("Option --config needs a value.".to_string());
                }
                options.config = Some(value.clone());
                index += 1;
            }
            _ if arg.starts_with("--config=") => {
                let value = arg.trim_start_matches("--config=");
                if value.is_empty() {
                    return Err("Option --config needs a value.".to_string());
                }
                options.config = Some(value.to_string());
            }
            _ if arg.starts_with('-') => {
                return Err(format!("Unknown option: {arg}"));
            }
            _ => {
                if options.server.is_some() {
                    return Err(format!("Unexpected argument: {arg}"));
                }
                options.server = Some(arg.clone());
            }
        }
        index += 1;
    }
    Ok(options)
}

fn validate_server_port(port: &str) -> Result<(), String> {
    if port.is_empty() || !port.chars().all(|c| c.is_ascii_digit()) {
        return Err("Server port must be a number from 1 to 65535.".to_string());
    }
    match port.parse::<u16>() {
        Ok(0) | Err(_) => Err("Server port must be a number from 1 to 65535.".to_string()),
        Ok(_) => Ok(()),
    }
}

fn validate_server_authority(authority: &str) -> Result<(), String> {
    if authority.is_empty() || authority.starts_with(':') {
        return Err("Server address is missing a host name.".to_string());
    }
    if authority.contains('@') {
        return Err("Server address must not include a username or password.".to_string());
    }
    if let Some(after_open) = authority.strip_prefix('[') {
        let end = after_open
            .find(']')
            .ok_or_else(|| "Server address has an invalid IPv6 host.".to_string())?;
        if end == 0 {
            return Err("Server address is missing a host name.".to_string());
        }
        let remainder = &after_open[end + 1..];
        if remainder.is_empty() {
            return Ok(());
        }
        let port = remainder
            .strip_prefix(':')
            .ok_or_else(|| "Server address has an invalid IPv6 host.".to_string())?;
        return validate_server_port(port);
    }
    if authority.contains('[') || authority.contains(']') {
        return Err("Server address has an invalid host.".to_string());
    }
    if authority.matches(':').count() > 1 {
        return Err("IPv6 server addresses must be wrapped in brackets.".to_string());
    }
    if let Some((host, port)) = authority.rsplit_once(':') {
        if host.is_empty() {
            return Err("Server address is missing a host name.".to_string());
        }
        validate_server_port(port)?;
    }
    Ok(())
}

fn url_origin(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let authority = rest.split('/').next().unwrap_or("");
    if scheme.is_empty() || authority.is_empty() {
        return None;
    }
    Some(format!(
        "{}://{}",
        scheme.to_ascii_lowercase(),
        authority.to_ascii_lowercase()
    ))
}

fn is_same_origin(base: &str, target: &str) -> bool {
    match (url_origin(base), url_origin(target)) {
        (Some(base), Some(target)) => base == target,
        _ => false,
    }
}

/// Accept host[:port], http://host:port and https://host:port, returning a
/// normalized base URL without a trailing slash.
fn normalize_server_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter a REVA server address, for example http://127.0.0.1:3000.".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Server address cannot contain spaces or control characters.".to_string());
    }
    if trimmed.contains('?') || trimmed.contains('#') {
        return Err("Server address should not include a query string or fragment.".to_string());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let (scheme, rest) = with_scheme
        .split_once("://")
        .ok_or_else(|| "Enter a server address like http://127.0.0.1:3000.".to_string())?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return Err("Only http:// and https:// server addresses are supported.".to_string());
    }
    let rest = rest.trim_end_matches('/');
    if rest.is_empty() {
        return Err("Enter a server address like http://127.0.0.1:3000.".to_string());
    }
    let authority = rest.split('/').next().unwrap_or("");
    validate_server_authority(authority)?;
    Ok(format!("{scheme}://{rest}"))
}

#[cfg(not(windows))]
fn config_path_from(xdg_config_home: Option<&str>, home: Option<&str>) -> Option<PathBuf> {
    if let Some(dir) = xdg_config_home.filter(|value| !value.trim().is_empty()) {
        return Some(PathBuf::from(dir).join("reva-client").join("config.json"));
    }
    home.filter(|value| !value.trim().is_empty())
        .map(|dir| PathBuf::from(dir).join(".config").join("reva-client").join("config.json"))
}

#[cfg(any(windows, test))]
fn windows_config_path_from(appdata: Option<&str>, home: Option<&str>) -> Option<PathBuf> {
    if let Some(dir) = appdata.filter(|value| !value.trim().is_empty()) {
        return Some(PathBuf::from(dir).join("reva-client").join("config.json"));
    }
    home.filter(|value| !value.trim().is_empty()).map(|dir| {
        PathBuf::from(dir)
            .join("AppData")
            .join("Roaming")
            .join("reva-client")
            .join("config.json")
    })
}

#[cfg(windows)]
fn config_path_from(appdata: Option<&str>, home: Option<&str>) -> Option<PathBuf> {
    windows_config_path_from(appdata, home)
}

fn config_file_path() -> Option<PathBuf> {
    if let Ok(custom) = env::var("REVA_CLIENT_CONFIG") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Some(PathBuf::from(trimmed));
        }
    }
    #[cfg(windows)]
    {
        let appdata = env::var("APPDATA").ok();
        let home = env::var("USERPROFILE").ok();
        config_path_from(appdata.as_deref(), home.as_deref())
    }
    #[cfg(not(windows))]
    {
        let xdg = env::var("XDG_CONFIG_HOME").ok();
        let home = env::var("HOME").ok();
        config_path_from(xdg.as_deref(), home.as_deref())
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct LoginConfig {
    server: String,
    username: String,
    password: String,
}

fn parse_login_config(raw: &str) -> Result<LoginConfig, String> {
    let value: Value = serde_json::from_str(raw)
        .map_err(|_| "Login config is not valid JSON.".to_string())?;
    let object = value
        .as_object()
        .ok_or_else(|| "Login config must be a JSON object.".to_string())?;
    let server_raw = object
        .get("server")
        .or_else(|| object.get("serverUrl"))
        .or_else(|| object.get("url"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    if server_raw.is_empty() {
        return Err("Login config is missing \"server\".".to_string());
    }
    let server = normalize_server_url(server_raw)?;
    let username = object
        .get("username")
        .or_else(|| object.get("user"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if username.is_empty() {
        return Err("Login config is missing \"username\".".to_string());
    }
    if username.len() > 100 {
        return Err("Login config username is too long.".to_string());
    }
    let password = object
        .get("password")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if password.len() > 1024 {
        return Err("Login config password is too long.".to_string());
    }
    Ok(LoginConfig {
        server,
        username,
        password,
    })
}

fn read_login_config(path: &Path) -> Result<LoginConfig, String> {
    let raw = fs::read_to_string(path)
        .map_err(|error| format!("Could not read login config {}: {error}", path.display()))?;
    parse_login_config(&raw)
}

fn serialize_login_config(config: &LoginConfig) -> String {
    let mut object = serde_json::Map::new();
    object.insert("server".to_string(), Value::String(config.server.clone()));
    object.insert(
        "username".to_string(),
        Value::String(config.username.clone()),
    );
    if !config.password.is_empty() {
        object.insert(
            "password".to_string(),
            Value::String(config.password.clone()),
        );
    }
    format!("{}\n", Value::Object(object))
}

fn write_private_file(path: &Path, content: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // Only tighten REVA's own config directory; exported files may be
            // written into a shared folder such as ~/Desktop.
            if parent.file_name().and_then(|name| name.to_str()) == Some("reva-client") {
                let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
            }
        }
    }
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(content.as_bytes())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    Ok(())
}

fn save_login_config(path: &Path, config: &LoginConfig) -> std::io::Result<()> {
    write_private_file(path, &serialize_login_config(config))
}

fn load_saved_login(path: &Path) -> Option<LoginConfig> {
    read_login_config(path).ok()
}

fn load_legacy_server(path: &Path) -> Option<String> {
    let legacy = path.parent()?.join("server");
    let raw = fs::read_to_string(legacy).ok()?;
    normalize_server_url(raw.trim()).ok()
}

fn login_request(base: &str, username: &str, password: &str) -> Result<String, String> {
    let url = format!("{base}/api/auth/client/login");
    let payload = serde_json::json!({
        "username": username,
        "password": password,
    })
    .to_string();
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(15))
        .timeout_write(Duration::from_secs(8))
        .build();
    match agent
        .post(&url)
        .set("Content-Type", "application/json")
        .send_string(&payload)
    {
        Ok(response) => {
            let body = response
                .into_string()
                .map_err(|_| "The server returned an unreadable sign-in response.".to_string())?;
            parse_login_response(&body)
        }
        Err(ureq::Error::Status(code, response)) => {
            let body = response.into_string().unwrap_or_default();
            if let Some(message) = extract_error_message(&body) {
                return Err(message);
            }
            Err(match code {
                404 => format!("The server at {base} does not look like a REVA server."),
                429 => "Too many sign-in attempts. Wait a minute and try again.".to_string(),
                500..=599 => format!("The server returned an error ({code}). Try again."),
                _ => format!("Sign-in failed ({code})."),
            })
        }
        Err(ureq::Error::Transport(_)) => Err(format!(
            "Could not reach the REVA server at {base}. Check the address and that the server is running."
        )),
    }
}

fn extract_error_message(body: &str) -> Option<String> {
    serde_json::from_str::<Value>(body)
        .ok()?
        .get("error")?
        .as_str()
        .map(|message| message.trim().to_string())
        .filter(|message| !message.is_empty())
}

fn parse_login_response(body: &str) -> Result<String, String> {
    let value: Value = serde_json::from_str(body)
        .map_err(|_| "The server returned an unexpected sign-in response.".to_string())?;
    if let Some(token) = value.get("token").and_then(Value::as_str) {
        if token.len() == 64 && token.chars().all(|c| c.is_ascii_hexdigit()) {
            return Ok(token.to_string());
        }
    }
    Err(extract_error_message(body).unwrap_or_else(|| "Sign-in failed.".to_string()))
}

fn cookie_domain(base: &str) -> String {
    let rest = base
        .split_once("://")
        .map(|(_, tail)| tail)
        .unwrap_or(base);
    let authority = rest.split('/').next().unwrap_or("");
    if let Some(inner) = authority.strip_prefix('[') {
        return inner
            .split_once(']')
            .map(|(host, _)| host.to_string())
            .unwrap_or_else(|| authority.to_string());
    }
    authority
        .rsplit_once(':')
        .map(|(host, _)| host.to_string())
        .unwrap_or_else(|| authority.to_string())
}

#[cfg(not(windows))]
fn file_dialog_folder(state: &AppState) -> Option<PathBuf> {
    if let Some(path) = &state.config_path {
        if let Some(parent) = path.parent() {
            if parent.is_dir() {
                return Some(parent.to_path_buf());
            }
        }
    }
    env::var("HOME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
}

#[cfg(not(windows))]
fn find_icon_path() -> Option<PathBuf> {
    if let Ok(custom) = env::var("REVA_CLIENT_ICON") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() && Path::new(trimmed).is_file() {
            return Some(PathBuf::from(trimmed));
        }
    }
    let mut candidates = Vec::new();
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            // Installed layout: <prefix>/bin/reva-client and <prefix>/share/reva-client.png.
            candidates.push(dir.join("../share/reva-client.png"));
            // Checkout layout: client/target/<profile>/reva-client plus client/assets.
            let assets = dir.join("../../assets/hicolor");
            for size in ["256x256", "512x512", "128x128", "64x64"] {
                candidates.push(assets.join(size).join("apps").join("reva-client.png"));
            }
        }
    }
    if let Ok(cwd) = env::current_dir() {
        candidates.push(cwd.join("client/assets/hicolor/256x256/apps/reva-client.png"));
    }
    let data_home = env::var("XDG_DATA_HOME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
        .or_else(|| {
            env::var("HOME")
                .ok()
                .filter(|value| !value.trim().is_empty())
                .map(|home| PathBuf::from(home).join(".local").join("share"))
        });
    if let Some(data) = data_home {
        candidates.push(data.join("icons/hicolor/512x512/apps/reva-client.png"));
        candidates.push(data.join("icons/hicolor/256x256/apps/reva-client.png"));
    }
    candidates.push(PathBuf::from(
        "/usr/share/icons/hicolor/256x256/apps/reva-client.png",
    ));
    candidates.into_iter().find(|path| path.is_file())
}

#[cfg(not(windows))]
fn downloads_dir() -> Option<PathBuf> {
    if let Ok(custom) = env::var("XDG_DOWNLOAD_DIR") {
        if !custom.trim().is_empty() {
            return Some(PathBuf::from(custom));
        }
    }
    env::var("HOME")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(|home| PathBuf::from(home).join("Downloads"))
}

#[cfg(windows)]
fn downloads_dir() -> Option<PathBuf> {
    if let Ok(custom) = env::var("REVA_CLIENT_DOWNLOADS_DIR") {
        if !custom.trim().is_empty() {
            return Some(PathBuf::from(custom));
        }
    }
    if let Ok(profile) = env::var("USERPROFILE") {
        if !profile.trim().is_empty() {
            return Some(PathBuf::from(profile).join("Downloads"));
        }
    }
    let drive = env::var("HOMEDRIVE").ok()?;
    let path = env::var("HOMEPATH").ok()?;
    let home = format!("{drive}{path}");
    if home.trim().is_empty() {
        None
    } else {
        Some(PathBuf::from(home).join("Downloads"))
    }
}

fn sanitize_download_name(suggested: &str) -> String {
    let name = Path::new(suggested)
        .file_name()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_default();
    let cleaned: String = name
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\')
        .collect();
    let cleaned = cleaned.trim().trim_matches('.').to_string();
    if cleaned.is_empty() {
        "reva-download".to_string()
    } else {
        cleaned
    }
}

fn download_path_in(dir: &Path, suggested: &str) -> PathBuf {
    let name = sanitize_download_name(suggested);
    let candidate = dir.join(&name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(&name);
    let stem = path
        .file_stem()
        .map(|value| value.to_string_lossy().into_owned())
        .unwrap_or_else(|| name.clone());
    let extension = path.extension().map(|value| value.to_string_lossy().into_owned());
    for index in 1..10_000 {
        let file_name = match &extension {
            Some(ext) if !ext.is_empty() => format!("{stem}-{index}.{ext}"),
            _ => format!("{stem}-{index}"),
        };
        let candidate = dir.join(file_name);
        if !candidate.exists() {
            return candidate;
        }
    }
    dir.join(format!("reva-download-{}", std::process::id()))
}

#[cfg(not(windows))]
fn cstr(value: &str) -> CString {
    CString::new(value.replace('\0', " "))
        .unwrap_or_else(|_| CString::new("").expect("empty C string cannot fail"))
}

#[cfg(not(windows))]
struct AppState {
    api: Api,
    window: *mut c_void,
    root: *mut c_void,
    connect_box: *mut c_void,
    server_entry: *mut c_void,
    username_entry: *mut c_void,
    password_entry: *mut c_void,
    remember_check: *mut c_void,
    error_label: *mut c_void,
    webview: *mut c_void,
    config_path: Option<PathBuf>,
    current_url: String,
    debug: bool,
    app_visible: bool,
}

struct Startup {
    server: String,
    username: String,
    password: String,
    remember: bool,
    auto_login: bool,
}

fn build_startup(
    saved: Option<LoginConfig>,
    legacy_server: Option<String>,
    imported: Option<LoginConfig>,
    cli_server: Option<String>,
) -> Startup {
    let mut startup = Startup {
        server: DEFAULT_SERVER.to_string(),
        username: String::new(),
        password: String::new(),
        remember: false,
        auto_login: false,
    };
    if let Some(config) = saved {
        startup.server = config.server;
        startup.username = config.username;
        startup.password = config.password;
        startup.remember = !startup.password.is_empty();
        startup.auto_login = !startup.password.is_empty();
    } else if let Some(server) = legacy_server {
        startup.server = server;
    }
    if let Some(config) = imported {
        startup.server = config.server;
        startup.username = config.username;
        startup.password = config.password;
        startup.remember = !startup.password.is_empty();
        startup.auto_login = !startup.password.is_empty();
    }
    if let Some(server) = cli_server {
        if server != startup.server {
            // Never send a password saved for one server to a different server.
            startup.password.clear();
            startup.auto_login = false;
            startup.remember = false;
        }
        startup.server = server;
    }
    startup
}

#[cfg(not(windows))]
struct CookieLoadData {
    state: *mut AppState,
    base: String,
}

#[cfg(not(windows))]
fn callback_ptr(function: *const ()) -> *const c_void {
    function as *const c_void
}

#[cfg(not(windows))]
unsafe fn connect_signal(
    api: &Api,
    instance: *mut c_void,
    signal: &[u8],
    callback: *const c_void,
    data: *mut c_void,
) {
    (api.g_signal_connect_data)(
        instance,
        signal.as_ptr() as *const c_char,
        callback,
        data,
        ptr::null_mut(),
        0,
    );
}

#[cfg(not(windows))]
unsafe fn set_error(state: &AppState, message: &str) {
    let text = cstr(message);
    (state.api.gtk_label_set_text)(state.error_label, text.as_ptr());
}

#[cfg(not(windows))]
unsafe fn entry_text(state: &AppState, entry: *mut c_void) -> String {
    let pointer = (state.api.gtk_entry_get_text)(entry);
    if pointer.is_null() {
        String::new()
    } else {
        CStr::from_ptr(pointer).to_string_lossy().into_owned()
    }
}

#[cfg(not(windows))]
unsafe fn ensure_webview(state_ptr: *mut AppState) -> *mut c_void {
    let state = &mut *state_ptr;
    if !state.webview.is_null() {
        return state.webview;
    }
    let webview = {
        let manager = (state.api.webkit_user_content_manager_new)();
        if manager.is_null() {
            (state.api.webkit_web_view_new)()
        } else {
            let css = cstr(CLIENT_STYLE_SHEET);
            // WebKitUserContentInjectedFrames: all frames (0).
            // WebKitUserStyleLevel: user stylesheet (0).
            let sheet = (state.api.webkit_user_style_sheet_new)(
                css.as_ptr(),
                0,
                0,
                ptr::null(),
                ptr::null(),
            );
            if !sheet.is_null() {
                (state.api.webkit_user_content_manager_add_style_sheet)(manager, sheet);
            }
            // The web view references the manager for its lifetime.
            (state.api.webkit_web_view_new_with_user_content_manager)(manager)
        }
    };
    let settings = (state.api.webkit_web_view_get_settings)(webview);
    if !settings.is_null() {
        // The web app has copy-to-clipboard buttons.
        (state.api.webkit_settings_set_javascript_can_access_clipboard)(settings, 1);
        if state.debug {
            (state.api.webkit_settings_set_enable_developer_extras)(settings, 1);
        }
    }
    (state.api.gtk_box_pack_start)(state.root, webview, 1, 1, 0);
    connect_signal(
        &state.api,
        webview,
        b"load-failed\0",
        callback_ptr(on_load_failed as *const ()),
        state_ptr as *mut c_void,
    );
    connect_signal(
        &state.api,
        webview,
        b"load-changed\0",
        callback_ptr(on_load_changed as *const ()),
        state_ptr as *mut c_void,
    );
    connect_signal(
        &state.api,
        webview,
        b"notify::title\0",
        callback_ptr(on_title_changed as *const ()),
        state_ptr as *mut c_void,
    );
    connect_signal(
        &state.api,
        webview,
        b"create\0",
        callback_ptr(on_create as *const ()),
        state_ptr as *mut c_void,
    );
    let context = (state.api.webkit_web_view_get_context)(webview);
    if !context.is_null() {
        connect_signal(
            &state.api,
            context,
            b"download-started\0",
            callback_ptr(on_download_started as *const ()),
            state_ptr as *mut c_void,
        );
    }
    state.webview = webview;
    webview
}

#[cfg(not(windows))]
unsafe fn show_connect_error(state_ptr: *mut AppState, message: &str) {
    let state = &mut *state_ptr;
    state.app_visible = false;
    if !state.webview.is_null() {
        (state.api.gtk_widget_hide)(state.webview);
    }
    (state.api.gtk_widget_show_all)(state.connect_box);
    (state.api.gtk_window_set_title)(state.window, cstr("REVA Client").as_ptr());
    (state.api.gtk_window_resize)(state.window, 560, 460);
    set_error(state, message);
    let prefill = if state.current_url.is_empty() {
        DEFAULT_SERVER.to_string()
    } else {
        state.current_url.clone()
    };
    let text = cstr(&prefill);
    (state.api.gtk_entry_set_text)(state.server_entry, text.as_ptr());
    let username = entry_text(state, state.username_entry);
    if username.trim().is_empty() {
        (state.api.gtk_widget_grab_focus)(state.username_entry);
    } else {
        (state.api.gtk_widget_grab_focus)(state.password_entry);
    }
}

#[cfg(not(windows))]
unsafe fn fill_login_fields(state_ptr: *mut AppState, config: &LoginConfig, remember: Option<bool>) {
    let state = &*state_ptr;
    let server = cstr(&config.server);
    (state.api.gtk_entry_set_text)(state.server_entry, server.as_ptr());
    let username = cstr(&config.username);
    (state.api.gtk_entry_set_text)(state.username_entry, username.as_ptr());
    let password = cstr(&config.password);
    (state.api.gtk_entry_set_text)(state.password_entry, password.as_ptr());
    if let Some(flag) = remember {
        (state.api.gtk_toggle_button_set_active)(state.remember_check, if flag { 1 } else { 0 });
    }
}

#[cfg(not(windows))]
unsafe fn load_authenticated_app(state_ptr: *mut AppState, base: &str, token: &str) {
    let state = &mut *state_ptr;
    state.current_url = base.to_string();
    let webview = ensure_webview(state_ptr);
    let host = cookie_domain(base);
    let name = cstr("reva_session");
    let value = cstr(token);
    let domain = cstr(&host);
    let path = cstr("/");
    let cookie = (state.api.soup_cookie_new)(
        name.as_ptr(),
        value.as_ptr(),
        domain.as_ptr(),
        path.as_ptr(),
        7 * 24 * 60 * 60,
    );
    if cookie.is_null() {
        show_connect_error(state_ptr, "Could not prepare the sign-in session.");
        return;
    }
    if base.starts_with("https://") {
        (state.api.soup_cookie_set_secure)(cookie, 1);
    }
    (state.api.soup_cookie_set_http_only)(cookie, 1);
    let context = (state.api.webkit_web_view_get_context)(webview);
    let manager = (state.api.webkit_web_context_get_cookie_manager)(context);
    if manager.is_null() {
        show_connect_error(state_ptr, "Could not prepare the sign-in session.");
        return;
    }
    let data = Box::into_raw(Box::new(CookieLoadData {
        state: state_ptr,
        base: base.to_string(),
    }));
    (state.api.webkit_cookie_manager_add_cookie)(
        manager,
        cookie,
        ptr::null_mut(),
        on_cookie_added,
        data as *mut c_void,
    );
}

#[cfg(not(windows))]
extern "C" fn on_cookie_added(
    cookie_manager: *mut c_void,
    result: *mut c_void,
    data: *mut c_void,
) {
    unsafe {
        let boxed = Box::from_raw(data as *mut CookieLoadData);
        let state_ptr = boxed.state;
        let state = &mut *state_ptr;
        let mut error: *mut c_void = ptr::null_mut();
        let ok = (state.api.webkit_cookie_manager_add_cookie_finish)(
            cookie_manager,
            result,
            &mut error,
        );
        if ok == 0 {
            show_connect_error(state_ptr, "Could not save the sign-in session. Try again.");
            return;
        }
        let webview = ensure_webview(state_ptr);
        (state.api.gtk_widget_hide)(state.connect_box);
        (state.api.gtk_widget_show)(webview);
        (state.api.gtk_window_set_title)(state.window, cstr("REVA").as_ptr());
        (state.api.gtk_window_resize)(state.window, 1280, 840);
        set_error(state, "");
        state.app_visible = true;
        let uri = cstr(&format!("{}/", boxed.base));
        (state.api.webkit_web_view_load_uri)(webview, uri.as_ptr());
    }
}

#[cfg(not(windows))]
unsafe fn perform_login(state_ptr: *mut AppState) {
    let (raw_server, username, password, remember) = {
        let state = &*state_ptr;
        (
            entry_text(state, state.server_entry),
            entry_text(state, state.username_entry).trim().to_string(),
            entry_text(state, state.password_entry),
            (state.api.gtk_toggle_button_get_active)(state.remember_check) != 0,
        )
    };
    let base = match normalize_server_url(&raw_server) {
        Ok(base) => base,
        Err(message) => {
            let state = &*state_ptr;
            set_error(state, &message);
            (state.api.gtk_widget_grab_focus)(state.server_entry);
            return;
        }
    };
    if username.is_empty() {
        let state = &*state_ptr;
        set_error(state, "Enter your username.");
        (state.api.gtk_widget_grab_focus)(state.username_entry);
        return;
    }
    if username.len() > 100 {
        let state = &*state_ptr;
        set_error(state, "Username is too long.");
        (state.api.gtk_widget_grab_focus)(state.username_entry);
        return;
    }
    if password.is_empty() {
        let state = &*state_ptr;
        set_error(state, "Enter your password.");
        (state.api.gtk_widget_grab_focus)(state.password_entry);
        return;
    }
    if password.len() > 1024 {
        let state = &*state_ptr;
        set_error(state, "Password is too long.");
        (state.api.gtk_widget_grab_focus)(state.password_entry);
        return;
    }
    {
        let state = &*state_ptr;
        set_error(state, "Signing in...");
    }
    match login_request(&base, &username, &password) {
        Err(message) => {
            let state = &*state_ptr;
            set_error(state, &message);
            (state.api.gtk_widget_grab_focus)(state.password_entry);
        }
        Ok(token) => {
            {
                let state = &*state_ptr;
                if let Some(path) = &state.config_path {
                    let saved = LoginConfig {
                        server: base.clone(),
                        username: username.clone(),
                        password: if remember {
                            password.clone()
                        } else {
                            String::new()
                        },
                    };
                    let _ = save_login_config(path, &saved);
                }
            }
            load_authenticated_app(state_ptr, &base, &token);
        }
    }
}

#[cfg(not(windows))]
extern "C" fn on_destroy(_widget: *mut c_void, data: *mut c_void) {
    unsafe {
        let state = &*(data as *mut AppState);
        (state.api.gtk_main_quit)();
    }
}

#[cfg(not(windows))]
extern "C" fn on_sign_in_clicked(_button: *mut c_void, data: *mut c_void) {
    unsafe { perform_login(data as *mut AppState) };
}

#[cfg(not(windows))]
extern "C" fn on_entry_activate(_entry: *mut c_void, data: *mut c_void) {
    unsafe { perform_login(data as *mut AppState) };
}

#[cfg(not(windows))]
unsafe fn choose_path(
    state_ptr: *mut AppState,
    title: &str,
    action: c_int,
    default_name: Option<&str>,
) -> Option<PathBuf> {
    let state = &*state_ptr;
    let title_c = cstr(title);
    let cancel = cstr("Cancel");
    let accept = cstr(if action == 1 { "Save" } else { "Open" });
    let dialog = (state.api.gtk_file_chooser_dialog_new)(
        title_c.as_ptr(),
        state.window,
        action,
        cancel.as_ptr(),
        -6 as c_int,
        accept.as_ptr(),
        -3 as c_int,
        ptr::null::<c_char>(),
    );
    if dialog.is_null() {
        return None;
    }
    if let Some(folder) = file_dialog_folder(state) {
        let folder_c = cstr(&folder.to_string_lossy());
        (state.api.gtk_file_chooser_set_current_folder)(dialog, folder_c.as_ptr());
    }
    if let Some(name) = default_name {
        let name_c = cstr(name);
        (state.api.gtk_file_chooser_set_current_name)(dialog, name_c.as_ptr());
    }
    if action == 1 {
        (state.api.gtk_file_chooser_set_do_overwrite_confirmation)(dialog, 1);
    }
    let response = (state.api.gtk_dialog_run)(dialog);
    let mut chosen = None;
    if response == -3 {
        let pointer = (state.api.gtk_file_chooser_get_filename)(dialog);
        if !pointer.is_null() {
            let path = CStr::from_ptr(pointer).to_string_lossy().into_owned();
            chosen = Some(PathBuf::from(path));
        }
    }
    (state.api.gtk_widget_destroy)(dialog);
    chosen
}

#[cfg(not(windows))]
extern "C" fn on_import_clicked(_button: *mut c_void, data: *mut c_void) {
    unsafe {
        let state_ptr = data as *mut AppState;
        let Some(path) = choose_path(state_ptr, "Import REVA login config", 0, None) else {
            return;
        };
        match read_login_config(&path) {
            Ok(config) => {
                let has_password = !config.password.is_empty();
                fill_login_fields(state_ptr, &config, None);
                set_error(&*state_ptr, "");
                if has_password {
                    perform_login(state_ptr);
                } else {
                    let state = &*state_ptr;
                    set_error(state, "Login config loaded. Enter the password to sign in.");
                    (state.api.gtk_widget_grab_focus)(state.password_entry);
                }
            }
            Err(message) => set_error(&*state_ptr, &message),
        }
    }
}

#[cfg(not(windows))]
extern "C" fn on_export_clicked(_button: *mut c_void, data: *mut c_void) {
    unsafe {
        let state_ptr = data as *mut AppState;
        let (raw_server, username, password) = {
            let state = &*state_ptr;
            (
                entry_text(state, state.server_entry),
                entry_text(state, state.username_entry).trim().to_string(),
                entry_text(state, state.password_entry),
            )
        };
        let base = match normalize_server_url(&raw_server) {
            Ok(base) => base,
            Err(message) => {
                let state = &*state_ptr;
                set_error(state, &message);
                (state.api.gtk_widget_grab_focus)(state.server_entry);
                return;
            }
        };
        if username.is_empty() {
            let state = &*state_ptr;
            set_error(state, "Enter a username before exporting a login config.");
            (state.api.gtk_widget_grab_focus)(state.username_entry);
            return;
        }
        let Some(path) = choose_path(
            state_ptr,
            "Export REVA login config",
            1,
            Some("reva-login.json"),
        ) else {
            return;
        };
        let config = LoginConfig {
            server: base,
            username,
            password,
        };
        match save_login_config(&path, &config) {
            Ok(()) => set_error(
                &*state_ptr,
                &format!("Saved login config to {}", path.display()),
            ),
            Err(error) => set_error(
                &*state_ptr,
                &format!("Could not save login config: {error}"),
            ),
        }
    }
}

#[cfg(not(windows))]
extern "C" fn on_load_changed(webview: *mut c_void, load_event: c_int, data: *mut c_void) {
    if load_event != 3 {
        return;
    }
    unsafe {
        let state = &*(data as *mut AppState);
        let script = cstr(LOGIN_WATCH_SCRIPT);
        (state.api.webkit_web_view_run_javascript)(
            webview,
            script.as_ptr(),
            ptr::null_mut(),
            None,
            ptr::null_mut(),
        );
        let scale = cstr(CLIENT_SCALE_SCRIPT);
        (state.api.webkit_web_view_run_javascript)(
            webview,
            scale.as_ptr(),
            ptr::null_mut(),
            None,
            ptr::null_mut(),
        );
    }
}

#[cfg(not(windows))]
extern "C" fn on_title_changed(
    webview: *mut c_void,
    _parameter: *mut c_void,
    data: *mut c_void,
) {
    unsafe {
        let state = &*(data as *mut AppState);
        let title = {
            let pointer = (state.api.webkit_web_view_get_title)(webview);
            if pointer.is_null() {
                String::new()
            } else {
                CStr::from_ptr(pointer).to_string_lossy().into_owned()
            }
        };
        if let Some(raw) = title.strip_prefix("REVA_ZOOM:") {
            if let Ok(level) = raw.parse::<f64>() {
                (state.api.webkit_web_view_set_zoom_level)(webview, level.clamp(0.5, 2.0));
            }
            return;
        }
        if state.app_visible && title == "REVA_SIGN_IN_REQUIRED" {
            show_connect_error(
                data as *mut AppState,
                "Your session ended. Sign in again.",
            );
            let state = &mut *(data as *mut AppState);
            let empty = cstr("");
            (state.api.gtk_entry_set_text)(state.password_entry, empty.as_ptr());
            (state.api.gtk_widget_grab_focus)(state.password_entry);
        }
    }
}

#[cfg(not(windows))]
extern "C" fn on_load_failed(
    _webview: *mut c_void,
    _load_event: c_int,
    failing_uri: *const c_char,
    _error: *mut c_void,
    data: *mut c_void,
) -> c_int {
    let uri = if failing_uri.is_null() {
        String::new()
    } else {
        unsafe { CStr::from_ptr(failing_uri) }
            .to_string_lossy()
            .into_owned()
    };
    let message = if uri.is_empty() {
        "Could not reach the REVA server. Check the address and that the server is running."
            .to_string()
    } else {
        format!(
            "Could not reach the REVA server at {uri}. Check the address and that the server is running."
        )
    };
    unsafe { show_connect_error(data as *mut AppState, &message) };
    1
}

#[cfg(not(windows))]
extern "C" fn on_create(
    _webview: *mut c_void,
    navigation_action: *mut c_void,
    data: *mut c_void,
) -> *mut c_void {
    unsafe {
        let state = &*(data as *mut AppState);
        if navigation_action.is_null() {
            return ptr::null_mut();
        }
        let request = (state.api.webkit_navigation_action_get_request)(navigation_action);
        if request.is_null() {
            return ptr::null_mut();
        }
        let uri_pointer = (state.api.webkit_uri_request_get_uri)(request);
        if uri_pointer.is_null() {
            return ptr::null_mut();
        }
        let uri = CStr::from_ptr(uri_pointer).to_string_lossy().into_owned();
        if is_same_origin(&state.current_url, &uri) {
            // Same-origin pages such as the API documentation need the team
            // server session cookie, so show them in a REVA window instead of
            // handing them to an unauthenticated external browser.
            let webview = (state.api.webkit_web_view_new)();
            let window = (state.api.gtk_window_new)(0);
            let title = cstr("REVA");
            (state.api.gtk_window_set_title)(window, title.as_ptr());
            (state.api.gtk_window_set_default_size)(window, 980, 720);
            (state.api.gtk_container_add)(window, webview);
            (state.api.gtk_widget_show_all)(window);
            let target = cstr(&uri);
            (state.api.webkit_web_view_load_uri)(webview, target.as_ptr());
            return webview;
        }
        if uri.starts_with("http://") || uri.starts_with("https://") {
            let _ = Command::new("xdg-open").arg(uri).spawn();
        }
    }
    ptr::null_mut()
}

#[cfg(not(windows))]
extern "C" fn on_download_started(
    _context: *mut c_void,
    download: *mut c_void,
    data: *mut c_void,
) {
    unsafe {
        let state = &*(data as *mut AppState);
        connect_signal(
            &state.api,
            download,
            b"decide-destination\0",
            callback_ptr(on_decide_destination as *const ()),
            data,
        );
    }
}

#[cfg(not(windows))]
extern "C" fn on_decide_destination(
    download: *mut c_void,
    suggested_filename: *const c_char,
    data: *mut c_void,
) -> c_int {
    unsafe {
        let state = &*(data as *mut AppState);
        let suggested = if suggested_filename.is_null() {
            String::new()
        } else {
            CStr::from_ptr(suggested_filename)
                .to_string_lossy()
                .into_owned()
        };
        let Some(dir) = downloads_dir() else {
            return 0;
        };
        if fs::create_dir_all(&dir).is_err() {
            return 0;
        }
        let destination = download_path_in(&dir, &suggested);
        let destination_c = cstr(&destination.to_string_lossy());
        (state.api.webkit_download_set_destination)(download, destination_c.as_ptr());
        1
    }
}

#[cfg(not(windows))]
fn run_gui(
    api: Api,
    startup: Startup,
    debug: bool,
    config_path: Option<PathBuf>,
) -> Result<(), String> {
    let mut args = env::args()
        .map(|value| cstr(&value))
        .collect::<Vec<CString>>();
    let mut pointers = args
        .iter_mut()
        .map(|value| value.as_ptr() as *mut c_char)
        .collect::<Vec<*mut c_char>>();
    let mut argc = pointers.len() as c_int;
    pointers.push(ptr::null_mut());
    let mut argv = pointers.as_mut_ptr();
    let icon_path = find_icon_path();
    api.silence_gtk_logs();
    unsafe {
        (api.gtk_init)(&mut argc, &mut argv);
        if let Some(path) = icon_path {
            let icon = cstr(&path.to_string_lossy());
            (api.gtk_window_set_default_icon_from_file)(icon.as_ptr(), ptr::null_mut());
        }
    }

    let state = Box::into_raw(Box::new(AppState {
        api,
        window: ptr::null_mut(),
        root: ptr::null_mut(),
        connect_box: ptr::null_mut(),
        server_entry: ptr::null_mut(),
        username_entry: ptr::null_mut(),
        password_entry: ptr::null_mut(),
        remember_check: ptr::null_mut(),
        error_label: ptr::null_mut(),
        webview: ptr::null_mut(),
        config_path,
        current_url: String::new(),
        debug,
        app_visible: false,
    }));

    let result = unsafe {
        {
            let st = &mut *state;
            let window = (st.api.gtk_window_new)(0);
            st.window = window;
            let title = cstr("REVA Client");
            (st.api.gtk_window_set_title)(window, title.as_ptr());
            (st.api.gtk_window_set_default_size)(window, 620, 500);
            (st.api.gtk_window_set_position)(window, 1);
            connect_signal(
                &st.api,
                window,
                b"destroy\0",
                callback_ptr(on_destroy as *const ()),
                state as *mut c_void,
            );

            let root = (st.api.gtk_box_new)(1, 0);
            st.root = root;
            (st.api.gtk_container_add)(window, root);

            let connect_box = (st.api.gtk_box_new)(1, 10);
            st.connect_box = connect_box;
            (st.api.gtk_widget_set_margin_start)(connect_box, 28);
            (st.api.gtk_widget_set_margin_end)(connect_box, 28);
            (st.api.gtk_widget_set_margin_top)(connect_box, 28);
            (st.api.gtk_widget_set_margin_bottom)(connect_box, 28);
            (st.api.gtk_widget_set_halign)(connect_box, 3);
            (st.api.gtk_widget_set_valign)(connect_box, 3);
            (st.api.gtk_box_pack_start)(root, connect_box, 1, 1, 0);

            let heading = (st.api.gtk_label_new)(ptr::null());
            let heading_markup = cstr("<span size=\"x-large\" weight=\"bold\">REVA</span>");
            (st.api.gtk_label_set_markup)(heading, heading_markup.as_ptr());
            (st.api.gtk_box_pack_start)(connect_box, heading, 0, 0, 0);

            let subtitle = (st.api.gtk_label_new)(ptr::null());
            let subtitle_text = cstr("Sign in to your REVA team server");
            (st.api.gtk_label_set_text)(subtitle, subtitle_text.as_ptr());
            (st.api.gtk_box_pack_start)(connect_box, subtitle, 0, 0, 0);

            let address_label = (st.api.gtk_label_new)(ptr::null());
            let address_text = cstr("Server address");
            (st.api.gtk_label_set_text)(address_label, address_text.as_ptr());
            (st.api.gtk_label_set_xalign)(address_label, 0.0);
            (st.api.gtk_box_pack_start)(connect_box, address_label, 0, 0, 0);

            let server_entry = (st.api.gtk_entry_new)();
            st.server_entry = server_entry;
            (st.api.gtk_entry_set_width_chars)(server_entry, 42);
            let server_placeholder = cstr(DEFAULT_SERVER);
            (st.api.gtk_entry_set_placeholder_text)(server_entry, server_placeholder.as_ptr());
            connect_signal(
                &st.api,
                server_entry,
                b"activate\0",
                callback_ptr(on_entry_activate as *const ()),
                state as *mut c_void,
            );
            (st.api.gtk_box_pack_start)(connect_box, server_entry, 0, 1, 0);

            let username_label = (st.api.gtk_label_new)(ptr::null());
            let username_text = cstr("Username");
            (st.api.gtk_label_set_text)(username_label, username_text.as_ptr());
            (st.api.gtk_label_set_xalign)(username_label, 0.0);
            (st.api.gtk_box_pack_start)(connect_box, username_label, 0, 0, 0);

            let username_entry = (st.api.gtk_entry_new)();
            st.username_entry = username_entry;
            (st.api.gtk_entry_set_width_chars)(username_entry, 42);
            let username_placeholder = cstr("username");
            (st.api.gtk_entry_set_placeholder_text)(username_entry, username_placeholder.as_ptr());
            connect_signal(
                &st.api,
                username_entry,
                b"activate\0",
                callback_ptr(on_entry_activate as *const ()),
                state as *mut c_void,
            );
            (st.api.gtk_box_pack_start)(connect_box, username_entry, 0, 1, 0);

            let password_label = (st.api.gtk_label_new)(ptr::null());
            let password_text = cstr("Password");
            (st.api.gtk_label_set_text)(password_label, password_text.as_ptr());
            (st.api.gtk_label_set_xalign)(password_label, 0.0);
            (st.api.gtk_box_pack_start)(connect_box, password_label, 0, 0, 0);

            let password_entry = (st.api.gtk_entry_new)();
            st.password_entry = password_entry;
            (st.api.gtk_entry_set_width_chars)(password_entry, 42);
            (st.api.gtk_entry_set_visibility)(password_entry, 0);
            let password_placeholder = cstr("Password");
            (st.api.gtk_entry_set_placeholder_text)(password_entry, password_placeholder.as_ptr());
            connect_signal(
                &st.api,
                password_entry,
                b"activate\0",
                callback_ptr(on_entry_activate as *const ()),
                state as *mut c_void,
            );
            (st.api.gtk_box_pack_start)(connect_box, password_entry, 0, 1, 0);

            let remember_text = cstr("Save login on this computer");
            let remember_check = (st.api.gtk_check_button_new_with_label)(remember_text.as_ptr());
            st.remember_check = remember_check;
            (st.api.gtk_box_pack_start)(connect_box, remember_check, 0, 0, 0);

            let hint = (st.api.gtk_label_new)(ptr::null());
            let hint_text = cstr(
                "When ticked, stores your password in your private config file (owner-only access).",
            );
            (st.api.gtk_label_set_text)(hint, hint_text.as_ptr());
            (st.api.gtk_label_set_xalign)(hint, 0.0);
            (st.api.gtk_label_set_line_wrap)(hint, 1);
            (st.api.gtk_box_pack_start)(connect_box, hint, 0, 0, 0);

            let action_row = (st.api.gtk_box_new)(0, 8);
            (st.api.gtk_box_pack_start)(connect_box, action_row, 0, 0, 0);

            let sign_in_text = cstr("Sign in");
            let sign_in = (st.api.gtk_button_new_with_label)(sign_in_text.as_ptr());
            connect_signal(
                &st.api,
                sign_in,
                b"clicked\0",
                callback_ptr(on_sign_in_clicked as *const ()),
                state as *mut c_void,
            );
            (st.api.gtk_box_pack_start)(action_row, sign_in, 0, 1, 0);

            let import_text = cstr("Import config...");
            let import_button = (st.api.gtk_button_new_with_label)(import_text.as_ptr());
            connect_signal(
                &st.api,
                import_button,
                b"clicked\0",
                callback_ptr(on_import_clicked as *const ()),
                state as *mut c_void,
            );
            (st.api.gtk_box_pack_start)(action_row, import_button, 0, 1, 0);

            let export_text = cstr("Export config...");
            let export_button = (st.api.gtk_button_new_with_label)(export_text.as_ptr());
            connect_signal(
                &st.api,
                export_button,
                b"clicked\0",
                callback_ptr(on_export_clicked as *const ()),
                state as *mut c_void,
            );
            (st.api.gtk_box_pack_start)(action_row, export_button, 0, 1, 0);

            let error_label = (st.api.gtk_label_new)(ptr::null());
            st.error_label = error_label;
            (st.api.gtk_label_set_xalign)(error_label, 0.0);
            (st.api.gtk_label_set_line_wrap)(error_label, 1);
            (st.api.gtk_box_pack_start)(connect_box, error_label, 0, 0, 0);

            (st.api.gtk_widget_show_all)(window);
        }

        let initial = LoginConfig {
            server: startup.server.clone(),
            username: startup.username.clone(),
            password: startup.password.clone(),
        };
        fill_login_fields(state, &initial, Some(startup.remember));
        if startup.auto_login {
            perform_login(state);
        } else {
            let st = &*state;
            if entry_text(st, st.server_entry).trim().is_empty() {
                (st.api.gtk_widget_grab_focus)(st.server_entry);
            } else if entry_text(st, st.username_entry).trim().is_empty() {
                (st.api.gtk_widget_grab_focus)(st.username_entry);
            } else {
                (st.api.gtk_widget_grab_focus)(st.password_entry);
            }
        }
        ((*state).api.gtk_main)();
        Ok(())
    };

    unsafe {
        drop(Box::from_raw(state));
    }
    result
}

/// Detach from the launching terminal so the GUI keeps running in the
/// background and the shell prompt returns immediately.
#[cfg(not(windows))]
fn detach_terminal() -> Result<(), String> {
    use std::os::unix::io::AsRawFd;
    unsafe {
        let pid = libc::fork();
        if pid < 0 {
            return Err(format!(
                "Could not start in the background: {}",
                std::io::Error::last_os_error()
            ));
        }
        if pid > 0 {
            libc::_exit(0);
        }
        libc::setsid();
        let devnull = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open("/dev/null")
            .map_err(|error| format!("Could not open /dev/null: {error}"))?;
        let fd = devnull.as_raw_fd();
        libc::dup2(fd, libc::STDIN_FILENO);
        libc::dup2(fd, libc::STDOUT_FILENO);
        libc::dup2(fd, libc::STDERR_FILENO);
    }
    Ok(())
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let options = match parse_cli(&args) {
        Ok(options) => options,
        Err(error) => {
            eprintln!("Error: {error}\nRun \"reva-client --help\" for usage.");
            std::process::exit(2);
        }
    };
    if options.version {
        println!("{}", env!("CARGO_PKG_VERSION"));
        return;
    }
    if options.help {
        println!("{}", usage(env!("CARGO_PKG_VERSION")));
        return;
    }

    let cli_server = match options.server.as_deref() {
        Some(raw) => match normalize_server_url(raw) {
            Ok(url) => Some(url),
            Err(error) => {
                eprintln!("Error: {error}");
                std::process::exit(2);
            }
        },
        None => None,
    };

    let imported = match options.config.as_deref() {
        Some(path) => match read_login_config(Path::new(path)) {
            Ok(config) => Some(config),
            Err(error) => {
                eprintln!("Error: {error}");
                std::process::exit(2);
            }
        },
        None => None,
    };

    let config_path = config_file_path();
    let saved = config_path.as_deref().and_then(load_saved_login);
    let legacy_server = if saved.is_none() {
        config_path.as_deref().and_then(load_legacy_server)
    } else {
        None
    };
    let startup = build_startup(saved, legacy_server, imported, cli_server);

    #[cfg(windows)]
    {
        if let Err(error) = windows_client::run(startup, options.debug, config_path) {
            eprintln!("Error: {error}");
            windows_client::show_fatal_error(&error);
            std::process::exit(1);
        }
    }
    #[cfg(not(windows))]
    {
        let api = match Api::load() {
            Ok(api) => api,
            Err(error) => {
                eprintln!("Error: {error}");
                std::process::exit(1);
            }
        };
        let foreground = options.foreground || env::var("REVA_CLIENT_FOREGROUND").is_ok();
        if !options.debug && !foreground {
            if let Err(error) = detach_terminal() {
                eprintln!("Error: {error}");
                std::process::exit(1);
            }
        }
        if let Err(error) = run_gui(api, startup, options.debug, config_path) {
            eprintln!("Error: {error}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_server_addresses() {
        assert_eq!(
            normalize_server_url("127.0.0.1:3000").unwrap(),
            "http://127.0.0.1:3000"
        );
        assert_eq!(
            normalize_server_url(" https://team.example/ ").unwrap(),
            "https://team.example"
        );
        assert_eq!(
            normalize_server_url("HTTP://[::1]:8080/").unwrap(),
            "http://[::1]:8080"
        );
        assert_eq!(
            normalize_server_url("http://host:3000/reva/").unwrap(),
            "http://host:3000/reva"
        );
        assert!(normalize_server_url("").is_err());
        assert!(normalize_server_url("ftp://host").is_err());
        assert!(normalize_server_url("http://").is_err());
        assert!(normalize_server_url("http://host with space").is_err());
        assert!(normalize_server_url("http://host?x=1").is_err());
        assert!(normalize_server_url("http://host:0").is_err());
        assert!(normalize_server_url("http://host:70000").is_err());
        assert!(normalize_server_url("http://host:abc").is_err());
        assert!(normalize_server_url("http://host:3000:4000").is_err());
        assert!(normalize_server_url("http://user:pass@host").is_err());
        assert!(normalize_server_url("http://[::1").is_err());
        assert!(normalize_server_url("http://[::1]junk").is_err());
        assert_eq!(
            normalize_server_url("[::1]:8443").unwrap(),
            "http://[::1]:8443"
        );
    }

    #[test]
    fn detects_same_origin_links() {
        let base = "http://team.example:3000";
        assert!(is_same_origin(base, "http://team.example:3000/api/docs"));
        assert!(is_same_origin(base, "HTTP://TEAM.EXAMPLE:3000/"));
        assert!(!is_same_origin(base, "http://team.example:3001/api/docs"));
        assert!(!is_same_origin(base, "https://team.example:3000/api/docs"));
        assert!(!is_same_origin(base, "http://team.example:3000.evil.test/"));
        assert!(!is_same_origin(base, "not a url"));
        assert!(!is_same_origin("", "http://team.example:3000/"));
    }

    #[test]
    fn parses_client_arguments() {
        let parsed = parse_cli(&[
            "--server".to_string(),
            "http://team.example:3000".to_string(),
            "--debug".to_string(),
        ])
        .unwrap();
        assert_eq!(parsed.server.as_deref(), Some("http://team.example:3000"));
        assert!(parsed.debug);
        assert_eq!(
            parse_cli(&["--server=https://host".to_string()])
                .unwrap()
                .server
                .as_deref(),
            Some("https://host")
        );
        assert!(parse_cli(&["--server".to_string()]).is_err());
        assert!(parse_cli(&["--bogus".to_string()]).is_err());
        assert!(parse_cli(&["--help".to_string()]).unwrap().help);
        assert!(parse_cli(&["--foreground".to_string()]).unwrap().foreground);
        let with_config = parse_cli(&[
            "--config".to_string(),
            "/tmp/reva-login.json".to_string(),
        ])
        .unwrap();
        assert_eq!(with_config.config.as_deref(), Some("/tmp/reva-login.json"));
        assert_eq!(
            parse_cli(&["--config=/tmp/other.json".to_string()])
                .unwrap()
                .config
                .as_deref(),
            Some("/tmp/other.json")
        );
        assert!(parse_cli(&["--config".to_string()]).is_err());
    }

    #[cfg(not(windows))]
    #[test]
    fn resolves_config_paths() {
        assert_eq!(
            config_path_from(Some("/tmp/cfg"), Some("/home/a")),
            Some(PathBuf::from("/tmp/cfg/reva-client/config.json"))
        );
        assert_eq!(
            config_path_from(Some("  "), Some("/home/a")),
            Some(PathBuf::from("/home/a/.config/reva-client/config.json"))
        );
        assert_eq!(config_path_from(None, None), None);
    }

    #[test]
    fn resolves_windows_config_paths() {
        assert_eq!(
            windows_config_path_from(
                Some("/appdata/roaming"),
                Some("/users/alice")
            ),
            Some(
                PathBuf::from("/appdata/roaming")
                    .join("reva-client")
                    .join("config.json")
            )
        );
        assert_eq!(
            windows_config_path_from(Some("  "), Some("/users/alice")),
            Some(
                PathBuf::from("/users/alice")
                    .join("AppData")
                    .join("Roaming")
                    .join("reva-client")
                    .join("config.json")
            )
        );
        assert_eq!(windows_config_path_from(None, None), None);
    }

    #[test]
    fn parses_login_configs() {
        let config = parse_login_config(
            r#"{"server":"team.example:3000/","username":" alice ","password":"secret"}"#,
        )
        .unwrap();
        assert_eq!(config.server, "http://team.example:3000");
        assert_eq!(config.username, "alice");
        assert_eq!(config.password, "secret");

        let aliases =
            parse_login_config(r#"{"serverUrl":"https://team.example","user":"bob"}"#).unwrap();
        assert_eq!(aliases.server, "https://team.example");
        assert_eq!(aliases.username, "bob");
        assert!(aliases.password.is_empty());

        assert!(parse_login_config("not json").is_err());
        assert!(parse_login_config(r#"{"server":"http://x"}"#).is_err());
        assert!(parse_login_config(r#"{"username":"alice"}"#).is_err());
        assert!(parse_login_config(r#"["http://x","alice"]"#).is_err());
    }

    #[test]
    fn saves_and_loads_login_config_privately() {
        let dir = env::temp_dir().join(format!("reva-client-config-{}", std::process::id()));
        let path = dir.join("reva-client").join("config.json");
        let config = LoginConfig {
            server: "http://team.example:3000".to_string(),
            username: "alice".to_string(),
            password: "secret".to_string(),
        };
        save_login_config(&path, &config).unwrap();
        assert_eq!(load_saved_login(&path), Some(config.clone()));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
            assert_eq!(
                fs::metadata(path.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
        }

        let legacy = path.parent().unwrap().join("server");
        fs::write(&legacy, "https://legacy.example\n").unwrap();
        assert_eq!(
            load_legacy_server(&path).as_deref(),
            Some("https://legacy.example")
        );

        // Exporting into a normal folder must leave that folder's mode alone.
        let shared = dir.join("Desktop");
        fs::create_dir_all(&shared).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&shared, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let exported = shared.join("reva-login.json");
        save_login_config(&exported, &config).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&exported).unwrap().permissions().mode() & 0o777, 0o600);
            assert_eq!(fs::metadata(&shared).unwrap().permissions().mode() & 0o777, 0o755);
        }
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn extracts_login_errors_and_tokens() {
        let token = "a".repeat(64);
        let body = format!(r#"{{"token":"{token}","user":{{"username":"alice"}}}}"#);
        assert_eq!(parse_login_response(&body).unwrap(), token);
        assert_eq!(
            extract_error_message(r#"{"error":"Invalid username or password."}"#).as_deref(),
            Some("Invalid username or password.")
        );
        assert!(extract_error_message("<html>oops</html>").is_none());
        assert_eq!(
            parse_login_response(r#"{"error":"Account is temporarily locked."}"#).unwrap_err(),
            "Account is temporarily locked."
        );
        assert!(parse_login_response(r#"{"token":"short"}"#).is_err());
    }

    #[test]
    fn extracts_cookie_domains() {
        assert_eq!(cookie_domain("http://127.0.0.1:3000"), "127.0.0.1");
        assert_eq!(cookie_domain("https://team.example/reva"), "team.example");
        assert_eq!(cookie_domain("http://[::1]:8443"), "::1");
    }

    #[test]
    fn builds_startup_state() {
        let saved = LoginConfig {
            server: "https://saved.example".to_string(),
            username: "alice".to_string(),
            password: "secret".to_string(),
        };
        let startup = build_startup(Some(saved.clone()), None, None, None);
        assert_eq!(startup.server, "https://saved.example");
        assert_eq!(startup.username, "alice");
        assert_eq!(startup.password, "secret");
        assert!(startup.remember);
        assert!(startup.auto_login);

        // Switching servers must not carry the saved password across.
        let switched = build_startup(
            Some(saved),
            None,
            None,
            Some("https://other.example".to_string()),
        );
        assert_eq!(switched.server, "https://other.example");
        assert!(switched.password.is_empty());
        assert!(!switched.remember);
        assert!(!switched.auto_login);

        let legacy = build_startup(
            None,
            Some("http://legacy.example:3000".to_string()),
            None,
            None,
        );
        assert_eq!(legacy.server, "http://legacy.example:3000");
        assert!(!legacy.auto_login);

        let imported = build_startup(
            None,
            None,
            Some(LoginConfig {
                server: "http://imported.example:3000".to_string(),
                username: "bob".to_string(),
                password: "pw".to_string(),
            }),
            None,
        );
        assert_eq!(imported.username, "bob");
        assert!(imported.auto_login);
    }

    #[test]
    fn sanitizes_download_names_and_avoids_overwrites() {
        assert_eq!(
            sanitize_download_name("../../evil/report.md"),
            "report.md"
        );
        assert_eq!(sanitize_download_name(".."), "reva-download");
        let dir = env::temp_dir().join(format!("reva-client-downloads-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let first = download_path_in(&dir, "report.md");
        assert_eq!(first, dir.join("report.md"));
        fs::write(&first, "x").unwrap();
        let second = download_path_in(&dir, "report.md");
        assert_eq!(second, dir.join("report-1.md"));
        let _ = fs::remove_dir_all(dir);
    }
}
