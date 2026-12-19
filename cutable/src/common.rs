use crate::{library, setup};
pub use regex::Regex;
pub use serde_json::{json, Value as V};
pub use sha2::{Digest, Sha256};
pub use std::{
    collections::{HashMap, HashSet},
    env, fs,
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use std::{
    ffi::CString,
    os::unix::process::CommandExt,
    process::{Command, Stdio},
    thread,
    time::Instant,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};
use unicode_normalization::UnicodeNormalization;
pub use uuid::Uuid;

pub type Q = HashMap<String, String>;
pub type Res<T> = Result<T, ErrMsg>;
#[derive(Debug)]
pub struct ErrMsg {
    pub status: u16,
    pub msg: String,
}
pub fn bad(status: u16, msg: impl Into<String>) -> ErrMsg {
    ErrMsg {
        status,
        msg: msg.into(),
    }
}
impl From<io::Error> for ErrMsg {
    fn from(e: io::Error) -> Self {
        bad(500, e.to_string())
    }
}
impl From<serde_json::Error> for ErrMsg {
    fn from(e: serde_json::Error) -> Self {
        bad(500, e.to_string())
    }
}
impl std::fmt::Display for ErrMsg {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&self.msg)
    }
}
impl std::error::Error for ErrMsg {}
pub fn q<'a>(q: &'a Q, k: &str) -> &'a str {
    q.get(k).map(String::as_str).unwrap_or("")
}
pub fn strv<'a>(v: &'a V, k: &str) -> &'a str {
    v.get(k).and_then(V::as_str).unwrap_or("")
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub fn iso() -> String {
    OffsetDateTime::now_utc()
        .format(time::macros::format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z"
        ))
        .unwrap()
}
pub fn date(s: &str) -> i64 {
    OffsetDateTime::parse(s, &Rfc3339)
        .map(|t| (t.unix_timestamp_nanos() / 1_000_000) as i64)
        .unwrap_or(0)
}
pub fn mtime(s: &fs::Metadata) -> f64 {
    s.mtime() as f64 * 1000. + s.mtime_nsec() as f64 * 1e-6
}
pub fn plain(s: &str) -> String {
    s.nfc().collect::<String>().to_lowercase()
}
pub fn cmp(a: &str, b: &str) -> std::cmp::Ordering {
    extern "C" {
        fn compare_names(a: *const libc::c_char, b: *const libc::c_char) -> i32;
    }
    match (CString::new(a), CString::new(b)) {
        (Ok(x), Ok(y)) => unsafe { compare_names(x.as_ptr(), y.as_ptr()) }.cmp(&0),
        _ => a.cmp(b),
    }
}

pub struct Desk {
    pub root: PathBuf,
    pub identity: (u64, u64),
    pub instance: Uuid,
    pub managed: bool,
    pub previous: Vec<PathBuf>,
    pub data: PathBuf,
    pub cache: PathBuf,
    pub writes: Mutex<()>,
    pub chapters: std::sync::RwLock<()>,
    pub online: crate::online::Online,
}
impl Desk {
    fn identity(path: &Path) -> Option<(u64, u64)> {
        path.symlink_metadata()
            .ok()
            .filter(|m| m.is_dir())
            .map(|m| (m.dev(), m.ino()))
    }
    pub fn connected(&self) -> bool {
        Self::identity(&self.root) == Some(self.identity)
    }
    pub fn verify(&self) -> Res<()> {
        if !self.connected() {
            return Err(bad(503, "素材目录已经改变，请重新选择"));
        }
        if self.managed
            && [&self.data, &self.data.with_file_name("已删除.json")]
                .iter()
                .any(|p| !p.symlink_metadata().is_ok_and(|m| m.is_file()))
        {
            return Err(bad(500, "视频档案不完整，没有改动文件"));
        }
        Ok(())
    }
    pub fn new(root: PathBuf, data: PathBuf, cache: PathBuf) -> Self {
        let identity = Self::identity(&root).unwrap_or_default();
        Self {
            root,
            identity,
            managed: false,
            previous: vec![],
            instance: Uuid::new_v4(),
            data,
            cache,
            writes: Mutex::new(()),
            chapters: Default::default(),
            online: Default::default(),
        }
    }
}
pub fn rel(root: &Path, p: &Path) -> String {
    p.strip_prefix(root)
        .unwrap_or(p)
        .to_string_lossy()
        .into_owned()
}
pub fn inside(d: &Desk, rel: &str) -> Res<PathBuf> {
    if rel.is_empty() || rel.contains('\0') {
        return Err(bad(400, "路径不对"));
    }
    let p = d
        .root
        .join(rel)
        .canonicalize()
        .map_err(|_| bad(404, "文件不存在"))?;
    if !p.starts_with(&d.root) || p == d.root {
        return Err(bad(403, "只能打开素材文件夹里的东西"));
    }
    Ok(p)
}
pub fn project_dir(d: &Desk, rel: &str) -> Res<PathBuf> {
    let p = inside(d, rel)?;
    if !p.join(".v2").symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err(bad(400, "这个文件夹不是 v2 工程"));
    }
    Ok(p)
}
pub fn regular(file: &Path) -> Res<fs::File> {
    let f = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(file)?;
    if !f.metadata()?.is_file() {
        return Err(bad(500, "记录文件不对"));
    }
    Ok(f)
}
pub fn read_json(file: &Path) -> Res<V> {
    Ok(serde_json::from_reader(io::BufReader::new(regular(file)?))?)
}
pub fn save(file: &Path, v: &V) -> Res<()> {
    let mut bytes = serde_json::to_vec_pretty(v)?;
    bytes.push(b'\n');
    save_bytes(file, &bytes)
}
pub fn save_bytes(file: &Path, bytes: &[u8]) -> Res<()> {
    let tmp = file.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        f.write_all(bytes)?;
        f.sync_all()?;
        fs::rename(&tmp, file)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
pub fn list(d: &Desk) -> Res<V> {
    d.verify()?;
    match d.data.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(json!([])),
        _ => read_json(&d.data)
            .and_then(|a| {
                if a.is_array() {
                    Ok(a)
                } else {
                    Err(bad(500, "不是列表"))
                }
            })
            .map_err(|e| bad(500, format!("videos.json 读不出来：{e}"))),
    }
}

pub fn is_test() -> bool {
    cfg!(test) || env::var_os("DESK_ROOT").is_some() || env::var_os("DESK_APP_DATA").is_some()
}
fn search_path() -> std::ffi::OsString {
    if setup::isolated() {
        return env::join_paths([
            library::home().join(".local/bin"),
            PathBuf::from(env::var_os("DESK_BIN").unwrap()),
        ])
        .unwrap_or_default();
    }
    let mut dirs: Vec<PathBuf> = env::var_os("DESK_BIN")
        .into_iter()
        .map(PathBuf::from)
        .collect();
    if let Some(home) = env::var_os("HOME") {
        dirs.push(PathBuf::from(home).join(".local/bin"))
    }
    dirs.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    dirs.extend(
        env::split_paths(&env::var_os("PATH").unwrap_or_default()).filter(|p| p.is_absolute()),
    );
    env::join_paths(dirs).unwrap_or_else(|_| "/usr/bin:/bin".into())
}
// 调用 /usr/bin/git 本身会触发安装。只在开发者目录和其中的真 git 都存在时才放行。
static GIT: Mutex<Option<(Instant, Option<PathBuf>)>> = Mutex::new(None);
pub fn refresh_git() {
    *GIT.lock().unwrap() = None;
}
fn apple_git() -> Option<PathBuf> {
    let mut state = GIT.lock().unwrap();
    if let Some((at, path)) = &*state {
        if at.elapsed() < Duration::from_secs(5) {
            return path.clone();
        }
    }
    let path = Command::new("/usr/bin/xcode-select")
        .arg("-p")
        .output()
        .ok()
        .filter(|out| out.status.success())
        .map(|out| PathBuf::from(String::from_utf8_lossy(&out.stdout).trim()).join("usr/bin/git"))
        .filter(|p| p.is_absolute() && executable(p) && !is_git_stub(p));
    *state = Some((Instant::now(), path.clone()));
    path
}
fn is_git_stub(p: &Path) -> bool {
    p == Path::new("/usr/bin/git")
        || p.canonicalize()
            .is_ok_and(|x| x == Path::new("/usr/bin/git"))
}
pub fn executable(p: &Path) -> bool {
    p.metadata()
        .is_ok_and(|m| m.is_file() && m.mode() & 0o111 != 0)
        && CString::new(p.as_os_str().as_encoded_bytes())
            .is_ok_and(|c| unsafe { libc::access(c.as_ptr(), libc::X_OK) } == 0)
}
pub fn find_tool(tool: &str) -> Option<PathBuf> {
    let tool = tool.rsplit('/').next()?;
    if is_test() && (matches!(tool, "trash" | "open") || tool == "v2" && !setup::isolated()) {
        let p = PathBuf::from(env::var_os("DESK_BIN")?).join(tool);
        return (p.symlink_metadata().is_ok_and(|m| m.is_file()) && executable(&p)).then_some(p);
    }
    if tool == "trash" {
        let p = PathBuf::from("/usr/bin/trash");
        return executable(&p).then_some(p);
    }
    let file = env::split_paths(&search_path())
        .filter(|d| d.is_absolute())
        .map(|d| d.join(tool))
        .find(|p| executable(p))?;
    if setup::isolated() && !file.canonicalize().ok()?.starts_with(library::home()) {
        return None;
    }
    if tool == "git" && is_git_stub(&file) {
        return apple_git().map(|_| file);
    }
    Some(file)
}
pub fn require_trash() -> Res<()> {
    find_tool("trash")
        .map(|_| ())
        .ok_or_else(|| bad(503, "系统不支持移到废纸篓"))
}
pub fn command(tool: &str) -> Command {
    let bin = if tool.starts_with('/') && tool.ends_with("/git") && is_git_stub(Path::new(tool)) {
        apple_git()
    } else if tool == "/usr/sbin/lsof"
        || tool.starts_with('/') && (!is_test() || Path::new(tool).starts_with(library::home()))
    {
        Some(PathBuf::from(tool))
    } else {
        find_tool(tool).and_then(|p| {
            if tool == "git" && is_git_stub(&p) {
                apple_git()
            } else {
                Some(p)
            }
        })
    }
    .unwrap_or_else(|| PathBuf::from("/dev/null/missing"));
    let mut c = Command::new(bin);
    c.env("PATH", search_path())
        .env("LANG", "en_US.UTF-8")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null());
    for k in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    ] {
        c.env_remove(k);
    }
    c
}
// 一个进程只有一个主窗口。退出确认完成后，终止后台查询、转码和已确认中止的传输。
pub static STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn stopping() -> bool {
    STOP.load(std::sync::atomic::Ordering::Acquire)
}
pub fn run(tool: &str, args: &[&str], cwd: &Path, timeout: u64) -> Res<String> {
    let bytes = execute(tool, args, cwd, timeout, vec![], 8 << 20)?;
    Ok(String::from_utf8_lossy(&bytes).trim().to_owned())
}
pub fn run_input(
    tool: &str,
    args: &[&str],
    cwd: &Path,
    timeout: u64,
    input: Vec<u8>,
) -> Res<Vec<u8>> {
    execute(tool, args, cwd, timeout, input, 64 << 20)
}
fn drain(r: impl Read + Send + 'static, limit: u64) -> thread::JoinHandle<io::Result<Vec<u8>>> {
    thread::spawn(move || {
        let mut buf = vec![];
        let mut stream = r;
        stream.by_ref().take(limit + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > limit {
            io::copy(&mut stream, &mut io::sink())?;
        }
        Ok(buf)
    })
}
fn execute(
    tool: &str,
    args: &[&str],
    cwd: &Path,
    timeout: u64,
    input: Vec<u8>,
    max: u64,
) -> Res<Vec<u8>> {
    let can_stop = matches!(tool, "ffmpeg" | "ffprobe" | "git");
    if can_stop && stopping() {
        return Err(bad(503, "正在退出"));
    }
    let mut c = command(tool);
    if !input.is_empty() {
        c.stdin(Stdio::piped());
    }
    let mut child = c
        .args(args)
        .current_dir(cwd)
        .process_group(0)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| bad(500, format!("无法运行 {tool}：{e}")))?;
    let out = drain(child.stdout.take().unwrap(), max);
    let err = drain(child.stderr.take().unwrap(), 1 << 20);
    if let Some(mut pipe) = child.stdin.take() {
        thread::spawn(move || {
            let _ = pipe.write_all(&input);
        });
    }
    let start = Instant::now();
    let status = loop {
        if out.is_finished() && err.is_finished() {
            if let Some(s) = child.try_wait()? {
                break s;
            }
        }
        if start.elapsed() >= Duration::from_secs(timeout) || (can_stop && stopping()) {
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.wait();
            return Err(bad(500, format!("{tool} 超时")));
        }
        thread::sleep(Duration::from_millis(5));
    };
    let output = out.join().unwrap()?;
    let error = err.join().unwrap()?;
    if output.len() as u64 > max {
        return Err(bad(500, "命令输出太大"));
    }
    // lsof 对任一目录无匹配会报 1，其他目录仍可能返回写入者。
    if !status.success() && !(tool == "/usr/sbin/lsof" && status.code() == Some(1)) {
        let msg = String::from_utf8_lossy(&error);
        return Err(bad(
            500,
            if msg.trim().is_empty() {
                format!("{tool} 运行失败")
            } else {
                msg.trim().into()
            },
        ));
    }
    Ok(output)
}
pub fn hex_digest(bytes: impl AsRef<[u8]>) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
