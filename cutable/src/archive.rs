use crate::*;
use serde_json::Map;
use std::ffi::CString;
use std::os::unix::ffi::OsStrExt;
use unicode_normalization::UnicodeNormalization;

const RAW_BOOK: &str = ".raw-comments.json";
const MAX_SAFE_INT: i64 = (1_i64 << 53) - 1;
const MAX_SAFE_U64: u64 = (1_u64 << 53) - 1;

// ---------- 入口 ----------

pub fn api(d: &Arc<Desk>, method: &str, path: &str, query: &Q, b: &V) -> Res<V> {
    match (method, path) {
        ("POST", "/api/finish") => post_finish(d, b),
        ("POST", "/api/title") => post_title(d, b),
        ("POST", "/api/remove") => post_remove(d, b),
        ("POST", "/api/restore") => post_restore(d, b),
        ("GET", "/api/videos") => get_videos(d),
        ("GET", "/api/video") => get_video_api(d, query),
        ("GET", "/api/folder") => get_folder(d, query),
        ("GET", "/api/imported") => get_imported(d, query),
        ("POST", "/api/reveal") => post_reveal(d, b),
        ("POST", "/api/trash") => post_trash(d, b),
        ("POST", "/api/video") => post_video(d, b),
        ("POST", "/api/new") => post_new(d, b),
        ("POST", "/api/chapter") => post_chapter(d, b),
        ("GET", "/api/raw") => raw_info(
            d,
            query.get("id").map(String::as_str),
            query.get("unit").map(String::as_str),
            q(query, "project"),
        ),
        ("POST", "/api/raw") => queued(d, || write_raw(d, b)),
        _ => Err(bad(404, "没有这个页面")),
    }
}

pub fn unit_dir(d: &Arc<Desk>, id: &str, name: &str) -> Res<PathBuf> {
    unit(d, Some(id), Some(name), false).map(|u| u.dir)
}

// ---------- 小工具 ----------

fn kind_of(name: &str) -> &'static str {
    let Some((_, ext)) = name.rsplit_once('.') else {
        return "other";
    };
    match ext.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" | "mov" | "webm" => "video",
        "m4a" | "mp3" | "wav" | "aif" | "aifc" | "aiff" => "audio",
        "png" | "jpg" | "jpeg" | "webp" | "gif" => "image",
        _ => "other",
    }
}

fn is_md(name: &str) -> bool {
    name.len() >= 3 && name.as_bytes()[name.len() - 3..].eq_ignore_ascii_case(b".md")
}

fn cut(state: &str) -> bool {
    matches!(state, "done" | "upload" | "uploaded")
}

fn vnum(s: &str) -> u64 {
    let bytes = s.as_bytes();
    let Some(start) = bytes.iter().position(|b| b.is_ascii_digit()) else {
        return 0;
    };
    let end = bytes[start..]
        .iter()
        .position(|b| !b.is_ascii_digit())
        .map_or(bytes.len(), |i| start + i);
    s[start..end].parse::<u64>().unwrap_or(0)
}

fn is_truthy(v: Option<&V>) -> bool {
    match v {
        None | Some(V::Null) => false,
        Some(V::Bool(b)) => *b,
        Some(V::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(V::String(s)) => !s.is_empty(),
        Some(V::Array(_)) | Some(V::Object(_)) => true,
    }
}

fn safe_i64(v: &V) -> Option<i64> {
    if let Some(i) = v.as_i64() {
        if (-MAX_SAFE_INT..=MAX_SAFE_INT).contains(&i) {
            Some(i)
        } else {
            None
        }
    } else if let Some(u) = v.as_u64() {
        if u <= MAX_SAFE_U64 {
            Some(u as i64)
        } else {
            None
        }
    } else if let Some(f) = v.as_f64() {
        if f.is_finite()
            && f.fract() == 0.0
            && f >= -(MAX_SAFE_INT as f64)
            && f <= (MAX_SAFE_INT as f64)
        {
            Some(f as i64)
        } else {
            None
        }
    } else {
        None
    }
}

fn num_eq_u64(v: Option<&V>, expected: u64) -> bool {
    let Some(v) = v else {
        return false;
    };
    if v.as_u64() == Some(expected) {
        return true;
    }
    v.as_f64()
        .is_some_and(|f| f.is_finite() && f >= 0.0 && f.fract() == 0.0 && (f as u64) == expected)
}

fn js_to_string(v: Option<&V>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(V::Null) => "null".to_string(),
        Some(V::Bool(b)) => b.to_string(),
        Some(V::Number(n)) => n.to_string(),
        Some(V::String(s)) => s.clone(),
        Some(other) => other.to_string(),
    }
}

fn resolve_path(base: &Path, sub: &str) -> PathBuf {
    let combined = if Path::new(sub).is_absolute() {
        PathBuf::from(sub)
    } else {
        base.join(sub)
    };
    let mut out = PathBuf::new();
    for c in combined.components() {
        match c {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn entries(dir: &Path) -> Vec<fs::DirEntry> {
    if !is_dir(dir) {
        return vec![];
    }
    fs::read_dir(dir)
        .ok()
        .map(|rd| rd.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

pub(crate) fn dirs(dir: &Path) -> Vec<String> {
    entries(dir)
        .into_iter()
        .filter_map(|e| {
            if !e.file_type().map_or(false, |t| t.is_dir()) {
                return None;
            }
            let name = e.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                None
            } else {
                Some(name)
            }
        })
        .collect()
}

fn stat(p: &Path) -> Option<fs::Metadata> {
    fs::metadata(p).ok()
}

fn is_dir(p: &Path) -> bool {
    fs::symlink_metadata(p).map_or(false, |m| m.is_dir())
}

pub(crate) fn free_space(root: &Path) -> Res<u64> {
    let c_path =
        CString::new(root.as_os_str().as_bytes()).map_err(|_| bad(500, "路径包含空字节"))?;
    let mut st: libc::statfs = unsafe { std::mem::zeroed() };
    if unsafe { libc::statfs(c_path.as_ptr(), &mut st) } != 0 {
        return Err(io::Error::last_os_error().into());
    }
    Ok((st.f_bavail as u64).saturating_mul(st.f_bsize as u64))
}

fn today() -> String {
    unsafe {
        let t = libc::time(std::ptr::null_mut());
        let mut tm: libc::tm = std::mem::zeroed();
        if libc::localtime_r(&t, &mut tm).is_null() {
            return "01-01".to_string();
        }
        format!("{:02}-{:02}", tm.tm_mon + 1, tm.tm_mday)
    }
}

pub(crate) fn project_name(name: &str) -> bool {
    match name.strip_prefix("剪辑工程") {
        Some("") => true,
        Some(rest) => rest
            .strip_prefix('-')
            .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit())),
        None => false,
    }
}

fn dated(name: &str) -> bool {
    let b = name.as_bytes();
    let d1 = b.iter().take_while(|c| c.is_ascii_digit()).count();
    if !(1..=2).contains(&d1) || b.get(d1) != Some(&b'-') {
        return false;
    }
    b.get(d1 + 1).is_some_and(u8::is_ascii_digit)
}

fn reserved_names() -> &'static HashSet<String> {
    static SET: OnceLock<HashSet<String>> = OnceLock::new();
    SET.get_or_init(|| {
        [
            "工作台",
            "Graphics_library",
            "Music_rep",
            "剪辑标准",
            "shots",
            "小吉",
            "小双-3D",
        ]
        .into_iter()
        .map(plain)
        .collect()
    })
}

pub(crate) fn valid_name(v: Option<&V>, video: bool) -> Res<String> {
    let Some(name) = v.and_then(V::as_str) else {
        return Err(bad(400, "请检查名字"));
    };
    if name.is_empty()
        || name != name.trim()
        || name.starts_with('.')
        || name.ends_with('.')
        || name
            .bytes()
            .any(|b| matches!(b, b'/' | b'\\' | b':' | 0x00..=0x1f | 0x7f))
        || name.nfd().map(char::len_utf8).sum::<usize>() > 220
        || (video && reserved_names().contains(&plain(name)))
    {
        return Err(bad(400, "请检查名字"));
    }
    Ok(name.to_string())
}

fn display_title(v: &V) -> String {
    for k in ["title", "folder", "id"] {
        let s = strv(v, k);
        if !s.is_empty() {
            return s.to_string();
        }
    }
    String::new()
}

fn say(v: Option<&V>, max: usize) -> Res<String> {
    let Some(s) = v.and_then(V::as_str) else {
        return Err(bad(400, "请写点什么"));
    };
    if s.encode_utf16().count() > max {
        return Err(bad(400, format!("太长了，{} 字以内", max)));
    }
    Ok(s.replace("\r\n", "\n")
        .replace('\r', "\n")
        .trim()
        .to_string())
}

// ---------- 档案 ----------

fn trash_path(d: &Desk) -> PathBuf {
    d.data
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("已删除.json")
}

fn load_list(d: &Desk) -> Res<Vec<V>> {
    match list(d)? {
        V::Array(a) => Ok(a),
        _ => Err(bad(500, "videos.json 读不出来：不是数组")),
    }
}

fn load_array(file: &Path) -> Res<Vec<V>> {
    let text = match file.symlink_metadata() {
        Ok(_) => {
            let mut text = String::new();
            regular(file)?.read_to_string(&mut text)?;
            text
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => {
            let name = file.file_name().and_then(|s| s.to_str()).unwrap_or("");
            return Err(bad(500, format!("{} 读不出来：{}", name, e)));
        }
    };
    let v: V = serde_json::from_str(&text).map_err(|e| {
        let name = file.file_name().and_then(|s| s.to_str()).unwrap_or("");
        bad(500, format!("{} 读不出来：{}", name, e))
    })?;
    match v {
        V::Array(a) => Ok(a),
        _ => {
            let name = file.file_name().and_then(|s| s.to_str()).unwrap_or("");
            Err(bad(500, format!("{} 读不出来：不是数组", name)))
        }
    }
}

fn queued<T, F>(d: &Desk, f: F) -> Res<T>
where
    F: FnOnce() -> Res<T>,
{
    let _guard = d.writes.lock().unwrap_or_else(|e| e.into_inner());
    f()
}

fn change<T, F>(d: &Desk, f: F) -> Res<T>
where
    F: FnOnce(&mut Vec<V>, &mut Option<Box<dyn FnOnce() -> Res<()>>>) -> Res<T>,
{
    queued(d, || {
        let mut items = load_list(d)?;
        let mut after: Option<Box<dyn FnOnce() -> Res<()>>> = None;
        let out = f(&mut items, &mut after)?;
        save(&d.data, &V::Array(items))?;
        if let Some(task) = after {
            task()?;
        }
        Ok(out)
    })
}

fn batch(ids_val: Option<&V>) -> Res<Vec<String>> {
    let err = || bad(400, "请选 1 到 200 支视频，编号不能为空或重复");
    let Some(arr) = ids_val.and_then(V::as_array) else {
        return Err(err());
    };
    if arr.is_empty() || arr.len() > 200 {
        return Err(err());
    }
    let mut out = Vec::with_capacity(arr.len());
    let mut seen = HashSet::with_capacity(arr.len());
    for x in arr {
        let Some(s) = x.as_str() else {
            return Err(err());
        };
        if s.trim().is_empty() || !seen.insert(s) {
            return Err(err());
        }
        out.push(s.to_string());
    }
    Ok(out)
}

fn dropped(root: &Path, trash: &[V], folder: &str) -> Option<usize> {
    let pf = plain(folder);
    let same: Vec<bool> = trash
        .iter()
        .map(|x| {
            let has_ino = x.get("ino").and_then(V::as_u64).is_some_and(|i| i != 0);
            let vf = x.get("video").map_or("", |v| strv(v, "folder"));
            has_ino && plain(vf) == pf
        })
        .collect();
    if !same.iter().any(|&b| b) {
        return None;
    }
    let s = stat(&root.join(folder));
    trash.iter().enumerate().rposition(|(i, x)| {
        same[i]
            && match &s {
                None => true,
                Some(st) => x.get("ino").and_then(V::as_u64) == Some(st.ino()),
            }
    })
}

pub fn with_folders(d: &Desk, items: &mut Vec<V>) -> Res<()> {
    let known: HashSet<String> = items
        .iter()
        .map(|v| plain(strv(v, "folder")))
        .filter(|s| !s.is_empty())
        .collect();
    let trash = load_array(&trash_path(d))?;
    for dir_name in dirs(&d.root) {
        if dated(&dir_name)
            && !known.contains(&plain(&dir_name))
            && dropped(&d.root, &trash, &dir_name).is_none()
        {
            if let Some(old) = items.iter_mut().find(|v| strv(v, "id") == dir_name) {
                if strv(old, "folder").is_empty() {
                    if let Some(obj) = old.as_object_mut() {
                        obj.insert("folder".to_string(), json!(dir_name));
                    }
                }
            } else {
                items.push(json!({ "id": dir_name, "title": dir_name, "folder": dir_name }));
            }
        }
    }
    Ok(())
}

fn select_indices(d: &Desk, items: &mut Vec<V>, ids: &[String]) -> Res<Vec<usize>> {
    let mut extra: Vec<V> = Vec::new();
    let known: HashSet<String> = items
        .iter()
        .map(|v| plain(strv(v, "folder")))
        .filter(|s| !s.is_empty())
        .collect();
    let trash = load_array(&trash_path(d))?;
    for dir_name in dirs(&d.root) {
        if dated(&dir_name)
            && !known.contains(&plain(&dir_name))
            && dropped(&d.root, &trash, &dir_name).is_none()
        {
            if let Some(old) = items.iter_mut().find(|v| strv(v, "id") == dir_name) {
                if strv(old, "folder").is_empty() {
                    if let Some(obj) = old.as_object_mut() {
                        obj.insert("folder".to_string(), json!(dir_name));
                    }
                }
            } else {
                extra.push(json!({ "id": dir_name, "title": dir_name, "folder": dir_name }));
            }
        }
    }
    enum Found {
        Existing(usize),
        Extra(usize),
    }
    let mut found = Vec::with_capacity(ids.len());
    for id in ids {
        if let Some(i) = items.iter().position(|v| strv(v, "id") == id) {
            found.push(Found::Existing(i));
        } else if let Some(i) = extra.iter().position(|v| strv(v, "id") == id) {
            found.push(Found::Extra(i));
        } else {
            return Err(bad(404, format!("找不到视频：{}", id)));
        }
    }
    let mut indices = Vec::with_capacity(found.len());
    for f in found {
        match f {
            Found::Existing(i) => indices.push(i),
            Found::Extra(i) => {
                let idx = items.len();
                items.push(extra[i].clone());
                indices.push(idx);
            }
        }
    }
    Ok(indices)
}

pub(crate) fn get_video(d: &Desk, items: &mut Vec<V>, id: Option<&str>) -> Res<V> {
    with_folders(d, items)?;
    let Some(id) = id else {
        return Err(bad(404, "没有这支视频"));
    };
    items
        .iter()
        .find(|v| v.get("id").and_then(V::as_str) == Some(id))
        .cloned()
        .ok_or_else(|| bad(404, "没有这支视频"))
}

fn put_back(items: &mut Vec<V>, entry: &V) {
    let Some(video) = entry.get("video").cloned() else {
        return;
    };
    let right = entry
        .get("next")
        .and_then(V::as_str)
        .and_then(|n| items.iter().position(|v| strv(v, "id") == n));
    let left = entry
        .get("prev")
        .and_then(V::as_str)
        .and_then(|p| items.iter().position(|v| strv(v, "id") == p));
    let index = entry.get("index").and_then(V::as_u64).unwrap_or(0) as usize;
    let pos = right
        .or_else(|| left.map(|i| i + 1))
        .unwrap_or(index)
        .min(items.len());
    items.insert(pos, video);
}

// ---------- 扫描 ----------

fn files(root: &Path, dir: &Path, deep: usize, pre: &str, raw: bool) -> Vec<V> {
    let mut out = Vec::new();
    for e in entries(dir) {
        let ename = e.file_name().to_string_lossy().into_owned();
        let Ok(ft) = e.file_type() else {
            continue;
        };
        if ename.starts_with('.') || is_md(&ename) || !(ft.is_file() || ft.is_dir()) {
            continue;
        }
        let p = dir.join(&ename);
        let name = if pre.is_empty() {
            ename.clone()
        } else {
            format!("{}{}", pre, ename)
        };
        if ft.is_dir() && deep > 0 {
            let next_pre = format!("{}/", name);
            out.extend(files(root, &p, deep - 1, &next_pre, raw));
            continue;
        }
        if let Some(s) = stat(&p) {
            let mt = mtime(&s);
            let mut m = Map::new();
            m.insert("name".to_string(), json!(name));
            m.insert("path".to_string(), json!(rel(root, &p)));
            if raw {
                m.insert(
                    "fileId".to_string(),
                    json!(format!("{}:{}", s.dev(), s.ino())),
                );
                m.insert("mtimeMs".to_string(), json!(mt.floor() as i64));
            }
            m.insert("size".to_string(), json!(s.len()));
            m.insert("mtime".to_string(), json!(mt));
            m.insert(
                "kind".to_string(),
                json!(if ft.is_dir() {
                    "folder"
                } else {
                    kind_of(&ename)
                }),
            );
            out.push(V::Object(m));
        }
    }
    out.sort_by(|a, b| cmp(strv(a, "name"), strv(b, "name")));
    out
}

fn recorded(items: &[V]) -> Vec<V> {
    items
        .iter()
        .filter(|f| matches!(strv(f, "kind"), "video" | "audio"))
        .cloned()
        .collect()
}

pub fn v2id(dir: &Path) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"\[v2\][^\[]*?video\s*=\s*(\S+)").unwrap());
    if !is_dir(&dir.join(".git")) {
        return None;
    }
    let mut text = String::new();
    regular(&dir.join(".git/config"))
        .ok()?
        .read_to_string(&mut text)
        .ok()?;
    re.captures(&text)
        .and_then(|c| c.get(1))
        .filter(|v| !v.as_str().starts_with('-') && !v.as_str().contains(char::is_control))
        .map(|m| m.as_str().to_string())
}

fn read_v2_json(dir: &Path, name: &str) -> V {
    read_json(&dir.join(".v2").join(name))
        .ok()
        .filter(V::is_object)
        .unwrap_or_else(|| json!({}))
}

fn project(d: &Arc<Desk>, dir: &Path, v: &V) -> Res<V> {
    let commit = read_v2_json(dir, "commit.json");
    let config = read_v2_json(dir, "config.json");
    let online = v2id(dir);
    let render = strv(&config, "render");
    let render = if render.is_empty() {
        "out/final.mp4"
    } else {
        render
    };
    let dir_res = resolve_path(dir, "");
    let file = resolve_path(&dir_res, render);
    let s = if file.starts_with(&dir_res)
        && file != dir_res
        && file.canonicalize().is_ok_and(|p| p == file)
    {
        stat(&file)
    } else {
        None
    };
    let rel_str = rel(&d.root, dir);
    let saved_str = strv(&commit, "saved_at");
    let saved = if saved_str.is_empty() {
        0
    } else {
        date(saved_str)
    };
    let branch = crate::versions::branch(dir)?;
    let version_str = strv(&commit, "version");
    let version = if version_str.is_empty() {
        V::Null
    } else {
        json!(version_str)
    };
    let final_val = match &s {
        Some(st) => json!({
            "path": rel(&d.root, &file),
            "size": st.len(),
            "mtime": mtime(st),
        }),
        None => V::Null,
    };
    let unsaved = s
        .as_ref()
        .is_some_and(|st| mtime(st) > (saved as f64) + 60_000.0);
    let notes = crate::versions::open_count(dir, &branch);
    let link = v
        .get("links")
        .and_then(|l| l.get(&rel_str))
        .filter(|x| is_truthy(Some(x)))
        .cloned()
        .unwrap_or(V::Null);
    let pk = crate::online::push_key(&rel_str, &branch);
    let pushed_val = v
        .get("pushed")
        .and_then(|m| m.get(&pk))
        .filter(|x| is_truthy(Some(x)))
        .cloned()
        .unwrap_or(V::Null);
    let pushed_str = pushed_val.as_str().unwrap_or("");
    let uploaded =
        online.is_some() && !version_str.is_empty() && vnum(pushed_str) >= vnum(version_str);
    let name = dir
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut p = json!({
        "branch": branch,
        "path": rel_str,
        "name": name,
        "version": version,
        "message": strv(&commit, "message"),
        "savedAt": saved,
        "final": final_val,
        "unsaved": unsaved,
        "notes": notes,
        "online": online.is_some(),
        "link": link,
        "pushed": pushed_val,
        "uploaded": uploaded,
    });
    crate::online::check(d, &mut p);
    Ok(p)
}

fn chapter(d: &Arc<Desk>, base: &Path, name: &str, v: &V, children: &[String]) -> Res<V> {
    let is_root = name == ".";
    let dir = if is_root {
        base.to_path_buf()
    } else {
        base.join(name)
    };
    let mut projects = Vec::new();
    let has_raw = is_dir(&dir.join("原片"));
    let is_self = is_dir(&dir.join(".v2"));
    if is_self {
        projects.push(project(d, &dir, v)?);
    } else {
        for sub in dirs(&dir) {
            if (is_root && !project_name(&sub)) || sub == "原片" || sub == "素材" {
                continue;
            }
            let sub_dir = dir.join(&sub);
            if is_dir(&sub_dir.join(".v2")) {
                projects.push(project(d, &sub_dir, v)?);
            }
        }
    }
    projects.sort_by(|a, b| {
        let sa = a.get("savedAt").and_then(V::as_i64).unwrap_or(0);
        let sb = b.get("savedAt").and_then(V::as_i64).unwrap_or(0);
        sb.cmp(&sa)
    });
    let raws = if has_raw {
        files(&d.root, &dir.join("原片"), 2, "", true)
    } else {
        Vec::new()
    };
    let mats = if is_dir(&dir.join("素材")) {
        files(&d.root, &dir.join("素材"), 2, "", false)
    } else {
        Vec::new()
    };
    let mut known: HashSet<String> = HashSet::new();
    known.insert("原片".to_string());
    known.insert("素材".to_string());
    for ch in children {
        known.insert(ch.clone());
    }
    for p in &projects {
        known.insert(strv(p, "name").to_string());
    }
    let loose: Vec<V> = files(&d.root, &dir, 0, "", false)
        .into_iter()
        .filter(|f| {
            let fnm = strv(f, "name");
            !known.contains(fnm)
                && !project_name(fnm)
                && (!(is_self || is_root) || matches!(strv(f, "kind"), "audio" | "video"))
        })
        .collect();
    let pick = v
        .get("picks")
        .and_then(|pk| pk.get(name))
        .and_then(V::as_str);
    let chosen = pick
        .and_then(|pk| {
            projects
                .iter()
                .find(|p| p.get("path").and_then(V::as_str) == Some(pk))
        })
        .or_else(|| projects.first());
    let state = match chosen {
        Some(u) => {
            let has_ver = !strv(u, "version").is_empty();
            let uploaded = u.get("uploaded").and_then(V::as_bool).unwrap_or(false);
            let online = u.get("online").and_then(V::as_bool).unwrap_or(false);
            let has_pushed = is_truthy(u.get("pushed"));
            let has_final = u.get("final").is_some_and(|x| !x.is_null());
            let unsaved = u.get("unsaved").and_then(V::as_bool).unwrap_or(false);
            let behind = has_ver && !uploaded && (!online || has_pushed);
            if has_final {
                if behind {
                    "upload"
                } else if uploaded && !unsaved {
                    "uploaded"
                } else {
                    "done"
                }
            } else {
                "editing"
            }
        }
        None => {
            if !raws.is_empty() || !loose.is_empty() {
                "recorded"
            } else {
                "empty"
            }
        }
    };
    let use_path = chosen
        .map(|u| strv(u, "path"))
        .filter(|s| !s.is_empty())
        .map(|s| json!(s))
        .unwrap_or(V::Null);
    let has_book = fs::symlink_metadata(dir.join(RAW_BOOK)).is_ok();
    Ok(json!({
        "name": name,
        "root": is_root,
        "path": rel(&d.root, &dir),
        "hasRaw": has_raw,
        "hasBook": has_book,
        "state": state,
        "use": use_path,
        "projects": projects,
        "raws": raws,
        "mats": mats,
        "loose": loose,
    }))
}

fn cover(root: &Path, base: &Path) -> Option<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| Regex::new(r"(?i)16[x×:]9.*\.(png|jpe?g|webp)$").unwrap());
    fn look(root: &Path, dir: &Path, deep: bool, re: &Regex) -> Option<String> {
        let es = entries(dir);
        for e in &es {
            if e.file_type().map_or(false, |t| t.is_file()) {
                let name = e.file_name().to_string_lossy().into_owned();
                if re.is_match(&name) {
                    return Some(rel(root, &dir.join(name)));
                }
            }
        }
        if deep {
            for e in &es {
                if e.file_type().map_or(false, |t| t.is_dir()) {
                    let name = e.file_name().to_string_lossy().into_owned();
                    if name != "草稿" {
                        if let Some(r) = look(root, &dir.join(name), false, re) {
                            return Some(r);
                        }
                    }
                }
            }
        }
        None
    }
    look(root, &base.join("封面"), true, re)
}

pub(crate) fn single_folder(s: &str) -> bool {
    !s.is_empty() && !matches!(s, "." | "..") && !s.contains(['/', '\0'])
}
fn scan(d: &Arc<Desk>, v: &V) -> Res<V> {
    static NUM_RE: OnceLock<Regex> = OnceLock::new();
    let num_re = NUM_RE.get_or_init(|| Regex::new(r"^[0-9]+[-_. ]").unwrap());
    let folder = strv(v, "folder");
    if !single_folder(folder) {
        return Ok(json!({ "exists": false, "chapters": [], "loose": [] }));
    }
    let root_res = resolve_path(&d.root, "");
    let base = resolve_path(&root_res, folder);
    if base.parent() != Some(root_res.as_path()) || !is_dir(&base) {
        return Ok(json!({ "exists": false, "chapters": [], "loose": [] }));
    }
    let mut subdirs = dirs(&base);
    subdirs.sort_by(|a, b| cmp(a, b));
    let mut chapters = Vec::new();
    for sub in subdirs {
        if project_name(&sub) || matches!(sub.as_str(), "原片" | "素材" | "BGM" | "封面") {
            continue;
        }
        let c = chapter(d, &base, &sub, v, &[])?;
        let has_proj = c
            .get("projects")
            .and_then(V::as_array)
            .is_some_and(|a| !a.is_empty());
        if num_re.is_match(&sub) || has_proj {
            chapters.push(c);
        }
    }
    let child_names: Vec<String> = chapters
        .iter()
        .map(|c| strv(c, "name").to_string())
        .collect();
    let mut top = chapter(d, &base, ".", v, &child_names)?;
    let top_raws_empty = top
        .get("raws")
        .and_then(V::as_array)
        .map_or(true, Vec::is_empty);
    let top_proj_empty = top
        .get("projects")
        .and_then(V::as_array)
        .map_or(true, Vec::is_empty);
    let mut top_has_book = top.get("hasBook").and_then(V::as_bool).unwrap_or(false);
    if !chapters.is_empty() && top_has_book && top_raws_empty && top_proj_empty {
        if let Ok(book) = read_book(&base) {
            let notes_empty = book
                .get("notes")
                .and_then(V::as_array)
                .map_or(true, Vec::is_empty);
            if notes_empty && strv(&book, "brief").is_empty() {
                top_has_book = false;
                if let Some(obj) = top.as_object_mut() {
                    obj.insert("hasBook".to_string(), json!(false));
                }
            }
        }
    }
    let mode = if chapters.is_empty() {
        "single"
    } else if !top_raws_empty || !top_proj_empty || top_has_book {
        "mixed"
    } else {
        "chapters"
    };
    let loose = if mode == "chapters" {
        let top_loose = top
            .get("loose")
            .and_then(V::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        recorded(top_loose)
    } else {
        Vec::new()
    };
    if mode != "chapters" {
        chapters.insert(0, top);
    }
    let cov = cover(&d.root, &base).map(|s| json!(s)).unwrap_or(V::Null);
    Ok(json!({
        "exists": true,
        "mode": mode,
        "chapters": chapters,
        "loose": loose,
        "cover": cov,
    }))
}

// ---------- 原片评论 ----------

struct Unit {
    v: V,
    c: V,
    dir: PathBuf,
    mode: Option<String>,
}

fn unit(d: &Arc<Desk>, id: Option<&str>, name: Option<&str>, undo: bool) -> Res<Unit> {
    let mut all = load_list(d)?;
    let v = get_video(d, &mut all, id)?;
    let s = scan(d, &v)?;
    let mode = s.get("mode").and_then(V::as_str).map(String::from);
    let mut c = name.and_then(|nm| {
        s.get("chapters").and_then(V::as_array).and_then(|chs| {
            chs.iter()
                .find(|ch| ch.get("name").and_then(V::as_str) == Some(nm))
                .cloned()
        })
    });
    if undo && name == Some(".") && mode.as_deref() == Some("chapters") && c.is_none() {
        c = Some(json!({ "path": strv(&v, "folder"), "raws": [] }));
    }
    let Some(c) = c else {
        return Err(bad(404, "找不到这个目录"));
    };
    let c_path = strv(&c, "path");
    let dir = d.root.join(c_path);
    if inside(d, c_path)? != dir {
        return Err(bad(409, "目录已经变了"));
    }
    Ok(Unit { v, c, dir, mode })
}

fn references(dir: &Path) -> Vec<String> {
    static SKIP: OnceLock<Regex> = OnceLock::new();
    let skip = SKIP.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:readme|agents|skill|剪辑回报|剪辑提示词|新对话提示词|发布文案)\.md$|(?i)剪辑交接\.md$",
        )
        .unwrap()
    });
    let mut names: Vec<String> = entries(dir)
        .into_iter()
        .filter_map(|e| {
            if !e.file_type().map_or(false, |t| t.is_file()) {
                return None;
            }
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with('.') || !is_md(&n) || skip.is_match(&n) {
                None
            } else {
                Some(n)
            }
        })
        .collect();
    names.sort_by(|a, b| cmp(a, b));
    names
        .into_iter()
        .map(|n| dir.join(n).to_string_lossy().into_owned())
        .collect()
}

fn read_book(dir: &Path) -> Res<V> {
    let err = || bad(409, "原片评论读不出来，没有改动文件");
    let file = dir.join(RAW_BOOK);
    let mut f = match fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(&file)
    {
        Ok(f) => f,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            return Ok(json!({ "schema": 1, "brief": "", "notes": [] }));
        }
        Err(_) => return Err(err()),
    };
    if !f.metadata().map_or(false, |m| m.is_file()) {
        return Err(err());
    }
    let mut text = String::new();
    if f.read_to_string(&mut text).is_err() {
        return Err(err());
    }
    let book: V = serde_json::from_str(&text).map_err(|_| err())?;
    let Some(obj) = book.as_object() else {
        return Err(err());
    };
    if obj.get("schema").and_then(safe_i64) != Some(1)
        || !obj.get("brief").is_some_and(V::is_string)
    {
        return Err(err());
    }
    let Some(notes) = obj.get("notes").and_then(V::as_array) else {
        return Err(err());
    };
    let mut seen = HashSet::with_capacity(notes.len());
    for n in notes {
        let Some(no) = n.as_object() else {
            return Err(err());
        };
        let Some(nid) = no.get("id").and_then(V::as_str) else {
            return Err(err());
        };
        if !seen.insert(nid)
            || !no.get("file").is_some_and(V::is_string)
            || !no.get("text").is_some_and(V::is_string)
            || !no.get("fileId").is_some_and(V::is_string)
            || no.get("size").and_then(safe_i64).is_none()
            || no.get("mtimeMs").and_then(safe_i64).is_none()
            || !no.get("at").and_then(safe_i64).is_some_and(|a| a >= 0)
        {
            return Err(err());
        }
    }
    Ok(book)
}

fn same_raw(f: &V, n: &V) -> bool {
    let f_id = strv(f, "fileId");
    let f_size = f.get("size").and_then(safe_i64);
    let f_mtime = f.get("mtimeMs").and_then(safe_i64);
    n.get("fileId").and_then(V::as_str) == Some(f_id)
        && n.get("size").and_then(safe_i64) == f_size
        && n.get("mtimeMs").and_then(safe_i64) == f_mtime
}

fn locate_raw<'a>(raw_files: &'a [V], n: &V) -> Option<&'a V> {
    let matches: Vec<&V> = raw_files.iter().filter(|f| same_raw(f, n)).collect();
    let target = n.get("file").and_then(V::as_str);
    matches
        .iter()
        .copied()
        .find(|f| f.get("name").and_then(V::as_str) == target)
        .or_else(|| {
            if matches.len() == 1 {
                Some(matches[0])
            } else {
                None
            }
        })
}

fn raw_info(d: &Arc<Desk>, id: Option<&str>, name: Option<&str>, selected: &str) -> Res<V> {
    let u = unit(d, id, name, false)?;
    let raws =
        u.c.get("raws")
            .and_then(V::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
    let raw_files = recorded(raws);
    let book = read_book(&u.dir)?;
    let brief = strv(&book, "brief").to_string();
    let notes = book
        .get("notes")
        .and_then(V::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let is_root = u.c.get("root").and_then(V::as_bool).unwrap_or(false);
    let mut md = Vec::new();
    if !is_root {
        md.extend(references(&d.root.join(strv(&u.v, "folder"))));
    }
    md.extend(references(&u.dir));
    let target_proj = if !selected.is_empty() {
        Some(selected)
    } else {
        u.c.get("use").and_then(V::as_str).filter(|s| !s.is_empty())
    };
    let p = target_proj.and_then(|tp| {
        u.c.get("projects").and_then(V::as_array).and_then(|ps| {
            ps.iter()
                .find(|x| x.get("path").and_then(V::as_str) == Some(tp))
        })
    });
    if !selected.is_empty() && p.is_none() {
        return Err(bad(409, "工程已经变了，请刷新"));
    }
    let mut proj_path = match p {
        Some(pr) => d.root.join(strv(pr, "path")),
        None => u.dir.join("剪辑工程"),
    };
    if p.is_none() {
        let children: HashSet<String> = entries(&u.dir)
            .into_iter()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        let mut i: u64 = 2;
        loop {
            let Some(bn) = proj_path
                .file_name()
                .and_then(|s| s.to_str())
                .map(str::to_owned)
            else {
                break;
            };
            if !children.contains(&bn) {
                break;
            }
            if is_dir(&proj_path) && fs::read_dir(&proj_path)?.next().is_none() {
                break;
            }
            proj_path = u.dir.join(format!("剪辑工程-{}", i));
            i += 1;
        }
    }
    let mapped_notes: Vec<V> = notes
        .iter()
        .map(|n| {
            let mut obj = n.clone();
            let loc = locate_raw(&raw_files, n);
            if let Some(m) = obj.as_object_mut() {
                if let Some(f) = loc {
                    let fnm = strv(f, "name");
                    if !fnm.is_empty() {
                        m.insert("file".to_string(), json!(fnm));
                    }
                }
                m.insert("missing".to_string(), json!(loc.is_none()));
            }
            obj
        })
        .collect();
    let mut out = Map::new();
    out.insert("dir".to_string(), json!(u.dir.to_string_lossy()));
    out.insert("md".to_string(), json!(md));
    out.insert("brief".to_string(), json!(brief));
    out.insert("files".to_string(), json!(raw_files));
    out.insert("project".to_string(), json!(proj_path.to_string_lossy()));
    if let Some(pr) = p {
        if let Some(br) = pr.get("branch") {
            out.insert("branch".to_string(), br.clone());
        }
        if let Some(ver) = pr.get("version") {
            out.insert("version".to_string(), ver.clone());
        }
    }
    out.insert("notes".to_string(), V::Array(mapped_notes));
    Ok(V::Object(out))
}

struct RemovedRaw {
    instance: Uuid,
    note: V,
    index: usize,
    identity: String,
    at: u64,
}

fn removed_raw() -> &'static Mutex<HashMap<String, RemovedRaw>> {
    static MAP: OnceLock<Mutex<HashMap<String, RemovedRaw>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn prune_removed(map: &mut HashMap<String, RemovedRaw>) {
    let t = now();
    map.retain(|_, v| t.saturating_sub(v.at) < 3_600_000);
}

fn write_raw(d: &Arc<Desk>, b: &V) -> Res<V> {
    let action = strv(b, "action");
    let u = unit(
        d,
        b.get("id").and_then(V::as_str),
        b.get("unit").and_then(V::as_str),
        action == "undo",
    )?;
    let raws =
        u.c.get("raws")
            .and_then(V::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
    let raw_files = recorded(raws);
    let mut book = read_book(&u.dir)?;
    let mut out = Map::new();
    out.insert("ok".to_string(), json!(true));
    let mut undo_token: Option<String> = None;

    match action {
        "brief" => {
            let cur = strv(&book, "brief").to_string();
            if b.get("before").and_then(V::as_str) != Some(cur.as_str()) {
                return Err(bad(409, "说明已经变了，请重新打开"));
            }
            let next = say(b.get("brief"), 10_000)?;
            if let Some(obj) = book.as_object_mut() {
                obj.insert("brief".to_string(), json!(next));
            }
        }
        "add" => {
            let req_file = b.get("file").and_then(V::as_str);
            let f = raw_files
                .iter()
                .find(|f| f.get("name").and_then(V::as_str) == req_file && same_raw(f, b))
                .ok_or_else(|| bad(409, "原片已变，请重新选择"))?;
            let f_path = strv(f, "path");
            if inside(d, f_path)? != d.root.join(f_path) {
                return Err(bad(409, "原片已变，请重新选择"));
            }
            let text = say(b.get("text"), 4000)?;
            let at = b.get("at").and_then(safe_i64);
            if text.is_empty() || !at.is_some_and(|a| a >= 0) {
                return Err(bad(400, "请检查时间和评论"));
            }
            let id = format!("r-{}", Uuid::new_v4());
            out.insert("id".to_string(), json!(id));
            let note = json!({
                "id": id,
                "file": strv(f, "name"),
                "fileId": strv(f, "fileId"),
                "size": f.get("size").cloned().unwrap_or(json!(0)),
                "mtimeMs": f.get("mtimeMs").cloned().unwrap_or(json!(0)),
                "at": at.unwrap(),
                "text": text,
            });
            if let Some(notes) = book.get_mut("notes").and_then(V::as_array_mut) {
                notes.push(note);
            }
        }
        "undo" => {
            let token = b.get("token").and_then(V::as_str);
            let mut map = removed_raw().lock().unwrap_or_else(|e| e.into_inner());
            prune_removed(&mut map);
            let item = token.and_then(|t| map.get(t));
            let Some(item) = item else {
                return Err(bad(404, "没找到这条评论"));
            };
            let item_id = strv(&item.note, "id");
            let notes = book
                .get_mut("notes")
                .and_then(V::as_array_mut)
                .ok_or_else(|| bad(409, "原片评论读不出来，没有改动文件"))?;
            if item.instance != d.instance
                || item.identity != chapters::identity(&u.dir)?
                || notes.iter().any(|n| strv(n, "id") == item_id)
            {
                return Err(bad(404, "没找到这条评论"));
            }
            let pos = item.index.min(notes.len());
            notes.insert(pos, item.note.clone());
            undo_token = token.map(String::from);
        }
        "edit" | "delete" => {
            let req_note = b.get("note").and_then(V::as_str);
            let notes = book
                .get_mut("notes")
                .and_then(V::as_array_mut)
                .ok_or_else(|| bad(409, "原片评论读不出来，没有改动文件"))?;
            let index = notes
                .iter()
                .position(|n| n.get("id").and_then(V::as_str) == req_note)
                .ok_or_else(|| bad(409, "原片评论已经变了"))?;
            let cur_text = strv(&notes[index], "text").to_string();
            if b.get("before").and_then(V::as_str) != Some(cur_text.as_str()) {
                return Err(bad(409, "原片评论已经变了"));
            }
            if action == "edit" {
                if locate_raw(&raw_files, &notes[index]).is_none() {
                    return Err(bad(409, "原片未找到"));
                }
                let text = say(b.get("text"), 4000)?;
                if text.is_empty() {
                    return Err(bad(400, "请写点什么"));
                }
                if let Some(obj) = notes[index].as_object_mut() {
                    obj.insert("text".to_string(), json!(text));
                }
            } else {
                let token = Uuid::new_v4().to_string();
                let removed = notes.remove(index);
                out.insert("token".to_string(), json!(token));
                let mut map = removed_raw().lock().unwrap_or_else(|e| e.into_inner());
                prune_removed(&mut map);
                map.insert(
                    token,
                    RemovedRaw {
                        instance: d.instance,
                        note: removed,
                        index,
                        identity: chapters::identity(&u.dir)?,
                        at: now(),
                    },
                );
            }
        }
        _ => return Err(bad(400, "没有这个操作")),
    }

    if let Some(notes) = book.get_mut("notes").and_then(V::as_array_mut) {
        for n in notes.iter_mut() {
            let new_name = locate_raw(&raw_files, n)
                .map(|f| strv(f, "name"))
                .filter(|s| !s.is_empty())
                .map(String::from);
            if let (Some(nm), Some(obj)) = (new_name, n.as_object_mut()) {
                obj.insert("file".to_string(), json!(nm));
            }
        }
    }
    save(&u.dir.join(RAW_BOOK), &book)?;
    if let Some(token) = undo_token {
        let mut map = removed_raw().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(&token);
    }
    Ok(V::Object(out))
}

// ---------- 接口 ----------

fn post_finish(d: &Desk, b: &V) -> Res<V> {
    let ids = batch(b.get("ids"))?;
    let finished = b
        .get("finished")
        .and_then(V::as_bool)
        .ok_or_else(|| bad(400, "请指定是否完成"))?;
    change(d, |items, _| {
        let indices = select_indices(d, items, &ids)?;
        for i in indices {
            if let Some(obj) = items[i].as_object_mut() {
                if finished {
                    obj.insert("finished".to_string(), json!(true));
                } else {
                    obj.remove("finished");
                }
            }
        }
        Ok(json!({ "ok": true }))
    })
}

fn post_title(d: &Desk, b: &V) -> Res<V> {
    let id_arr = V::Array(vec![b.get("id").cloned().unwrap_or(V::Null)]);
    let ids = batch(Some(&id_arr))?;
    let raw = b
        .get("title")
        .and_then(V::as_str)
        .ok_or_else(|| bad(400, "请填标题"))?;
    let title = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if title.encode_utf16().count() > 100 {
        return Err(bad(400, "标题太长了，100 字以内"));
    }
    change(d, |items, _| {
        let indices = select_indices(d, items, &ids)?;
        let i = indices[0];
        let was = strv(&items[i], "title").to_string();
        if let Some(obj) = items[i].as_object_mut() {
            if !title.is_empty() {
                obj.insert("title".to_string(), json!(title));
            } else {
                obj.remove("title");
            }
        }
        Ok(json!({ "title": display_title(&items[i]), "was": was }))
    })
}

fn post_remove(d: &Desk, b: &V) -> Res<V> {
    let ids = batch(b.get("ids"))?;
    change(d, |items, _| {
        let indices = select_indices(d, items, &ids)?;
        let mut inos: HashMap<usize, u64> = HashMap::new();
        for &i in &indices {
            let folder = strv(&items[i], "folder");
            if single_folder(folder) {
                if chat::running_in(d, &d.root.join(folder), true) {
                    return Err(bad(409, "正在剪，先停下再改"));
                }
                match fs::symlink_metadata(d.root.join(folder)) {
                    Ok(st) => {
                        inos.insert(i, st.ino());
                    }
                    Err(e) if e.kind() == io::ErrorKind::NotFound => {
                        fs::metadata(&d.root)?;
                    }
                    Err(e) => return Err(e.into()),
                }
            }
        }
        let remove_set: HashSet<usize> = indices.into_iter().collect();
        let orig_ids: Vec<Option<V>> = items.iter().map(|v| v.get("id").cloned()).collect();
        let mut trash = load_array(&trash_path(d))?;
        let deleted_at = iso();
        for i in (0..items.len()).rev() {
            if remove_set.contains(&i) {
                let prev = if i > 0 {
                    items[i - 1].get("id").cloned()
                } else {
                    None
                };
                let next = orig_ids.get(i + 1).and_then(Clone::clone);
                let video = items.remove(i);
                let mut rec = Map::new();
                rec.insert("video".to_string(), video);
                rec.insert("index".to_string(), json!(i));
                if let Some(n) = next {
                    rec.insert("next".to_string(), n);
                }
                if let Some(p) = prev {
                    rec.insert("prev".to_string(), p);
                }
                rec.insert("deletedAt".to_string(), json!(deleted_at));
                if let Some(&ino) = inos.get(&i) {
                    rec.insert("ino".to_string(), json!(ino));
                }
                trash.push(V::Object(rec));
            }
        }
        save(&trash_path(d), &V::Array(trash))?;
        Ok(json!({ "ok": true, "removed": ids }))
    })
}

// 文件已经收走的，不留在「已删除」里，免得撤销回来一支空的。
pub(crate) fn forget(d: &Desk, id: &str) -> Res<()> {
    queued(d, || {
        let mut trash = load_array(&trash_path(d))?;
        trash.retain(|x| x["video"]["id"] != id);
        save(&trash_path(d), &V::Array(trash))
    })
}

fn post_restore(d: &Desk, b: &V) -> Res<V> {
    let ids = batch(b.get("ids"))?;
    change(d, |items, after| {
        for id in &ids {
            if items.iter().any(|v| strv(v, "id") == id) {
                return Err(bad(409, format!("视频已存在：{}", id)));
            }
        }
        let mut trash = load_array(&trash_path(d))?;
        let mut indexes = Vec::with_capacity(ids.len());
        for id in &ids {
            let i = trash
                .iter()
                .rposition(|x| {
                    x.get("video").and_then(|v| v.get("id")).and_then(V::as_str)
                        == Some(id.as_str())
                })
                .ok_or_else(|| bad(404, format!("找不到已删除的视频：{}", id)))?;
            indexes.push(i);
        }
        indexes.sort_unstable_by(|a, b| b.cmp(a));
        for i in indexes {
            let entry = trash.remove(i);
            put_back(items, &entry);
        }
        let tp = trash_path(d);
        *after = Some(Box::new(move || save(&tp, &V::Array(trash))));
        Ok(json!({ "ok": true, "restored": ids }))
    })
}

fn get_videos(d: &Arc<Desk>) -> Res<V> {
    let mut all = load_list(d)?;
    with_folders(d, &mut all)?;
    let mut out = Vec::with_capacity(all.len());
    for v in &all {
        let s = scan(d, v)?;
        let chapters = s
            .get("chapters")
            .and_then(V::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let full_idx = chapters
            .iter()
            .position(|c| strv(c, "name").contains("完整版"));
        let mut mapped = Vec::with_capacity(chapters.len());
        let mut total = 0usize;
        let mut done = 0usize;
        let mut uploaded = 0usize;
        for (i, c) in chapters.iter().enumerate() {
            let st = strv(c, "state");
            if Some(i) != full_idx {
                total += 1;
                if cut(st) {
                    done += 1;
                }
                if st == "uploaded" {
                    uploaded += 1;
                }
            }
            let use_val = c.get("use").cloned().unwrap_or(V::Null);
            let p = use_val.as_str().and_then(|u| {
                c.get("projects").and_then(V::as_array).and_then(|ps| {
                    ps.iter()
                        .find(|x| x.get("path").and_then(V::as_str) == Some(u))
                })
            });
            let mut row = json!({
                "name": c.get("name").cloned().unwrap_or(V::Null),
                "state": st,
                "project": use_val,
                "version": p.and_then(|x| x.get("version")).filter(|x| !x.is_null()).cloned().unwrap_or(V::Null),
                "message": p.and_then(|x| x.get("message")).filter(|x| !x.is_null()).cloned().unwrap_or_else(|| json!("")),
                "link": p.and_then(|x| x.get("link")).filter(|x| !x.is_null()).cloned().unwrap_or(V::Null),
                "final": p.and_then(|x| x.get("final")).filter(|x| !x.is_null()).cloned().unwrap_or(V::Null),
            });
            // 没剪的章，首页先用原片的画面。
            let mut raws = c["raws"].as_array().into_iter().flatten();
            if let Some(f) = raws.find(|f| f["kind"] == "video") {
                row["raw"] = json!({"path":f["path"], "mtime":f["mtime"]})
            }
            mapped.push(row);
        }
        let full = full_idx.is_some_and(|i| cut(strv(&chapters[i], "state")));
        let full_uploaded = full_idx.is_some_and(|i| strv(&chapters[i], "state") == "uploaded");
        let full_link = full_idx
            .map(|i| strv(&chapters[i], "use"))
            .filter(|u| !u.is_empty())
            .and_then(|u| v.get("links").and_then(|l| l.get(u)))
            .filter(|x| is_truthy(Some(x)));
        let review = full_link
            .or_else(|| v.get("review").filter(|x| is_truthy(Some(x))))
            .cloned()
            .unwrap_or(V::Null);
        let folder = strv(v, "folder");
        let mut row = Map::new();
        if let Some(id) = v.get("id") {
            row.insert("id".to_string(), id.clone());
        }
        row.insert("title".to_string(), json!(display_title(v)));
        if let Some(mode) = s.get("mode") {
            row.insert("mode".to_string(), mode.clone());
        }
        if is_truthy(v.get("date")) {
            row.insert("date".to_string(), v["date"].clone());
        } else if !folder.is_empty() {
            row.insert("date".to_string(), json!(folder));
        }
        row.insert(
            "folder".to_string(),
            if folder.is_empty() {
                V::Null
            } else {
                json!(folder)
            },
        );
        row.insert(
            "exists".to_string(),
            s.get("exists").cloned().unwrap_or(json!(false)),
        );
        row.insert("finished".to_string(), json!(is_truthy(v.get("finished"))));
        row.insert("chapters".to_string(), V::Array(mapped));
        row.insert("total".to_string(), json!(total));
        row.insert("done".to_string(), json!(done));
        row.insert("full".to_string(), json!(full));
        row.insert("uploaded".to_string(), json!(uploaded));
        row.insert("fullUploaded".to_string(), json!(full_uploaded));
        row.insert("review".to_string(), review);
        row.insert(
            "cover".to_string(),
            s.get("cover")
                .filter(|x| !x.is_null())
                .cloned()
                .unwrap_or(V::Null),
        );
        out.push(V::Object(row));
    }
    Ok(json!({
        "root": d.root.to_string_lossy(),
        "videos": out,
        "free": free_space(&d.root)?,
    }))
}

fn get_video_api(d: &Arc<Desk>, query: &Q) -> Res<V> {
    let mut all = load_list(d)?;
    let v = get_video(d, &mut all, query.get("id").map(String::as_str))?;
    let mut s = scan(d, &v)?;
    for c in s["chapters"].as_array_mut().into_iter().flatten() {
        for p in c["projects"].as_array_mut().into_iter().flatten() {
            let dir = d.root.join(strv(p, "path"));
            p["thumbRev"] = crate::versions::thumb_rev(&dir, strv(p, "branch"));
        }
    }
    let folder = strv(&v, "folder");
    let jobs = if folder.is_empty() {
        json!({})
    } else {
        crate::online::jobs(d, folder)
    };
    let mut out = Map::new();
    if let Some(id) = v.get("id") {
        out.insert("id".to_string(), id.clone());
    }
    out.insert("title".to_string(), json!(display_title(&v)));
    out.insert("chapterRev".into(), chapters::revision(d, folder, &s)?);
    if let Some(mode) = s.get("mode") {
        out.insert("mode".to_string(), mode.clone());
    }
    out.insert(
        "folder".to_string(),
        if folder.is_empty() {
            V::Null
        } else {
            json!(folder)
        },
    );
    out.insert(
        "review".to_string(),
        if is_truthy(v.get("review")) {
            v["review"].clone()
        } else {
            V::Null
        },
    );
    out.insert("jobs".to_string(), jobs);
    let skill = d.root.join("剪辑标准/SKILL.md");
    let path = skill
        .canonicalize()
        .ok()
        .filter(|p| p == &skill && p.is_file());
    out.insert("skillPath".into(), json!(path));
    out.insert("trashAvailable".into(), json!(find_tool("trash").is_some()));
    out.insert("free".to_string(), json!(free_space(&d.root)?));
    if let V::Object(sm) = s {
        for (k, val) in sm {
            out.insert(k, val);
        }
    }
    Ok(V::Object(out))
}

fn get_folder(d: &Desk, query: &Q) -> Res<V> {
    if let Some(name_str) = query.get("name") {
        let name = valid_name(Some(&V::String(name_str.clone())), true)?;
        Ok(json!({ "exists": is_dir(&d.root.join(name)) }))
    } else {
        Ok(json!({ "folder": today() }))
    }
}

fn get_imported(d: &Desk, query: &Q) -> Res<V> {
    let dir = project_dir(d, q(query, "project"))?;
    if !is_dir(&dir.join("assets")) {
        return Ok(json!({"files":[]}));
    }
    let mut names: Vec<String> = entries(&dir.join("assets/imported"))
        .into_iter()
        .filter_map(|e| {
            let n = e.file_name().to_string_lossy().into_owned();
            if n.starts_with('.') {
                None
            } else {
                Some(n)
            }
        })
        .collect();
    names.sort_by(|a, b| cmp(a, b));
    Ok(json!({ "files": names }))
}

fn reveal_bin() -> PathBuf {
    match env::var_os("DESK_BIN") {
        Some(bin) if !bin.is_empty() => PathBuf::from(bin).join("open"),
        _ => PathBuf::from("/usr/bin/open"),
    }
}

fn post_reveal(d: &Arc<Desk>, b: &V) -> Res<V> {
    let args = if b.get("unit").is_some_and(|u| !u.is_null()) {
        let u = unit(
            d,
            b.get("id").and_then(V::as_str),
            b.get("unit").and_then(V::as_str),
            false,
        )?;
        let raw = u.dir.join("原片");
        let has_raw = u.c.get("hasRaw").and_then(V::as_bool).unwrap_or(false);
        if !has_raw && u.mode.as_deref() == Some("single") {
            match fs::create_dir(&raw) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
                Err(e) => return Err(e.into()),
            }
        }
        let target = if is_dir(&raw) { raw } else { u.dir };
        if inside(d, &rel(&d.root, &target))? != target {
            return Err(bad(409, "目录已经变了"));
        }
        vec![target.to_string_lossy().into_owned()]
    } else {
        let p = inside(d, strv(b, "path"))?;
        vec!["-R".to_string(), p.to_string_lossy().into_owned()]
    };
    let open_bin = reveal_bin();
    if !fs::metadata(&open_bin).map_or(false, |m| m.is_file()) {
        return Err(bad(
            500,
            format!("Finder 没打开：找不到 {}", open_bin.display()),
        ));
    }
    let open_str = open_bin.to_string_lossy().into_owned();
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    run(&open_str, &arg_refs, &d.root, 60)
        .map_err(|e| bad(500, format!("Finder 没打开：{}", e.msg)))?;
    Ok(json!({ "ok": true }))
}

fn post_trash(d: &Arc<Desk>, b: &V) -> Res<V> {
    let mut all = load_list(d)?;
    let v = get_video(d, &mut all, b.get("id").and_then(V::as_str))?;
    let s = scan(d, &v)?;
    let req_path = b.get("path").and_then(V::as_str);
    let mut found: Option<V> = None;
    if let Some(loose) = s.get("loose").and_then(V::as_array) {
        found = loose
            .iter()
            .find(|f| f.get("path").and_then(V::as_str) == req_path)
            .cloned();
    }
    if found.is_none() {
        if let Some(chs) = s.get("chapters").and_then(V::as_array) {
            'outer: for c in chs {
                for key in ["raws", "mats", "loose"] {
                    if let Some(arr) = c.get(key).and_then(V::as_array) {
                        if let Some(f) = arr
                            .iter()
                            .find(|f| f.get("path").and_then(V::as_str) == req_path)
                        {
                            found = Some(f.clone());
                            break 'outer;
                        }
                    }
                }
            }
        }
    }
    let Some(f) = found else {
        return Err(bad(404, "这个素材不在了，刷新一下再看"));
    };
    if strv(&f, "kind") == "folder" {
        return Err(bad(400, "文件夹请在 Finder 里删"));
    }
    let f_path = strv(&f, "path");
    let full = d.root.join(f_path);
    if inside(d, f_path)? != full {
        return Err(bad(403, "这个素材其实放在别处，请在 Finder 里删"));
    }
    let f_size = f.get("size").and_then(V::as_u64).unwrap_or(0);
    let f_mtime = f.get("mtime").and_then(V::as_f64).unwrap_or(0.0);
    if !num_eq_u64(b.get("size"), f_size) || b.get("mtime").and_then(V::as_f64) != Some(f_mtime) {
        return Err(bad(409, "这个文件刚变过，可能还在拷，等一下再删"));
    }
    let full_str = full.to_string_lossy().into_owned();
    require_trash()?;
    let res = run("trash", &["-s", &full_str], &d.root, 60);
    if res.is_err() || stat(&full).is_some() {
        let msg = res.err().map(|e| e.msg).unwrap_or_default();
        let short: String = msg.chars().take(300).collect();
        return Err(bad(500, format!("没能移到废纸篓：{}", short)));
    }
    Ok(json!({ "ok": true }))
}

fn post_video(d: &Desk, b: &V) -> Res<V> {
    change(d, |items, _| {
        with_folders(d, items)?;
        let req_id = b.get("id").and_then(V::as_str);
        let Some(v) = items
            .iter_mut()
            .find(|v| req_id.is_some() && v.get("id").and_then(V::as_str) == req_id)
        else {
            return Err(bad(404, "没有这支视频"));
        };
        if let Some(pick) = b.get("pick").filter(|x| is_truthy(Some(x))) {
            let ch = js_to_string(pick.get("chapter"));
            let pr = js_to_string(pick.get("project"));
            if let Some(obj) = v.as_object_mut() {
                if !obj.get("picks").is_some_and(V::is_object) {
                    obj.insert("picks".to_string(), json!({}));
                }
                if let Some(picks) = obj.get_mut("picks").and_then(V::as_object_mut) {
                    picks.insert(ch, json!(pr));
                }
            }
        }
        Ok(json!({ "ok": true }))
    })
}

fn post_new(d: &Desk, b: &V) -> Res<V> {
    let mut folder = valid_name(b.get("folder"), true)?;
    let base = d.root.join(&folder);
    if b.get("text").is_some_and(|x| !x.is_null())
        || b.get("filename").is_some_and(|x| !x.is_null())
    {
        return Err(bad(400, "请刷新页面后再新建"));
    }
    change(d, |items, after| {
        let pf = plain(&folder);
        let old_idx = items
            .iter()
            .position(|v| plain(strv(v, "folder")) == pf || plain(strv(v, "id")) == pf);
        let exists = match fs::symlink_metadata(&base) {
            Ok(m) => Some(m),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        let is_register = strv(b, "mode") == "register";
        if let Some(ref m) = exists {
            if !m.is_dir() {
                return Err(bad(400, "这个名字已被占用"));
            }
            if !is_register {
                return Err(bad(409, "这个文件夹已经有了"));
            }
            if let Some(name) = fs::canonicalize(&base)?.file_name() {
                folder = name.to_string_lossy().into_owned();
            }
            if let Some(idx) = old_idx {
                let of = strv(&items[idx], "folder");
                if !of.is_empty() && plain(of) == plain(&folder) {
                    return Ok(json!({ "id": items[idx].get("id").cloned().unwrap_or(V::Null) }));
                }
            }
            let mut trash = load_array(&trash_path(d))?;
            if let Some(at) = dropped(&d.root, &trash, &folder) {
                let x = trash.remove(at);
                let x_id = x
                    .get("video")
                    .and_then(|v| v.get("id"))
                    .and_then(V::as_str)
                    .unwrap_or("")
                    .to_string();
                if items.iter().any(|o| strv(o, "id") == x_id) {
                    return Err(bad(409, "原来的编号已被占用"));
                }
                put_back(items, &x);
                let tp = trash_path(d);
                *after = Some(Box::new(move || save(&tp, &V::Array(trash))));
                return Ok(json!({ "id": x_id, "back": true }));
            }
        } else if is_register {
            return Err(bad(404, "文件夹已经移走"));
        }
        if old_idx.is_some() {
            return Err(bad(400, "这个名字已有记录，请换一个"));
        }
        if exists.is_none() {
            fs::create_dir(&base)?;
        }
        let is_dated = dated(&folder);
        let id = if is_dated {
            folder.clone()
        } else {
            Uuid::new_v4().to_string()
        };
        let dt = if is_dated { folder.clone() } else { today() };
        items.push(json!({
            "id": id,
            "folder": folder,
            "title": folder,
            "date": dt,
        }));
        Ok(json!({ "id": id }))
    })
}

fn post_chapter(d: &Arc<Desk>, b: &V) -> Res<V> {
    static CH_RE: OnceLock<Regex> = OnceLock::new();
    let ch_re = CH_RE.get_or_init(|| Regex::new(r"^([0-9]+)[-_. ]\s*(.*)$").unwrap());
    let name = valid_name(b.get("name"), false)?;
    queued(d, || {
        let mut all = load_list(d)?;
        let v = get_video(d, &mut all, b.get("id").and_then(V::as_str))?;
        let v_folder = strv(&v, "folder");
        if v_folder.is_empty()
            || !scan(d, &v)?
                .get("exists")
                .and_then(V::as_bool)
                .unwrap_or(false)
        {
            return Err(bad(404, "找不到视频目录"));
        }
        let base = d.root.join(v_folder);
        let pn = plain(&name);
        let mut max_num: u64 = 0;
        let mut overflow = false;
        for sub in dirs(&base) {
            if let Some(caps) = ch_re.captures(&sub) {
                let num_s = caps.get(1).map_or("", |m| m.as_str());
                let rest = caps.get(2).map_or("", |m| m.as_str());
                if plain(rest) == pn {
                    return Err(bad(409, "已经有同名章节"));
                }
                match num_s.parse::<u64>() {
                    Ok(n) if n < MAX_SAFE_U64 => {
                        if n > max_num {
                            max_num = n;
                        }
                    }
                    _ => overflow = true,
                }
            }
        }
        if overflow {
            return Err(bad(400, "编号太大了"));
        }
        let next = max_num + 1;
        let folder = format!("{}-{}", next, name);
        let dir = base.join(&folder);
        match fs::create_dir(&dir) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                return Err(bad(409, "这个名字已被占用"));
            }
            Err(e) => return Err(e.into()),
        }
        fs::create_dir(dir.join("原片"))?;
        Ok(json!({ "name": folder, "path": rel(&d.root, &dir) }))
    })
}

pub(crate) fn is_dropped(d: &Desk, folder: &str) -> Res<bool> {
    Ok(dropped(&d.root, &load_array(&trash_path(d))?, folder).is_some())
}
