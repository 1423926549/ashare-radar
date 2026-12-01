#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::PathBuf;
use std::sync::Mutex as StdMutex;

use ashare_core::models::WsBroadcast;
use ashare_server::{start_server, ServerConfig};
use serde::Serialize;
use tauri::image::Image;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::ManagerExt as AutostartExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex as AsyncMutex;
use tracing::{error, info, warn};

const DEFAULT_UPDATE_ENDPOINT: &str =
    "https://github.com/1423926549/ashare-radar/releases/latest/download/latest.json";

struct DesktopState {
    init_script: String,
    boss_hidden: StdMutex<bool>,
    mini_was_visible: StdMutex<bool>,
    pending_update: AsyncMutex<Option<(Update, Vec<u8>)>>,
}

#[derive(Serialize)]
struct UpdateInfo {
    available: bool,
    current_version: String,
    version: Option<String>,
    notes: Option<String>,
    pub_date: Option<String>,
}

#[derive(Clone, Serialize)]
struct UpdateProgress {
    downloaded: u64,
    total: Option<u64>,
    percent: u8,
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

fn build_updater(
    app: &AppHandle,
    custom_endpoint: Option<String>,
    fallback_endpoints: Option<Vec<String>>,
) -> Result<tauri_plugin_updater::Updater, String> {
    let mut urls: Vec<url::Url> = Vec::new();
    let primary = custom_endpoint.unwrap_or_default().trim().to_string();
    let primary_str = if primary.is_empty() {
        DEFAULT_UPDATE_ENDPOINT.to_string()
    } else {
        primary
    };
    let parsed_primary =
        url::Url::parse(&primary_str).map_err(|e| format!("更新地址格式无效 ({primary_str}): {e}"))?;
    urls.push(parsed_primary);

    if let Some(fallbacks) = fallback_endpoints {
        for raw in fallbacks {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parsed =
                url::Url::parse(trimmed).map_err(|e| format!("备用更新地址格式无效 ({trimmed}): {e}"))?;
            if !urls.iter().any(|u| u == &parsed) {
                urls.push(parsed);
            }
        }
    }

    app.updater_builder()
        .endpoints(urls)
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn check_for_update(
    app: AppHandle,
    custom_endpoint: Option<String>,
    fallback_endpoints: Option<Vec<String>>,
) -> Result<UpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let updater = build_updater(&app, custom_endpoint, fallback_endpoints)?;
    match updater.check().await.map_err(|e| format!("检查更新失败: {e}"))? {
        Some(update) => Ok(UpdateInfo {
            available: true,
            current_version,
            version: Some(update.version),
            notes: update.body,
            pub_date: update.date.map(|d| d.to_string()),
        }),
        None => Ok(UpdateInfo {
            available: false,
            current_version,
            version: None,
            notes: None,
            pub_date: None,
        }),
    }
}

#[tauri::command]
async fn download_update(
    app: AppHandle,
    state: tauri::State<'_, DesktopState>,
    custom_endpoint: Option<String>,
    fallback_endpoints: Option<Vec<String>>,
) -> Result<UpdateInfo, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let updater = build_updater(&app, custom_endpoint, fallback_endpoints)?;
    let Some(update) = updater.check().await.map_err(|e| format!("检查更新失败: {e}"))? else {
        return Ok(UpdateInfo {
            available: false,
            current_version,
            version: None,
            notes: None,
            pub_date: None,
        });
    };

    let info = UpdateInfo {
        available: true,
        current_version,
        version: Some(update.version.clone()),
        notes: update.body.clone(),
        pub_date: update.date.map(|d| d.to_string()),
    };

    let mut downloaded_acc: u64 = 0;
    let progress_app = app.clone();
    let bytes = update
        .download(
            move |chunk_len, content_len| {
                downloaded_acc = downloaded_acc.saturating_add(chunk_len as u64);
                let percent = match content_len {
                    Some(total) if total > 0 => {
                        ((downloaded_acc.saturating_mul(100)) / total).min(100) as u8
                    }
                    _ => 0,
                };
                let _ = progress_app.emit(
                    "update-progress",
                    UpdateProgress {
                        downloaded: downloaded_acc,
                        total: content_len,
                        percent,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|e| format!("后台下载更新失败: {e}"))?;

    *state.pending_update.lock().await = Some((update, bytes));
    Ok(info)
}

#[tauri::command]
async fn apply_downloaded_update(
    app: AppHandle,
    state: tauri::State<'_, DesktopState>,
) -> Result<(), String> {
    let pending = state.pending_update.lock().await.take();
    let Some((update, bytes)) = pending else {
        return Err("尚未下载待安装的更新包".to_string());
    };
    update
        .install(bytes)
        .map_err(|e| format!("安装更新失败: {e}"))?;
    app.restart();
}

#[tauri::command]
async fn install_update(
    app: AppHandle,
    custom_endpoint: Option<String>,
    fallback_endpoints: Option<Vec<String>>,
) -> Result<(), String> {
    let updater = build_updater(&app, custom_endpoint, fallback_endpoints)?;
    let Some(update) = updater.check().await.map_err(|e| format!("检查更新失败: {e}"))? else {
        return Err("当前已是最新版本".to_string());
    };

    let mut downloaded_acc: u64 = 0;
    let progress_app = app.clone();
    update
        .download_and_install(
            move |chunk_len, content_len| {
                downloaded_acc = downloaded_acc.saturating_add(chunk_len as u64);
                let percent = match content_len {
                    Some(total) if total > 0 => {
                        ((downloaded_acc.saturating_mul(100)) / total).min(100) as u8
                    }
                    _ => 0,
                };
                let _ = progress_app.emit(
                    "update-progress",
                    UpdateProgress {
                        downloaded: downloaded_acc,
                        total: content_len,
                        percent,
                    },
                );
            },
            || {},
        )
        .await
        .map_err(|e| format!("下载或安装更新失败: {e}"))?;

    app.restart();
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    if enabled {
        app.autolaunch().enable().map_err(|e| e.to_string())?;
    } else {
        app.autolaunch().disable().map_err(|e| e.to_string())?;
    }
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

fn register_boss_shortcut(app: &AppHandle, shortcut: &str) -> Result<String, String> {
    let trimmed = shortcut.trim();
    if trimmed.is_empty() {
        return Err("老板键不能为空".to_string());
    }
    let _ = app.global_shortcut().unregister_all();
    app.global_shortcut()
        .register(trimmed)
        .map_err(|e| format!("全局快捷键无效或已被占用 ({trimmed}): {e}"))?;
    Ok(trimmed.to_string())
}

#[tauri::command]
fn set_boss_key(app: AppHandle, shortcut: String) -> Result<String, String> {
    register_boss_shortcut(&app, &shortcut)
}

fn toggle_boss_hide(app: &AppHandle, state: &DesktopState) {
    let mut hidden = state.boss_hidden.lock().unwrap();
    let mut mini_was = state.mini_was_visible.lock().unwrap();
    if *hidden {
        let _ = show_main_window(app.clone());
        if *mini_was {
            if let Some(mini) = app.get_webview_window("mini") {
                let _ = mini.show();
            }
        }
        *hidden = false;
    } else {
        let mini_visible = app
            .get_webview_window("mini")
            .and_then(|m| m.is_visible().ok())
            .unwrap_or(false);
        *mini_was = mini_visible;
        if let Some(mini) = app.get_webview_window("mini") {
            let _ = mini.hide();
        }
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.hide();
        }
        *hidden = true;
    }
}

#[tauri::command]
fn focus_symbol(
    app: AppHandle,
    state: tauri::State<'_, DesktopState>,
    symbol: String,
) -> Result<(), String> {
    *state.boss_hidden.lock().unwrap() = false;
    show_main_window(app.clone())?;
    let _ = app.emit("select-symbol", symbol);
    Ok(())
}

#[tauri::command]
fn sync_desktop_appearance(
    app: AppHandle,
    theme: String,
    mini_opacity: f32,
    mini_symbols: Vec<String>,
) -> Result<(), String> {
    app.emit(
        "settings-synced",
        serde_json::json!({
            "theme": theme,
            "mini_opacity": mini_opacity,
            "mini_symbols": mini_symbols,
        }),
    )
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn toggle_always_on_top(app: AppHandle) -> Result<bool, String> {
    let win = app
        .get_webview_window("main")
        .ok_or_else(|| "主窗口未找到".to_string())?;
    let next = !win.is_always_on_top().map_err(|e| e.to_string())?;
    win.set_always_on_top(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn show_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
    Ok(())
}

#[tauri::command]
fn toggle_mini_bar(app: AppHandle, state: tauri::State<'_, DesktopState>) -> Result<bool, String> {
    toggle_mini_bar_inner(&app, &state.init_script)
}

fn toggle_mini_bar_inner(app: &AppHandle, init_script: &str) -> Result<bool, String> {
    if let Some(mini) = app.get_webview_window("mini") {
        let visible = mini.is_visible().unwrap_or(false);
        if visible {
            mini.hide().map_err(|e| e.to_string())?;
            return Ok(false);
        } else {
            mini.show().map_err(|e| e.to_string())?;
            let _ = mini.set_focus();
            return Ok(true);
        }
    }

    WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("index.html?mode=mini".into()))
        .title("A-Share Radar 悬浮盯盘条")
        .inner_size(600.0, 58.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .initialization_script(init_script)
        .build()
        .map_err(|e| e.to_string())?;

    Ok(true)
}

fn resolve_desktop_data_dir(app: &AppHandle) -> PathBuf {
    let local_db = PathBuf::from("data/ashare-radar.db");
    if local_db.exists() {
        return PathBuf::from("data");
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(root) = exe.parent().and_then(|p| p.parent()).and_then(|p| p.parent()) {
            let candidate = root.join("data");
            if candidate.join("ashare-radar.db").exists() {
                return candidate;
            }
        }
    }
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("data"))
        .join("data")
}

fn log_fatal_error(data_dir: &PathBuf, msg: &str) {
    error!("{msg}");
    let _ = std::fs::create_dir_all(data_dir);
    let _ = std::fs::write(data_dir.join("desktop-error.log"), msg);
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "ashare_desktop=info,ashare_server=info,ashare_core=info".into()),
        )
        .init();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(st) = app.try_state::<DesktopState>() {
                *st.boss_hidden.lock().unwrap() = false;
            }
            let _ = show_main_window(app.clone());
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        if let Some(st) = app.try_state::<DesktopState>() {
                            toggle_boss_hide(app, &st);
                        }
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![
            get_app_version,
            check_for_update,
            download_update,
            apply_downloaded_update,
            install_update,
            get_autostart,
            set_autostart,
            set_boss_key,
            focus_symbol,
            sync_desktop_appearance,
            toggle_always_on_top,
            show_main_window,
            toggle_mini_bar
        ])
        .setup(|app| {
            let data_dir = resolve_desktop_data_dir(app.handle());
            info!("Starting desktop embedded server with data_dir={}", data_dir.display());
            let started = match tauri::async_runtime::block_on(start_server(ServerConfig {
                data_dir: data_dir.clone(),
                web_dir: None,
                host_override: Some("127.0.0.1".to_string()),
                port_override: None,
                fallback_ephemeral_port: true,
                warm_up_async: true,
            })) {
                Ok(s) => s,
                Err(e) => {
                    log_fatal_error(&data_dir, &format!("Failed to start embedded server: {e:?}"));
                    return Err(e.into());
                }
            };

            let port = started.addr.port();
            let start_minimized = started.initial_settings.start_minimized;
            let boss_key = started.initial_settings.boss_key.clone();
            let init_script = format!(
                "window.__ASHARE_API_BASE__ = 'http://127.0.0.1:{port}'; window.__ASHARE_DESKTOP__ = true;"
            );
            app.manage(DesktopState {
                init_script: init_script.clone(),
                boss_hidden: StdMutex::new(start_minimized),
                mini_was_visible: StdMutex::new(false),
                pending_update: AsyncMutex::new(None),
            });

            if let Err(e) = register_boss_shortcut(app.handle(), &boss_key) {
                warn!("Initial boss key registration skipped: {e}");
            }

            // Build main workbench window with injected local server port
            let main_win = match WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("A-Share Radar · 晨雾流体玻璃盯盘台")
                .inner_size(1440.0, 900.0)
                .min_inner_size(980.0, 640.0)
                .visible(!start_minimized)
                .focused(!start_minimized)
                .center()
                .initialization_script(&init_script)
                .build()
            {
                Ok(w) => w,
                Err(e) => {
                    log_fatal_error(&data_dir, &format!("Failed to build main window: {e:?}"));
                    return Err(e.into());
                }
            };
            info!("Main desktop window created on http://127.0.0.1:{port}");

            // Close-to-tray so background market monitoring & alerts keep running
            let win_clone = main_win.clone();
            main_win.on_window_event(move |event| {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = win_clone.hide();
                }
            });

            // System Tray menu & icon
            let show_item = MenuItemBuilder::with_id("show_main", "显示主窗口").build(app)?;
            let mini_item = MenuItemBuilder::with_id("toggle_mini", "切换悬浮盯盘条").build(app)?;
            let pin_item = MenuItemBuilder::with_id("toggle_pin", "切换窗口置顶").build(app)?;
            let update_item = MenuItemBuilder::with_id("check_update", "检查更新").build(app)?;
            let quit_item = MenuItemBuilder::with_id("quit", "退出 A-Share Radar").build(app)?;

            let tray_menu = MenuBuilder::new(app)
                .item(&show_item)
                .item(&mini_item)
                .item(&pin_item)
                .item(&update_item)
                .separator()
                .item(&quit_item)
                .build()?;

            let tray_icon = Image::from_bytes(include_bytes!("../icons/icon.png"))?;
            let tray_init_script = init_script.clone();
            TrayIconBuilder::new()
                .icon(tray_icon)
                .tooltip("A-Share Radar · 中国股市监控")
                .menu(&tray_menu)
                .on_menu_event(move |app, event| match event.id().as_ref() {
                    "show_main" => {
                        let _ = show_main_window(app.clone());
                    }
                    "toggle_mini" => {
                        let _ = toggle_mini_bar_inner(app, &tray_init_script);
                    }
                    "toggle_pin" => {
                        let _ = toggle_always_on_top(app.clone());
                    }
                    "check_update" => {
                        let _ = show_main_window(app.clone());
                        let _ = app.emit("open-update-check", ());
                    }
                    "quit" => {
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let _ = show_main_window(tray.app_handle().clone());
                    }
                })
                .build(app)?;

            // Forward real-time alert events to native Windows notifications
            let app_handle = app.handle().clone();
            let mut rx = started.tx.subscribe();
            tauri::async_runtime::spawn(async move {
                while let Ok(frame) = rx.recv().await {
                    if let WsBroadcast::AlertTriggered(ev) = frame {
                        let title = format!(
                            "[{}] {} ({})",
                            ev.severity.zh_label(),
                            ev.stock_name,
                            ev.symbol
                        );
                        let body = format!("{} — {}", ev.title, ev.description);
                        if let Err(e) = app_handle
                            .notification()
                            .builder()
                            .title(&title)
                            .body(&body)
                            .show()
                        {
                            warn!("Native desktop notification failed: {e}");
                        }
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("运行 A-Share Radar 桌面端失败");
}
