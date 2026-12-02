use crate::{bootstrap, native_runtime, AppState};
use agc_core::config::ConfigStore;
use agc_core::quota::{get_live_quota, LiveQuota};
use serde_json::Value;
use std::ffi::OsStr;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Window};

fn run_helper(directory: &Path, action: &str, args: &[&OsStr]) -> Result<Value, String> {
    let runtime = native_runtime::current()?;
    let mut command = std::process::Command::new(&runtime.node);
    command
        .current_dir(&runtime.root)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .arg(runtime.root.join("src/core/manage.cjs"))
        .arg(directory)
        .arg(action)
        .args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let output = command.output().map_err(|error| error.to_string())?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).trim().into());
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "Phản hồi từ bộ quản lý không hợp lệ.".into())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

fn require(app: &AppHandle) -> Result<(), String> {
    app.state::<AppState>().security.lock().unwrap().require()
}

#[tauri::command]
pub async fn get_quota(app: AppHandle, refresh: bool) -> Result<Value, String> {
    require(&app)?;
    blocking(move || {
        let state = app.state::<AppState>();
        if !ConfigStore::new(&state.data_dir).load().integration.telemetry_enabled {
            return serde_json::to_value(LiveQuota::empty()).map_err(|error| error.to_string());
        }
        if refresh {
            let mut guard = state.security.lock().unwrap();
            guard.require()?;
            run_helper(&state.data_dir, "refresh-quota", &[])
        } else {
            serde_json::to_value(get_live_quota(&state.data_dir)).map_err(|error| error.to_string())
        }
    })
    .await
}

#[tauri::command]
pub async fn usage(app: AppHandle, range: String) -> Result<Value, String> {
    require(&app)?;
    let range = match range.as_str() {
        "7d" => "7d",
        "30d" => "30d",
        "all" => "all",
        _ => "today",
    };
    blocking(move || {
        let state = app.state::<AppState>();
        run_helper(&state.data_dir, "usage", &[OsStr::new(range)])
    })
    .await
}

#[cfg(windows)]
fn choose_file(window: &Window, action: &str, kind: &str) -> Option<PathBuf> {
    let picker = rfd::FileDialog::new().set_parent(window);
    match action {
        "import-cues" => picker.set_title("Chọn thư mục Gundam-Startup-Cues").pick_folder(),
        "import-preset" => picker.set_title("Nhập preset").add_filter("Preset", &["json"]).pick_file(),
        "export-preset" => picker
            .set_title("Xuất preset")
            .set_file_name("antigravity-custom.agc.json")
            .add_filter("Preset", &["json"])
            .save_file(),
        "import-media" => {
            let extensions: &[&str] = match kind {
                "audio" | "startup-audio" | "end-audio" => &["mp3", "wav", "ogg", "m4a"],
                "wallpaper-video" => &["mp4", "webm"],
                "wallpaper-image" => &["png", "jpg", "jpeg", "webp", "gif"],
                "wallpaper" | "splash" => &["png", "jpg", "jpeg", "webp", "gif", "mp4", "webm"],
                _ => return None,
            };
            picker.set_title("Chọn media").add_filter("Media", extensions).pick_file()
        }
        _ => None,
    }
}

#[cfg(not(windows))]
fn choose_file(_window: &Window, _action: &str, _kind: &str) -> Option<PathBuf> {
    None
}

async fn file_action(
    app: AppHandle,
    window: Window,
    action: &'static str,
    kind: String,
) -> Result<Option<Value>, String> {
    require(&app)?;
    blocking(move || {
        let Some(file) = choose_file(&window, action, &kind) else {
            return Ok(None);
        };
        let state = app.state::<AppState>();
        let mut guard = state.security.lock().unwrap();
        guard.require()?;
        if action == "import-media" {
            run_helper(&state.data_dir, action, &[OsStr::new(&kind), file.as_os_str()])?;
        } else {
            run_helper(&state.data_dir, action, &[file.as_os_str()])?;
        }
        drop(guard);
        if action == "export-preset" {
            Ok(Some(Value::Bool(true)))
        } else {
            bootstrap(state).map(Some)
        }
    })
    .await
}

#[tauri::command]
pub async fn import_media(app: AppHandle, window: Window, kind: String) -> Result<Option<Value>, String> {
    file_action(app, window, "import-media", kind).await
}

#[tauri::command]
pub async fn import_cues(app: AppHandle, window: Window) -> Result<Option<Value>, String> {
    file_action(app, window, "import-cues", String::new()).await
}

#[tauri::command]
pub async fn import_preset(app: AppHandle, window: Window) -> Result<Option<Value>, String> {
    file_action(app, window, "import-preset", String::new()).await
}

#[tauri::command]
pub async fn export_preset(app: AppHandle, window: Window) -> Result<Option<Value>, String> {
    file_action(app, window, "export-preset", String::new()).await
}

#[tauri::command]
pub async fn preview_visual(app: AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    require(&app)?;
    blocking(move || {
        let state = app.state::<AppState>();
        let config = ConfigStore::new(&state.data_dir).load();
        let approved = [
            &config.splash.media_id,
            &config.wallpaper.media_id,
            &config.wallpaper.image_media_id,
            &config.wallpaper.video_media_id,
        ].contains(&&id);
        let (uuid, extension) = id.rsplit_once('.').ok_or("ID media không hợp lệ.")?;
        let valid_uuid = uuid.len() == 36 && uuid.bytes().enumerate().all(|(index, byte)| {
            if [8, 13, 18, 23].contains(&index) { byte == b'-' } else { byte.is_ascii_hexdigit() }
        });
        if !approved || !valid_uuid || !matches!(extension, "png" | "jpg" | "jpeg" | "gif" | "webp" | "mp4" | "webm") {
            return Err("Tài nguyên xem trước không hợp lệ.".into());
        }
        let root = std::fs::canonicalize(state.data_dir.join("assets")).map_err(|error| error.to_string())?;
        let path = std::fs::canonicalize(root.join(&id)).map_err(|error| error.to_string())?;
        if path.parent() != Some(root.as_path()) {
            return Err("Tài nguyên nằm ngoài thư mục media.".into());
        }
        let file = std::fs::File::open(path).map_err(|error| error.to_string())?;
        let meta = file.metadata().map_err(|error| error.to_string())?;
        const MAX_BYTES: u64 = 100 * 1024 * 1024;
        if !meta.is_file() || !(1..=MAX_BYTES).contains(&meta.len()) {
            return Err("File trống hoặc vượt quá 100 MB.".into());
        }
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.take(MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|error| error.to_string())?;
        if bytes.is_empty() || bytes.len() as u64 > MAX_BYTES {
            return Err("File trống hoặc vượt quá 100 MB.".into());
        }
        let mut guard = state.security.lock().unwrap();
        guard.require()?;
        Ok(tauri::ipc::Response::new(bytes))
    }).await
}
