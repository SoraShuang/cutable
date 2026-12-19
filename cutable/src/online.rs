//! V2 的线上状态单独排队。只有保存链接或版本时才进入视频档案的写队列。
use crate::*;
use std::collections::VecDeque;
use std::os::fd::AsRawFd;
use std::os::unix::{fs::DirBuilderExt, process::CommandExt};
use std::process::{Child, ExitStatus, Stdio};
use std::thread;
use std::time::Instant;

pub type Online = Mutex<State>;

#[derive(Default)]
pub struct State {
    checks: HashMap<String, Check>,
    pending: VecDeque<(String, String)>,
    checking: bool,
    jobs: HashMap<String, Job>,
}

#[derive(Default)]
struct Check {
    at: u64,
    busy: bool,
    failed: bool,
}

enum Job {
    Running,
    Failed(String),
    Ok(String),
}

pub fn uploading(d: &Arc<Desk>) -> bool {
    d.online
        .lock()
        .unwrap()
        .jobs
        .values()
        .any(|job| matches!(job, Job::Running))
}
pub fn busy(d: &Arc<Desk>) -> bool {
    let s = d
        .online
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    s.checking || s.jobs.values().any(|job| matches!(job, Job::Running))
}

fn under(path: &str, folder: &str) -> bool {
    !folder.is_empty()
        && (path == folder
            || path
                .strip_prefix(folder)
                .is_some_and(|s| s.starts_with('/')))
}

pub fn jobs(d: &Arc<Desk>, folder: &str) -> V {
    let mut out = json!({});
    for (path, job) in &d
        .online
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .jobs
    {
        if under(path, folder) {
            out[path] = match job {
                Job::Running => json!({"state":"running","text":""}),
                Job::Failed(text) => json!({"state":"failed","text":text}),
                Job::Ok(version) => json!({"state":"ok","version":version,"text":""}),
            };
        }
    }
    out
}

pub fn push_key(path: &str, branch: &str) -> String {
    if branch == "main" {
        path.to_owned()
    } else {
        json!([path, branch]).to_string()
    }
}

fn number(v: &str) -> f64 {
    v.split(|c: char| !c.is_ascii_digit())
        .find(|s| !s.is_empty())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0.0)
}

fn newer(version: &str, previous: &str) -> bool {
    !version.is_empty() && (previous.is_empty() || number(version) > number(previous))
}

fn save_link(
    d: &Arc<Desk>,
    path: &str,
    link: Option<&str>,
    version: &str,
    branch: &str,
) -> Res<()> {
    let _write = d
        .writes
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let mut rows = list(d)?;
    let videos = rows
        .as_array_mut()
        .ok_or_else(|| bad(500, "视频档案格式不对"))?;
    archive::with_folders(d, videos)?;
    if let Some(v) = videos.iter_mut().find(|v| under(path, strv(v, "folder"))) {
        let key = push_key(path, branch);
        let update = newer(version, strv(&v["pushed"], &key));
        for (field, key, value) in [
            ("links", path, link),
            ("pushed", key.as_str(), update.then_some(version)),
        ] {
            if let Some(value) = value {
                if v[field].is_null() {
                    v[field] = json!({});
                }
                if !v[field].is_object() {
                    return Err(bad(500, format!("视频档案的 {field} 格式不对")));
                }
                v[field][key] = json!(value);
            }
        }
    }
    save(&d.data, &rows)
}

fn review_link(text: &str) -> Option<&str> {
    static LINK: OnceLock<Regex> = OnceLock::new();
    LINK.get_or_init(|| Regex::new(r"https://v2\.video/[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+").unwrap())
        .find(text)
        .map(|m| m.as_str())
}

fn history(buf: &[u8], before: usize) -> bool {
    // 标记可能跨两次 read。保留原始行首信息，只检查新增字节及前一段的末尾。
    static MARKER: OnceLock<regex::bytes::Regex> = OnceLock::new();
    MARKER
        .get_or_init(|| regex::bytes::Regex::new(r"(?m)(?:^|[\r\u2028\u2029])history:").unwrap())
        .is_match_at(buf, before.saturating_sub(11))
}

fn push_tail(text: &str) -> &str {
    let mut len = 0;
    for (i, ch) in text.char_indices().rev() {
        len += ch.len_utf16();
        if len > 4000 {
            return &text[i + ch.len_utf8()..];
        }
    }
    text
}

#[derive(Clone, Copy, PartialEq)]
enum Action {
    People,
    Sync,
    Push,
}

fn allow_push() -> Res<()> {
    if crate::is_test() || env::var_os("DESK_BIN").is_some() {
        return Err(bad(403, "测试模式下不能上传"));
    }
    Ok(())
}

fn v2_bin() -> Res<String> {
    // 测试时决不回退到系统里已登录的 v2。
    if let Some(bin) = env::var_os("DESK_BIN") {
        let file = PathBuf::from(bin).join("v2");
        if file.is_absolute() && file.symlink_metadata()?.is_file() {
            return file
                .into_os_string()
                .into_string()
                .map_err(|_| bad(500, "DESK_BIN 路径不对"));
        }
        return Err(bad(500, "DESK_BIN/v2 必须是绝对路径下的普通文件"));
    }
    if crate::is_test() {
        return Err(bad(403, "测试模式下未指定 DESK_BIN"));
    }
    Ok("v2".into())
}

// 查询各试 20 秒。sync 一见到 history: 就停止，避免下载素材。上传不设超时。
// 两路输出都要持续读，防止子进程写满 stderr 后卡住。
fn capture(
    child: &mut Child,
    action: Action,
    mut pipes: [io::PipeReader; 2],
    data: &mut [Vec<u8>; 2],
) -> io::Result<Option<ExitStatus>> {
    let deadline = (action != Action::Push).then(|| Instant::now() + Duration::from_secs(20));
    let mut fds = pipes.each_ref().map(|p| libc::pollfd {
        fd: p.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    });
    let mut buf = [0u8; 16 * 1024];
    loop {
        if stopping() {
            return Ok(None);
        }
        let timeout = if let Some(end) = deadline {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(None);
            }
            left.as_millis().clamp(1, 100) as i32
        } else {
            100
        };
        if fds.iter().all(|fd| fd.fd < 0) {
            if let Some(status) = child.try_wait()? {
                return Ok(Some(status));
            }
            thread::sleep(Duration::from_millis(10));
            continue;
        }
        // SAFETY: fds is a writable pollfd array. The pipes own all descriptors during poll.
        let ready = unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as _, timeout) };
        if ready < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::Interrupted {
                continue;
            }
            return Err(err);
        }
        for (i, fd) in fds.iter_mut().enumerate() {
            if fd.fd < 0 || fd.revents == 0 {
                continue;
            }
            let n = match pipes[i].read(&mut buf) {
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                result => result?,
            };
            if n == 0 {
                fd.fd = -1;
                continue;
            }
            let out = &mut data[i];
            let before = out.len();
            out.extend_from_slice(&buf[..n]);
            if action == Action::Push {
                // 最后 4000 个 UTF-16 码元最多占 12000 字节，按字符截断留到最后。
                if out.len() > 16_000 {
                    out.drain(..out.len() - 16_000);
                }
            } else {
                if out.len() > 8_000_000 {
                    return Err(io::Error::other("v2 输出过长"));
                }
                if action == Action::Sync && history(out, before) {
                    return Ok(None);
                }
            }
        }
    }
}

fn invoke(dir: &Path, action: Action) -> Res<(bool, String)> {
    if stopping() {
        return Err(bad(503, "正在退出"));
    }
    if find_tool("git").is_none() {
        return Err(bad(503, "需要安装 Git"));
    }
    let arg = match action {
        Action::People => "people",
        Action::Sync => "sync",
        Action::Push => {
            allow_push()?;
            "push"
        }
    };
    // people 按 stdout、stderr 顺序找链接，其他两个命令按写入顺序合并。
    let (stdout, writer) = io::pipe()?;
    let (stderr, err_writer) = io::pipe()?;
    let error = if action == Action::People {
        err_writer
    } else {
        drop(err_writer);
        writer.try_clone()?
    };
    let mut child = command(&v2_bin()?)
        .arg(arg)
        .current_dir(dir)
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(writer)
        .stderr(error)
        .spawn()?;
    let mut data = [Vec::new(), Vec::new()];
    let ok = match capture(&mut child, action, [stdout, stderr], &mut data) {
        Ok(Some(status)) => status.success(),
        stopped => {
            // SAFETY: the child leads its own process group and has not yet been reaped.
            unsafe {
                libc::kill(-(child.id() as i32), libc::SIGKILL);
            }
            let _ = child.kill();
            let _ = child.wait();
            stopped?;
            false
        }
    };
    let [mut output, error] = data;
    if !error.is_empty() {
        output.push(b'\n');
        output.extend(error);
    }
    let text = String::from_utf8_lossy(&output);
    let text = if action == Action::Push {
        push_tail(&text).to_owned()
    } else {
        text.into_owned()
    };
    Ok((ok, text))
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        if let Err(err) = fs::remove_dir_all(&self.0) {
            eprintln!("清理临时工程失败：{err}");
        }
    }
}

fn copy_metadata(src: &Path, dst: &Path) -> Res<()> {
    let mut input = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(src)
    {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    if !input.metadata()?.is_file() {
        return Err(bad(403, "工程清单的位置不对"));
    }
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(dst)?;
    io::copy(&mut input, &mut output)?;
    Ok(())
}

fn online_version(dir: &Path) -> Res<String> {
    static UP_TO_DATE: OnceLock<Regex> = OnceLock::new();
    let up_to_date = UP_TO_DATE.get_or_init(|| {
        Regex::new(r"(?i)already up to date: v([0-9]+) is the newest version on v2\.video").unwrap()
    });
    let id = archive::v2id(dir).ok_or_else(|| bad(400, "没有线上编号"))?;
    v2_bin()?;
    // sync 可能改写文件。只把三个本地清单带到独立的 Git 副本，绝不在原工程执行。
    let root = env::temp_dir()
        .canonicalize()?
        .join(format!("videodesk-{}", Uuid::new_v4()));
    fs::DirBuilder::new().mode(0o700).create(&root)?;
    let tmp = Scratch(root);
    let copy = tmp.0.join("p");
    run(
        "git",
        &[
            "clone",
            "-q",
            "--shared",
            "--origin",
            "origin",
            "-c",
            "core.symlinks=false",
            "-c",
            "core.hooksPath=/dev/null",
            "--",
            &dir.to_string_lossy(),
            "p",
        ],
        &tmp.0,
        60,
    )?;
    run("git", &["remote", "remove", "origin"], &copy, 60)?;
    run(
        "git",
        &["config", "--local", "--", "v2.video", &id],
        &copy,
        60,
    )?;
    let meta = copy.join(".v2");
    fs::create_dir_all(&meta)?;
    if !meta.symlink_metadata()?.is_dir() {
        return Err(bad(403, "临时工程的位置不对"));
    }
    for name in ["commit.json", "config.json", "assets.json"] {
        copy_metadata(&dir.join(".v2").join(name), &meta.join(name))?;
    }

    let mut last = String::new();
    for _ in 0..3 {
        match invoke(&copy, Action::Sync) {
            Ok((_, text)) => {
                if let Some(m) = up_to_date.captures(&text) {
                    return Ok(format!("v{}", &m[1]));
                }
                if history(text.as_bytes(), 0) {
                    let commit = read_json(&meta.join("commit.json"))?;
                    let v = strv(&commit, "version");
                    if v.is_empty() {
                        return Err(bad(500, "临时工程没有版本号"));
                    }
                    return Ok(format!("{v}+"));
                }
                last = text;
            }
            Err(e) => last = e.msg,
        }
    }
    let message: String = last.trim().chars().take(300).collect();
    Err(bad(
        500,
        if message.is_empty() {
            "v2 没有回应".into()
        } else {
            message
        },
    ))
}

fn run_checks(d: Arc<Desk>) {
    loop {
        let (path, pushed) = {
            let mut s = d
                .online
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            if stopping() {
                s.pending.clear()
            }
            let Some(item) = s.pending.pop_front() else {
                s.checking = false;
                return;
            };
            item
        };
        let result = project_dir(&d, &path)
            .and_then(|dir| online_version(&dir))
            .and_then(|v| {
                if newer(&v, &pushed) {
                    save_link(&d, &path, None, &v, "main")
                } else {
                    Ok(())
                }
            });
        if let Err(e) = &result {
            eprintln!("查不到 {path} 的线上版本：{e}");
        }
        d.online
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .checks
            .insert(
                path,
                Check {
                    at: now(),
                    busy: false,
                    failed: result.is_err(),
                },
            );
    }
}

// 不在扫描时等待网络。单个工作线程串行查询，完成后的 30 秒内不重复查询。
pub fn check(d: &Arc<Desk>, p: &mut V) {
    let mut s = d
        .online
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let path = strv(p, "path").to_owned();
    p["checkFailed"] = json!(s.checks.get(&path).is_some_and(|c| c.failed));
    if p["branch"] != "main"
        || p["online"] != true
        || strv(p, "version").is_empty()
        || p["uploaded"] == true
        || find_tool("git").is_none()
        || find_tool("v2").is_none()
        || matches!(s.jobs.get(&path), Some(Job::Running))
    {
        return;
    }
    let c = s.checks.entry(path.clone()).or_default();
    if c.busy || now().saturating_sub(c.at) < 30_000 {
        return;
    }
    c.busy = true;
    s.pending
        .push_back((path.clone(), strv(p, "pushed").to_owned()));
    if !s.checking {
        s.checking = true;
        let desk = Arc::clone(d);
        if let Err(e) = thread::Builder::new()
            .name("v2-check".into())
            .spawn(move || {
                if std::panic::catch_unwind(|| run_checks(desk.clone())).is_err() {
                    let mut state = desk
                        .online
                        .lock()
                        .unwrap_or_else(std::sync::PoisonError::into_inner);
                    state.checking = false;
                    state.pending.clear();
                    state.checks.clear();
                }
            })
        {
            s.checking = false;
            s.pending.pop_back();
            s.checks.insert(
                path,
                Check {
                    at: now(),
                    busy: false,
                    failed: true,
                },
            );
            eprintln!("无法启动线上版本查询：{e}");
        }
    }
}

fn review(d: &Arc<Desk>, path: &str) -> Res<V> {
    let dir = project_dir(d, path)?;
    if archive::v2id(&dir).is_some() {
        for _ in 0..3 {
            if let Ok((true, text)) = invoke(&dir, Action::People) {
                let link = review_link(&text);
                if link.is_some() {
                    save_link(d, path, link, "", "main")?;
                }
                return Ok(json!({"link":link}));
            }
        }
    }
    Ok(json!({"link":null}))
}

fn upload(d: &Arc<Desk>, path: &str, dir: &Path, version: String, branch: &str) -> Job {
    let (ok, text) = match invoke(dir, Action::Push) {
        Ok(pair) => pair,
        Err(e) => return Job::Failed(e.msg),
    };
    if let Some(link) = review_link(&text).filter(|_| ok) {
        if let Err(e) = save_link(d, path, Some(link), &version, branch) {
            eprintln!("上传完成，审片链接保存失败：{e}");
        }
        Job::Ok(version)
    } else {
        Job::Failed(text)
    }
}

fn push(d: &Arc<Desk>, expected: &V) -> Res<()> {
    allow_push()?;
    let path = strv(expected, "project");
    let dir = project_dir(d, path)?;
    if matches!(
        d.online
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .jobs
            .get(path),
        Some(Job::Running)
    ) {
        return Ok(());
    }
    let commit_file = dir.join(".v2/commit.json");
    let commit = if commit_file.try_exists()? {
        read_json(&commit_file)?
    } else {
        V::Null
    };
    let version = strv(&commit, "version").to_owned();
    if version.is_empty() {
        return Err(bad(400, "这个工程还没存过版本，先让 Agent 存一版"));
    }
    let branch = versions::branch(&dir)?;
    let has_branch = match &expected["branch"] {
        V::Null | V::Bool(false) => false,
        V::String(s) => !s.is_empty(),
        V::Number(n) => n.as_f64() != Some(0.0),
        _ => true,
    };
    if has_branch && (expected["branch"] != branch || expected["version"] != version) {
        return Err(bad(409, "最新版本已变化，请重新确认上传"));
    }
    let mut s = d
        .online
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if matches!(s.jobs.get(path), Some(Job::Running)) {
        return Ok(());
    }
    s.jobs.insert(path.into(), Job::Running);
    let desk = Arc::clone(d);
    let key = path.to_owned();
    let start = thread::Builder::new()
        .name("v2-push".into())
        .spawn(move || {
            let job = std::panic::catch_unwind(|| upload(&desk, &key, &dir, version, &branch))
                .unwrap_or_else(|_| Job::Failed("上传中断".to_owned()));
            desk.online
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .jobs
                .insert(key, job);
        });
    if let Err(e) = start {
        s.jobs.insert(path.into(), Job::Failed(e.to_string()));
    }
    Ok(())
}

pub fn api(d: &Arc<Desk>, method: &str, path: &str, query: &Q, b: &V) -> Res<V> {
    match (method, path) {
        ("GET", "/api/review") => review(d, q(query, "project")),
        ("POST", "/api/push") => push(d, b).map(|_| json!({"ok":true})),
        _ => Err(bad(404, "没有这个页面")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn project_keys_and_versions() {
        assert_eq!(push_key("01/片", "main"), "01/片");
        assert_eq!(push_key("01/片", "试剪/a"), r#"["01/片","试剪/a"]"#);
        assert!(under("01", "01") && under("01/片", "01"));
        assert!(!under("010/片", "01") && !under("01/片", ""));
        assert!(newer("v10", "v9+") && !newer("v9+", "v10"));
        assert!(!newer("v9", "v9+"));
    }

    #[test]
    fn sync_marker_must_start_a_line() {
        let s = b"downloading\r\nhistory: v3";
        for i in 0..=s.len() {
            assert!(history(&s[..i], 0) || history(s, i));
        }
        assert!(!history(b"no history: v3", 0));
        assert!(history(b"history:", 7));
    }

    #[test]
    fn push_uses_final_output_and_canonical_review_url() {
        let link = "https://v2.video/demo-a/_123";
        assert_eq!(review_link(&format!("see {link}?x=3")), Some(link));
        assert_eq!(review_link("https://v2.video.evil/user/video"), None);
        let tail = "📹".repeat(2000);
        let output = format!("{link}{tail}");
        assert_eq!(push_tail(&output), tail);
        assert_eq!(review_link(push_tail(&output)), None);
        assert!(allow_push().is_err());
    }
}

pub fn folder_busy(d: &Desk, folder: &str) -> bool {
    let s = d.online.lock().unwrap();
    s.checks.iter().any(|(k, x)| x.busy && under(k, folder))
        || s.jobs
            .iter()
            .any(|(k, x)| matches!(x, Job::Running) && under(k, folder))
}

pub fn forget(d: &Desk, folder: &str) {
    let mut s = d.online.lock().unwrap();
    s.checks.retain(|k, _| !under(k, folder));
    s.jobs.retain(|k, _| !under(k, folder));
}
