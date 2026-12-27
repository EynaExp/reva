mod ffi;

use std::env;
use std::ffi::{CStr, CString};
use std::fs;
use std::os::raw::{c_char, c_int, c_void};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::ptr;

use ffi::Api;

const DEFAULT_SERVER: &str = "http://127.0.0.1:3000";

#[derive(Debug, Default, PartialEq, Eq)]
struct CliOptions {
    server: Option<String>,
    debug: bool,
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
         \x20 --server <url>   Connect directly to this server address\n\
         \x20 --debug          Enable WebKit developer extras\n\
         \x20 --help           Show this help\n\
         \x20 --version        Show the version\n\
         \n\
         The client opens a native window showing the exact REVA web interface\n\
         hosted by your team server. Without --server it asks for the server\n\
         address first, then shows the usual REVA sign-in screen.\n"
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

fn config_path_from(xdg_config_home: Option<&str>, home: Option<&str>) -> Option<PathBuf> {
    if let Some(dir) = xdg_config_home.filter(|value| !value.trim().is_empty()) {
        return Some(PathBuf::from(dir).join("reva-client").join("server"));
    }
    home.filter(|value| !value.trim().is_empty())
        .map(|dir| PathBuf::from(dir).join(".config").join("reva-client").join("server"))
}

fn config_file_path() -> Option<PathBuf> {
    let xdg = env::var("XDG_CONFIG_HOME").ok();
    let home = env::var("HOME").ok();
    config_path_from(xdg.as_deref(), home.as_deref())
}

fn load_saved_server(path: &Path) -> Option<String> {
    let raw = fs::read_to_string(path).ok()?;
    normalize_server_url(raw.trim()).ok()
}

fn save_server_url(path: &Path, url: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, format!("{url}\n"))
}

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

fn cstr(value: &str) -> CString {
    CString::new(value.replace('\0', " "))
        .unwrap_or_else(|_| CString::new("").expect("empty C string cannot fail"))
}

struct AppState {
    api: Api,
    window: *mut c_void,
    root: *mut c_void,
    connect_box: *mut c_void,
    entry: *mut c_void,
    error_label: *mut c_void,
    webview: *mut c_void,
    config_path: Option<PathBuf>,
    current_url: String,
    debug: bool,
}

fn callback_ptr(function: *const ()) -> *const c_void {
    function as *const c_void
}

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

unsafe fn set_error(state: &AppState, message: &str) {
    let text = cstr(message);
    (state.api.gtk_label_set_text)(state.error_label, text.as_ptr());
}

unsafe fn entry_text(state: &AppState) -> String {
    let pointer = (state.api.gtk_entry_get_text)(state.entry);
    if pointer.is_null() {
        String::new()
    } else {
        CStr::from_ptr(pointer).to_string_lossy().into_owned()
    }
}

unsafe fn ensure_webview(state_ptr: *mut AppState) -> *mut c_void {
    let state = &mut *state_ptr;
    if !state.webview.is_null() {
        return state.webview;
    }
    let webview = (state.api.webkit_web_view_new)();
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

unsafe fn connect_to_server(state_ptr: *mut AppState, raw_address: &str) {
    let base = match normalize_server_url(raw_address) {
        Ok(base) => base,
        Err(message) => {
            set_error(&*state_ptr, &message);
            return;
        }
    };
    let state = &mut *state_ptr;
    if let Some(path) = &state.config_path {
        let _ = save_server_url(path, &base);
    }
    state.current_url = base.clone();
    set_error(state, "");
    let webview = ensure_webview(state_ptr);
    (state.api.gtk_widget_hide)(state.connect_box);
    (state.api.gtk_widget_show)(webview);
    (state.api.gtk_window_set_title)(state.window, cstr("REVA").as_ptr());
    (state.api.gtk_window_resize)(state.window, 1280, 840);
    let uri = cstr(&format!("{base}/"));
    (state.api.webkit_web_view_load_uri)(webview, uri.as_ptr());
}

unsafe fn show_connect_error(state_ptr: *mut AppState, message: &str) {
    let state = &mut *state_ptr;
    if !state.webview.is_null() {
        (state.api.gtk_widget_hide)(state.webview);
    }
    (state.api.gtk_widget_show_all)(state.connect_box);
    (state.api.gtk_window_set_title)(state.window, cstr("REVA Client").as_ptr());
    (state.api.gtk_window_resize)(state.window, 520, 300);
    set_error(state, message);
    let prefill = if state.current_url.is_empty() {
        DEFAULT_SERVER.to_string()
    } else {
        state.current_url.clone()
    };
    let text = cstr(&prefill);
    (state.api.gtk_entry_set_text)(state.entry, text.as_ptr());
    (state.api.gtk_widget_grab_focus)(state.entry);
}

extern "C" fn on_destroy(_widget: *mut c_void, data: *mut c_void) {
    unsafe {
        let state = &*(data as *mut AppState);
        (state.api.gtk_main_quit)();
    }
}

extern "C" fn on_connect_clicked(_button: *mut c_void, data: *mut c_void) {
    unsafe {
        let state = &*(data as *mut AppState);
        let text = entry_text(state);
        connect_to_server(data as *mut AppState, &text);
    }
}

extern "C" fn on_entry_activate(_entry: *mut c_void, data: *mut c_void) {
    unsafe {
        let state = &*(data as *mut AppState);
        let text = entry_text(state);
        connect_to_server(data as *mut AppState, &text);
    }
}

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

fn run_gui(
    api: Api,
    direct_server: Option<String>,
    prefill: String,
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
        entry: ptr::null_mut(),
        error_label: ptr::null_mut(),
        webview: ptr::null_mut(),
        config_path,
        current_url: String::new(),
        debug,
    }));

    let result = unsafe {
        let st = &mut *state;
        let window = (st.api.gtk_window_new)(0);
        st.window = window;
        let title = cstr("REVA Client");
        (st.api.gtk_window_set_title)(window, title.as_ptr());
        (st.api.gtk_window_set_default_size)(window, 520, 300);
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
        let subtitle_text = cstr("Connect to a REVA team server");
        (st.api.gtk_label_set_text)(subtitle, subtitle_text.as_ptr());
        (st.api.gtk_box_pack_start)(connect_box, subtitle, 0, 0, 0);

        let address_label = (st.api.gtk_label_new)(ptr::null());
        let address_text = cstr("Server address");
        (st.api.gtk_label_set_text)(address_label, address_text.as_ptr());
        (st.api.gtk_label_set_xalign)(address_label, 0.0);
        (st.api.gtk_box_pack_start)(connect_box, address_label, 0, 0, 0);

        let entry = (st.api.gtk_entry_new)();
        st.entry = entry;
        (st.api.gtk_entry_set_width_chars)(entry, 38);
        let placeholder = cstr("http://127.0.0.1:3000");
        (st.api.gtk_entry_set_placeholder_text)(entry, placeholder.as_ptr());
        let initial = cstr(&prefill);
        (st.api.gtk_entry_set_text)(entry, initial.as_ptr());
        connect_signal(
            &st.api,
            entry,
            b"activate\0",
            callback_ptr(on_entry_activate as *const ()),
            state as *mut c_void,
        );
        (st.api.gtk_box_pack_start)(connect_box, entry, 0, 1, 0);

        let button_text = cstr("Connect");
        let button = (st.api.gtk_button_new_with_label)(button_text.as_ptr());
        connect_signal(
            &st.api,
            button,
            b"clicked\0",
            callback_ptr(on_connect_clicked as *const ()),
            state as *mut c_void,
        );
        (st.api.gtk_box_pack_start)(connect_box, button, 0, 1, 0);

        let error_label = (st.api.gtk_label_new)(ptr::null());
        st.error_label = error_label;
        (st.api.gtk_label_set_xalign)(error_label, 0.0);
        (st.api.gtk_label_set_line_wrap)(error_label, 1);
        (st.api.gtk_box_pack_start)(connect_box, error_label, 0, 0, 0);

        (st.api.gtk_widget_show_all)(window);

        if let Some(server) = direct_server {
            connect_to_server(state, &server);
        } else {
            (st.api.gtk_widget_grab_focus)(entry);
        }
        (st.api.gtk_main)();
        Ok(())
    };

    unsafe {
        drop(Box::from_raw(state));
    }
    result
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

    let direct_server = match options.server.as_deref() {
        Some(raw) => match normalize_server_url(raw) {
            Ok(url) => Some(url),
            Err(error) => {
                eprintln!("Error: {error}");
                std::process::exit(2);
            }
        },
        None => None,
    };

    let config_path = config_file_path();
    let prefill = config_path
        .as_deref()
        .and_then(load_saved_server)
        .unwrap_or_else(|| DEFAULT_SERVER.to_string());

    let api = match Api::load() {
        Ok(api) => api,
        Err(error) => {
            eprintln!("Error: {error}");
            std::process::exit(1);
        }
    };
    if let Err(error) = run_gui(api, direct_server, prefill, options.debug, config_path) {
        eprintln!("Error: {error}");
        std::process::exit(1);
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
    }

    #[test]
    fn resolves_config_paths() {
        assert_eq!(
            config_path_from(Some("/tmp/cfg"), Some("/home/a")),
            Some(PathBuf::from("/tmp/cfg/reva-client/server"))
        );
        assert_eq!(
            config_path_from(Some("  "), Some("/home/a")),
            Some(PathBuf::from("/home/a/.config/reva-client/server"))
        );
        assert_eq!(config_path_from(None, None), None);
    }

    #[test]
    fn saves_and_loads_server_url() {
        let dir = env::temp_dir().join(format!("reva-client-config-{}", std::process::id()));
        let path = dir.join("reva-client").join("server");
        save_server_url(&path, "http://team.example:3000").unwrap();
        assert_eq!(
            load_saved_server(&path).as_deref(),
            Some("http://team.example:3000")
        );
        let _ = fs::remove_dir_all(dir);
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
