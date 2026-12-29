// 桌面端按进程管理工具。切换素材库、刷新窗口都不改变这份状态。
use crate::*;
use std::{ffi::CString, sync::atomic::AtomicBool, thread};
use tauri::WebviewWindow;

mod install;

const TOOLS: [&str; 5] = ["ffmpeg", "ffprobe", "v2", "git", "trash"];
const ACTIVE: [&str; 4] = ["queued", "downloading", "verifying", "installing"];

pub fn isolated() -> bool {
    #[cfg(feature = "setup-test")]
    if is_test()
        && env::var_os("DESK_BIN").is_some()
        && matches!(
            env::var("CUTABLE_SETUP_TEST").as_deref(),
            Ok("live" | "fake")
        )
    {
        return true;
    }
    false
}

fn bin() -> PathBuf {
    library::home().join(".local/bin")
}

// 直接检查 Mach-O 头，避免为仅 Intel 版的工具触发 Rosetta 安装。
// 允许已有的脚本封装（例如 Homebrew）；新下载的程序另外核对固定摘要和签名。
fn compatible(tool: &Path) -> bool {
    if !cfg!(target_arch = "aarch64") {
        return true;
    }
    let Ok(mut f) = fs::File::open(tool) else {
        return false;
    };
    let mut header = [0u8; 8];
    if f.read_exact(&mut header).is_err() {
        return false;
    }
    const ARM64: u32 = 0x0100000c;
    let cpu = <&[u8; 4]>::try_from(&header[4..]).unwrap();
    match &header[..4] {
        [0xcf, 0xfa, 0xed, 0xfe] => u32::from_le_bytes(*cpu) == ARM64,
        [0xca, 0xfe, 0xba, 0xbe] | [0xca, 0xfe, 0xba, 0xbf] => {
            let mut record = [0u8; 32];
            let size = if header[3] == 0xbe { 20 } else { 32 };
            (0..u32::from_be_bytes(*cpu).min(32)).any(|_| {
                f.read_exact(&mut record[..size]).is_ok() && record[..4] == ARM64.to_be_bytes()
            })
        }
        _ => true,
    }
}

fn detected_version(id: &str, tool: &Path) -> Option<String> {
    if !compatible(tool) {
        return None;
    }
    let flag = if id.starts_with("ff") {
        "-version"
    } else {
        "--version"
    };
    let text = run(tool.to_str()?, &[flag], Path::new("/"), 4).ok()?;
    let prefix = format!("{id} version ");
    let version = text.strip_prefix(&prefix)?.split_whitespace().next()?;
    (version.len() <= 100 && version.contains(|c: char| c.is_ascii_digit()))
        .then(|| version.to_owned())
}

fn item(id: &str) -> V {
    let Some(file) = find_tool(id) else {
        if id == "git" || id == "trash" {
            return json!({"id":id,"status":"manual","code":if id=="git"{"NEED_CLT"}else{"NO_TRASH"},
                "message":if id=="git"{"需要安装 Git"}else{"系统不支持移到废纸篓"}});
        }
        if bin().join(id).symlink_metadata().is_ok() {
            return json!({"id":id,"status":"failed","code":"CONFLICT","message":"已有同名文件","detail":"请检查 ~/.local/bin，已有文件不会被覆盖。"});
        }
        return json!({"id":id,"status":"missing"});
    };
    let source = if file.starts_with("/opt/homebrew")
        || file
            .canonicalize()
            .is_ok_and(|p| p.starts_with("/usr/local/Cellar"))
    {
        "homebrew"
    } else if file.starts_with("/usr/bin") {
        "system"
    } else if file.starts_with(bin()) {
        "user"
    } else {
        "other"
    };
    let mut result = json!({"id":id,"status":"ready","source":source});
    if id != "trash" {
        match detected_version(id, &file) {
            Some(v) => result["version"] = json!(v),
            None => {
                return json!({"id":id,"status":"failed","source":source,"code":"UNUSABLE","message":"已有工具无法运行","detail":"请检查版本、架构和执行权限，不会覆盖现有文件。"})
            }
        }
    }
    result
}

impl Setup {
    pub fn handoff_tools(&self) -> (Vec<PathBuf>, bool) {
        let flags = self.flags();
        let mut dirs = Vec::new();
        let mut can_thumb = false;
        for id in ["v2", "ffmpeg", "ffprobe", "git"] {
            if flags.as_ref().is_some_and(|v| v[id] != true) {
                continue;
            }
            if let Some(file) = find_tool(id) {
                can_thumb |= id == "ffmpeg";
                let dir = file.parent().unwrap().to_owned();
                if !dirs.contains(&dir) {
                    dirs.push(dir)
                }
            }
        }
        (dirs, can_thumb)
    }
}

fn marker() -> PathBuf {
    library::support().join("onboarding.json")
}
fn returning() -> bool {
    let p = library::support();
    env::var_os("DESK_ROOT").is_some()
        || p.join("settings.json").exists()
        || marker().exists()
        || fs::read_dir(p.join("libraries"))
            .is_ok_and(|mut it| it.any(|e| e.is_ok_and(|e| e.path().join("videos.json").is_file())))
}
fn dismiss() -> Res<()> {
    fs::create_dir_all(library::support())?;
    save(&marker(), &json!({"seen":true}))
}

extern "C" {
    fn confirm_install(message: *const libc::c_char, git: bool, test_reply: i32) -> bool;
}

fn confirm(w: &WebviewWindow, message: String, git: bool) -> Res<bool> {
    if is_test() {
        #[cfg(feature = "setup-test")]
        if isolated() && env::var_os("CUTABLE_SETUP_INTERACTIVE").is_none() {
            eprintln!("测试确认 {}", message);
            if env::var_os("CUTABLE_TEST_MODAL").is_none() {
                return Ok(!library::home().join("decline").exists());
            }
        }
        if !isolated() {
            return Err(bad(403, "请使用独立的安装测试版本"));
        }
    }
    let text = CString::new(message).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    let reply = if isolated() && env::var_os("CUTABLE_TEST_MODAL").is_some() {
        if library::home().join("decline").exists() {
            2
        } else {
            1
        }
    } else {
        0
    };
    w.run_on_main_thread(move || {
        let _ = tx.send(unsafe { confirm_install(text.as_ptr(), git, reply) });
    })
    .map_err(|_| bad(503, "窗口已经关闭"))?;
    rx.recv().map_err(|_| bad(503, "窗口已经关闭"))
}

#[derive(Default)]
struct Status {
    state: &'static str,
    items: Vec<V>,
    task: Option<String>,
    requested: Vec<String>,
    offer: bool,
}
impl Status {
    fn snapshot(&self) -> V {
        json!({"offer":self.offer,"state":self.state,"task":self.task,"items":self.items})
    }
    fn ready(&self) -> bool {
        self.items
            .iter()
            .all(|i| i["id"] == "trash" || i["status"] == "ready")
    }
}
#[derive(Default)]
pub struct Setup {
    status: Mutex<Status>,
    // 只串行化动作，下载和等待原生弹窗时仍能读进度。
    action: Mutex<()>,
    cancel: AtomicBool,
}
impl Setup {
    // 获得网页版互斥端口后才启动检查。GET 只读，不执行安装或清理。
    pub fn begin(self: &Arc<Self>) {
        let mut s = self.status.lock().unwrap();
        if !s.state.is_empty() {
            return;
        }
        s.state = "checking";
        let owner = self.clone();
        thread::spawn(move || {
            let _guard = owner.action.lock().unwrap();
            if owner.status.lock().unwrap().state == "checking" {
                install::recover();
                owner.scan();
            }
        });
    }
    pub fn picked(&self) {
        self.status.lock().unwrap().offer = false;
    }
    pub fn busy(&self) -> bool {
        self.status.lock().unwrap().state == "running"
    }
    pub fn stop(&self) {
        self.cancel.store(true, Ordering::Release)
    }
    fn cancelled(&self) -> bool {
        stopping() || self.cancel.load(Ordering::Acquire)
    }
    pub fn flags(&self) -> Option<V> {
        let s = self.status.lock().unwrap();
        (!s.items.is_empty()).then(|| {
            V::Object(
                s.items
                    .iter()
                    .map(|i| (strv(i, "id").to_owned(), json!(i["status"] == "ready")))
                    .collect(),
            )
        })
    }
    fn snapshot(&self) -> V {
        self.status.lock().unwrap().snapshot()
    }
    fn scan(&self) {
        refresh_git();
        let items = TOOLS.into_iter().map(item).collect();
        let mut s = self.status.lock().unwrap();
        let first = s.items.is_empty();
        s.items = items;
        if first {
            s.state = "idle";
            s.offer = !returning() && !s.ready();
        }
        if s.ready() {
            if s.offer {
                let _ = dismiss();
            }
            s.offer = false;
        }
    }
    pub fn check(&self) -> Res<()> {
        let _guard = self
            .action
            .try_lock()
            .map_err(|_| bad(409, "正在检测工具"))?;
        if !self.busy() {
            self.scan();
        }
        Ok(())
    }
    pub fn api(self: &Arc<Self>, w: &WebviewWindow, m: &str, b: &V) -> Res<V> {
        if m == "GET" {
            return Ok(self.snapshot());
        }
        let _guard = self.action.lock().unwrap();
        if self.status.lock().unwrap().items.is_empty() {
            install::recover();
            self.scan()
        }
        let action = strv(b, "action");
        let allowed: &[&str] = match action {
            "install" => &["action", "tools"],
            "cancel" | "retry" => &["action", "task"],
            "skip" | "check" | "git" => &["action"],
            _ => return Err(bad(400, "操作不对")),
        };
        if b.as_object().is_none_or(|o| {
            o.len() != allowed.len() || o.keys().any(|k| !allowed.contains(&k.as_str()))
        }) {
            return Err(bad(400, "参数不对"));
        }
        let request = match action {
            "skip" => {
                dismiss()?;
                self.status.lock().unwrap().offer = false;
                return Ok(self.snapshot());
            }
            "check" => {
                if !self.busy() {
                    self.scan()
                }
                return Ok(self.snapshot());
            }
            "cancel" | "retry" => {
                let s = self.status.lock().unwrap();
                if s.task.is_none() || s.task.as_deref() != b["task"].as_str() {
                    return Err(bad(409, "任务已变化"));
                }
                if action == "cancel" {
                    if s.state == "running" {
                        self.stop()
                    }
                    return Ok(s.snapshot());
                }
                if s.state == "running" {
                    return Ok(s.snapshot());
                }
                s.requested.clone()
            }
            "git" => return self.git(w),
            _ => {
                let tools = b["tools"]
                    .as_array()
                    .filter(|a| !a.is_empty() && a.iter().all(|v| v == "ffmpeg" || v == "v2"))
                    .ok_or_else(|| bad(400, "请选择工具"))?;
                vec!["ffmpeg", "ffprobe", "v2"]
                    .into_iter()
                    .filter(|id| {
                        tools
                            .iter()
                            .any(|t| t == id || *id == "ffprobe" && t == "ffmpeg")
                    })
                    .map(String::from)
                    .collect()
            }
        };
        if self.busy() {
            let s = self.status.lock().unwrap();
            if request == s.requested {
                return Ok(s.snapshot());
            }
            return Err(bad(409, "已有安装任务"));
        }
        self.scan();
        let missing: Vec<_> = self
            .status
            .lock()
            .unwrap()
            .items
            .iter()
            .filter(|i| i["status"] == "missing" && request.iter().any(|id| i["id"] == *id))
            .map(|i| strv(i, "id").to_owned())
            .collect();
        if missing.is_empty() {
            return Ok(self.snapshot());
        }
        let releases = install::manifest()?;
        // 演示用微型包，确认框仍展示正式发布的下载大小。
        let sizes: V = serde_json::from_str(include_str!("../tools.json"))?;
        let size = missing
            .iter()
            .map(|id| sizes[id]["archiveBytes"].as_u64().unwrap())
            .sum::<u64>();
        let comma = if words::english() { ", " } else { "、" };
        let mut message = words::fill(
            "下载 {}（约 {} MB），装到 ~/.local/bin。不会覆盖已有工具或修改终端配置。",
            &[&missing.join(comma), &format!("{:.1}", size as f64 / 1e6)],
        );
        if missing.iter().any(|id| id == "v2") {
            message.push('\n');
            message.push_str(words::say("v2 首次使用时可能配置 Agent 插件。"))
        }
        if !confirm(w, message, false)? {
            let mut result = self.snapshot();
            result["cancelled"] = json!(true);
            return Ok(result);
        }
        if stopping() {
            return Err(bad(503, "正在退出"));
        }
        self.cancel.store(false, Ordering::Release);
        let mut s = self.status.lock().unwrap();
        s.task = Some(Uuid::new_v4().to_string());
        s.state = "running";
        s.requested = request;
        for i in &mut s.items {
            let id = strv(i, "id");
            if missing.iter().any(|x| x == id) {
                *i = json!({"id":id,"status":"queued","bytes":0,"total":releases[id]["archiveBytes"],
                    "source": if id=="v2"{"v2.video"}else{"martin-riedl"}})
            }
        }
        let owner = self.clone();
        if thread::Builder::new()
            .name("tool-setup".into())
            .spawn(move || owner.worker(missing, releases))
            .is_err()
        {
            s.state = "error";
            for i in &mut s.items {
                if i["status"] == "queued" {
                    i["status"] = json!("missing")
                }
            }
            return Err(bad(503, "无法启动安装任务"));
        }
        Ok(s.snapshot())
    }

    fn git(&self, w: &WebviewWindow) -> Res<V> {
        if self.busy() {
            return Err(bad(409, "请稍后再安装 Git"));
        }
        self.scan();
        if find_tool("git").is_some() {
            return Ok(self.snapshot());
        }
        if !confirm(
            w,
            words::say("将打开 Apple 的命令行工具安装器。安装完成后，请点「重新检测」。").into(),
            true,
        )? {
            let mut result = self.snapshot();
            result["cancelled"] = json!(true);
            return Ok(result);
        }
        if is_test() {
            #[cfg(feature = "setup-test")]
            fs::write(library::home().join("requested-git"), "mock")?;
        } else if !std::process::Command::new("/usr/bin/xcode-select")
            .arg("--install")
            .output()
            .is_ok_and(|o| o.status.success())
        {
            return Err(bad(409, "请在系统设置里检查命令行工具"));
        }
        Ok(self.snapshot())
    }

    fn change(&self, id: &str, update: impl FnOnce(&mut V)) {
        let mut s = self.status.lock().unwrap();
        if let Some(i) = s.items.iter_mut().find(|i| i["id"] == id) {
            update(i)
        }
    }
    fn worker(&self, ids: Vec<String>, releases: V) {
        for group in [true, false] {
            let batch: Vec<_> = ids
                .iter()
                .filter(|id| (id.as_str() != "v2") == group)
                .map(String::as_str)
                .collect();
            if batch.is_empty() || self.cancelled() {
                continue;
            }
            if let Err((id, e)) = install::batch(self, &batch, &releases) {
                if !self.cancelled() {
                    self.change(id, |item| {
                        item["status"] = json!("failed");
                        item["code"] = json!(e.code);
                        item["message"] = json!(e.message);
                        item["detail"] = json!(e.detail);
                    })
                }
            }
        }
        let mut s = self.status.lock().unwrap();
        for i in &mut s.items {
            if ACTIVE.contains(&strv(i, "status")) {
                *i = json!({"id":i["id"],"status":"missing"})
            }
        }
        s.state = if self.cancelled() {
            "cancelled"
        } else if s.items.iter().any(|i| i["status"] == "failed") {
            "error"
        } else {
            "done"
        };
        if s.ready() {
            s.offer = false;
            let _ = dismiss();
        }
    }
}
