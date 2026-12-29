// 章节就是目录。变更时锁住会读写章名的请求；已打开的媒体流不持锁。
use crate::*;
use imports::Dir;
use serde_json::Map;
use std::sync::RwLockReadGuard;
use unicode_normalization::UnicodeNormalization;

fn changed() -> ErrMsg {
    bad(409, "章节目录已变化，请刷新后再试")
}
fn busy() -> ErrMsg {
    bad(409, "正在处理工程或导入原片，请稍后再试")
}
fn journal(d: &Desk) -> PathBuf {
    d.data.with_file_name(".chapter-edit.json")
}
pub fn view(d: &Desk) -> Res<RwLockReadGuard<'_, ()>> {
    let mut lock = d.chapters.read().map_err(|_| busy())?;
    if journal(d).try_exists()? {
        drop(lock);
        {
            let _edit = d.chapters.write().map_err(|_| busy())?;
            let _data = d.writes.lock().map_err(|_| busy())?;
            recover(d)?;
        }
        lock = d.chapters.read().map_err(|_| busy())?;
    }
    Ok(lock)
}

fn entry(p: &Path) -> Res<Option<fs::Metadata>> {
    match p.symlink_metadata() {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
pub fn identity(p: &Path) -> Res<String> {
    let m = entry(p)?.ok_or_else(changed)?;
    if !m.is_dir() {
        return Err(bad(403, "只允许操作真实目录"));
    }
    Ok(format!("{}:{}", m.dev(), m.ino()))
}
fn real_dir(p: &Path) -> Res<bool> {
    Ok(entry(p)?.is_some_and(|m| m.is_dir()))
}
fn check_name(s: &str) -> Res<()> {
    if !archive::single_folder(s) || s.starts_with('.') {
        return Err(bad(403, "目录位置不对"));
    }
    Ok(())
}
fn reserved(s: &str) -> bool {
    archive::project_name(s) || matches!(s, "原片" | "素材" | "BGM" | "封面")
}
fn protected(s: &str) -> bool {
    s == "." || s.contains("完整版")
}
fn parts(s: &str) -> (&str, &str, &str) {
    let digits = s.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || !s[digits..].starts_with(['-', '_', '.', ' ']) {
        return ("", "", s);
    }
    let title = s[digits + 1..].trim_start();
    (&s[..digits], &s[digits..s.len() - title.len()], title)
}
fn names(dir: &Path) -> Res<Vec<String>> {
    fs::read_dir(dir)?
        .map(|e| {
            e?.file_name()
                .into_string()
                .map_err(|_| bad(409, "目录名无法读取"))
        })
        .collect()
}
fn revision_for<'a>(
    base: &Path,
    folder: &str,
    names: impl Iterator<Item = &'a str>,
) -> Res<String> {
    let mut rows = vec![json!(folder), json!(identity(base)?)];
    for n in names {
        rows.push(json!([n, identity(&base.join(n))?]))
    }
    Ok(hex_digest(serde_json::to_vec(&rows)?))
}
pub fn revision(d: &Desk, folder: &str, s: &V) -> Res<V> {
    if s["exists"] != true {
        return Ok(V::Null);
    }
    let names = s["chapters"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|c| c["root"] != true)
        .map(|c| strv(c, "name"));
    Ok(json!(revision_for(&d.root.join(folder), folder, names)?))
}

struct Chapter {
    name: String,
    id: String,
    projects: Vec<PathBuf>,
}
struct Snapshot {
    base: PathBuf,
    id: String,
    entries: Vec<String>,
    chapters: Vec<Chapter>,
}
// 对话页只需要知道是否分章，不读成片、版本或线上状态。
pub(crate) fn divided(d: &Desk, folder: &str) -> Res<bool> {
    Ok(!Snapshot::read(d, folder)?.chapters.is_empty())
}
impl Snapshot {
    // 严格读取一级目录，不能把读失败当成空目录，也不能因预检触发线上同步。
    fn read(d: &Desk, folder: &str) -> Res<Self> {
        check_name(folder)?;
        let base = d.root.join(folder);
        let id = identity(&base)?;
        let mut entries = names(&base)?;
        entries.sort_by(|a, b| cmp(a, b));
        let mut chapters = vec![];
        for name in &entries {
            let dir = base.join(name);
            if name.starts_with('.') || reserved(name) || !real_dir(&dir)? {
                continue;
            }
            let id = identity(&dir)?;
            let mut projects = vec![];
            if real_dir(&dir.join(".v2"))? {
                projects.push(dir)
            } else {
                for n in names(&dir)? {
                    if n.starts_with('.') || matches!(n.as_str(), "原片" | "素材") {
                        continue;
                    }
                    let project = dir.join(n);
                    if real_dir(&project)? && real_dir(&project.join(".v2"))? {
                        projects.push(project)
                    }
                }
            }
            if !parts(name).0.is_empty() || !projects.is_empty() {
                chapters.push(Chapter {
                    name: name.clone(),
                    id,
                    projects,
                })
            }
        }
        Ok(Self {
            base,
            id,
            entries,
            chapters,
        })
    }
    fn chapter(&self, name: &str) -> Res<&Chapter> {
        if protected(name) {
            return Err(bad(403, "原有内容和完整版不能编辑"));
        }
        check_name(name)?;
        if entry(&self.base.join(name))?.is_some_and(|m| m.is_symlink()) {
            return Err(bad(403, "不允许操作链接"));
        }
        self.chapters
            .iter()
            .find(|c| c.name == name)
            .ok_or_else(|| bad(400, "请指定普通章节"))
    }
    fn plan(&self, b: &V) -> Res<Vec<Move>> {
        let ordinary: Vec<_> = self
            .chapters
            .iter()
            .map(|c| c.name.as_str())
            .filter(|n| !protected(n))
            .collect();
        let mut moves = vec![];
        let mut add = |from: &str, to: String| -> Res<()> {
            if from.nfc().eq(to.nfc()) {
                return Ok(());
            }
            archive::valid_name(Some(&json!(to)), false)?;
            if reserved(&to) {
                return Err(bad(400, "请检查章节名"));
            }
            moves.push(Move::new(self.chapter(from)?, Some(to)));
            Ok(())
        };
        match strv(b, "action") {
            "delete" => return Ok(vec![Move::new(self.chapter(strv(b, "unit"))?, None)]),
            "rename" => {
                let from = &self.chapter(strv(b, "unit"))?.name;
                let title = archive::valid_name(b.get("newName"), false)?;
                let (num, sep, _) = parts(from);
                if protected(&title)
                    || (num.is_empty() && (!parts(&title).0.is_empty() || title == "记录"))
                {
                    return Err(bad(400, "请检查章节名"));
                }
                if ordinary
                    .iter()
                    .any(|&n| n != from && plain(parts(n).2) == plain(&title))
                {
                    return Err(bad(409, "已经有同名章节"));
                }
                add(from, format!("{num}{sep}{title}"))?;
            }
            "reorder" => {
                let order: Vec<String> = serde_json::from_value(b["order"].clone())
                    .map_err(|_| bad(400, "请传入全部普通章节的顺序"))?;
                if order.len() != ordinary.len()
                    || !ordinary.iter().all(|n| order.iter().any(|x| x == n))
                {
                    return Err(bad(400, "请传入全部普通章节的顺序"));
                }
                let fixed: HashSet<u64> = self
                    .chapters
                    .iter()
                    .filter(|c| protected(&c.name))
                    .filter_map(|c| parts(&c.name).0.parse().ok())
                    .collect();
                let mut slots = std::collections::BTreeSet::new();
                let mut titles = HashSet::new();
                for n in ordinary {
                    let (num, _, title) = parts(n);
                    if !titles.insert(plain(title)) {
                        return Err(bad(409, "请先把重名章节改成不同的名字"));
                    }
                    if let Ok(i) = num.parse::<u64>() {
                        if i <= 9007199254740991 && !fixed.contains(&i) {
                            slots.insert(i);
                        }
                    }
                }
                let mut next = slots.last().copied().unwrap_or_default();
                while slots.len() < order.len() {
                    next += 1;
                    if next > 9007199254740991 {
                        return Err(bad(400, "编号太大了"));
                    }
                    if !fixed.contains(&next) {
                        slots.insert(next);
                    }
                }
                for (from, num) in order.iter().zip(slots) {
                    let (old, sep, title) = parts(from);
                    if old.parse::<u64>().ok() != Some(num) {
                        let separator = if sep.is_empty() { "-" } else { sep };
                        add(from, format!("{num}{separator}{title}"))?;
                    }
                }
            }
            _ => return Err(bad(400, "操作不对")),
        }
        let mut taken: HashSet<_> = self
            .entries
            .iter()
            .filter(|n| !moves.iter().any(|m| m.from == **n))
            .map(|n| plain(n))
            .collect();
        for m in &moves {
            if !taken.insert(plain(&m.to)) {
                return Err(bad(409, "目标名字已被占用"));
            }
        }
        Ok(moves)
    }
}

struct Move {
    from: String,
    to: String,
    tmp: String,
    id: String,
}
impl Move {
    fn new(c: &Chapter, to: Option<String>) -> Self {
        let tmp = if to.is_some() {
            format!(".chapter-{}", Uuid::new_v4())
        } else {
            String::new()
        };
        Self {
            from: c.name.clone(),
            to: to.unwrap_or_else(|| c.name.clone()),
            tmp,
            id: c.id.clone(),
        }
    }
    fn record(&self) -> V {
        json!({"from":self.from,"to":self.to,"tmp":self.tmp,"identity":self.id})
    }
}

// 只找跨章路径字面量。脚本大小、深度和数量都有上限，不扫媒体和依赖目录。
struct Scan {
    budget: u64,
    left: usize,
    hits: Vec<V>,
}
impl Scan {
    fn read(&mut self, p: &Path, from: &str, moves: &[Move], config: bool) -> Res<()> {
        if self.left == 0 || self.budget == 0 {
            return Ok(());
        }
        let Some(stat) = entry(p)?.filter(|m| m.is_file() && m.len() <= self.budget) else {
            return Ok(());
        };
        self.left -= 1;
        self.budget -= stat.len();
        let mut bytes = vec![];
        regular(p)?.take(stat.len()).read_to_end(&mut bytes)?;
        let text = String::from_utf8_lossy(&bytes).nfc().collect::<String>();
        if config && moves.iter().any(|m| m.from == from) {
            if let Ok(v) = serde_json::from_str::<V>(&text) {
                if strv(&v, "render").starts_with('/') {
                    return Err(bad(409, "请先将工程成片路径改为相对路径"));
                }
            }
        }
        // 只认路径中完整的一段，不把标题本身当作文件引用。
        let text = plain(&text);
        let boundary = |c: char| c.is_whitespace() || matches!(c, '/' | '\\' | '"' | '\'' | '`');
        for m in moves {
            let name = plain(&m.from);
            if from == m.from
                || self
                    .hits
                    .iter()
                    .any(|r| r["from"] == from && r["to"] == m.from)
            {
                continue;
            }
            if text.match_indices(&name).any(|(i, v)| {
                let a = text[..i].chars().next_back();
                let b = text[i + v.len()..].chars().next();
                a.is_none_or(boundary)
                    && b.is_none_or(boundary)
                    && [a, b].iter().any(|x| matches!(x, Some('/' | '\\')))
            }) {
                self.hits.push(json!({"from":from,"to":m.from}));
            }
        }
        Ok(())
    }
    fn walk(&mut self, dir: &Path, from: &str, moves: &[Move], level: usize) -> Res<()> {
        if level > 8 || !real_dir(dir)? {
            return Ok(());
        }
        for e in fs::read_dir(dir)? {
            if self.left == 0 || self.budget == 0 {
                break;
            }
            let e = e?;
            let name = e.file_name();
            if name.as_encoded_bytes().starts_with(b".") || name == "node_modules" {
                continue;
            }
            let p = e.path();
            if e.file_type()?.is_dir() {
                if level != 0 || name == "scripts" || name == "src" {
                    self.walk(&p, from, moves, level + 1)?
                }
            } else if matches!(
                p.extension()
                    .and_then(|x| x.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase()
                    .as_str(),
                "py" | "js" | "cjs" | "mjs" | "jsx" | "ts" | "tsx" | "sh" | "swift" | "rb"
            ) {
                self.read(&p, from, moves, false)?;
            }
        }
        Ok(())
    }
}
fn preflight(s: &Snapshot, moves: &[Move], preview: bool) -> Res<Vec<V>> {
    let mut scan = Scan {
        left: 256,
        budget: 2_000_000,
        hits: vec![],
    };
    let mut args = vec!["-nP".to_string(), "-Ffa".into()];
    for c in &s.chapters {
        let affected = moves.iter().any(|m| m.from == c.name);
        for dir in &c.projects {
            if affected {
                let git = dir.join(".git");
                if real_dir(&git)? && entry(&git.join("index.lock"))?.is_some() {
                    return Err(busy());
                }
                let out = dir.join("out");
                if real_dir(&out)? {
                    args.push("+d".into());
                    args.push(out.to_string_lossy().to_string());
                }
            }
            scan.read(&dir.join(".v2/config.json"), &c.name, moves, true)?;
            scan.walk(dir, &c.name, moves, 0)?;
        }
    }
    // 预览只查脚本。确认后、移动前再检查系统的写入者。
    if !preview && args.len() > 2 {
        let params: Vec<_> = args.iter().map(String::as_str).collect();
        let output = run("/usr/sbin/lsof", &params, &s.base, 2)
            .map_err(|_| bad(409, "暂时无法检查工程占用，请稍后再试"))?;
        if output.lines().any(|s| matches!(s, "aw" | "au")) {
            return Err(bad(409, "有程序正在写入章节，请稍后再试"));
        }
    }
    Ok(scan.hits)
}

// 档案只改章名及完整路径段。分支的上传记录以 [工程路径,分支] 的 JSON 为键。
fn fields(v: &mut V, moves: &[Move], delete: bool, restore: &V) -> Res<V> {
    let folder = strv(v, "folder").to_owned();
    let remap = |rel: &str| -> Option<String> {
        let mut path = rel.split('/');
        if path.next() == Some(folder.as_str()) {
            let name = path.next();
            if let Some(m) = moves.iter().find(|m| name == Some(m.from.as_str())) {
                if delete {
                    return None;
                }
                return Some(format!(
                    "{folder}/{}{}",
                    m.to,
                    &rel[folder.len() + 1 + m.from.len()..]
                ));
            }
        }
        Some(rel.into())
    };
    let mut removed = json!({});
    for field in ["picks", "links", "pushed"] {
        if v[field].is_null() && restore[field].is_null() {
            continue;
        }
        let mut map = Map::new();
        let mut gone = Map::new();
        if let Some(entries) = v[field].as_object() {
            for (key, val) in entries {
                let mut value = val.clone();
                let name = if field == "picks" {
                    if let Some(p) = val.as_str() {
                        value = json!(remap(p))
                    }
                    match moves.iter().find(|m| m.from == *key) {
                        Some(m) => (!delete).then(|| m.to.clone()),
                        None => Some(key.clone()),
                    }
                } else if let Ok((path, br)) = serde_json::from_str::<(String, String)>(key) {
                    remap(&path).map(|p| {
                        if p == path {
                            key.clone()
                        } else {
                            json!([p, br]).to_string()
                        }
                    })
                } else {
                    remap(key)
                };
                if let Some(k) = name.filter(|_| !value.is_null() || val.is_null()) {
                    if map.insert(k, value).is_some() {
                        return Err(bad(409, "档案已有目标章节记录"));
                    }
                } else {
                    gone.insert(key.clone(), val.clone());
                }
            }
        } else if !v[field].is_null() {
            return Err(bad(409, "档案格式不对"));
        }
        if let Some(back) = restore[field].as_object() {
            for (k, v) in back {
                if map.insert(k.clone(), v.clone()).is_some() {
                    return Err(bad(409, "原章节记录已被占用"));
                }
            }
        }
        if !gone.is_empty() {
            removed[field] = V::Object(gone)
        }
        v[field] = V::Object(map);
    }
    Ok(removed)
}

fn copy_keys(d: &Arc<Desk>, s: &Snapshot, moves: &[Move]) -> Res<()> {
    for m in moves {
        let root = s.base.join(&m.from);
        for dir in &s.chapter(&m.from)?.projects {
            let mut to = s.base.join(&m.to);
            if dir != &root {
                to.push(dir.strip_prefix(&root).map_err(|_| changed())?);
            }
            for n in versions::read_notes(dir)?
                .1
                .iter()
                .filter(|n| n["version"] == "unsaved")
            {
                let Some(fp) = versions::saved_fingerprint(d, dir, n) else {
                    continue;
                };
                let dest = versions::unsaved_key(d, &to, n);
                if let Some(old) = versions::saved_fingerprint(d, &to, n) {
                    if old != fp {
                        return Err(bad(409, "目标工程已有不同的评论记录"));
                    }
                } else {
                    fs::create_dir_all(dest.parent().unwrap())?;
                    save(&dest, &fp)?;
                }
            }
        }
    }
    Ok(())
}

pub fn relocated(path: &Path, changes: &[(PathBuf, PathBuf)]) -> PathBuf {
    changes
        .iter()
        .find_map(|(from, to)| {
            path.strip_prefix(from).ok().map(|p| {
                if p.as_os_str().is_empty() {
                    to.clone()
                } else {
                    to.join(p)
                }
            })
        })
        .unwrap_or_else(|| path.to_owned())
}

fn text(path: &Path) -> Res<Option<String>> {
    if entry(path)?.is_none() {
        return Ok(None);
    }
    let mut raw = String::new();
    regular(path)?.read_to_string(&mut raw)?;
    Ok(Some(raw))
}
fn digest(raw: Option<&str>) -> V {
    json!(raw.map(hex_digest))
}
fn write_archive(d: &Desk, j: &V, raw: &str) -> Res<()> {
    if digest(text(&d.data)?.as_deref()) != j["before"] {
        return Err(bad(409, "档案已被其他程序修改"));
    }
    if digest(Some(raw)) != j["after"] || !serde_json::from_str::<V>(raw)?.is_array() {
        return Err(changed());
    }
    save_bytes(&d.data, raw.as_bytes())
}
fn move_dir(from: &Path, to: &Path, id: &str) -> Res<()> {
    let parent = |p: &Path| Dir::open(p.parent().unwrap());
    let src = parent(from)?;
    let dst = parent(to)?;
    if identity(from)? != id || entry(to)?.is_some() {
        return Err(changed());
    }
    src.rename(
        from.file_name().unwrap().to_str().ok_or_else(changed)?,
        &dst,
        to.file_name().unwrap().to_str().ok_or_else(changed)?,
    )
    .map_err(|_| bad(409, "目录移动失败，请检查占用和权限"))?;
    if identity(to)? != id {
        return Err(changed());
    }
    Ok(())
}
fn check_base(d: &Desk, j: &V) -> Res<PathBuf> {
    let folder = strv(j, "folder");
    check_name(folder)?;
    let base = d.root.join(folder);
    if j["version"] != 1 || j["root"] != json!(d.root) || j["baseId"] != identity(&base)? {
        return Err(changed());
    }
    let moves = j["moves"]
        .as_array()
        .filter(|v| !v.is_empty())
        .ok_or_else(changed)?;
    let dev = strv(j, "baseId").split(':').next();
    for m in moves {
        for k in ["from", "to"] {
            let n = strv(m, k);
            check_name(n)?;
            if reserved(n) || protected(n) {
                return Err(changed());
            }
        }
        if strv(m, "identity").split(':').next() != dev {
            return Err(changed());
        }
    }
    Ok(base)
}

// 提交点是档案原子替换（档案无变化时是 committed 标志）。崩溃恢复不再次调用废纸篓。
fn recover(d: &Desk) -> Res<()> {
    let path = journal(d);
    let Some(raw) = text(&path)? else {
        return Ok(());
    };
    let j: V = serde_json::from_str(&raw)?;
    let base = check_base(d, &j)?;
    let hash = digest(text(&d.data)?.as_deref());
    if hash != j["after"] && (hash != j["before"] || j["committed"] == true) {
        return Err(bad(409, "档案与章节日志不符"));
    }
    let moves = j["moves"].as_array().unwrap();
    match strv(&j, "action") {
        "delete" | "undo" => {
            let m = &moves[0];
            if moves.len() != 1 || m["from"] != m["to"] || m["tmp"] != "" {
                return Err(changed());
            }
            let dir = base.join(strv(m, "from"));
            let present = entry(&dir)?.is_some();
            if present && identity(&dir)? != m["identity"] {
                return Err(changed());
            }
            if present == (j["action"] == "undo") {
                if hash != j["after"] {
                    write_archive(d, &j, strv(&j, "archive"))?
                }
            } else if hash != j["before"] || j["committed"] == true {
                return Err(changed());
            }
        }
        "rename" | "reorder" => {
            let committed = j["committed"] == true || hash != j["before"];
            let entries = names(&base)?;
            let mut found = vec![];
            for m in moves {
                let id = strv(m, "identity");
                let tmp = strv(m, "tmp");
                let suffix = tmp.strip_prefix(".chapter-").ok_or_else(changed)?;
                if suffix.len() != 36 || Uuid::parse_str(suffix).is_err() {
                    return Err(changed());
                }
                let mut at = None;
                for key in ["from", "tmp", "to"] {
                    let name = strv(m, key);
                    if entries.iter().any(|n| n == name)
                        && real_dir(&base.join(name))?
                        && identity(&base.join(name))? == id
                        && at.replace(key).is_some()
                    {
                        return Err(changed());
                    }
                }
                let at = at.ok_or_else(changed)?;
                if committed && at != "to" {
                    return Err(changed());
                }
                found.push((m, at));
            }
            if !committed {
                for (a, b) in [("to", "tmp"), ("tmp", "from")] {
                    for (m, at) in &found {
                        if *at == "from" || (a == "to" && *at != "to") {
                            continue;
                        }
                        check_base(d, &j)?;
                        move_dir(
                            &base.join(strv(m, a)),
                            &base.join(strv(m, b)),
                            strv(m, "identity"),
                        )?;
                    }
                }
            }
        }
        _ => return Err(changed()),
    }
    fs::remove_file(path)?;
    Ok(())
}

#[derive(Clone)]
struct Undo {
    at: std::time::Instant,
    instance: Uuid,
    video: String,
    base_id: String,
    name: String,
    id: String,
    trash: PathBuf,
    parent_id: String,
    removed: V,
}
fn undos() -> std::sync::MutexGuard<'static, HashMap<String, Undo>> {
    static BOOK: OnceLock<Mutex<HashMap<String, Undo>>> = OnceLock::new();
    let mut book = BOOK
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    book.retain(|_, v| v.at.elapsed().as_secs() < 3600);
    book
}
fn trash(dir: &Path, id: &str) -> Res<Option<(PathBuf, String)>> {
    if identity(dir)? != id {
        return Err(changed());
    }
    let r = command("/usr/bin/trash")
        .args(["-v", "-s"])
        .arg(dir)
        .output()?;
    if entry(dir)?.is_some() {
        return Err(bad(409, "没能移到废纸篓，请检查权限"));
    }
    // macOS 可能不允许读废纸篓。只在能验证准确落点及目录身份时提供撤销。
    if r.status.success() {
        for bytes in [&r.stdout, &r.stderr] {
            let line = String::from_utf8_lossy(bytes);
            let prefix = format!("# Moved \"{}\" to \"", dir.display());
            let name = line
                .trim()
                .strip_prefix(&prefix)
                .and_then(|s| s.strip_suffix('"'))
                .map(String::from)
                .or_else(|| {
                    if is_test() {
                        serde_json::from_str::<V>(&line)
                            .ok()?
                            .get("path")?
                            .as_str()
                            .map(String::from)
                    } else {
                        None
                    }
                });
            let Some(dest) = name.map(PathBuf::from) else {
                continue;
            };
            let Some(parent) = dest.parent() else {
                continue;
            };
            if is_test() {
                if !dest.starts_with(library::home()) {
                    continue;
                }
            } else if parent != library::home().join(".Trash")
                && !parent.ends_with(format!(".Trashes/{}", unsafe { libc::getuid() }))
            {
                continue;
            }
            if dest.canonicalize().ok().as_ref() == Some(&dest)
                && identity(&dest).ok().as_deref() == Some(id)
            {
                if let Ok(parent_id) = identity(parent) {
                    return Ok(Some((dest, parent_id)));
                }
            }
        }
    }
    Ok(None)
}

fn apply(
    d: &Desk,
    j: &mut V,
    moves: &[Move],
    undo: Option<&Undo>,
    after: &str,
    order: &V,
) -> Res<Option<(PathBuf, String)>> {
    let base = check_base(d, j)?;
    let mut dest = None;
    if let Some(back) = undo {
        move_dir(&back.trash, &base.join(&back.name), &back.id)?;
    } else if j["action"] == "delete" {
        dest = trash(&base.join(&moves[0].from), &moves[0].id)?;
    } else {
        let fail = if is_test() {
            env::var_os("DESK_BIN")
                .filter(|p| Some(p) == env::var_os("HOME").as_ref())
                .and_then(|p| fs::read_to_string(PathBuf::from(p).join(".chapter-fail")).ok())
                .and_then(|n| n.trim().parse::<usize>().ok())
        } else {
            None
        };
        let mut step = 0;
        for stage in [true, false] {
            for m in moves {
                check_base(d, j)?;
                let (from, to) = if stage {
                    (&m.from, &m.tmp)
                } else {
                    (&m.tmp, &m.to)
                };
                move_dir(&base.join(from), &base.join(to), &m.id)?;
                step += 1;
                if Some(step) == fail {
                    return Err(bad(500, "测试章节回滚"));
                }
            }
        }
    }
    check_base(d, j)?;
    let current = Snapshot::read(d, strv(j, "folder"))?;
    for m in moves {
        if j["action"] == "delete" {
            if entry(&base.join(&m.from))?.is_some() {
                return Err(changed());
            }
        } else if current.chapter(&m.to)?.id != m.id {
            return Err(changed());
        }
    }
    if j["action"] == "reorder" {
        let expected = order.as_array().unwrap().iter().map(|n| {
            moves
                .iter()
                .find(|m| n == &m.from)
                .map_or_else(|| n.as_str().unwrap(), |m| m.to.as_str())
        });
        if !current
            .chapters
            .iter()
            .map(|c| c.name.as_str())
            .filter(|x| !protected(x))
            .eq(expected)
        {
            return Err(bad(409, "重排结果不符"));
        }
    }
    if j["before"] != j["after"] {
        write_archive(d, j, after)?
    } else if digest(text(&d.data)?.as_deref()) != j["before"] {
        return Err(changed());
    }
    j["committed"] = json!(true);
    save(&journal(d), j)?;
    fs::remove_file(journal(d))?;
    Ok(dest)
}

pub fn edit(d: &Arc<Desk>, b: &V) -> Res<V> {
    let action = strv(b, "action");
    let id = b["id"].as_str().ok_or_else(|| bad(400, "请检查章节操作"))?;
    if !matches!(action, "rename" | "reorder" | "delete" | "undo")
        || b.get("preview").is_some_and(|v| !v.is_boolean())
    {
        return Err(bad(400, "请检查章节操作"));
    }
    folders::waiting(d, id)?;
    let _edit = d.chapters.try_write().map_err(|_| busy())?;
    if imports::busy(d) {
        return Err(busy());
    }
    let _data = d.writes.try_lock().map_err(|_| busy())?;
    recover(d)?;
    let raw = text(&d.data)?;
    let mut list: Vec<V> = serde_json::from_str(raw.as_deref().unwrap_or("[]"))?;
    let mut v = archive::get_video(d, &mut list.clone(), Some(id))?;
    let folder = strv(&v, "folder").to_owned();
    if folder.is_empty() || archive::is_dropped(d, &folder)? {
        return Err(bad(404, "没有这支视频"));
    }
    if online::folder_busy(d, &folder) {
        return Err(busy());
    }
    let s = Snapshot::read(d, &folder)?;
    let token = strv(b, "token");
    let preview = b["preview"] == true;
    let undo = if action == "undo" {
        let back = undos()
            .get(token)
            .cloned()
            .filter(|x| !preview && x.instance == d.instance && x.video == id && x.base_id == s.id)
            .ok_or_else(|| bad(409, "撤销凭据无效或已过期"))?;
        if s.entries.iter().any(|n| plain(n) == plain(&back.name))
            || back.trash.canonicalize().ok().as_ref() != Some(&back.trash)
            || identity(back.trash.parent().unwrap())? != back.parent_id
            || identity(&back.trash)? != back.id
        {
            return Err(bad(409, "原位置已占用或废纸篓内容已变"));
        }
        Some(back)
    } else {
        None
    };
    let rev =
        |s: &Snapshot| revision_for(&s.base, &folder, s.chapters.iter().map(|c| c.name.as_str()));
    let moves = if let Some(back) = &undo {
        vec![Move {
            from: back.name.clone(),
            to: back.name.clone(),
            id: back.id.clone(),
            tmp: String::new(),
        }]
    } else {
        if b["rev"] != rev(&s)? {
            return Err(changed());
        }
        s.plan(b)?
    };
    let deleting = action == "delete";
    // 正在剪的目录不能动。调顺序会牵动整支视频。
    if undo.is_none() {
        let cutting = match action {
            "reorder" => chat::running_in(d, &s.base, false),
            _ => moves
                .iter()
                .any(|m| chat::running(d, &s.base.join(&m.from), false)),
        };
        if cutting {
            return Err(bad(409, "正在剪，先停下再改"));
        }
        let base = &s.base;
        if moves
            .iter()
            .any(|m| folders::pending(d, &base.join(&m.from)))
        {
            return Err(bad(409, "还在复制，好了再改"));
        }
    }
    if deleting {
        require_trash()?;
    }
    let rename = !deleting && undo.is_none();
    let renamed: Vec<V> = moves
        .iter()
        .filter(|_| rename)
        .map(|m| json!({"from":m.from,"to":m.to}))
        .collect();
    let mut out = json!({"ok":true,"renamed":renamed,"deleted":deleting.then(||&moves[0].from),"references":[]});
    if moves.is_empty() {
        return Ok(out);
    }
    let mut j = json!({"version":1,"root":d.root,"folder":folder,"baseId":s.id,"action":action,"committed":false,
        "moves":moves.iter().map(Move::record).collect::<Vec<_>>()});
    check_base(d, &j)?;
    if undo.is_none() {
        out["references"] = V::Array(preflight(&s, &moves, preview)?)
    }
    let old = v.clone();
    let removed = if let Some(u) = &undo {
        fields(&mut v, &[], false, &u.removed)?
    } else {
        fields(&mut v, &moves, deleting, &V::Null)?
    };
    if preview {
        return Ok(out);
    }
    if (deleting || out["references"] != json!([])) && b["confirm"] != true {
        return Err(bad(409, "请先确认章节操作"));
    }
    let mut after = raw.clone();
    if v != old {
        *list
            .iter_mut()
            .find(|v| v["id"] == id)
            .ok_or_else(changed)? = v;
        after = Some(serde_json::to_string_pretty(&list)? + "\n")
    }
    j["before"] = digest(raw.as_deref());
    j["after"] = digest(after.as_deref());
    if !rename && j["before"] != j["after"] {
        j["archive"] = json!(after)
    }
    if rename {
        copy_keys(d, &s, &moves)?
    }
    if rev(&Snapshot::read(d, &folder)?)? != rev(&s)? || text(&d.data)? != raw {
        return Err(changed());
    }
    save(&journal(d), &j)?;
    let dest = match apply(
        d,
        &mut j,
        &moves,
        undo.as_ref(),
        after.as_deref().unwrap_or(""),
        &b["order"],
    ) {
        Ok(result) => result,
        Err(e) => {
            recover(d)?;
            return Err(e);
        }
    };
    if rename {
        let changes: Vec<_> = moves
            .iter()
            .map(|m| (s.base.join(&m.from), s.base.join(&m.to)))
            .collect();
        versions::relocate(&changes);
        chat::moved(d, &changes);
        imports::relocate(d, &changes);
    }
    online::forget(d, &folder);
    if undo.is_some() {
        undos().remove(token);
    }
    if let Some((trash, parent_id)) = dest {
        let token = Uuid::new_v4().to_string();
        let m = &moves[0];
        undos().insert(
            token.clone(),
            Undo {
                at: std::time::Instant::now(),
                instance: d.instance,
                video: id.to_owned(),
                base_id: s.id,
                name: m.from.clone(),
                id: m.id.clone(),
                trash,
                parent_id,
                removed,
            },
        );
        out["undoToken"] = json!(token);
    }
    Ok(out)
}
