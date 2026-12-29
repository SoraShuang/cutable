// 只有拿到网页版端口后才能调用。档案按卷、目录身份隔离，路径仅用于重新定位。
use crate::*;
use std::ffi::{CStr, CString};
use std::os::unix::ffi::OsStrExt;

pub fn home() -> PathBuf {
    PathBuf::from(env::var_os("HOME").expect("缺少 HOME"))
}
pub(crate) fn support() -> PathBuf {
    env::var_os("DESK_APP_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| home().join("Library/Application Support/cutable"))
}
// 硬盘自己的编号，拔了再插也不变。有的盘没有。
pub fn volume(p: &Path) -> Option<String> {
    extern "C" {
        fn volume_uuid(path: *const libc::c_char) -> *mut libc::c_char;
    }
    let p = CString::new(p.as_os_str().as_bytes()).ok()?;
    unsafe {
        let ptr = volume_uuid(p.as_ptr());
        if ptr.is_null() {
            return None;
        }
        let id = CStr::from_ptr(ptr).to_string_lossy().into_owned();
        libc::free(ptr.cast());
        Some(id)
    }
}
fn key(root: &Path) -> Res<String> {
    let m = root.metadata()?;
    let id = volume(root).unwrap_or_else(|| format!("dev-{}", m.dev()));
    let hash = Sha256::digest(format!("{id}/{}", m.ino()));
    Ok(Uuid::from_bytes(hash[..16].try_into().unwrap()).to_string())
}
fn regular_dir(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_dir())
}
// 整块盘、个人文件夹这种不收。
pub fn narrow(root: &Path) -> Res<()> {
    if root.parent().is_none_or(|p| {
        p == Path::new("/") || p == Path::new("/Volumes") || p == Path::new("/Users")
    }) || home().starts_with(root)
        || support().starts_with(root)
        || root.starts_with(support())
    {
        return Err(bad(400, "范围太大，换一个"));
    }
    if is_test() && !root.starts_with(home().canonicalize()?) {
        return Err(bad(400, "演示只允许使用临时目录"));
    }
    Ok(())
}
pub fn check_folder(path: &Path) -> Res<(PathBuf, bool)> {
    if !regular_dir(path) {
        return Err(bad(400, "这不是文件夹"));
    }
    let root = path.canonicalize()?;
    narrow(&root)?;
    let mut any = false;
    let date = Regex::new(r"^\d{1,2}-\d{1,2}").unwrap();
    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        let name = entry.file_name();
        let s = name.to_string_lossy();
        if s.starts_with('.') {
            continue;
        }
        any = true;
        if entry.file_type()?.is_dir()
            && (date.is_match(&s)
                || matches!(
                    s.as_ref(),
                    "原片" | "剪辑工程" | "工作台" | "Graphics_library" | "Music_rep"
                )
                || regular_dir(&entry.path().join("原片")))
        {
            return Ok((root, false));
        }
    }
    Ok((root, any))
}
const FILES: [&str; 2] = ["videos.json", "已删除.json"];
fn source(path: &Path) -> Res<Option<Vec<u8>>> {
    match path.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() => {
            let mut bytes = vec![];
            fs::OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                .open(path)?
                .read_to_end(&mut bytes)?;
            if !serde_json::from_slice::<V>(&bytes).is_ok_and(|v| v.is_array()) {
                return Err(bad(500, format!("{} 读不出来", path.display())));
            }
            Ok(Some(bytes))
        }
        _ => Err(bad(500, "无法安全读取旧档案")),
    }
}
fn migrate(root: &Path, dir: &Path, id: &str) -> Res<()> {
    let old = root.join("工作台");
    let old_id = || -> Res<Option<(u64, u64)>> {
        match old.symlink_metadata() {
            Ok(m) if m.is_dir() => Ok(Some((m.dev(), m.ino()))),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
            _ => Err(bad(400, "工作台目录不能是替身")),
        }
    };
    let before = old_id()?;
    let parent = dir.parent().unwrap();
    fs::create_dir_all(parent)?;
    let stage = parent.join(format!(".{id}.partial"));
    if regular_dir(&stage) {
        // 只回收这一个未发布目录里的迁移文件，未知内容保留并报错。
        for name in FILES.into_iter().chain(["manifest.json"]) {
            let p = stage.join(name);
            if p.symlink_metadata().is_ok_and(|m| m.is_file()) {
                fs::remove_file(p)?;
            }
        }
        fs::remove_dir(&stage)?;
    }
    fs::create_dir(&stage)?;
    let mut manifest = json!({"root":root,"id":id,"files":{}});
    for name in FILES {
        let src = old.join(name);
        let original = source(&src)?;
        if original.is_none() && name == "videos.json" && old.join("已删除.json").try_exists()? {
            return Err(bad(500, "原视频档案缺失"));
        }
        let bytes = original.as_deref().unwrap_or(b"[]\n");
        let dest = stage.join(name);
        let mut f = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(&dest)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        if fs::read(&dest)? != bytes || source(&src)? != original {
            return Err(bad(409, "迁移时档案有变，请重试"));
        }
        manifest["files"][name] = json!({"sha256":hex_digest(bytes),"copied":original.is_some(),"count":serde_json::from_slice::<Vec<V>>(bytes)?.len()});
    }
    let mut f = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(stage.join("manifest.json"))?;
    f.write_all(&serde_json::to_vec_pretty(&manifest)?)?;
    f.sync_all()?;
    if old_id()? != before {
        return Err(bad(409, "迁移时目录有变，请重试"));
    }
    for name in FILES {
        let input = source(&old.join(name))?;
        let item = &manifest["files"][name];
        if item["copied"] != input.is_some()
            || item["sha256"] != hex_digest(input.as_deref().unwrap_or(b"[]\n"))
        {
            return Err(bad(409, "迁移时档案有变，请重试"));
        }
    }
    if key(root)? != id || dir.try_exists()? {
        return Err(bad(409, "目录已改变，请重试"));
    }
    fs::rename(stage, dir)?;
    Ok(())
}
fn open(root: PathBuf, id: &str, create: bool) -> Res<Arc<Desk>> {
    let dir = support().join("libraries").join(id);
    if create && !dir.try_exists()? {
        migrate(&root, &dir, id)?;
    }
    if !regular_dir(&dir) || read_json(&dir.join("manifest.json"))?["id"] != id {
        return Err(bad(500, "视频档案不完整"));
    }
    for name in FILES {
        if !read_json(&dir.join(name))?.is_array() {
            return Err(bad(500, format!("{name} 读不出来")));
        }
    }
    let cache = home().join("Library/Caches/cutable").join(id);
    let mut desk = Desk::new(root, dir.join(FILES[0]), cache);
    desk.managed = true;
    let first = read_json(&dir.join("manifest.json"))?;
    if let Some(p) = first["root"].as_str() {
        desk.previous.push(p.into())
    }
    let aliases = dir.join("paths.json");
    if aliases.try_exists()? {
        for value in read_json(&aliases)?
            .as_array()
            .ok_or_else(|| bad(500, "目录记录损坏"))?
        {
            if let Some(p) = value.as_str() {
                desk.previous.push(p.into())
            }
        }
    }
    if create && !desk.previous.contains(&desk.root) {
        desk.previous.push(desk.root.clone());
        desk.previous.sort();
        desk.previous.dedup();
        save(&aliases, &json!(desk.previous))?
    }
    Ok(Arc::new(desk))
}
pub fn choose(root: PathBuf) -> Res<Arc<Desk>> {
    let id = key(&root)?;
    let desk = open(root.clone(), &id, true)?;
    save(
        &support().join("settings.json"),
        &json!({"root":root,"id":id}),
    )?;
    Ok(desk)
}
pub fn initial() -> Res<Option<Arc<Desk>>> {
    if let Some(p) = env::var_os("DESK_ROOT") {
        let root = fs::canonicalize(p)?;
        let data = env::var_os("DESK_DATA").ok_or_else(|| bad(400, "缺少 DESK_DATA"))?;
        return Ok(Some(Arc::new(Desk::new(
            root,
            data.into(),
            home().join("Library/Caches/视频工作台"),
        ))));
    }
    let file = support().join("settings.json");
    if !file.try_exists()? {
        return Ok(None);
    }
    let info = read_json(&file)?;
    let root = PathBuf::from(strv(&info, "root"));
    if is_test() && !root.starts_with(home().canonicalize()?) {
        return Err(bad(400, "演示只允许临时目录"));
    }
    if !regular_dir(&root) || key(&root)? != strv(&info, "id") {
        return Ok(None);
    }
    open(root.canonicalize()?, strv(&info, "id"), false).map(Some)
}

// 任何测试模式都要求单独的临时 HOME，包括子进程查找、迁移和缓存。
pub fn test_environment() -> Res<()> {
    let base = home().canonicalize()?;
    let fail = || bad(400, "请使用独立的临时 HOME 和测试档案");
    if !(base.starts_with("/private/tmp") || base.starts_with("/private/var/folders"))
        || base == Path::new("/private/tmp")
    {
        return Err(fail());
    }
    for key in ["DESK_ROOT", "DESK_DATA", "DESK_APP_DATA", "DESK_BIN"] {
        if let Some(raw) = env::var_os(key) {
            let p = PathBuf::from(raw);
            let path = if p.symlink_metadata().is_ok() {
                p.canonicalize()?
            } else {
                p.parent()
                    .ok_or_else(fail)?
                    .canonicalize()?
                    .join(p.file_name().ok_or_else(fail)?)
            };
            if !path.starts_with(&base) {
                return Err(fail());
            }
        }
    }
    Ok(())
}
