//! Native lifecycle and explicit file-export boundary.
//! All hierarchy, history, validation and approval logic stays in the shared JS service.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ready {
    ready: bool,
    endpoint: String,
    ui_token: String,
    connection_file: String,
    mcp_command: Value,
}

struct Runtime {
    child: Mutex<Option<Child>>,
    endpoint: String,
    owner_token: String,
    public_info: Value,
    http: reqwest::Client,
}

impl Runtime {
    fn stop(&self) {
        if let Ok(mut guard) = self.child.lock() {
            if let Some(mut child) = guard.take() {
                // Closing only our child's stdin requests a graceful SQLite shutdown.
                drop(child.stdin.take());
                let deadline = Instant::now() + Duration::from_secs(4);
                loop {
                    match child.try_wait() {
                        Ok(Some(_)) => break,
                        _ if Instant::now() >= deadline => {
                            let _ = child.kill(); // Owned Child handle, never a port or foreign PID.
                            let _ = child.wait();
                            break;
                        }
                        _ => thread::sleep(Duration::from_millis(50)),
                    }
                }
            }
        }
    }
}
impl Drop for Runtime {
    fn drop(&mut self) {
        self.stop();
    }
}

fn start_runtime(app: &tauri::AppHandle) -> Result<Runtime, Box<dyn std::error::Error>> {
    let suffix = if cfg!(windows) { ".exe" } else { "" };
    let (node, resources) = if cfg!(debug_assertions) {
        let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let root = source
            .parent()
            .ok_or("Development source directory missing")?;
        let profile = root
            .join(".nw")
            .join("native-development")
            .join(&app.config().identifier);
        (profile.join("hierarchy-node.exe"), root.to_path_buf())
    } else {
        // The Windows bundle places both resources and Node beside this executable.
        // resource_dir() canonicalizes to a verbatim path that Node cannot use as cwd.
        let executable = std::env::current_exe()?;
        let directory = executable.parent().ok_or("No executable directory")?;
        (
            directory.join(format!("hierarchy-node{}", suffix)),
            directory.join("resources"),
        )
    };
    let entry = resources.join("runtime/server.mjs");
    if !node.is_file() || !entry.is_file() {
        return Err("The bundled Node runtime or JS resources are missing. Run scripts/desktop.mjs before building.".into());
    }
    let data = app.path().app_data_dir()?;
    fs::create_dir_all(&data)?;
    let mut command = Command::new(&node);
    // Tauri resource paths may use Windows verbatim prefixes. Node entry-point
    // resolution rejects those paths; resolve fixed resources from the owned cwd.
    command
        .arg("runtime/server.mjs")
        .arg("--desktop")
        .arg("--port")
        .arg("0")
        .arg("--data-dir")
        .arg(&data)
        .arg("--web-root")
        .arg("dist")
        .current_dir(&resources)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW; does not alter ownership.
    }
    let mut child = command.spawn()?;
    let stdout = child.stdout.take().ok_or("Runtime stdout is unavailable")?;
    let stderr = child.stderr.take().ok_or("Runtime stderr is unavailable")?;
    // Keep diagnostics bounded; do not forward the owner-token readiness message to logs.
    thread::spawn(move || {
        let mut reader = BufReader::new(stderr);
        let mut chunk = [0_u8; 2048];
        while matches!(reader.read(&mut chunk), Ok(n) if n > 0) {}
    });
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout).take(65536);
        let mut line = String::new();
        let value = reader.read_line(&mut line).map(|_| line);
        let _ = tx.send(value);
    });
    let startup = (|| -> Result<Ready, Box<dyn std::error::Error>> {
        let line = rx.recv_timeout(Duration::from_secs(15))??;
        let ready: Ready = serde_json::from_str(&line)?;
        let parsed = reqwest::Url::parse(&ready.endpoint)?;
        if !ready.ready
            || parsed.scheme() != "http"
            || parsed.host_str() != Some("127.0.0.1")
            || parsed.port().is_none()
            || ready.ui_token.len() != 64
        {
            return Err("Invalid local runtime readiness response".into());
        }
        Ok(ready)
    })();
    let ready = match startup {
        Ok(ready) => ready,
        Err(error) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(error);
        }
    };
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()?;
    Ok(Runtime {
        child: Mutex::new(Some(child)),
        endpoint: ready.endpoint.clone(),
        owner_token: ready.ui_token,
        public_info: json!({"mode":"desktop", "endpoint":ready.endpoint,
            "connectionFile":ready.connection_file,"mcpCommand":ready.mcp_command}),
        http,
    })
}

#[tauri::command]
fn runtime_info(state: State<'_, Runtime>) -> Value {
    state.public_info.clone()
}

#[tauri::command]
async fn runtime_request(
    state: State<'_, Runtime>,
    method: String,
    payload: Value,
) -> Result<Value, String> {
    const METHODS: &[&str] = &[
        "listBoards",
        "getBoard",
        "getSubtree",
        "search",
        "createBoard",
        "importNew",
        "duplicateBoard",
        "setAgentAccess",
        "setReviewPolicy",
        "commit",
        "undo",
        "redo",
        "propose",
        "proposeBindingTransition",
        "listProposals",
        "getProposal",
        "accept",
        "acceptBindingTransition",
        "reject",
        "export",
        "backup",
    ];
    if !METHODS.contains(&method.as_str()) {
        return Err("Unsupported workspace method".into());
    }
    if payload.to_string().len() > 5 * 1024 * 1024 {
        return Err("Request exceeds 5 MiB".into());
    }
    let response = state
        .http
        .post(format!("{}/ui/rpc", state.endpoint))
        .bearer_auth(&state.owner_token)
        .json(&json!({"method":method,"payload":payload}))
        .send()
        .await
        .map_err(|_| "The owned workspace runtime is not reachable".to_string())?;
    response
        .json::<Value>()
        .await
        .map_err(|_| "Invalid workspace response".to_string())
}

#[tauri::command]
async fn save_document(app: tauri::AppHandle, name: String, text: String) -> Result<bool, String> {
    if text.len() > 5 * 1024 * 1024 {
        return Err("Export exceeds 5 MiB".into());
    }
    serde_json::from_str::<Value>(&text).map_err(|_| "Only valid JSON exports are supported")?;
    let name: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || "._-".contains(*c))
        .take(100)
        .collect();
    // Blocking native picker runs away from the main UI thread. The caller supplies no path.
    tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        let choice = app
            .dialog()
            .file()
            .set_title("Export hierarchy board")
            .add_filter("JSON hierarchy", &["json"])
            .set_file_name(&name)
            .blocking_save_file();
        let Some(choice) = choice else {
            return Ok(false);
        };
        let path = choice
            .into_path()
            .map_err(|_| "Only local file paths are supported")?;
        let mut file = fs::File::create(&path).map_err(|e| format!("Cannot open export: {e}"))?;
        file.write_all(text.as_bytes())
            .map_err(|e| format!("Export write failed: {e}"))?;
        file.sync_all()
            .map_err(|e| format!("Export flush failed: {e}"))?;
        Ok(true)
    })
    .await
    .map_err(|_| "Native export task failed".to_string())?
}

pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    assert!(
        context
            .config()
            .identifier
            .starts_with("com.nobodyworld.hierarchydev."),
        "Use the isolated desktop development launcher"
    );
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let runtime = start_runtime(app.handle())?;
            app.manage(runtime);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_info,
            runtime_request,
            save_document
        ])
        .build(context)
        .expect("Hierarchy Board could not start its owned runtime");
    app.run(|handle, event| {
        if let tauri::RunEvent::Exit = event {
            if let Some(runtime) = handle.try_state::<Runtime>() {
                runtime.stop();
            }
        }
    });
}
