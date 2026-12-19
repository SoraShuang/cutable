// URL、发布包以及程序本身的摘要随可执行文件发布。网络和页面都不能提供新摘要。
// v2 的固定 ZIP 在更新清单时先用上游发布公钥验证 checksums.txt.sig。
use super::*;
use std::{
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, PermissionsExt},
    },
    process::Command,
};

pub(super) fn manifest() -> Res<V> {
    let release: V = serde_json::from_str(include_str!("../../tools.json"))?;
    #[cfg(feature = "setup-test")]
    if isolated() && env::var("CUTABLE_SETUP_TEST").as_deref() == Ok("fake") {
        let port = env::var("CUTABLE_FAKE_PORT")
            .ok()
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|p| *p > 4500)
            .ok_or_else(|| bad(400, "测试端口不对"))?;
        let protocol = if env::var_os("CUTABLE_TEST_TLS").is_some() {
            "https"
        } else {
            "http"
        };
        let mut mock = release;
        for id in ["ffmpeg", "ffprobe", "v2"] {
            let file = library::home().join("fixtures").join(id);
            let zip = fs::read(file.with_extension("zip"))?;
            let tool = fs::read(file)?;
            mock[id] = json!({"url":format!("{protocol}://127.0.0.1:{port}/{id}.zip"),
                "archiveBytes":zip.len(),"memberBytes":tool.len(),
                "sha256":hex_digest(zip),"memberSHA256":hex_digest(tool),"version":mock[id]["version"]});
        }
        return Ok(mock);
    }
    Ok(release)
}

pub(super) struct Failure {
    pub code: &'static str,
    pub message: &'static str,
    pub detail: &'static str,
}
type Result<T> = std::result::Result<T, Failure>;
const fn fail(code: &'static str, message: &'static str, detail: &'static str) -> Failure {
    Failure {
        code,
        message,
        detail,
    }
}
const DISK: Failure = fail("NO_SPACE", "空间不足", "请清理磁盘后重试。");
const CONFLICT: Failure = fail(
    "CONFLICT",
    "已有同名文件",
    "保留已有文件，请检查 ~/.local/bin 后重新检测。",
);
const DENIED: Failure = fail(
    "PERMISSION",
    "目录不可写",
    "请检查 ~/.local/bin 是否属于当前用户、可写且不是链接。",
);
const VERIFY: Failure = fail(
    "VERIFY",
    "校验失败",
    "安装包或程序与发布记录不符，已停止安装。",
);
const CANCEL: Failure = fail("CANCELLED", "安装已取消", "");
impl From<io::Error> for Failure {
    fn from(e: io::Error) -> Self {
        match e.raw_os_error() {
            Some(libc::ENOSPC | libc::EDQUOT) => DISK,
            Some(libc::EEXIST) => CONFLICT,
            _ => DENIED,
        }
    }
}

fn journal() -> PathBuf {
    library::support().join("installing.json")
}
fn identity(m: &fs::Metadata) -> String {
    format!("{}:{}", m.dev(), m.ino())
}
fn owned_dir(p: &Path) -> bool {
    p.symlink_metadata()
        .is_ok_and(|m| m.is_dir() && m.uid() == unsafe { libc::geteuid() } && m.mode() & 0o022 == 0)
}
fn private_bin(create: bool) -> Result<PathBuf> {
    let mut path = library::home().canonicalize()?;
    for part in [".local", "bin"] {
        path.push(part);
        if create && path.symlink_metadata().is_err() {
            fs::DirBuilder::new().mode(0o700).create(&path)?;
        }
        if !owned_dir(&path) {
            return Err(DENIED);
        }
    }
    Ok(path)
}

// 只清有归属记录、目录身份仍然吻合的私有目录，绝不枚举清理用户的 bin。
pub(super) fn recover() {
    let Ok(j) = read_json(&journal()) else { return };
    let Ok(id) = Uuid::parse_str(strv(&j, "id")) else {
        return;
    };
    let Ok(dir) = private_bin(false) else { return };
    let path = dir.join(format!(".cutable-{id}"));
    if owned_dir(&path)
        && path
            .symlink_metadata()
            .is_ok_and(|m| j["identity"] == identity(&m))
        && fs::remove_dir_all(&path).is_ok()
    {
        let _ = fs::remove_file(journal());
    }
}
struct Stage {
    path: PathBuf,
    target: imports::Dir,
}
impl Stage {
    fn new(bytes: u64) -> Result<Self> {
        let dir = private_bin(true)?;
        if archive::free_space(&dir).map_err(|_| DENIED)? < bytes + 16 * 1024 * 1024 {
            return Err(DISK);
        }
        let target = imports::Dir::open(&dir)?;
        fs::create_dir_all(library::support())?;
        let id = Uuid::new_v4().to_string();
        let path = dir.join(format!(".cutable-{id}"));
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        if save(
            &journal(),
            &json!({"id":id,"identity":identity(&path.symlink_metadata()?)}),
        )
        .is_err()
        {
            let _ = fs::remove_dir(&path);
            return Err(DENIED);
        }
        Ok(Self { path, target })
    }
}
impl Drop for Stage {
    fn drop(&mut self) {
        recover()
    }
}

extern "C" {
    fn download_tool(
        url: *const libc::c_char,
        fd: i32,
        limit: i64,
        tick: extern "C" fn(*mut libc::c_void, i64) -> bool,
        ctx: *mut libc::c_void,
    ) -> i32;
}
struct Progress<'a>(&'a Setup, &'a str);
// download_tool 在调用线程内同步轮询，不把指针交给网络线程。
extern "C" fn tick(ctx: *mut libc::c_void, n: i64) -> bool {
    let p = unsafe { &*ctx.cast::<Progress>() };
    p.0.change(p.1, |i| i["bytes"] = json!(n));
    !p.0.cancelled()
}
fn download(setup: &Setup, id: &str, pkg: &V, file: &Path) -> Result<()> {
    let mut progress = Progress(setup, id);
    let url = CString::new(strv(pkg, "url")).unwrap();
    let size = pkg["archiveBytes"].as_i64().unwrap();
    for attempt in 0..3 {
        if setup.cancelled() {
            return Err(CANCEL);
        }
        let f = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(file)?;
        setup.change(id, |i| {
            i["status"] = json!("downloading");
            i["bytes"] = json!(0)
        });
        let result = unsafe {
            download_tool(
                url.as_ptr(),
                f.as_raw_fd(),
                size,
                tick,
                (&mut progress as *mut Progress).cast(),
            )
        };
        if setup.cancelled() {
            return Err(CANCEL);
        }
        match result {
            0 if f.metadata()?.len() == size as u64 => {
                f.sync_all()?;
                setup.change(id, |i| {
                    i["bytes"] = json!(size);
                    i["status"] = json!("verifying")
                });
                return verify(file, pkg, "archiveBytes", "sha256");
            }
            507 => return Err(DISK),
            451 => return Err(DENIED),
            422 => return Err(VERIFY),
            404 => {
                return Err(fail(
                    "UNAVAILABLE",
                    "版本不可用",
                    "请稍后再试或自行安装后重新检测。",
                ))
            }
            -1206..=-1200 | -1022 | 300..=399 | 403 => {
                return Err(fail(
                    "SOURCE",
                    "无法验证下载源",
                    "请检查网络连接，不会跳过安全验证。",
                ))
            }
            _ if attempt < 2 => {
                fs::remove_file(file)?;
                thread::sleep(Duration::from_millis(300 << attempt));
            }
            -1001 => return Err(fail("TIMEOUT", "下载超时", "请检查网络后重试。")),
            _ => {
                return Err(fail(
                    "NETWORK",
                    "下载中断",
                    "请检查网络，或稍后在设置中安装。",
                ))
            }
        }
    }
    unreachable!()
}
fn verify(file: &Path, pkg: &V, sz: &str, key: &str) -> Result<()> {
    let mut f = regular(file).map_err(|_| VERIFY)?;
    if pkg[sz] != f.metadata()?.len() {
        return Err(VERIFY);
    }
    let mut sha = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        sha.update(&buf[..n]);
    }
    if pkg[key]
        != sha
            .finalize()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    {
        return Err(VERIFY);
    }
    Ok(())
}
fn prepare(setup: &Setup, stage: &Stage, id: &str, pkg: &V) -> Result<()> {
    if bin().join(id).symlink_metadata().is_ok() {
        return Err(CONFLICT);
    }
    let zip = stage.path.join(format!("{id}.zip"));
    download(setup, id, pkg, &zip)?;
    if setup.cancelled() {
        return Err(CANCEL);
    }
    // 仅解压已逐字节核对的定版 ZIP。系统 ditto 保留文件的隔离属性。
    let dest = stage.path.join(format!("{id}.out"));
    fs::DirBuilder::new().mode(0o700).create(&dest)?;
    let files = Command::new("/usr/bin/unzip")
        .arg("-Z1")
        .arg(&zip)
        .output()?;
    let names = String::from_utf8_lossy(&files.stdout);
    if !files.status.success()
        || names.lines().filter(|n| *n == id).count() != 1
        || !names
            .lines()
            .all(|n| n == id || id == "v2" && matches!(n, "._v2" | "__MACOSX/._v2" | "__MACOSX/"))
    {
        return Err(fail("ZIP", "安装包异常", "请检查下载的文件或稍后重试。"));
    }
    let output = Command::new("/usr/bin/ditto")
        .args(["-x", "-k"])
        .arg(&zip)
        .arg(&dest)
        .output()?;
    if !output.status.success() {
        if String::from_utf8_lossy(&output.stderr).contains("No space left") {
            return Err(DISK);
        }
        return Err(fail(
            "ZIP",
            "解压失败",
            "安装包无法解压，请检查剩余空间或重新下载。",
        ));
    }
    let file = dest.join(id);
    verify(&file, pkg, "memberBytes", "memberSHA256")?;
    fs::set_permissions(&file, fs::Permissions::from_mode(0o755))?;
    if let Some(team) = pkg["teamID"].as_str() {
        let req = format!("-R=anchor apple generic and certificate leaf[subject.OU] = \"{team}\"");
        if !Command::new("/usr/bin/codesign")
            .args(["--verify", "--strict", &req])
            .arg(&file)
            .output()?
            .status
            .success()
        {
            return Err(VERIFY);
        }
    }
    if setup.cancelled() {
        return Err(CANCEL);
    }
    let expected = strv(pkg, "version");
    if !detected_version(id, &file)
        .is_some_and(|v| v == expected || v.starts_with(&format!("{expected}-")))
    {
        return Err(fail(
            "EXEC",
            "工具无法运行",
            "请检查系统版本、处理器架构或系统安全提示。",
        ));
    }
    Ok(())
}

pub(super) fn batch<'a>(
    setup: &Setup,
    ids: &[&'a str],
    release: &V,
) -> std::result::Result<(), (&'a str, Failure)> {
    let bytes = ids
        .iter()
        .map(|&id| {
            release[id]["archiveBytes"].as_u64().unwrap()
                + release[id]["memberBytes"].as_u64().unwrap()
        })
        .sum();
    let stage = Stage::new(bytes).map_err(|e| (ids[0], e))?;
    for &id in ids {
        prepare(setup, &stage, id, &release[id]).map_err(|e| (id, e))?
    }
    // 一对工具先都验证，再分别排他发布。中途冲突只保留已经完成的项。
    for &id in ids {
        if setup.cancelled() {
            return Err((id, CANCEL));
        }
        setup.change(id, |i| i["status"] = json!("installing"));
        let source = imports::Dir::open(&stage.path.join(format!("{id}.out")))
            .map_err(|e| (id, e.into()))?;
        stage.target.verify().map_err(|_| (id, DENIED))?;
        if find_tool(id).is_some() {
            return Err((id, CONFLICT));
        }
        source
            .rename(id, &stage.target, id)
            .map_err(|e| (id, e.into()))?;
        let mut info = item(id);
        if info["status"] != "ready" {
            return Err((id, fail("EXEC", "工具无法运行", "请重新检测已安装的工具。")));
        }
        info["source"] = json!(if id == "v2" {
            "v2.video"
        } else {
            "martin-riedl"
        });
        setup.change(id, |i| *i = info);
    }
    Ok(())
}
