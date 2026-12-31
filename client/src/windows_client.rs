use std::cell::RefCell;
use std::env;
use std::fs;
use std::mem::size_of;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::thread;

use serde_json::Value;
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy};
use tao::platform::windows::{IconExtWindows, WindowExtWindows};
use tao::window::{Icon, Window, WindowBuilder};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Controls::Dialogs::{
    GetOpenFileNameW, GetSaveFileNameW, OPENFILENAMEW, OFN_EXPLORER, OFN_FILEMUSTEXIST,
    OFN_HIDEREADONLY, OFN_NOCHANGEDIR, OFN_OVERWRITEPROMPT, OFN_PATHMUSTEXIST,
};
use windows_sys::Win32::UI::Shell::{
    ShellExecuteW, Shell_NotifyIconW, NIF_ICON, NIF_MESSAGE, NIF_TIP, NIM_ADD, NIM_DELETE,
    NOTIFYICONDATAW,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, DestroyWindow,
    GetCursorPos, LoadIconW, MessageBoxW, PostMessageW, RegisterClassExW, SetForegroundWindow,
    TrackPopupMenu, MF_SEPARATOR, MF_STRING, MB_ICONERROR, MB_OK, SW_SHOWNORMAL, TPM_RETURNCMD,
    TPM_RIGHTBUTTON, WM_APP, WM_LBUTTONDBLCLK, WM_LBUTTONUP, WM_NULL, WM_RBUTTONUP, WNDCLASSEXW,
};
use wry::{NewWindowResponse, WebView, WebViewBuilder};

use crate::{
    cookie_domain, downloads_dir, is_same_origin, login_request, normalize_server_url,
    read_login_config, sanitize_download_name, save_login_config, Startup, LOGIN_WATCH_SCRIPT,
    CLIENT_STYLE_SHEET, DEFAULT_SERVER, LoginConfig,
};

const LOGIN_WIDTH: f64 = 680.0;
const LOGIN_HEIGHT: f64 = 620.0;
const APP_WIDTH: f64 = 1280.0;
const APP_HEIGHT: f64 = 860.0;
const MIN_WIDTH: f64 = 520.0;
const MIN_HEIGHT: f64 = 480.0;

const LOGO_PNG: &[u8] = include_bytes!("../assets/windows/reva-logo.png");

const LOGIN_HTML_TEMPLATE: &str = r#"<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>REVA Client</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #09090b;
      --panel: #111113;
      --border: #27272a;
      --border-strong: #3f3f46;
      --text: #f4f4f5;
      --muted: #a1a1aa;
      --accent: #34d399;
      --danger: #f87171;
      --input-bg: #18181b;
    }
    * { box-sizing: border-box; }
    html, body { height: 100%; }
    body {
      margin: 0;
      background:
        radial-gradient(ellipse 55% 42% at 50% -8%, rgba(52, 211, 153, .13), transparent 70%),
        radial-gradient(ellipse 45% 38% at 88% 110%, rgba(52, 211, 153, .06), transparent 70%),
        var(--bg);
      color: var(--text);
      font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
      font-size: 13px;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 26px;
      overflow: auto;
    }
    .shell {
      width: 100%;
      max-width: 430px;
      margin: auto;
    }
    .brand { margin-bottom: 18px; }
    .logo {
      display: block;
      width: 192px;
      max-width: 100%;
      height: auto;
      margin-bottom: 10px;
      user-select: none;
      -webkit-user-drag: none;
    }
    .tagline {
      margin: 0;
      color: var(--muted);
      font-size: 12px;
      line-height: 1.5;
    }
    .form { display: flex; flex-direction: column; gap: 12px; }
    .field { display: block; }
    .field > span {
      display: block;
      margin-bottom: 5px;
      color: var(--muted);
      font-size: 12px;
      line-height: 1.4;
    }
    input[type="text"], input[type="password"] {
      width: 100%;
      height: 38px;
      padding: 0 12px;
      color: var(--text);
      background: var(--input-bg);
      border: 1px solid var(--border-strong);
      border-radius: 7px;
      font: inherit;
      font-size: 13px;
      outline: none;
      transition: border-color .14s ease, box-shadow .14s ease;
    }
    input[type="text"]::placeholder, input[type="password"]::placeholder { color: #71717a; }
    input[type="text"]:focus, input[type="password"]:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px rgba(52, 211, 153, .14);
    }
    input:disabled { opacity: .6; }
    .remember {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      cursor: pointer;
      user-select: none;
      font-size: 12px;
      line-height: 1.45;
      color: var(--text);
    }
    .remember input {
      width: 14px;
      height: 14px;
      margin: 2px 0 0;
      accent-color: var(--accent);
      flex: 0 0 auto;
    }
    .hint {
      margin: -4px 0 0 22px;
      color: var(--muted);
      font-size: 11px;
      line-height: 1.45;
    }
    .actions {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 2px;
      flex-wrap: wrap;
    }
    button {
      font: inherit;
      font-size: 13px;
      cursor: pointer;
      border-radius: 7px;
      transition: background-color .14s ease, border-color .14s ease, color .14s ease;
    }
    button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    button:disabled { opacity: .55; cursor: default; }
    .primary {
      flex: 1 1 130px;
      min-height: 38px;
      padding: 0 16px;
      background: var(--text);
      border: 1px solid var(--text);
      color: #09090b;
      font-weight: 600;
    }
    .primary:hover:not(:disabled) { background: #ffffff; border-color: #ffffff; }
    .secondary {
      min-height: 38px;
      padding: 0 12px;
      background: transparent;
      border: 1px solid var(--border-strong);
      color: #d4d4d8;
      white-space: nowrap;
    }
    .secondary:hover:not(:disabled) { background: #1f1f23; border-color: #52525b; color: var(--text); }
    .status {
      min-height: 34px;
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px solid transparent;
      font-size: 12px;
      line-height: 1.45;
      color: var(--muted);
      overflow-wrap: anywhere;
      visibility: hidden;
    }
    .status.visible { visibility: visible; }
    .status.info { color: #d4d4d8; background: rgba(255, 255, 255, .035); border-color: var(--border); }
    .status.error { color: #fca5a5; background: rgba(248, 113, 113, .09); border-color: rgba(248, 113, 113, .25); }
    .status.success { color: #6ee7b7; background: rgba(52, 211, 153, .08); border-color: rgba(52, 211, 153, .22); }
  </style>
</head>
<body>
  <div class="shell">
    <div class="brand">
      <img src="__LOGO__" alt="REVA" class="logo" />
      <p class="tagline">Sign in to your REVA team server</p>
    </div>
    <form id="loginForm" class="form" autocomplete="off">
      <label class="field">
        <span>Server address</span>
        <input id="server" name="server" type="text" autocomplete="url" spellcheck="false" placeholder="http://127.0.0.1:3000" />
      </label>
      <label class="field">
        <span>Username</span>
        <input id="username" name="username" type="text" autocomplete="username" spellcheck="false" placeholder="username" maxlength="100" />
      </label>
      <label class="field">
        <span>Password</span>
        <input id="password" name="password" type="password" autocomplete="current-password" placeholder="Password" maxlength="1024" />
      </label>
      <label class="remember">
        <input id="remember" type="checkbox" />
        <span>Save login on this computer</span>
      </label>
      <p class="hint">When ticked, saves your login in your per-user REVA client config file.</p>
      <div class="actions">
        <button id="signInBtn" type="submit" class="primary">Sign in</button>
        <button id="importBtn" type="button" class="secondary">Import config...</button>
        <button id="exportBtn" type="button" class="secondary">Export config...</button>
      </div>
      <div id="status" class="status" role="status" aria-live="polite"></div>
    </form>
  </div>
  <script>
    (function () {
      var initial = __INITIAL__;
      function $(id) { return document.getElementById(id); }
      var server = $('server');
      var username = $('username');
      var password = $('password');
      var remember = $('remember');
      var status = $('status');
      var signInBtn = $('signInBtn');
      var importBtn = $('importBtn');
      var exportBtn = $('exportBtn');

      server.value = initial.server || '';
      username.value = initial.username || '';
      password.value = initial.password || '';
      remember.checked = !!initial.remember;

      function setStatus(message, kind) {
        status.textContent = message || '';
        status.className = 'status' + (message ? ' visible' : '') + (kind ? ' ' + kind : '');
      }
      function setBusy(busy) {
        var disabled = !!busy;
        signInBtn.disabled = disabled;
        importBtn.disabled = disabled;
        exportBtn.disabled = disabled;
        signInBtn.textContent = disabled ? 'Signing in\u2026' : 'Sign in';
      }
      function focusField(name) {
        var field = $(name);
        if (!field) return;
        field.focus();
        if (field.select) field.select();
      }
      function post(message) {
        var payload = JSON.stringify(message);
        if (window.ipc && typeof window.ipc.postMessage === 'function') {
          window.ipc.postMessage(payload);
        } else if (window.chrome && window.chrome.webview) {
          window.chrome.webview.postMessage(payload);
        }
      }
      function submitLogin() {
        setStatus('Signing in...', 'info');
        setBusy(true);
        post({
          type: 'login',
          server: server.value,
          username: username.value,
          password: password.value,
          remember: remember.checked
        });
      }

      window.revaLogin = {
        setStatus: setStatus,
        setBusy: setBusy,
        focusField: focusField,
        loginFailed: function (message) {
          setBusy(false);
          setStatus(message, 'error');
          focusField('password');
        }
      };

      $('loginForm').addEventListener('submit', function (event) {
        event.preventDefault();
        submitLogin();
      });
      importBtn.addEventListener('click', function () {
        post({ type: 'import', remember: remember.checked });
      });
      exportBtn.addEventListener('click', function () {
        post({
          type: 'export',
          server: server.value,
          username: username.value,
          password: password.value
        });
      });

      if (initial.message) setStatus(initial.message, initial.messageKind || '');
      if (initial.autoSubmit && password.value) {
        setTimeout(submitLogin, 0);
      } else if (initial.focus) {
        focusField(initial.focus);
      } else if (!username.value.trim()) {
        focusField('username');
      } else {
        focusField('password');
      }
    })();
  </script>
</body>
</html>
"#;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Phase {
    Login,
    SigningIn,
    App,
}

struct LoginPrefill {
    server: String,
    username: String,
    password: String,
    remember: bool,
    message: String,
    message_kind: String,
    focus: String,
    auto_submit: bool,
}

struct AppState {
    phase: Phase,
    config_path: Option<PathBuf>,
    base: String,
    username: String,
    remember: bool,
}

enum UserEvent {
    Ipc(String),
    TitleChanged(String),
    ExternalUrl(String),
    TrayShow,
    TrayQuit,
    LoginResult {
        base: String,
        username: String,
        password: String,
        remember: bool,
        result: Result<String, String>,
    },
}

const TRAY_CALLBACK_MESSAGE: u32 = WM_APP + 1;
const TRAY_ICON_ID: u32 = 1;
const TRAY_CMD_OPEN: u32 = 1;
const TRAY_CMD_QUIT: u32 = 2;

thread_local! {
    static TRAY_PROXY: RefCell<Option<EventLoopProxy<UserEvent>>> = RefCell::new(None);
}

struct TrayIcon {
    hwnd: HWND,
}

impl TrayIcon {
    fn remove_icon(&self) {
        unsafe {
            let data = NOTIFYICONDATAW {
                cbSize: size_of::<NOTIFYICONDATAW>() as u32,
                hWnd: self.hwnd,
                uID: TRAY_ICON_ID,
                ..Default::default()
            };
            Shell_NotifyIconW(NIM_DELETE, &data);
        }
    }
}

impl Drop for TrayIcon {
    fn drop(&mut self) {
        self.remove_icon();
        unsafe {
            DestroyWindow(self.hwnd);
        }
        TRAY_PROXY.with(|slot| *slot.borrow_mut() = None);
    }
}

fn send_tray_event(event: UserEvent) {
    TRAY_PROXY.with(|slot| {
        if let Some(proxy) = slot.borrow().as_ref() {
            let _ = proxy.send_event(event);
        }
    });
}

unsafe fn show_tray_menu(hwnd: HWND) {
    let menu = CreatePopupMenu();
    if menu.is_null() {
        return;
    }
    let open_label = wide_null("Open REVA");
    let quit_label = wide_null("Quit REVA");
    AppendMenuW(menu, MF_STRING, TRAY_CMD_OPEN as usize, open_label.as_ptr());
    AppendMenuW(menu, MF_SEPARATOR, 0, std::ptr::null());
    AppendMenuW(menu, MF_STRING, TRAY_CMD_QUIT as usize, quit_label.as_ptr());
    let mut cursor = POINT { x: 0, y: 0 };
    GetCursorPos(&mut cursor);
    SetForegroundWindow(hwnd);
    let command = TrackPopupMenu(
        menu,
        TPM_RIGHTBUTTON | TPM_RETURNCMD,
        cursor.x,
        cursor.y,
        0,
        hwnd,
        std::ptr::null(),
    ) as u32;
    DestroyMenu(menu);
    PostMessageW(hwnd, WM_NULL, 0, 0);
    match command {
        TRAY_CMD_OPEN => send_tray_event(UserEvent::TrayShow),
        TRAY_CMD_QUIT => send_tray_event(UserEvent::TrayQuit),
        _ => {}
    }
}

unsafe extern "system" fn tray_wnd_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == TRAY_CALLBACK_MESSAGE {
        match lparam as u32 {
            WM_LBUTTONUP | WM_LBUTTONDBLCLK => send_tray_event(UserEvent::TrayShow),
            WM_RBUTTONUP => show_tray_menu(hwnd),
            _ => {}
        }
        return 0;
    }
    DefWindowProcW(hwnd, message, wparam, lparam)
}

fn create_tray(proxy: EventLoopProxy<UserEvent>) -> Option<TrayIcon> {
    unsafe {
        let class_name = wide_null("RevaClientTrayWindow");
        let instance = GetModuleHandleW(std::ptr::null());
        let window_class = WNDCLASSEXW {
            cbSize: size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(tray_wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: instance,
            hIcon: std::ptr::null_mut(),
            hCursor: std::ptr::null_mut(),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class_name.as_ptr(),
            hIconSm: std::ptr::null_mut(),
        };
        RegisterClassExW(&window_class);
        let hwnd = CreateWindowExW(
            0,
            class_name.as_ptr(),
            class_name.as_ptr(),
            0,
            0,
            0,
            0,
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        );
        if hwnd.is_null() {
            return None;
        }
        let mut icon = LoadIconW(instance, 1usize as *const u16);
        if icon.is_null() {
            icon = LoadIconW(std::ptr::null_mut(), 32512usize as *const u16);
        }
        let mut data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: hwnd,
            uID: TRAY_ICON_ID,
            uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
            uCallbackMessage: TRAY_CALLBACK_MESSAGE,
            hIcon: icon,
            ..Default::default()
        };
        let tip: Vec<u16> = "REVA".encode_utf16().collect();
        data.szTip[..tip.len()].copy_from_slice(&tip);
        TRAY_PROXY.with(|slot| *slot.borrow_mut() = Some(proxy));
        if Shell_NotifyIconW(NIM_ADD, &data) == 0 {
            TRAY_PROXY.with(|slot| *slot.borrow_mut() = None);
            DestroyWindow(hwnd);
            return None;
        }
        Some(TrayIcon { hwnd })
    }
}

pub fn run(
    startup: Startup,
    debug: bool,
    config_path: Option<PathBuf>,
) -> Result<(), String> {
    let mut event_loop_builder = EventLoopBuilder::<UserEvent>::with_user_event();
    let event_loop = event_loop_builder.build();
    let proxy = event_loop.create_proxy();

    let initial = LoginPrefill {
        server: startup.server.clone(),
        username: startup.username.clone(),
        password: startup.password.clone(),
        remember: startup.remember,
        message: String::new(),
        message_kind: String::new(),
        focus: String::new(),
        auto_submit: startup.auto_login,
    };

    let window = WindowBuilder::new()
        .with_title("REVA Client")
        .with_inner_size(LogicalSize::new(LOGIN_WIDTH, LOGIN_HEIGHT))
        .with_min_inner_size(LogicalSize::new(MIN_WIDTH, MIN_HEIGHT))
        .with_window_icon(window_icon())
        .build(&event_loop)
        .map_err(|error| format!("Could not open the REVA window: {error}"))?;

    let nav_base = Rc::new(RefCell::new(String::new()));
    let download_hwnd = window.hwnd() as HWND;

    let ipc_proxy = proxy.clone();
    let title_proxy = proxy.clone();
    let new_window_proxy = proxy.clone();
    let new_window_base = Rc::clone(&nav_base);
    let nav_proxy = proxy.clone();
    let nav_base_ref = Rc::clone(&nav_base);

    let webview = WebViewBuilder::new()
        .with_html(login_html(&initial))
        .with_initialization_script(initialization_script())
        .with_ipc_handler(move |request| {
            let source = request.uri().to_string();
            if source.is_empty()
                || source.starts_with("about:")
                || source.starts_with("data:")
            {
                let _ = ipc_proxy.send_event(UserEvent::Ipc(request.into_body()));
            }
        })
        .with_navigation_handler(move |url| {
            if url.starts_with("about:") || url.starts_with("data:") {
                return true;
            }
            let base = nav_base_ref.borrow().clone();
            if !base.is_empty() && is_same_origin(&base, &url) {
                return true;
            }
            if url.starts_with("http://") || url.starts_with("https://") {
                let _ = nav_proxy.send_event(UserEvent::ExternalUrl(url));
            }
            false
        })
        .with_new_window_req_handler(move |url, _features| {
            let base = new_window_base.borrow().clone();
            if is_same_origin(&base, &url) {
                // Let WebView2 open same-origin links such as the API docs in
                // its own window sharing the team-server session cookie.
                return NewWindowResponse::Allow;
            }
            if url.starts_with("http://") || url.starts_with("https://") {
                let _ = new_window_proxy.send_event(UserEvent::ExternalUrl(url));
            }
            NewWindowResponse::Deny
        })
        .with_document_title_changed_handler(move |title| {
            let _ = title_proxy.send_event(UserEvent::TitleChanged(title));
        })
        .with_download_started_handler(move |_url, path| {
            let suggested = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_else(|| "reva-download".to_string());
            let Some(destination) = save_download_dialog(download_hwnd, &suggested) else {
                return false;
            };
            *path = destination;
            true
        })
        .with_clipboard(true)
        .with_hotkeys_zoom(true)
        .with_devtools(debug)
        .with_focused(true)
        .build(&window)
        .map_err(|error| {
            format!(
                "Could not start the REVA web view: {error}. Install the Microsoft Edge WebView2 Runtime if it is missing."
            )
        })?;

    window.set_focus();
    let _ = webview.focus();

    let mut state = AppState {
        phase: Phase::Login,
        config_path,
        base: startup.server,
        username: startup.username,
        remember: startup.remember,
    };

    let _tray = create_tray(proxy.clone());
    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if _tray.is_some() {
                    window.set_visible(false);
                } else {
                    *control_flow = ControlFlow::Exit;
                }
            }
            Event::WindowEvent {
                event: WindowEvent::Destroyed,
                ..
            } => {
                if let Some(tray) = _tray.as_ref() {
                    tray.remove_icon();
                }
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::TrayShow) => {
                window.set_visible(true);
                window.set_minimized(false);
                window.set_focus();
            }
            Event::UserEvent(UserEvent::TrayQuit) => {
                if let Some(tray) = _tray.as_ref() {
                    tray.remove_icon();
                }
                *control_flow = ControlFlow::Exit;
            }
            Event::UserEvent(UserEvent::Ipc(body)) => {
                if state.phase != Phase::Login {
                    return;
                }
                handle_ipc(
                    &body,
                    &mut state,
                    &window,
                    &webview,
                    &proxy,
                );
            }
            Event::UserEvent(UserEvent::TitleChanged(title)) => {
                if state.phase == Phase::App && title == "REVA_SIGN_IN_REQUIRED" {
                    state.phase = Phase::Login;
                    show_login_screen(
                        &window,
                        &webview,
                        &state,
                        "",
                        "Your session ended. Sign in again.",
                        "error",
                        "password",
                    );
                }
            }
            Event::UserEvent(UserEvent::ExternalUrl(url)) => {
                open_external(window.hwnd() as HWND, &url);
            }
            Event::UserEvent(UserEvent::LoginResult {
                base,
                username,
                password,
                remember,
                result,
            }) => {
                match result {
                    Ok(token) => {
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
                        state.base = base.clone();
                        state.username = username;
                        state.remember = remember;
                        state.phase = Phase::App;
                        *nav_base.borrow_mut() = base.clone();

                        let host = cookie_domain(&base);
                        let cookie = wry::cookie::Cookie::build((
                            "reva_session".to_string(),
                            token,
                        ))
                        .domain(host)
                        .path("/")
                        .http_only(true)
                        .secure(base.starts_with("https://"))
                        .same_site(wry::cookie::SameSite::Lax)
                        .max_age(wry::cookie::time::Duration::days(7))
                        .build();
                        if let Err(_error) = webview.set_cookie(&cookie) {
                            state.phase = Phase::Login;
                            let script = format!(
                                "if (window.revaLogin) {{ window.revaLogin.loginFailed({}); }}",
                                js_string("Could not save the sign-in session. Try again.")
                            );
                            let _ = webview.evaluate_script(&script);
                            return;
                        }

                        if webview.load_url(&format!("{base}/")).is_err() {
                            state.phase = Phase::Login;
                            let script = format!(
                                "if (window.revaLogin) {{ window.revaLogin.loginFailed({}); }}",
                                js_string(&format!(
                                    "Could not open the REVA interface at {base}. Try again."
                                ))
                            );
                            let _ = webview.evaluate_script(&script);
                            return;
                        }
                        window.set_title("REVA");
                        window.set_inner_size(LogicalSize::new(APP_WIDTH, APP_HEIGHT));
                    }
                    Err(message) => {
                        state.phase = Phase::Login;
                        let script = format!(
                            "if (window.revaLogin) {{ window.revaLogin.loginFailed({}); }}",
                            js_string(&message)
                        );
                        let _ = webview.evaluate_script(&script);
                    }
                }
            }
            _ => {}
        }
    });
}

fn window_icon() -> Option<Icon> {
    Icon::from_resource(1, None).ok()
}

fn initialization_script() -> String {
    let template = r#"(function () {
  var css = __CSS__;
  var addStyle = function () {
    if (document.getElementById('__reva_client_style')) return true;
    var root = document.head || document.documentElement;
    if (!root) return false;
    var style = document.createElement('style');
    style.id = '__reva_client_style';
    style.textContent = css;
    root.appendChild(style);
    return true;
  };
  if (!addStyle()) {
    var styleObserver = new MutationObserver(function () {
      if (addStyle()) styleObserver.disconnect();
    });
    styleObserver.observe(document, { childList: true, subtree: true });
  }
})();
__WATCH__
"#;
    template
        .replace("__CSS__", &js_string(CLIENT_STYLE_SHEET))
        .replace("__WATCH__", LOGIN_WATCH_SCRIPT)
}

fn login_html(prefill: &LoginPrefill) -> String {
    let initial = serde_json::json!({
        "server": prefill.server,
        "username": prefill.username,
        "password": prefill.password,
        "remember": prefill.remember,
        "message": prefill.message,
        "messageKind": prefill.message_kind,
        "focus": prefill.focus,
        "autoSubmit": prefill.auto_submit,
    });
    let initial_js = escape_json_for_script(&initial.to_string());
    let logo_uri = format!("data:image/png;base64,{}", base64_encode(LOGO_PNG));
    LOGIN_HTML_TEMPLATE
        .replace("__INITIAL__", &initial_js)
        .replace("__LOGO__", &logo_uri)
}

fn escape_json_for_script(raw: &str) -> String {
    raw.replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029")
}

fn js_string(value: &str) -> String {
    let raw = serde_json::to_string(value).unwrap_or_else(|_| "\"\"".to_string());
    escape_json_for_script(&raw)
}

fn base64_encode(data: &[u8]) -> String {
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(data.len().div_ceil(3) * 4);
    for chunk in data.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let combined = (first << 16) | (second << 8) | third;
        out.push(TABLE[((combined >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((combined >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((combined >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(combined & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn string_field(value: &Value, key: &str) -> String {
    value
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn handle_ipc(
    body: &str,
    state: &mut AppState,
    window: &Window,
    webview: &WebView,
    proxy: &EventLoopProxy<UserEvent>,
) {
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return;
    };
    let Some(kind) = value.get("type").and_then(Value::as_str) else {
        return;
    };
    let hwnd = window.hwnd() as HWND;
    match kind {
        "login" => {
            let server = string_field(&value, "server");
            let username = string_field(&value, "username");
            let password = string_field(&value, "password");
            let remember = value
                .get("remember")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            submit_login_credentials(
                state, webview, proxy, &server, &username, &password, remember,
            );
        }
        "import" => {
            let remember = value
                .get("remember")
                .and_then(Value::as_bool)
                .unwrap_or(state.remember);
            let Some(path) = open_config_dialog(hwnd, state.config_path.as_deref()) else {
                return;
            };
            match read_login_config(&path) {
                Ok(config) => {
                    state.base = config.server.clone();
                    state.username = config.username.clone();
                    state.remember = remember;
                    if !config.password.is_empty() {
                        submit_login_credentials(
                            state,
                            webview,
                            proxy,
                            &config.server,
                            &config.username,
                            &config.password,
                            remember,
                        );
                    } else {
                        show_login_screen(
                            window,
                            webview,
                            state,
                            "",
                            "Login config loaded. Enter the password to sign in.",
                            "info",
                            "password",
                        );
                    }
                }
                Err(message) => {
                    let script = format!(
                        "if (window.revaLogin) {{ window.revaLogin.setStatus({}, 'error'); window.revaLogin.focusField('server'); }}",
                        js_string(&message)
                    );
                    let _ = webview.evaluate_script(&script);
                }
            }
        }
        "export" => {
            let raw_server = string_field(&value, "server");
            let username = string_field(&value, "username").trim().to_string();
            let password = string_field(&value, "password");
            let base = match normalize_server_url(&raw_server) {
                Ok(base) => base,
                Err(message) => {
                    let script = format!(
                        "if (window.revaLogin) {{ window.revaLogin.setStatus({}, 'error'); window.revaLogin.focusField('server'); }}",
                        js_string(&message)
                    );
                    let _ = webview.evaluate_script(&script);
                    return;
                }
            };
            if username.is_empty() {
                let script = format!(
                    "if (window.revaLogin) {{ window.revaLogin.setStatus({}, 'error'); window.revaLogin.focusField('username'); }}",
                    js_string("Enter a username before exporting a login config.")
                );
                let _ = webview.evaluate_script(&script);
                return;
            }
            if username.len() > 100 {
                let script = format!(
                    "if (window.revaLogin) {{ window.revaLogin.setStatus({}, 'error'); window.revaLogin.focusField('username'); }}",
                    js_string("Username is too long.")
                );
                let _ = webview.evaluate_script(&script);
                return;
            }
            let Some(path) = save_config_dialog(hwnd, state.config_path.as_deref()) else {
                return;
            };
            let config = LoginConfig {
                server: base,
                username,
                password,
            };
            let (message, kind) = match save_login_config(&path, &config) {
                Ok(()) => (
                    format!("Saved login config to {}", path.display()),
                    "success",
                ),
                Err(error) => (format!("Could not save login config: {error}"), "error"),
            };
            let script = format!(
                "if (window.revaLogin) {{ window.revaLogin.setStatus({}, {}); }}",
                js_string(&message),
                js_string(kind)
            );
            let _ = webview.evaluate_script(&script);
        }
        _ => {}
    }
}

#[allow(clippy::too_many_arguments)]
fn submit_login_credentials(
    state: &mut AppState,
    webview: &WebView,
    proxy: &EventLoopProxy<UserEvent>,
    raw_server: &str,
    raw_username: &str,
    password: &str,
    remember: bool,
) {
    if state.phase != Phase::Login {
        return;
    }
    let base = match normalize_server_url(raw_server) {
        Ok(base) => base,
        Err(message) => {
            reject_login_input(webview, "server", &message);
            return;
        }
    };
    let username = raw_username.trim().to_string();
    if username.is_empty() {
        reject_login_input(webview, "username", "Enter your username.");
        return;
    }
    if username.len() > 100 {
        reject_login_input(webview, "username", "Username is too long.");
        return;
    }
    if password.is_empty() {
        reject_login_input(webview, "password", "Enter your password.");
        return;
    }
    if password.len() > 1024 {
        reject_login_input(webview, "password", "Password is too long.");
        return;
    }

    state.phase = Phase::SigningIn;
    state.base = base.clone();
    state.username = username.clone();
    state.remember = remember;

    let script = format!(
        "if (window.revaLogin) {{ window.revaLogin.setStatus({}, 'info'); window.revaLogin.setBusy(true); }}",
        js_string("Signing in...")
    );
    let _ = webview.evaluate_script(&script);

    let proxy = proxy.clone();
    let password = password.to_string();
    thread::spawn(move || {
        let result = login_request(&base, &username, &password);
        let _ = proxy.send_event(UserEvent::LoginResult {
            base,
            username,
            password,
            remember,
            result,
        });
    });
}

fn reject_login_input(webview: &WebView, field: &str, message: &str) {
    let script = format!(
        "if (window.revaLogin) {{ window.revaLogin.setBusy(false); window.revaLogin.setStatus({}, 'error'); window.revaLogin.focusField({}); }}",
        js_string(message),
        js_string(field)
    );
    let _ = webview.evaluate_script(&script);
}

fn show_login_screen(
    window: &Window,
    webview: &WebView,
    state: &AppState,
    password: &str,
    message: &str,
    message_kind: &str,
    focus: &str,
) {
    let prefill = LoginPrefill {
        server: if state.base.is_empty() {
            DEFAULT_SERVER.to_string()
        } else {
            state.base.clone()
        },
        username: state.username.clone(),
        password: password.to_string(),
        remember: state.remember,
        message: message.to_string(),
        message_kind: message_kind.to_string(),
        focus: focus.to_string(),
        auto_submit: false,
    };
    let _ = webview.load_html(&login_html(&prefill));
    window.set_title("REVA Client");
    window.set_inner_size(LogicalSize::new(LOGIN_WIDTH, LOGIN_HEIGHT));
    let _ = webview.focus();
}

pub fn show_fatal_error(message: &str) {
    let text = wide_null(message);
    let caption = wide_null("REVA Client");
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            text.as_ptr(),
            caption.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

fn open_external(hwnd: HWND, url: &str) {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return;
    }
    let operation = wide_null("open");
    let target = wide_null(url);
    unsafe {
        ShellExecuteW(
            hwnd,
            operation.as_ptr(),
            target.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        );
    }
}

fn wide_null(value: &str) -> Vec<u16> {
    value.encode_utf16().chain(std::iter::once(0)).collect()
}

fn dialog_initial_dir(config_path: Option<&Path>) -> Option<PathBuf> {
    if let Some(path) = config_path {
        if let Some(parent) = path.parent() {
            if parent.is_dir() {
                return Some(parent.to_path_buf());
            }
        }
    }
    env::var("USERPROFILE")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .map(PathBuf::from)
}

fn open_config_dialog(hwnd: HWND, config_path: Option<&Path>) -> Option<PathBuf> {
    let title = wide_null("Import REVA login config");
    let filter: Vec<u16> = "REVA login config (*.json)\0*.json\0All files (*.*)\0*.*\0\0"
        .encode_utf16()
        .collect();
    let initial_dir = dialog_initial_dir(config_path).map(|dir| wide_null(&dir.to_string_lossy()));
    let mut buffer = vec![0u16; 32768];
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: hwnd,
        lpstrFilter: filter.as_ptr(),
        nFilterIndex: 1,
        lpstrFile: buffer.as_mut_ptr(),
        nMaxFile: buffer.len() as u32,
        lpstrInitialDir: initial_dir.as_ref().map_or(std::ptr::null(), |dir| dir.as_ptr()),
        lpstrTitle: title.as_ptr(),
        Flags: OFN_EXPLORER
            | OFN_FILEMUSTEXIST
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_HIDEREADONLY,
        ..Default::default()
    };
    let ok = unsafe { GetOpenFileNameW(&mut dialog) };
    if ok == 0 {
        return None;
    }
    let end = buffer.iter().position(|unit| *unit == 0).unwrap_or(0);
    if end == 0 {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&buffer[..end])))
}

fn save_config_dialog(hwnd: HWND, config_path: Option<&Path>) -> Option<PathBuf> {
    let title = wide_null("Export REVA login config");
    let filter: Vec<u16> = "REVA login config (*.json)\0*.json\0All files (*.*)\0*.*\0\0"
        .encode_utf16()
        .collect();
    let initial_dir = dialog_initial_dir(config_path).map(|dir| wide_null(&dir.to_string_lossy()));
    let default_ext = wide_null("json");
    let mut buffer = vec![0u16; 32768];
    let default_name: Vec<u16> = "reva-login.json".encode_utf16().collect();
    buffer[..default_name.len()].copy_from_slice(&default_name);
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: hwnd,
        lpstrFilter: filter.as_ptr(),
        nFilterIndex: 1,
        lpstrFile: buffer.as_mut_ptr(),
        nMaxFile: buffer.len() as u32,
        lpstrInitialDir: initial_dir.as_ref().map_or(std::ptr::null(), |dir| dir.as_ptr()),
        lpstrTitle: title.as_ptr(),
        Flags: OFN_EXPLORER
            | OFN_OVERWRITEPROMPT
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_HIDEREADONLY,
        lpstrDefExt: default_ext.as_ptr(),
        ..Default::default()
    };
    let ok = unsafe { GetSaveFileNameW(&mut dialog) };
    if ok == 0 {
        return None;
    }
    let end = buffer.iter().position(|unit| *unit == 0).unwrap_or(0);
    if end == 0 {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&buffer[..end])))
}

fn save_download_dialog(hwnd: HWND, suggested: &str) -> Option<PathBuf> {
    let title = wide_null("Save downloaded file");
    let filter: Vec<u16> = "All files (*.*)\0*.*\0\0".encode_utf16().collect();
    let initial_dir = downloads_dir()
        .filter(|dir| dir.is_dir() || fs::create_dir_all(dir).is_ok())
        .or_else(|| dialog_initial_dir(None))
        .map(|dir| wide_null(&dir.to_string_lossy()));
    let mut buffer = vec![0u16; 32768];
    let default_name = sanitize_download_name(suggested);
    let encoded: Vec<u16> = default_name.encode_utf16().collect();
    let count = encoded.len().min(buffer.len() - 1);
    buffer[..count].copy_from_slice(&encoded[..count]);
    let mut dialog = OPENFILENAMEW {
        lStructSize: std::mem::size_of::<OPENFILENAMEW>() as u32,
        hwndOwner: hwnd,
        lpstrFilter: filter.as_ptr(),
        nFilterIndex: 1,
        lpstrFile: buffer.as_mut_ptr(),
        nMaxFile: buffer.len() as u32,
        lpstrInitialDir: initial_dir.as_ref().map_or(std::ptr::null(), |dir| dir.as_ptr()),
        lpstrTitle: title.as_ptr(),
        Flags: OFN_EXPLORER
            | OFN_OVERWRITEPROMPT
            | OFN_PATHMUSTEXIST
            | OFN_NOCHANGEDIR
            | OFN_HIDEREADONLY,
        ..Default::default()
    };
    let ok = unsafe { GetSaveFileNameW(&mut dialog) };
    if ok == 0 {
        return None;
    }
    let end = buffer.iter().position(|unit| *unit == 0).unwrap_or(0);
    if end == 0 {
        return None;
    }
    Some(PathBuf::from(String::from_utf16_lossy(&buffer[..end])))
}
