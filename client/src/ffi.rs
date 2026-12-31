// Minimal runtime bindings for GTK 3 and WebKit2GTK.
//
// The client links to neither library at build time. It loads the system
// libraries with dlopen, so it builds on machines without WebKit/GTK headers
// and runs on any desktop that ships them (the same libraries Tauri uses).

use std::ffi::CString;
use std::os::raw::{c_char, c_double, c_float, c_int, c_uint, c_ulong, c_void};
use std::ptr;

use libloading::Library;

type GLogFunc = unsafe extern "C" fn(*const c_char, c_uint, *const c_char, *mut c_void);
type GLogSetHandler =
    unsafe extern "C" fn(*const c_char, c_uint, Option<GLogFunc>, *mut c_void) -> c_uint;

/// Swallow GTK/GDK warnings and messages (missing cursor theme, portal notices,
/// etc.) so a terminal launch stays quiet. Errors and criticals still print.
unsafe extern "C" fn discard_log(
    _domain: *const c_char,
    _level: c_uint,
    _message: *const c_char,
    _data: *mut c_void,
) {
}

type GtkInit = unsafe extern "C" fn(*mut c_int, *mut *mut *mut c_char);
type GtkMain = unsafe extern "C" fn();
type GtkWindowNew = unsafe extern "C" fn(c_int) -> *mut c_void;
type GtkWindowSetTitle = unsafe extern "C" fn(*mut c_void, *const c_char);
type GtkWindowSetDefaultSize = unsafe extern "C" fn(*mut c_void, c_int, c_int);
type GtkWindowResize = unsafe extern "C" fn(*mut c_void, c_int, c_int);
type GtkWindowSetPosition = unsafe extern "C" fn(*mut c_void, c_int);
type GtkWindowSetDefaultIconFromFile =
    unsafe extern "C" fn(*const c_char, *mut *mut c_void) -> c_int;
type GtkContainerAdd = unsafe extern "C" fn(*mut c_void, *mut c_void);
type GtkBoxNew = unsafe extern "C" fn(c_int, c_int) -> *mut c_void;
type GtkBoxPackStart = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int, c_int, c_uint);
type GtkLabelNew = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GtkLabelSetText = unsafe extern "C" fn(*mut c_void, *const c_char);
type GtkLabelSetMarkup = unsafe extern "C" fn(*mut c_void, *const c_char);
type GtkLabelSetXalign = unsafe extern "C" fn(*mut c_void, c_float);
type GtkLabelSetLineWrap = unsafe extern "C" fn(*mut c_void, c_int);
type GtkEntryNew = unsafe extern "C" fn() -> *mut c_void;
type GtkEntryGetText = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type GtkEntrySetText = unsafe extern "C" fn(*mut c_void, *const c_char);
type GtkEntrySetPlaceholderText = unsafe extern "C" fn(*mut c_void, *const c_char);
type GtkEntrySetWidthChars = unsafe extern "C" fn(*mut c_void, c_int);
type GtkEntrySetVisibility = unsafe extern "C" fn(*mut c_void, c_int);
type GtkButtonNewWithLabel = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GtkCheckButtonNewWithLabel = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GtkToggleButtonGetActive = unsafe extern "C" fn(*mut c_void) -> c_int;
type GtkToggleButtonSetActive = unsafe extern "C" fn(*mut c_void, c_int);
type GtkMenuNew = unsafe extern "C" fn() -> *mut c_void;
type GtkMenuItemNewWithLabel = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type GtkMenuShellAppend = unsafe extern "C" fn(*mut c_void, *mut c_void);
type GtkWindowPresent = unsafe extern "C" fn(*mut c_void);
type GtkFileChooserDialogNew = unsafe extern "C" fn(
    *const c_char,
    *mut c_void,
    c_int,
    ...
) -> *mut c_void;
type GtkFileChooserGetFilename = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type GtkFileChooserSetCurrentFolder = unsafe extern "C" fn(*mut c_void, *const c_char);
type GtkFileChooserSetCurrentName = unsafe extern "C" fn(*mut c_void, *const c_char);
type GtkFileChooserSetDoOverwriteConfirmation = unsafe extern "C" fn(*mut c_void, c_int);
type GtkDialogRun = unsafe extern "C" fn(*mut c_void) -> c_int;
type GtkWidgetDestroy = unsafe extern "C" fn(*mut c_void);
type GtkWidgetShow = unsafe extern "C" fn(*mut c_void);
type GtkWidgetShowAll = unsafe extern "C" fn(*mut c_void);
type GtkWidgetHide = unsafe extern "C" fn(*mut c_void);
type GtkWidgetGrabFocus = unsafe extern "C" fn(*mut c_void);
type GtkWidgetSetMargin = unsafe extern "C" fn(*mut c_void, c_int);
type GtkWidgetSetAlign = unsafe extern "C" fn(*mut c_void, c_int);

type GAsyncReadyCallback = unsafe extern "C" fn(*mut c_void, *mut c_void, *mut c_void);

type GSignalConnectData = unsafe extern "C" fn(
    *mut c_void,
    *const c_char,
    *const c_void,
    *mut c_void,
    *mut c_void,
    c_int,
) -> c_ulong;

type WebKitWebViewNew = unsafe extern "C" fn() -> *mut c_void;
type WebKitWebViewLoadUri = unsafe extern "C" fn(*mut c_void, *const c_char);
type WebKitWebViewGetContext = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
type WebKitWebViewGetSettings = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
type WebKitWebViewGetTitle = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type WebKitWebViewRunJavascript =
    unsafe extern "C" fn(*mut c_void, *const c_char, *mut c_void, Option<GAsyncReadyCallback>, *mut c_void);
type WebKitWebViewSetZoomLevel = unsafe extern "C" fn(*mut c_void, c_double);
type WebKitSettingsSetBool = unsafe extern "C" fn(*mut c_void, c_int);
type WebKitDownloadSetDestination = unsafe extern "C" fn(*mut c_void, *const c_char);
type WebKitDownloadSetAllowOverwrite = unsafe extern "C" fn(*mut c_void, c_int);
type WebKitNavigationActionGetRequest = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
type WebKitUriRequestGetUri = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type WebKitWebContextGetCookieManager = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
type WebKitCookieManagerAddCookie = unsafe extern "C" fn(
    *mut c_void,
    *mut c_void,
    *mut c_void,
    GAsyncReadyCallback,
    *mut c_void,
);
type WebKitCookieManagerAddCookieFinish =
    unsafe extern "C" fn(*mut c_void, *mut c_void, *mut *mut c_void) -> c_int;
type WebKitUserContentManagerNew = unsafe extern "C" fn() -> *mut c_void;
type WebKitUserStyleSheetNew = unsafe extern "C" fn(
    *const c_char,
    c_int,
    c_int,
    *const *const c_char,
    *const *const c_char,
) -> *mut c_void;
type WebKitUserContentManagerAddStyleSheet = unsafe extern "C" fn(*mut c_void, *mut c_void);
type WebKitWebViewNewWithUserContentManager = unsafe extern "C" fn(*mut c_void) -> *mut c_void;
type SoupCookieNew = unsafe extern "C" fn(
    *const c_char,
    *const c_char,
    *const c_char,
    *const c_char,
    c_int,
) -> *mut c_void;
type SoupCookieSetFlag = unsafe extern "C" fn(*mut c_void, c_int);

type AppIndicatorNew = unsafe extern "C" fn(*const c_char, *const c_char, c_int) -> *mut c_void;
type AppIndicatorSetStatus = unsafe extern "C" fn(*mut c_void, c_int);
type AppIndicatorSetMenu = unsafe extern "C" fn(*mut c_void, *mut c_void);
type AppIndicatorSetTitle = unsafe extern "C" fn(*mut c_void, *const c_char);
type AppIndicatorSetIconFull = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char);
type AppIndicatorSetIconThemePath = unsafe extern "C" fn(*mut c_void, *const c_char);
type AppIndicatorSetSecondaryActivateTarget = unsafe extern "C" fn(*mut c_void, *mut c_void);

/// Optional StatusNotifierItem/AppIndicator bridge for the Linux system tray.
pub struct AppIndicatorApi {
    _library: Library,
    new_indicator: AppIndicatorNew,
    set_status: AppIndicatorSetStatus,
    set_menu: AppIndicatorSetMenu,
    set_title: AppIndicatorSetTitle,
    set_icon_full: AppIndicatorSetIconFull,
    set_icon_theme_path: Option<AppIndicatorSetIconThemePath>,
    set_secondary_activate_target: Option<AppIndicatorSetSecondaryActivateTarget>,
}

impl AppIndicatorApi {
    pub fn load() -> Option<Self> {
        let library = load_library(&[
            "libayatana-appindicator3.so.1".to_string(),
            "libayatana-appindicator3.so".to_string(),
            "libappindicator3.so.1".to_string(),
            "libappindicator3.so".to_string(),
        ])
        .ok()?;
        let new_indicator = unsafe { symbol::<AppIndicatorNew>(&library, "app_indicator_new").ok()? };
        let set_status = unsafe { symbol::<AppIndicatorSetStatus>(&library, "app_indicator_set_status").ok()? };
        let set_menu = unsafe { symbol::<AppIndicatorSetMenu>(&library, "app_indicator_set_menu").ok()? };
        let set_title = unsafe { symbol::<AppIndicatorSetTitle>(&library, "app_indicator_set_title").ok()? };
        let set_icon_full = unsafe { symbol::<AppIndicatorSetIconFull>(&library, "app_indicator_set_icon_full").ok()? };
        let set_icon_theme_path = unsafe {
            library
                .get::<AppIndicatorSetIconThemePath>(b"app_indicator_set_icon_theme_path\0")
                .ok()
                .map(|value| *value)
        };
        let set_secondary_activate_target = unsafe {
            library
                .get::<AppIndicatorSetSecondaryActivateTarget>(
                    b"app_indicator_set_secondary_activate_target\0",
                )
                .ok()
                .map(|value| *value)
        };
        Some(Self {
            _library: library,
            new_indicator,
            set_status,
            set_menu,
            set_title,
            set_icon_full,
            set_icon_theme_path,
            set_secondary_activate_target,
        })
    }

    pub fn new(&self, id: *const c_char, icon_name: *const c_char, category: c_int) -> *mut c_void {
        unsafe { (self.new_indicator)(id, icon_name, category) }
    }

    pub fn set_status(&self, indicator: *mut c_void, status: c_int) {
        unsafe { (self.set_status)(indicator, status) }
    }

    pub fn set_menu(&self, indicator: *mut c_void, menu: *mut c_void) {
        unsafe { (self.set_menu)(indicator, menu) }
    }

    pub fn set_title(&self, indicator: *mut c_void, title: *const c_char) {
        unsafe { (self.set_title)(indicator, title) }
    }

    pub fn set_icon_full(&self, indicator: *mut c_void, icon_name: *const c_char, description: *const c_char) {
        unsafe { (self.set_icon_full)(indicator, icon_name, description) }
    }

    pub fn set_icon_theme_path(&self, indicator: *mut c_void, path: *const c_char) {
        if let Some(set_path) = self.set_icon_theme_path {
            unsafe { set_path(indicator, path) }
        }
    }

    pub fn set_secondary_activate_target(&self, indicator: *mut c_void, item: *mut c_void) {
        if let Some(set_target) = self.set_secondary_activate_target {
            unsafe { set_target(indicator, item) }
        }
    }
}

pub struct Api {
    _gtk: Library,
    _gobject: Library,
    _webkit: Library,
    _soup: Library,

    pub gtk_init: GtkInit,
    pub gtk_main: GtkMain,
    pub gtk_main_quit: GtkMain,
    pub gtk_window_new: GtkWindowNew,
    pub gtk_window_set_title: GtkWindowSetTitle,
    pub gtk_window_set_default_size: GtkWindowSetDefaultSize,
    pub gtk_window_resize: GtkWindowResize,
    pub gtk_window_set_position: GtkWindowSetPosition,
    pub gtk_window_present: GtkWindowPresent,
    pub gtk_window_set_default_icon_from_file: GtkWindowSetDefaultIconFromFile,
    pub gtk_menu_new: GtkMenuNew,
    pub gtk_menu_item_new_with_label: GtkMenuItemNewWithLabel,
    pub gtk_menu_shell_append: GtkMenuShellAppend,
    pub gtk_container_add: GtkContainerAdd,
    pub gtk_box_new: GtkBoxNew,
    pub gtk_box_pack_start: GtkBoxPackStart,
    pub gtk_label_new: GtkLabelNew,
    pub gtk_label_set_text: GtkLabelSetText,
    pub gtk_label_set_markup: GtkLabelSetMarkup,
    pub gtk_label_set_xalign: GtkLabelSetXalign,
    pub gtk_label_set_line_wrap: GtkLabelSetLineWrap,
    pub gtk_entry_new: GtkEntryNew,
    pub gtk_entry_get_text: GtkEntryGetText,
    pub gtk_entry_set_text: GtkEntrySetText,
    pub gtk_entry_set_placeholder_text: GtkEntrySetPlaceholderText,
    pub gtk_entry_set_width_chars: GtkEntrySetWidthChars,
    pub gtk_entry_set_visibility: GtkEntrySetVisibility,
    pub gtk_button_new_with_label: GtkButtonNewWithLabel,
    pub gtk_check_button_new_with_label: GtkCheckButtonNewWithLabel,
    pub gtk_toggle_button_get_active: GtkToggleButtonGetActive,
    pub gtk_toggle_button_set_active: GtkToggleButtonSetActive,
    pub gtk_file_chooser_dialog_new: GtkFileChooserDialogNew,
    pub gtk_file_chooser_get_filename: GtkFileChooserGetFilename,
    pub gtk_file_chooser_set_current_folder: GtkFileChooserSetCurrentFolder,
    pub gtk_file_chooser_set_current_name: GtkFileChooserSetCurrentName,
    pub gtk_file_chooser_set_do_overwrite_confirmation: GtkFileChooserSetDoOverwriteConfirmation,
    pub gtk_dialog_run: GtkDialogRun,
    pub gtk_widget_destroy: GtkWidgetDestroy,
    pub gtk_widget_show: GtkWidgetShow,
    pub gtk_widget_show_all: GtkWidgetShowAll,
    pub gtk_widget_hide: GtkWidgetHide,
    pub gtk_widget_grab_focus: GtkWidgetGrabFocus,
    pub gtk_widget_set_margin_start: GtkWidgetSetMargin,
    pub gtk_widget_set_margin_end: GtkWidgetSetMargin,
    pub gtk_widget_set_margin_top: GtkWidgetSetMargin,
    pub gtk_widget_set_margin_bottom: GtkWidgetSetMargin,
    pub gtk_widget_set_valign: GtkWidgetSetAlign,
    pub gtk_widget_set_halign: GtkWidgetSetAlign,

    pub g_signal_connect_data: GSignalConnectData,
    pub g_log_set_handler: Option<GLogSetHandler>,

    pub webkit_web_view_new: WebKitWebViewNew,
    pub webkit_web_view_load_uri: WebKitWebViewLoadUri,
    pub webkit_web_view_get_context: WebKitWebViewGetContext,
    pub webkit_web_view_get_settings: WebKitWebViewGetSettings,
    pub webkit_web_view_get_title: WebKitWebViewGetTitle,
    pub webkit_web_view_run_javascript: WebKitWebViewRunJavascript,
    pub webkit_web_view_set_zoom_level: WebKitWebViewSetZoomLevel,
    pub webkit_settings_set_javascript_can_access_clipboard: WebKitSettingsSetBool,
    pub webkit_settings_set_enable_developer_extras: WebKitSettingsSetBool,
    pub webkit_download_set_destination: WebKitDownloadSetDestination,
    pub webkit_download_set_allow_overwrite: Option<WebKitDownloadSetAllowOverwrite>,
    pub webkit_navigation_action_get_request: WebKitNavigationActionGetRequest,
    pub webkit_uri_request_get_uri: WebKitUriRequestGetUri,
    pub webkit_web_context_get_cookie_manager: WebKitWebContextGetCookieManager,
    pub webkit_cookie_manager_add_cookie: WebKitCookieManagerAddCookie,
    pub webkit_cookie_manager_add_cookie_finish: WebKitCookieManagerAddCookieFinish,
    pub webkit_user_content_manager_new: WebKitUserContentManagerNew,
    pub webkit_user_style_sheet_new: WebKitUserStyleSheetNew,
    pub webkit_user_content_manager_add_style_sheet: WebKitUserContentManagerAddStyleSheet,
    pub webkit_web_view_new_with_user_content_manager: WebKitWebViewNewWithUserContentManager,

    pub soup_cookie_new: SoupCookieNew,
    pub soup_cookie_set_secure: SoupCookieSetFlag,
    pub soup_cookie_set_http_only: SoupCookieSetFlag,
}

fn load_library(candidates: &[String]) -> Result<Library, String> {
    let mut errors = Vec::new();
    for candidate in candidates {
        match unsafe { Library::new(candidate) } {
            Ok(library) => return Ok(library),
            Err(error) => errors.push(format!("{candidate}: {error}")),
        }
    }
    Err(errors.join("; "))
}

unsafe fn symbol<T: Copy>(library: &Library, name: &str) -> Result<T, String> {
    let cname = CString::new(name).map_err(|_| format!("Invalid symbol name: {name}"))?;
    library
        .get::<T>(cname.as_bytes_with_nul())
        .map(|value| *value)
        .map_err(|error| format!("Missing symbol {name}: {error}"))
}

impl Api {
    pub fn load() -> Result<Api, String> {
        let gtk = load_library(&["libgtk-3.so.0".to_string(), "libgtk-3.so".to_string()])
            .map_err(|error| format!("GTK 3 is required for the REVA desktop client ({error})."))?;
        let gobject = load_library(&[
            "libgobject-2.0.so.0".to_string(),
            "libgobject-2.0.so".to_string(),
        ])
        .map_err(|error| format!("GLib is required for the REVA desktop client ({error})."))?;

        let mut webkit_names = Vec::new();
        if let Ok(custom) = std::env::var("REVA_WEBKIT_LIB") {
            if !custom.trim().is_empty() {
                webkit_names.push(custom);
            }
        }
        webkit_names.extend([
            "libwebkit2gtk-4.1.so.0".to_string(),
            "libwebkit2gtk-4.0.so.0".to_string(),
            "libwebkit2gtk-4.1.so".to_string(),
            "libwebkit2gtk-4.0.so".to_string(),
        ]);
        let webkit = load_library(&webkit_names).map_err(|error| {
            format!(
                "WebKit2GTK 4.0 or 4.1 is required for the REVA desktop client ({error}). \
                 On Debian/Ubuntu install libwebkit2gtk-4.1-0 and libgtk-3-0."
            )
        })?;
        let soup = load_library(&[
            "libsoup-3.0.so.0".to_string(),
            "libsoup-3.0.so".to_string(),
            "libsoup-2.4.so.2".to_string(),
            "libsoup-2.4.so".to_string(),
        ])
        .map_err(|error| format!("libsoup is required for the REVA desktop client ({error})."))?;

        macro_rules! load_fields {
            ($library:expr, $( $field:ident : $name:literal ),* $(,)? ) => {
                $(
                    let $field = unsafe { symbol(&$library, $name) }?;
                )*
            };
        }

        load_fields!(
            gtk,
            gtk_init: "gtk_init",
            gtk_main: "gtk_main",
            gtk_main_quit: "gtk_main_quit",
            gtk_window_new: "gtk_window_new",
            gtk_window_set_title: "gtk_window_set_title",
            gtk_window_set_default_size: "gtk_window_set_default_size",
            gtk_window_resize: "gtk_window_resize",
            gtk_window_set_position: "gtk_window_set_position",
            gtk_window_present: "gtk_window_present",
            gtk_window_set_default_icon_from_file: "gtk_window_set_default_icon_from_file",
            gtk_menu_new: "gtk_menu_new",
            gtk_menu_item_new_with_label: "gtk_menu_item_new_with_label",
            gtk_menu_shell_append: "gtk_menu_shell_append",
            gtk_container_add: "gtk_container_add",
            gtk_box_new: "gtk_box_new",
            gtk_box_pack_start: "gtk_box_pack_start",
            gtk_label_new: "gtk_label_new",
            gtk_label_set_text: "gtk_label_set_text",
            gtk_label_set_markup: "gtk_label_set_markup",
            gtk_label_set_xalign: "gtk_label_set_xalign",
            gtk_label_set_line_wrap: "gtk_label_set_line_wrap",
            gtk_entry_new: "gtk_entry_new",
            gtk_entry_get_text: "gtk_entry_get_text",
            gtk_entry_set_text: "gtk_entry_set_text",
            gtk_entry_set_placeholder_text: "gtk_entry_set_placeholder_text",
            gtk_entry_set_width_chars: "gtk_entry_set_width_chars",
            gtk_entry_set_visibility: "gtk_entry_set_visibility",
            gtk_button_new_with_label: "gtk_button_new_with_label",
            gtk_check_button_new_with_label: "gtk_check_button_new_with_label",
            gtk_toggle_button_get_active: "gtk_toggle_button_get_active",
            gtk_toggle_button_set_active: "gtk_toggle_button_set_active",
            gtk_file_chooser_dialog_new: "gtk_file_chooser_dialog_new",
            gtk_file_chooser_get_filename: "gtk_file_chooser_get_filename",
            gtk_file_chooser_set_current_folder: "gtk_file_chooser_set_current_folder",
            gtk_file_chooser_set_current_name: "gtk_file_chooser_set_current_name",
            gtk_file_chooser_set_do_overwrite_confirmation: "gtk_file_chooser_set_do_overwrite_confirmation",
            gtk_dialog_run: "gtk_dialog_run",
            gtk_widget_destroy: "gtk_widget_destroy",
            gtk_widget_show: "gtk_widget_show",
            gtk_widget_show_all: "gtk_widget_show_all",
            gtk_widget_hide: "gtk_widget_hide",
            gtk_widget_grab_focus: "gtk_widget_grab_focus",
            gtk_widget_set_margin_start: "gtk_widget_set_margin_start",
            gtk_widget_set_margin_end: "gtk_widget_set_margin_end",
            gtk_widget_set_margin_top: "gtk_widget_set_margin_top",
            gtk_widget_set_margin_bottom: "gtk_widget_set_margin_bottom",
            gtk_widget_set_valign: "gtk_widget_set_valign",
            gtk_widget_set_halign: "gtk_widget_set_halign",
        );

        load_fields!(
            gobject,
            g_signal_connect_data: "g_signal_connect_data",
        );

        load_fields!(
            webkit,
            webkit_web_view_new: "webkit_web_view_new",
            webkit_web_view_load_uri: "webkit_web_view_load_uri",
            webkit_web_view_get_context: "webkit_web_view_get_context",
            webkit_web_view_get_settings: "webkit_web_view_get_settings",
            webkit_web_view_get_title: "webkit_web_view_get_title",
            webkit_web_view_run_javascript: "webkit_web_view_run_javascript",
            webkit_web_view_set_zoom_level: "webkit_web_view_set_zoom_level",
            webkit_settings_set_javascript_can_access_clipboard:
                "webkit_settings_set_javascript_can_access_clipboard",
            webkit_settings_set_enable_developer_extras:
                "webkit_settings_set_enable_developer_extras",
            webkit_download_set_destination: "webkit_download_set_destination",
            webkit_navigation_action_get_request: "webkit_navigation_action_get_request",
            webkit_uri_request_get_uri: "webkit_uri_request_get_uri",
            webkit_web_context_get_cookie_manager: "webkit_web_context_get_cookie_manager",
            webkit_cookie_manager_add_cookie: "webkit_cookie_manager_add_cookie",
            webkit_cookie_manager_add_cookie_finish: "webkit_cookie_manager_add_cookie_finish",
            webkit_user_content_manager_new: "webkit_user_content_manager_new",
            webkit_user_style_sheet_new: "webkit_user_style_sheet_new",
            webkit_user_content_manager_add_style_sheet: "webkit_user_content_manager_add_style_sheet",
            webkit_web_view_new_with_user_content_manager:
                "webkit_web_view_new_with_user_content_manager",
        );

        load_fields!(
            soup,
            soup_cookie_new: "soup_cookie_new",
            soup_cookie_set_secure: "soup_cookie_set_secure",
            soup_cookie_set_http_only: "soup_cookie_set_http_only",
        );

        let g_log_set_handler = unsafe {
            gtk.get::<GLogSetHandler>(b"g_log_set_handler\0")
                .ok()
                .map(|value| *value)
        }
        .or_else(|| unsafe {
            gobject
                .get::<GLogSetHandler>(b"g_log_set_handler\0")
                .ok()
                .map(|value| *value)
        });
        let webkit_download_set_allow_overwrite = unsafe {
            webkit
                .get::<WebKitDownloadSetAllowOverwrite>(b"webkit_download_set_allow_overwrite\0")
                .ok()
                .map(|value| *value)
        };

        Ok(Api {
            _gtk: gtk,
            _gobject: gobject,
            _webkit: webkit,
            _soup: soup,
            gtk_init,
            gtk_main,
            gtk_main_quit,
            gtk_window_new,
            gtk_window_set_title,
            gtk_window_set_default_size,
            gtk_window_resize,
            gtk_window_set_position,
            gtk_window_present,
            gtk_window_set_default_icon_from_file,
            gtk_menu_new,
            gtk_menu_item_new_with_label,
            gtk_menu_shell_append,
            gtk_container_add,
            gtk_box_new,
            gtk_box_pack_start,
            gtk_label_new,
            gtk_label_set_text,
            gtk_label_set_markup,
            gtk_label_set_xalign,
            gtk_label_set_line_wrap,
            gtk_entry_new,
            gtk_entry_get_text,
            gtk_entry_set_text,
            gtk_entry_set_placeholder_text,
            gtk_entry_set_width_chars,
            gtk_entry_set_visibility,
            gtk_button_new_with_label,
            gtk_check_button_new_with_label,
            gtk_toggle_button_get_active,
            gtk_toggle_button_set_active,
            gtk_file_chooser_dialog_new,
            gtk_file_chooser_get_filename,
            gtk_file_chooser_set_current_folder,
            gtk_file_chooser_set_current_name,
            gtk_file_chooser_set_do_overwrite_confirmation,
            gtk_dialog_run,
            gtk_widget_destroy,
            gtk_widget_show,
            gtk_widget_show_all,
            gtk_widget_hide,
            gtk_widget_grab_focus,
            gtk_widget_set_margin_start,
            gtk_widget_set_margin_end,
            gtk_widget_set_margin_top,
            gtk_widget_set_margin_bottom,
            gtk_widget_set_valign,
            gtk_widget_set_halign,
            g_signal_connect_data,
            webkit_web_view_new,
            webkit_web_view_load_uri,
            webkit_web_view_get_context,
            webkit_web_view_get_settings,
            webkit_web_view_get_title,
            webkit_web_view_run_javascript,
            webkit_web_view_set_zoom_level,
            webkit_settings_set_javascript_can_access_clipboard,
            webkit_settings_set_enable_developer_extras,
            webkit_download_set_destination,
            webkit_download_set_allow_overwrite,
            webkit_navigation_action_get_request,
            webkit_uri_request_get_uri,
            webkit_web_context_get_cookie_manager,
            webkit_cookie_manager_add_cookie,
            webkit_cookie_manager_add_cookie_finish,
            webkit_user_content_manager_new,
            webkit_user_style_sheet_new,
            webkit_user_content_manager_add_style_sheet,
            webkit_web_view_new_with_user_content_manager,
            soup_cookie_new,
            soup_cookie_set_secure,
            soup_cookie_set_http_only,
            g_log_set_handler,
        })
    }

    pub fn silence_gtk_logs(&self) {
        if let Some(set_handler) = self.g_log_set_handler {
            unsafe {
                // G_LOG_LEVEL_WARNING | MESSAGE | INFO | DEBUG (errors excluded).
                set_handler(ptr::null(), 240, Some(discard_log), ptr::null_mut());
            }
        }
    }
}
