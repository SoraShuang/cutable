// 版本列表、版本详情、历史成片、评论。对照 server.mjs 425–770 行逐条移植。
// 评论直接用 v2 自己的 .v2/comments/comments.json，v2 也会写，所以每次都重新读，写完再看一眼有没有被盖掉。
use crate::*;
mod history;
use std::collections::VecDeque;

type Obj = serde_json::Map<String, V>;
type Kept = Box<dyn FnMut(&[V]) -> bool>;

const NOTES: &str = "comments.json";
const GIT_READ: [&str; 5] = [
    "--no-optional-locks",
    "--no-lazy-fetch",
    "--no-replace-objects",
    "-c",
    "gc.auto=0",
];

// ---------- 小工具：和 JS 的判断保持一致 ----------
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
fn truthy(v: &V) -> bool {
    match v {
        V::Null => false,
        V::Bool(b) => *b,
        V::Number(n) => n.as_f64().map_or(false, |f| f != 0.0 && !f.is_nan()),
        V::String(s) => !s.is_empty(),
        _ => true,
    }
}
fn tget(v: &V, key: &str) -> bool {
    v.get(key).map_or(false, truthy)
}
// JS 的 ===：两边都没有也算相等，对象和数组永远不等
fn strict_eq(a: Option<&V>, b: Option<&V>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(V::Null), Some(V::Null)) => true,
        (Some(V::Bool(x)), Some(V::Bool(y))) => x == y,
        (Some(V::Number(x)), Some(V::Number(y))) => x.as_f64() == y.as_f64(),
        (Some(V::String(x)), Some(V::String(y))) => x == y,
        _ => false,
    }
}
fn js_trim(s: &str) -> &str {
    s.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}')
}
fn digits(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_digit())
}
fn lower_hex(s: &str) -> bool {
    s.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f'))
}
fn is_ver(s: &str) -> bool {
    s.strip_prefix('v').map_or(false, digits)
} // /^v\d+$/
fn is_oid(s: &str) -> bool {
    (40..=64).contains(&s.len()) && lower_hex(s)
}
fn is_sha(s: &str) -> bool {
    s.len() == 64 && lower_hex(s)
}
fn is_branch(s: &str) -> bool {
    // /^[a-z0-9][a-z0-9-]{0,39}$/
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 40
        && b[0] != b'-'
        && b.iter()
            .all(|c| matches!(c, b'a'..=b'z' | b'0'..=b'9' | b'-'))
}
fn is_png(v: Option<&V>) -> Option<&str> {
    // /^[\w-]{1,80}\.png$/
    let s = v?.as_str()?;
    let stem = s.strip_suffix(".png")?;
    ((1..=80).contains(&stem.len())
        && stem
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-'))
    .then_some(s)
}
fn is_video(s: &str) -> bool {
    let l = s.to_lowercase();
    [".mp4", ".m4v", ".mov", ".webm"]
        .iter()
        .any(|e| l.ends_with(e))
}
fn vnum(s: &str) -> f64 {
    // 'v12' → 12
    let b = s.as_bytes();
    match b.iter().position(|c| c.is_ascii_digit()) {
        Some(i) => {
            let j = b[i..]
                .iter()
                .position(|c| !c.is_ascii_digit())
                .map_or(b.len(), |n| i + n);
            s[i..j].parse().unwrap_or(0.0)
        }
        None => 0.0,
    }
}
fn num_of(id: Option<&V>) -> f64 {
    // /^c(\d+)$/
    id.and_then(V::as_str)
        .and_then(|s| s.strip_prefix('c'))
        .filter(|s| digits(s))
        .and_then(|s| s.parse().ok())
        .unwrap_or(0.0)
}
fn cid(n: f64) -> String {
    format!("c{}", n as u64)
}
fn num(f: f64) -> V {
    if f.fract() == 0.0 && f.abs() < 9007199254740992.0 {
        json!(f as i64)
    } else {
        json!(f)
    }
}
// JSON.stringify 把 2.0 写成 2，serde 会写 2.0
fn norm(v: &mut V) {
    match v {
        V::Number(n) if n.is_f64() => {
            if let Some(f) = n.as_f64() {
                *v = num(f)
            }
        }
        V::Array(a) => a.iter_mut().for_each(norm),
        V::Object(o) => o.values_mut().for_each(norm),
        _ => {}
    }
}
fn normed(mut v: V) -> V {
    norm(&mut v);
    v
}
fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{:02x}", x)).collect()
}
fn text_of(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}
fn resolve(dir: &str, p: &str) -> String {
    // path.resolve
    let full = if p.starts_with('/') {
        p.to_string()
    } else {
        format!("{}/{}", dir, p)
    };
    let mut out: Vec<&str> = vec![];
    for part in full.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                out.pop();
            }
            x => out.push(x),
        }
    }
    format!("/{}", out.join("/"))
}
fn lkind(p: &Path) -> Res<Option<fs::Metadata>> {
    match fs::symlink_metadata(p) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.into()),
    }
}
fn write_new(file: &Path, data: &[u8]) -> Res<()> {
    // flag wx + flush
    let mut f = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file)?;
    f.write_all(data)?;
    f.sync_all()?;
    Ok(())
}
fn pause(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms))
}

// ---------- 评论文件 ----------
fn notes_dir(dir: &Path) -> PathBuf {
    dir.join(".v2/comments")
}
fn is_open(n: &V) -> bool {
    !tget(n, "done_in")
}
// 评论带着分支名，主线上的不写；只管当前分支的
fn on(br: &str, n: &V) -> bool {
    match n.get("branch") {
        Some(b) if truthy(b) => b.as_str() == Some(br),
        _ => br == "main",
    }
}
pub(crate) fn read_notes(dir: &Path) -> Res<(Vec<u8>, Vec<V>)> {
    let at = notes_dir(dir);
    let file = at.join(NOTES);
    let d = lkind(&at)?;
    let f = lkind(&file)?;
    if d.as_ref().map_or(false, |m| !m.is_dir())
        || f.as_ref().map_or(false, |m| !m.is_file() || m.nlink() != 1)
    {
        return Err(bad(403, "评论文件的位置不对，没有动它"));
    }
    let raw = if f.is_some() {
        let mut b = vec![];
        regular(&file)?.read_to_end(&mut b)?;
        b
    } else {
        vec![]
    };
    let text = String::from_utf8_lossy(&raw).into_owned();
    let parsed = if f.is_none() {
        Some(json!([]))
    } else {
        serde_json::from_str::<V>(&text)
            .ok()
            .map(|v| if v.is_null() { json!([]) } else { v })
    };
    match parsed {
        Some(V::Array(a))
            if a.iter()
                .all(|n| n.is_object() && n.get("id").map_or(false, V::is_string)) =>
        {
            Ok((raw, a))
        }
        _ => Err(bad(
            500,
            format!("评论文件读不出来，没有动它：{}", file.display()),
        )),
    }
}
// v2 可以分支，每个分支的 v3 不是同一个
pub fn branch(dir: &Path) -> Res<String> {
    let mut text = String::new();
    if dir
        .join(".git")
        .symlink_metadata()
        .is_ok_and(|s| s.is_dir())
    {
        if let Ok(mut head) = regular(&dir.join(".git/HEAD")) {
            let _ = head.read_to_string(&mut text);
        }
    }
    let head = text
        .split(|c| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))
        .find_map(|l| l.strip_prefix("ref: refs/heads/").filter(|s| !s.is_empty()));
    Ok(match head {
        Some(h)
            if h != "main"
                && run(
                    "git",
                    &["show-ref", "--verify", "-q", "refs/heads/main"],
                    dir,
                    10,
                )
                .is_ok() =>
        {
            h.to_string()
        }
        _ => "main".to_string(),
    })
}
pub fn open_count(dir: &Path, br: &str) -> V {
    match read_notes(dir) {
        Ok((_, l)) => json!(l.iter().filter(|n| is_open(n) && on(br, n)).count()),
        Err(_) => V::Null,
    }
}

// 现在这个成片是哪一版。v2 存版本时记了成片的大小和 sha256，对得上才算那一版，对不上就是还没存的新成片
fn sum(file: &Path, s: &fs::Metadata) -> Res<String> {
    static SUMS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    let sums = SUMS.get_or_init(Default::default);
    let key = format!(
        "{}|{}|{}.{}|{}.{}",
        file.display(),
        s.size(),
        MetadataExt::mtime(s),
        s.mtime_nsec(),
        s.ctime(),
        s.ctime_nsec()
    );
    if let Some(h) = lock(sums).get(&key) {
        return Ok(h.clone());
    }
    let mut f = fs::File::open(file)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    let out = hex(h.finalize().as_ref());
    let mut m = lock(sums);
    if m.len() > 4096 {
        m.clear()
    }
    m.insert(key, out.clone());
    Ok(out)
}

// ---------- 按版本看片 ----------
// 主线用 tag，分支独立编号。只从已完成的 ref 读。提交编号识别版本，成片哈希只用来找文件和共用帧表。
#[derive(Clone)]
struct Rec {
    v: String,
    oid: String,
    at: f64,
    text: String,
    render: V,
    prompts: Vec<V>,
    model: String,
    changes: Vec<V>,
    hash: Option<String>,
    size: f64,
}

fn version_refs(br: &str) -> String {
    if br == "main" {
        "refs/tags".to_string()
    } else {
        format!("refs/v2/branch/{br}")
    }
}

// commit.json 可能先于标签更新。轮询只查当前分支版本目录和 packed-refs，不启动 Git。
pub fn thumb_rev(dir: &Path, br: &str) -> V {
    if !is_branch(br) {
        return json!([null, null]);
    }
    let git = dir.join(".git");
    let times = [git.join(version_refs(br)), git.join("packed-refs")].map(|file| {
        if file.canonicalize().ok()? != file {
            return None;
        }
        let s = file.metadata().ok()?;
        Some((s.mtime() as i128 * 1_000_000_000 + s.mtime_nsec() as i128).to_string())
    });
    json!(times)
}

fn refs_of(dir: &Path, br: &str) -> Res<Vec<(String, String)>> {
    if !is_branch(br) {
        return Err(bad(400, "不支持这个分支"));
    }
    if !fs::symlink_metadata(dir.join(".git")).map_or(false, |m| m.is_dir()) {
        return Ok(vec![]);
    }
    let prefix = version_refs(br) + "/";
    let mut args = GIT_READ.to_vec();
    args.extend([
        "for-each-ref",
        "--format=%(refname) %(objectname)",
        prefix.as_str(),
    ]);
    if find_tool("git").is_none() {
        return Err(bad(503, "需要安装 Git"));
    }
    let text = run("git", &args, dir, 10).map_err(|_| bad(500, "读不出工程的历史版本"))?;
    let mut out: Vec<(String, String)> = text
        .split('\n')
        .filter_map(|line| {
            let mut parts = line.split(' ');
            let v = parts.next()?.strip_prefix(prefix.as_str())?;
            let oid = parts.next()?;
            (is_ver(v) && is_oid(oid)).then(|| (v.to_string(), oid.to_string()))
        })
        .collect();
    out.sort_by(|a, b| {
        vnum(&b.0)
            .partial_cmp(&vnum(&a.0))
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(out)
}
fn safe_int(v: Option<&V>) -> Option<f64> {
    v.filter(|x| x.is_number())
        .and_then(V::as_f64)
        .filter(|f| f.fract() == 0.0 && f.abs() <= 9007199254740991.0)
}
fn record(info: &V, assets: &V) -> Rec {
    let render = info.get("render").cloned().unwrap_or(V::Null);
    let a = render
        .as_str()
        .and_then(|r| assets.as_object().and_then(|o| o.get(r)));
    let valid = a.and_then(|a| {
        let sha = a.get("sha256")?.as_str()?;
        let size = safe_int(a.get("size"))?;
        (is_video(render.as_str()?) && is_sha(sha)).then(|| (sha.to_string(), size))
    });
    let items = |k: &str| -> Vec<V> {
        info.get(k)
            .and_then(V::as_array)
            .map(|a| {
                a.iter()
                    .filter(|c| c.get("text").map_or(false, V::is_string))
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    };
    let prompts = match info.get("prompts") {
        Some(V::Array(a)) => a.clone(),
        _ => info.get("prompt").cloned().into_iter().collect(),
    };
    let mut changes: Vec<V> = items("cuts")
        .iter()
        .map(|x| {
            // {...x, from:x.at, to:x.at, kind:'cut'}：没有 at 时 from/to 是 undefined，不会写出去
            let at = x.get("at").cloned();
            let mut m = Obj::new();
            for (k, v) in x.as_object().into_iter().flatten() {
                if at.is_none() && (k == "from" || k == "to") {
                    continue;
                }
                m.insert(k.clone(), v.clone());
            }
            if let Some(at) = at {
                m.insert("from".into(), at.clone());
                m.insert("to".into(), at);
            }
            m.insert("kind".into(), json!("cut"));
            V::Object(m)
        })
        .collect();
    changes.extend(items("changes"));
    Rec {
        v: String::new(),
        oid: String::new(),
        at: info
            .get("saved_at")
            .and_then(V::as_str)
            .map_or(0.0, |s| date(s) as f64),
        text: strv(info, "message").to_string(),
        prompts: prompts
            .into_iter()
            .filter(|t| t.as_str().map_or(false, |s| !js_trim(s).is_empty()))
            .collect(),
        model: strv(info, "model").to_string(),
        changes,
        hash: valid.as_ref().map(|x| x.0.clone()),
        size: valid.map_or(0.0, |x| x.1),
        render,
    }
}
fn read_batch(dir: &Path, refs: &[(String, String)]) -> Res<Vec<Rec>> {
    // cat-file 按字节报长度。每版只留成片对应的那一条资产。
    let fail = || bad(500, "读不出版本记录");
    let input: String = refs
        .iter()
        .map(|(_, oid)| format!("{0}:.v2/commit.json\n{0}:.v2/assets.json\n", oid))
        .collect();
    let mut args = GIT_READ.to_vec();
    args.extend(["cat-file", "--batch"]);
    let out = run_input("git", &args, dir, 20, input.into_bytes()).map_err(|_| fail())?;
    let mut pos = 0usize;
    let mut next = || -> Result<V, ()> {
        let end = out[pos..]
            .iter()
            .position(|&b| b == 10)
            .map(|i| i + pos)
            .ok_or(())?;
        let head = String::from_utf8_lossy(&out[pos..end]).into_owned();
        pos = end + 1;
        if head.ends_with(" missing") {
            return Ok(json!({}));
        }
        let size: usize = head
            .rsplit(' ')
            .next()
            .unwrap_or("")
            .parse()
            .map_err(|_| ())?;
        if pos.checked_add(size).map_or(true, |e| e >= out.len()) {
            return Err(());
        }
        let text = String::from_utf8_lossy(&out[pos..pos + size]).into_owned();
        pos += size + 1;
        Ok(serde_json::from_str::<V>(&text)
            .ok()
            .filter(truthy)
            .unwrap_or_else(|| json!({})))
    };
    let mut rows = vec![];
    for (v, oid) in refs {
        let info = next().map_err(|_| fail())?;
        let assets = next().map_err(|_| fail())?;
        let mut x = record(&info, &assets);
        x.v = v.clone();
        x.oid = oid.clone();
        rows.push(x);
    }
    Ok(rows)
}
// 当前分支已存的版本：（v4，编号）。新的在前。
pub fn saved(dir: &Path) -> Res<Vec<(String, String)>> {
    refs_of(dir, &branch(dir)?)
}
pub fn saved_at(dir: &Path, v: &(String, String)) -> f64 {
    records(dir, std::slice::from_ref(v)).map_or(0., |r| r[0].at)
}
fn records(dir: &Path, refs: &[(String, String)]) -> Res<Vec<Rec>> {
    static COMMITS: OnceLock<Mutex<(HashMap<String, Rec>, VecDeque<String>)>> = OnceLock::new();
    let commits = COMMITS.get_or_init(Default::default);
    let key = |oid: &str| format!("{}\0{}", dir.display(), oid);
    let mut pending: Vec<(String, String)> = vec![];
    let mut fresh: HashMap<String, Rec> = HashMap::new();
    {
        let c = lock(commits);
        for x in refs {
            let k = key(&x.1);
            if let Some(hit) = c.0.get(&k) {
                fresh.insert(k, hit.clone());
            } else {
                pending.push(x.clone())
            }
        }
    }
    for chunk in pending.chunks(16) {
        for x in read_batch(dir, chunk)? {
            let k = key(&x.oid);
            let mut c = lock(commits);
            if !c.0.contains_key(&k) {
                c.1.push_back(k.clone())
            }
            c.0.insert(k.clone(), x.clone());
            fresh.insert(k, x);
        }
    }
    let mut c = lock(commits);
    let rows = refs
        .iter()
        .filter_map(|(v, oid)| {
            let k = key(oid);
            let mut x = fresh.get(&k)?.clone();
            x.v = v.clone();
            x.oid = oid.clone();
            Some(x)
        })
        .collect::<Vec<_>>();
    if rows.len() != refs.len() {
        return Err(bad(500, "读不出版本记录"));
    }
    while c.0.len() > 1024 {
        match c.1.pop_front() {
            Some(k) => {
                c.0.remove(&k);
            }
            None => break,
        }
    }
    Ok(rows)
}
fn object_file(dir: &Path, x: &Rec) -> Option<PathBuf> {
    let hash = x.hash.as_ref()?;
    let file = dir.join(".v2/objects").join(&hash[..2]).join(&hash[2..]);
    // 包括中间的 objects 和两位前缀目录，均不跟随指向其他位置的链接。
    if fs::canonicalize(&file).ok()? != file {
        return None;
    }
    let s = fs::metadata(&file).ok()?;
    (s.is_file() && s.len() > 0 && s.len() as f64 == x.size).then_some(file)
}
fn revision(
    dir: &Path,
    br: Option<&str>,
    v: &str,
    oid: Option<&V>,
    media: bool,
) -> Res<(Rec, Option<PathBuf>)> {
    if !is_ver(v) {
        return Err(bad(400, "版本号不对"));
    }
    let cur = branch(dir)?;
    if br != Some(cur.as_str()) {
        return Err(bad(409, "工程已经切换分支"));
    }
    let refs = refs_of(dir, &cur)?;
    let one = refs
        .into_iter()
        .find(|x| x.0 == v)
        .ok_or_else(|| bad(404, "没有这个版本"))?;
    if oid.map_or(false, |o| truthy(o) && o.as_str() != Some(one.1.as_str())) {
        return Err(bad(409, "这个版本已经变了"));
    }
    let x = records(dir, &[one])?.remove(0);
    if !media {
        return Ok((x, None));
    }
    let file = object_file(dir, &x).ok_or_else(|| bad(404, "本地找不到这一版成片"))?;
    Ok((x, Some(file)))
}
fn version_query(d: &Arc<Desk>, query: &Q, media: bool) -> Res<(Rec, Option<PathBuf>)> {
    let dir = project_dir(d, q(query, "project"))?;
    let br = match q(query, "branch") {
        "" => branch(&dir)?,
        b => b.to_string(),
    };
    revision(
        &dir,
        Some(&br),
        q(query, "v"),
        Some(&json!(q(query, "oid"))),
        media,
    )
}
// /version/media、/version/frames 用：校验过的对象文件和原来的 render 名
pub fn media(d: &Arc<Desk>, query: &Q) -> Res<(PathBuf, String)> {
    let (x, file) = version_query(d, query, true)?;
    Ok((
        file.ok_or_else(|| bad(404, "本地找不到这一版成片"))?,
        x.render.as_str().unwrap_or("").to_string(),
    ))
}

// 章节小图只取最新的已完成版本。缺片时不能换成旧版或工作目录里的另一次渲染。
pub fn latest_media(d: &Arc<Desk>, query: &Q) -> Res<(PathBuf, String)> {
    let dir = project_dir(d, q(query, "project"))?;
    let br = q(query, "branch");
    if br.is_empty() {
        return Err(bad(400, "请指定分支"));
    }
    if br != branch(&dir)? {
        return Err(bad(409, "工程已经切换分支"));
    }
    let missing = || bad(404, "本地找不到这一版成片");
    if let Some(first) = refs_of(&dir, br)?.into_iter().next() {
        let x = records(&dir, &[first])?.remove(0);
        let file = object_file(&dir, &x).ok_or_else(missing)?;
        return Ok((file, x.render.as_str().unwrap_or("").to_string()));
    }
    let pic = picture(d, &dir)?
        .filter(|p| p.unsaved() && p.branch == br)
        .ok_or_else(missing)?;
    Ok((d.root.join(&pic.path), pic.path))
}

#[derive(Clone)]
struct Pic {
    version: V,
    branch: String,
    path: String,
    size: u64,
    mtime: f64,
}
impl Pic {
    fn unsaved(&self) -> bool {
        self.version.as_str() == Some("unsaved")
    }
    fn json(&self) -> V {
        json!({"version": self.version, "branch": self.branch, "path": self.path, "size": self.size, "mtime": num(self.mtime)})
    }
}
pub fn unsaved_media(d: &Arc<Desk>, query: &Q) -> Res<(PathBuf, String)> {
    let dir = project_dir(d, q(query, "project"))?;
    let pic = picture(d, &dir)?.ok_or_else(|| bad(404, "本地找不到这一版成片"))?;
    if !pic.unsaved()
        || pic.branch != q(query, "branch")
        || q(query, "mtime").parse().ok() != Some(pic.mtime)
    {
        return Err(bad(409, "成片已经变化"));
    }
    Ok((d.root.join(&pic.path), pic.path))
}
fn picture(d: &Arc<Desk>, dir: &Path) -> Res<Option<Pic>> {
    let read = |f: &str| -> V { read_json(&dir.join(".v2").join(f)).unwrap_or_else(|_| json!({})) };
    let (commit, config, assets) = (
        read("commit.json"),
        read("config.json"),
        read("assets.json"),
    );
    let br = branch(dir)?;
    let base = text_of(dir);
    let render = match config.get("render") {
        Some(V::String(s)) if !s.is_empty() => s.clone(),
        Some(v) if truthy(v) => return Err(bad(500, "成片路径不对")),
        _ => "out/final.mp4".to_string(),
    };
    let file = resolve(&base, &render);
    if !file.starts_with(&format!("{}/", base)) || !is_video(&file) {
        return Ok(None);
    }
    let fp = PathBuf::from(&file);
    if fs::canonicalize(&fp).ok().as_deref() != Some(fp.as_path()) {
        return Ok(None);
    }
    let s = match fs::metadata(&fp) {
        Ok(s) if s.is_file() => s,
        _ => return Ok(None),
    };
    let a = assets.get(&file[base.len() + 1..]);
    let saved = commit
        .get("saved_at")
        .and_then(V::as_str)
        .map_or(0.0, |t| date(t) as f64);
    let mt = mtime(&s);
    let same = tget(&commit, "version")
        && match a.filter(|a| tget(a, "sha256")) {
            Some(a) => {
                a.get("size").filter(|x| x.is_number()).and_then(V::as_f64) == Some(s.len() as f64)
                    && (mt <= saved
                        || a.get("sha256").and_then(V::as_str) == Some(sum(&fp, &s)?.as_str()))
            }
            None => mt <= saved + 60_000.0,
        };
    // --render 可以只覆盖一次。配置中的旧文件没变，就不要冒充该次保存用的成片。
    if same
        && tget(&commit, "render")
        && commit
            .get("render")
            .and_then(V::as_str)
            .map(|r| resolve(&base, r))
            .as_deref()
            != Some(file.as_str())
    {
        return Ok(None);
    }
    let version = commit.get("version").cloned().unwrap_or(V::Null);
    let stored = same
        && (br == "main"
            || refs_of(dir, &br)?
                .iter()
                .any(|x| version.as_str() == Some(x.0.as_str())));
    Ok(Some(Pic {
        version: if stored { version } else { json!("unsaved") },
        branch: br,
        path: rel(&d.root, &fp),
        size: s.len(),
        mtime: mt,
    }))
}
// 未存的评论由 v2 原样保留。若同一成片连存两版，单看 mtime 会把评论从第一版移到第二版。
// 只为新写的未存评论缓存成片哈希和当时最新的版本号，不改 v2 的字段。旧评论继续按渲染时间判断。
// 缓存文件名要和 Node 版算得一模一样，旧缓存才接得上。
pub(crate) fn unsaved_key(d: &Arc<Desk>, dir: &Path, n: &V) -> PathBuf {
    let br = n
        .get("branch")
        .filter(|b| truthy(b))
        .cloned()
        .unwrap_or_else(|| json!("main"));
    let key = normed(json!([
        text_of(dir),
        br,
        n.get("id").cloned().unwrap_or(V::Null),
        n.get("created_at").cloned().unwrap_or(V::Null)
    ]))
    .to_string();
    d.cache
        .join("未存评论")
        .join(hex(Sha256::digest(key.as_bytes()).as_ref()) + ".json")
}
// 只读查找网页版留下的索引。素材根改名时也尝试曾用过的绝对路径。
pub(crate) fn saved_fingerprint(d: &Arc<Desk>, dir: &Path, n: &V) -> Option<V> {
    let suffix = dir.strip_prefix(&d.root).ok()?;
    let old = library::home().join("Library/Caches/视频工作台/未存评论");
    for prefix in std::iter::once(&d.root).chain(&d.previous) {
        let file = unsaved_key(d, &prefix.join(suffix), n);
        for source in [&file, &old.join(file.file_name()?)] {
            if !source
                .parent()?
                .symlink_metadata()
                .is_ok_and(|m| m.is_dir())
            {
                continue;
            }
            if let Ok(key) = read_json(source) {
                if key["hash"].is_string() {
                    return Some(key);
                }
            }
        }
    }
    None
}
fn remember_unsaved(d: &Arc<Desk>, dir: &Path, pic: &Pic, n: &V) -> Res<()> {
    let file = d.root.join(&pic.path);
    let s = fs::metadata(&file)?;
    if mtime(&s) != pic.mtime {
        return Err(bad(409, "成片已经变化"));
    }
    let after = refs_of(dir, &pic.branch)?.into_iter().next().map(|x| x.0);
    let hash = sum(&file, &s)?;
    if fs::metadata(&file)
        .ok()
        .map(|x| (x.ctime(), x.ctime_nsec()))
        != Some((s.ctime(), s.ctime_nsec()))
    {
        return Err(bad(409, "成片已经变化"));
    }
    let cache = unsaved_key(d, dir, n);
    if let Some(p) = cache.parent() {
        fs::create_dir_all(p)?
    }
    let mut o = Obj::new();
    o.insert("hash".into(), json!(hash));
    if let Some(a) = after {
        o.insert("after".into(), json!(a));
    }
    save(&cache, &V::Object(o))
}
// 把未存评论归到它该在的版本上（直接改 list）。返回「已被替换的未存成片」上的那些评论的下标
fn match_unsaved(
    d: &Arc<Desk>,
    dir: &Path,
    br: &str,
    list: &mut [V],
    pic: Option<&Pic>,
    rows: Option<&[Rec]>,
) -> Res<HashSet<usize>> {
    let mut detached = HashSet::new();
    let pending: Vec<usize> = list
        .iter()
        .enumerate()
        .filter(|(_, n)| n.get("version").and_then(V::as_str) == Some("unsaved") && on(br, n))
        .map(|(i, _)| i)
        .collect();
    if pending.is_empty() {
        return Ok(detached);
    }
    let own;
    let rows: &[Rec] = match rows {
        Some(r) => r,
        None => {
            own = records(dir, &refs_of(dir, br)?)?;
            &own
        }
    };
    let oldest: Vec<&Rec> = rows.iter().rev().collect();
    for i in pending {
        let n = &list[i];
        let key = saved_fingerprint(d, dir, n);
        let created = n
            .get("created_at")
            .and_then(V::as_str)
            .map_or(f64::NAN, |s| date(s) as f64);
        let same = pic.map_or(false, |p| created >= (p.mtime / 1000.0).floor() * 1000.0);
        let first = key.as_ref().and_then(|k| {
            let after = vnum(k.get("after").and_then(V::as_str).unwrap_or(""));
            let hash = k.get("hash").and_then(V::as_str)?;
            oldest
                .iter()
                .find(|x| vnum(&x.v) > after && x.hash.as_deref() == Some(hash))
        });
        let unsaved = pic.map_or(false, Pic::unsaved);
        if let Some(x) = first {
            list[i]["version"] = json!(x.v)
        } else if !same || key.is_some() && !rows.is_empty() && !unsaved {
            detached.insert(i);
        } else if let (Some(k), Some(p), true) = (key.as_ref(), pic, unsaved) {
            let file = d.root.join(&p.path);
            if Some(sum(&file, &fs::metadata(&file)?)?.as_str())
                != k.get("hash").and_then(V::as_str)
            {
                detached.insert(i);
            }
        } else if let (Some(p), false) = (pic, unsaved) {
            let latest = rows
                .iter()
                .find(|x| p.version.as_str() == Some(x.v.as_str()))
                .and_then(|x| x.hash.as_ref());
            let v = latest
                .and_then(|h| {
                    oldest
                        .iter()
                        .find(|x| x.hash.as_ref() == Some(h) && x.at >= created)
                })
                .map(|x| json!(x.v));
            list[i]["version"] = v.unwrap_or_else(|| p.version.clone());
        }
    }
    Ok(detached)
}
fn version_of(n: &V, i: usize, detached: &HashSet<usize>) -> Option<V> {
    if detached.contains(&i) {
        Some(json!("detached"))
    } else {
        n.get("version").cloned()
    }
}

fn versions_for(d: &Arc<Desk>, project: &str) -> Res<V> {
    let dir = project_dir(d, project)?;
    let br = branch(&dir)?;
    let refs = refs_of(&dir, &br)?;
    let all = crate::list(d)?;
    let owner = all.as_array().and_then(|a| {
        a.iter().find(|x| {
            let f = strv(x, "folder");
            !f.is_empty() && format!("{}/", project).starts_with(&format!("{}/", f))
        })
    });
    let pushed = owner
        .and_then(|p| p.get("pushed"))
        .and_then(|p| p.get(crate::online::push_key(project, &br).as_str()))
        .and_then(V::as_str)
        .filter(|s| !s.is_empty());
    let rows = records(&dir, &refs)?;
    let pic = picture(d, &dir)?;
    let mut notes = read_notes(&dir).ok().map(|x| x.1);
    let mut counts: HashMap<String, u64> = HashMap::new();
    if let Some(l) = notes.as_mut() {
        let detached = match_unsaved(d, &dir, &br, l, pic.as_ref(), Some(&rows))?;
        for (i, n) in l.iter().enumerate() {
            if on(&br, n) && is_open(n) {
                if let Some(V::String(v)) = version_of(n, i, &detached) {
                    *counts.entry(v).or_insert(0) += 1
                }
            }
        }
    }
    let count = |v: &str| counts.get(v).copied().unwrap_or(0);
    let mut versions: Vec<V> = rows.iter().map(|x| json!({
        "v": x.v, "oid": x.oid, "at": num(x.at), "text": x.text, "notes": count(&x.v),
        "uploaded": match pushed { None => V::Null, Some(p) => if vnum(&x.v) <= vnum(p) { json!(true) } else if p.ends_with('+') { V::Null } else { json!(false) } },
        "video": if object_file(&dir, x).is_some() { "ok" } else if truthy(&x.render) { "missing" } else { "none" },
    })).collect();
    // 还没有该分支的版本时，不能把主线的编号当成分支的第一版。
    if let Some(p) = pic.as_ref().filter(|p| p.unsaved()) {
        versions.insert(
            0,
            json!({"v": "unsaved", "video": "ok", "final": p.json(), "notes": count("unsaved")}),
        );
    }
    let saved = pic.as_ref().filter(|p| !p.unsaved()).map_or(
        V::Null,
        |p| json!({"version": p.version, "mtime": num(p.mtime)}),
    );
    Ok(normed(
        json!({"branch": br, "versions": versions, "savedWork": saved}),
    ))
}
pub fn comment_project(d: &Desk, project: &str) -> Res<PathBuf> {
    let dir = project_dir(d, project)?;
    if rel(&d.root, &dir) != project {
        return Err(bad(403, "评论工程的位置不对"));
    }
    Ok(dir)
}
fn comment_view(d: &Arc<Desk>, query: &Q) -> Res<(V, HashMap<String, PathBuf>)> {
    let dir = comment_project(d, q(query, "project"))?;
    let (_, mut l) = read_notes(&dir)?;
    let pic = picture(d, &dir)?;
    let br = match &pic {
        Some(p) => p.branch.clone(),
        None => branch(&dir)?,
    };
    let detached = match_unsaved(d, &dir, &br, &mut l, pic.as_ref(), None)?;
    let plan = history::reconcile(d, &dir, &br, &history::read(&dir)?, &l, &[], false)?;
    let notes: Vec<V> = l
        .iter()
        .enumerate()
        .filter(|(_, n)| on(&br, n))
        .map(|(i, n)| {
            let ver = version_of(n, i, &detached);
            let here = pic.as_ref().map_or(false, |p| {
                on(&p.branch, n) && strict_eq(ver.as_ref(), Some(&p.version))
            });
            let mut m = n.as_object().cloned().unwrap_or_default();
            if let Some(v) = ver {
                m.insert("version".into(), v);
            }
            m.insert("here".into(), json!(here));
            V::Object(m)
        })
        .collect();
    Ok((
        normed(
            json!({"dir": text_of(&notes_dir(&dir)), "project": text_of(&dir), "branch": br,
        "final": pic.as_ref().map_or(V::Null, Pic::json), "notes": notes,
        "history": plan.history, "historyPending":plan.pending}),
        ),
        plan.images,
    ))
}
pub fn history_image(d: &Arc<Desk>, query: &Q) -> Res<PathBuf> {
    let missing = || bad(404, "没有这张图");
    let key = q(query, "history");
    if query.contains_key("name") || !history::valid_key(key) {
        return Err(missing());
    }
    let (reply, mut images) = comment_view(d, query)?;
    if !reply["history"]
        .as_array()
        .unwrap()
        .iter()
        .any(|n| n["key"] == key && tget(n, "hasDrawing"))
    {
        return Err(missing());
    }
    images.remove(key).ok_or_else(missing)
}

// ---------- 写评论 ----------
// 每个工程排一条队；用过的编号不再用，免得 Agent 拿着旧编号销错
fn highest() -> &'static Mutex<HashMap<PathBuf, f64>> {
    static HIGHEST: OnceLock<Mutex<HashMap<PathBuf, f64>>> = OnceLock::new();
    HIGHEST.get_or_init(Default::default)
}
fn top(dir: &Path) -> f64 {
    lock(highest()).get(dir).copied().unwrap_or(0.0)
}
// step(list, pic, branch) 改 list，返回 (out, kept)。kept(list)：之后再读，改动还在不在。可能会重来几次
fn edit_notes(
    d: &Arc<Desk>,
    dir: &Path,
    step: &mut dyn FnMut(&mut Vec<V>, Option<&Pic>, &str) -> Res<(V, Kept)>,
) -> Res<V> {
    update_notes(d, dir, Some(step), None)
}
fn update_notes(
    d: &Arc<Desk>,
    dir: &Path,
    mut step: Option<&mut dyn FnMut(&mut Vec<V>, Option<&Pic>, &str) -> Res<(V, Kept)>>,
    expected: Option<&str>,
) -> Res<V> {
    static LANES: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();
    let lane = lock(LANES.get_or_init(Default::default))
        .entry(dir.to_path_buf())
        .or_default()
        .clone();
    let _turn = lock(&lane);
    let at = notes_dir(dir);
    let file = at.join(NOTES);
    let tmp = at.join(format!(".{}.tmp", Uuid::new_v4()));
    for _ in 0..40 {
        let (text, mut l) = read_notes(dir)?;
        let pic = picture(d, dir)?;
        let br = match &pic {
            Some(p) => p.branch.clone(),
            None => branch(dir)?,
        };
        match_unsaved(d, dir, &br, &mut l, pic.as_ref(), None)?;
        if expected.is_some_and(|v| !v.is_empty() && v != br) {
            return Err(bad(409, "工程已经切换分支"));
        }
        let book = history::read(dir)?;
        let max = top(dir).max(history::high_water(&book));
        lock(highest()).insert(dir.to_owned(), max);
        let Some(change) = step.as_mut() else {
            let plan = history::reconcile(d, dir, &br, &book, &l, &[], true)?;
            if plan.commit(dir, &book, || Ok(read_notes(dir)?.0 == text))? {
                return Ok(json!({"ok":true}));
            }
            pause(10);
            continue;
        };
        let before = l.clone();
        let (out, mut kept) = change(&mut l, pic.as_ref(), &br)?;
        let removed = if before.len() > l.len() {
            before
                .into_iter()
                .filter(|n| {
                    !l.iter()
                        .any(|x| x["id"] == n["id"] && x["branch"] == n["branch"])
                })
                .collect()
        } else {
            vec![]
        };
        let plan = history::reconcile(d, dir, &br, &book, &l, &removed, true)?;
        fs::create_dir_all(&at)?;
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(at.join(".gitignore"))
        {
            Ok(mut f) => f.write_all(b"*\n")?,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(e.into()),
        }
        let body = serde_json::to_string_pretty(&normed(V::Array(l)))? + "\n";
        let done = (|| -> Res<bool> {
            write_new(&tmp, body.as_bytes())?;
            plan.commit(dir, &book, || {
                if read_notes(dir)?.0 != text {
                    return Ok(false);
                }
                fs::rename(&tmp, &file)?;
                Ok(true)
            })
        })();
        let _ = fs::remove_file(&tmp);
        if !done? {
            pause(10);
            continue;
        }
        pause(120);
        if kept(&read_notes(dir)?.1) {
            return Ok(out);
        }
    }
    Err(bad(409, "评论没存上，v2 正在写同一个文件，等一下再试"))
}
fn base64(s: &str) -> Vec<u8> {
    // 和 Buffer.from(s,'base64') 一样宽松：不认识的字符跳过，遇到 = 就停
    let mut out = Vec::with_capacity(s.len() / 4 * 3 + 3);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' => break,
            _ => continue,
        } as u32;
        acc = (acc << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
            acc &= (1 << bits) - 1;
        }
    }
    out
}
fn png_of(v: &V) -> Res<Vec<u8>> {
    let s = match v.as_str() {
        Some(s) if s.len() <= 22_000_000 || s.encode_utf16().count() <= 22_000_000 => s,
        _ => return Err(bad(413, "图片太大")),
    };
    let b = base64(s);
    check_png(&b)?;
    Ok(b)
}
fn check_png(b: &[u8]) -> Res<()> {
    if b.len() > 16_000_000 {
        return Err(bad(413, "图片太大"));
    }
    if b.len() < 57
        || &b[..8] != b"\x89PNG\r\n\x1a\n"
        || &b[12..16] != b"IHDR"
        || &b[b.len() - 8..b.len() - 4] != b"IEND"
    {
        return Err(bad(415, "只收 PNG 图片"));
    }
    let w = u32::from_be_bytes([b[16], b[17], b[18], b[19]]);
    let h = u32::from_be_bytes([b[20], b[21], b[22], b[23]]);
    if w == 0 || h == 0 || w > 4096 || h > 4096 {
        return Err(bad(415, "图片尺寸不对"));
    }
    Ok(())
}
fn say(v: Option<&V>) -> Res<String> {
    let s = v
        .and_then(V::as_str)
        .ok_or_else(|| bad(400, "请写点什么"))?;
    if s.len() > 4000 && s.encode_utf16().count() > 4000 {
        return Err(bad(400, "太长了，4000 字以内"));
    }
    Ok(js_trim(&s.replace("\r\n", "\n").replace('\r', "\n")).to_string())
}
fn verify_note(n: &V, b: &V, br: &str) -> Res<()> {
    if tget(b, "branch")
        && (b.get("branch").and_then(V::as_str) != Some(br)
            || tget(n, "done_in")
            || !strict_eq(n.get("created_at"), b.get("created_at"))
            || !strict_eq(n.get("at"), b.get("at"))
            || !strict_eq(n.get("text"), b.get("before"))
            || !strict_eq(n.get("version"), b.get("version")))
    {
        return Err(bad(409, "这条评论已变化，刷新后再试"));
    }
    Ok(())
}
fn pick(l: &[V], id: Option<&V>, br: &str) -> Res<usize> {
    let id = id.and_then(V::as_str);
    l.iter()
        .position(|x| id.is_some() && x.get("id").and_then(V::as_str) == id && on(br, x))
        .ok_or_else(|| bad(404, "这条评论已经不在了"))
}
fn has_id(l: &[V], id: Option<&V>) -> Option<usize> {
    l.iter()
        .position(|x| id.is_some() && strict_eq(x.get("id"), id))
}

fn add(d: &Arc<Desk>, dir: &Path, b: &V) -> Res<V> {
    let png = if tget(b, "drawing") {
        Some(png_of(&b["drawing"])?)
    } else {
        None
    };
    let mut text = match b.get("text") {
        None | Some(V::Null) => String::new(),
        t => say(t)?,
    };
    if text.is_empty() && png.is_some() {
        text = "看图上的标记".to_string()
    }
    if text.is_empty() {
        return Err(bad(400, "请写点什么"));
    }
    let at = b
        .get("at")
        .filter(|x| x.is_number())
        .and_then(V::as_f64)
        .filter(|x| *x >= 0.0 && *x < 86400.0)
        .ok_or_else(|| bad(400, "时间不对"))?;
    let stamp = iso();
    let created_at = format!("{}Z", stamp.get(..19).unwrap_or(&stamp));
    let mut was: Option<V> = None;
    edit_notes(d, dir, &mut |l: &mut Vec<V>,
                             pic: Option<&Pic>,
                             br: &str|
     -> Res<(V, Kept)> {
        let (version, pbranch, full): (V, String, Option<&Pic>);
        if b.get("version")
            .map_or(false, |v| truthy(v) && v.as_str() != Some("unsaved"))
        {
            if !tget(b, "oid") {
                return Err(bad(409, "请重新打开这个版本"));
            }
            let (x, _) = revision(
                dir,
                b.get("branch").and_then(V::as_str),
                b["version"].as_str().unwrap_or(""),
                b.get("oid"),
                true,
            )?;
            version = json!(x.v);
            pbranch = br.to_string();
            full = None;
        } else {
            if tget(b, "branch") && b["branch"].as_str() != Some(br) {
                return Err(bad(409, "工程已经切换分支"));
            }
            let p = pic.ok_or_else(|| bad(404, "成片不在了"))?;
            if b.get("mtime").filter(|x| x.is_number()).and_then(V::as_f64) != Some(p.mtime) {
                return Err(bad(409, "成片刚换了新的，看过新的再评论"));
            }
            version = p.version.clone();
            pbranch = p.branch.clone();
            full = Some(p);
        }
        let n = l
            .iter()
            .map(|x| num_of(x.get("id")))
            .fold(top(dir), f64::max)
            .max(was.as_ref().map_or(0.0, |w| num_of(w.get("id")) - 1.0))
            + 1.0;
        if n >= 9007199254740992. {
            return Err(bad(500, "评论编号不对"));
        }
        let scaled = at * 1000.0;
        let rounded = if scaled - scaled.floor() >= 0.5 {
            scaled.floor() + 1.0
        } else {
            scaled.floor()
        }; // Math.round
        let mut m = Obj::new();
        m.insert("id".into(), json!(cid(n)));
        m.insert("version".into(), version);
        m.insert("at".into(), num(rounded / 1000.0));
        m.insert("text".into(), json!(text));
        if png.is_some() {
            m.insert("drawing".into(), json!(format!("{}.png", cid(n))));
        }
        m.insert("created_at".into(), json!(created_at));
        if pbranch != "main" {
            m.insert("branch".into(), json!(pbranch));
        }
        let note = V::Object(m);
        if note["version"].as_str() == Some("unsaved") {
            remember_unsaved(d, dir, full.ok_or_else(|| bad(404, "成片不在了"))?, &note)?;
        }
        if let Some(png) = &png {
            let at = notes_dir(dir);
            fs::create_dir_all(&at)?;
            let tmp = at.join(format!(".{}.tmp", Uuid::new_v4()));
            let put = write_new(&tmp, png)
                .and_then(|_| Ok(fs::rename(&tmp, at.join(strv(&note, "drawing")))?));
            let _ = fs::remove_file(&tmp);
            put?;
            if let Some(w) = &was {
                if !strict_eq(w.get("id"), note.get("id"))
                    && !l
                        .iter()
                        .any(|x| strict_eq(x.get("drawing"), w.get("drawing")))
                {
                    if let Some(name) = is_png(w.get("drawing")) {
                        let _ = fs::remove_file(at.join(name));
                    }
                }
            }
        }
        l.push(note.clone());
        was = Some(note);
        let (id, text, created_at, dir) =
            (cid(n), text.clone(), created_at.clone(), dir.to_path_buf());
        let out = json!({"id": id});
        Ok((
            out,
            Box::new(move |fresh: &[V]| {
                let ok = fresh.iter().any(|x| {
                    strv(x, "id") == id
                        && x.get("text").and_then(V::as_str) == Some(text.as_str())
                        && x.get("created_at").and_then(V::as_str) == Some(created_at.as_str())
                });
                if ok {
                    lock(highest()).insert(dir.clone(), n);
                }
                ok
            }) as Kept,
        ))
    })
}
fn edit(d: &Arc<Desk>, dir: &Path, b: &V) -> Res<V> {
    let text = say(b.get("text"))?;
    if text.is_empty() {
        return Err(bad(400, "请写点什么"));
    }
    edit_notes(d, dir, &mut |l: &mut Vec<V>,
                             _: Option<&Pic>,
                             br: &str|
     -> Res<(V, Kept)> {
        let i = pick(l, b.get("id"), br)?;
        verify_note(&l[i], b, br)?;
        l[i]["text"] = json!(text);
        let (id, text) = (b.get("id").cloned(), text.clone());
        Ok((
            json!({"ok": true}),
            Box::new(move |fresh: &[V]| {
                has_id(fresh, id.as_ref())
                    .and_then(|i| fresh[i].get("text"))
                    .and_then(V::as_str)
                    == Some(text.as_str())
            }) as Kept,
        ))
    })
}
// 和 v2 自己的网页记法一样：谁标的。下次存版本时 v2 会清掉
fn done(d: &Arc<Desk>, dir: &Path, b: &V) -> Res<V> {
    edit_notes(d, dir, &mut |l: &mut Vec<V>,
                             _: Option<&Pic>,
                             br: &str|
     -> Res<(V, Kept)> {
        let i = pick(l, b.get("id"), br)?;
        if !tget(&l[i], "done_in") {
            l[i]["done_in"] = json!("you")
        }
        let id = b.get("id").cloned();
        // v2 保存后可能已删掉这条；还在时必须确认标记没有被并发写入覆盖。
        Ok((
            json!({"ok": true}),
            Box::new(move |fresh: &[V]| {
                has_id(fresh, id.as_ref()).is_none_or(|i| tget(&fresh[i], "done_in"))
            }) as Kept,
        ))
    })
}
fn reopen(d: &Arc<Desk>, dir: &Path, b: &V) -> Res<V> {
    edit_notes(d, dir, &mut |l: &mut Vec<V>,
                             _: Option<&Pic>,
                             br: &str|
     -> Res<(V, Kept)> {
        let i = pick(l, b.get("id"), br)?;
        if let Some(o) = l[i].as_object_mut() {
            *o = o
                .iter()
                .filter(|(k, _)| k.as_str() != "done_in")
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
        }
        let id = b.get("id").cloned();
        Ok((
            json!({"ok": true}),
            Box::new(move |fresh: &[V]| {
                fresh
                    .iter()
                    .any(|x| id.is_some() && strict_eq(x.get("id"), id.as_ref()) && is_open(x))
            }) as Kept,
        ))
    })
}
// 删掉的在缓存里留一天，给「撤销」用
fn delete(d: &Arc<Desk>, dir: &Path, b: &V) -> Res<V> {
    let token = Uuid::new_v4().to_string();
    let bins = d.cache.join("删掉的评论");
    let bin = bins.join(&token);
    for e in fs::read_dir(&bins).into_iter().flatten().flatten() {
        let p = e.path();
        if let Ok(s) = fs::metadata(&p) {
            if now() as f64 - mtime(&s) > 86_400_000.0 {
                let _ = if s.is_dir() {
                    fs::remove_dir_all(&p)
                } else {
                    fs::remove_file(&p)
                };
            }
        }
    }
    let mut gone: Option<V> = None;
    let out = edit_notes(d, dir, &mut |l: &mut Vec<V>,
                                       _: Option<&Pic>,
                                       br: &str|
     -> Res<(V, Kept)> {
        match pick(l, b.get("id"), br) {
            Err(e) => {
                if gone.is_none() {
                    return Err(e);
                }
            }
            Ok(i) => {
                verify_note(&l[i], b, br)?;
                let note = l.remove(i);
                fs::create_dir_all(&bin)?;
                let mut o = Obj::new();
                o.insert("dir".into(), json!(text_of(dir)));
                o.insert("chapterIdentity".into(), json!(chapters::identity(dir)?));
                o.insert("note".into(), note.clone());
                if let Some(next) = l.get(i).and_then(|x| x.get("id")) {
                    o.insert("next".into(), next.clone());
                }
                fs::write(bin.join("note.json"), normed(V::Object(o)).to_string())?;
                if let Some(name) = is_png(note.get("drawing")) {
                    let source = notes_dir(dir).join(name);
                    if source.symlink_metadata().is_ok_and(|s| s.is_file()) {
                        let mut data = vec![];
                        regular(&source)?.take(16_000_001).read_to_end(&mut data)?;
                        if data.len() > 16_000_000 {
                            return Err(bad(413, "图片太大"));
                        }
                        fs::write(bin.join("drawing.png"), data)?;
                    }
                }
                gone = Some(note);
            }
        }
        let id = b.get("id").cloned();
        let deleted = gone.clone();
        let project = dir.to_path_buf();
        Ok((
            json!({"token": token}),
            Box::new(move |fresh: &[V]| {
                if has_id(fresh, id.as_ref()).is_some() {
                    return false;
                }
                if let Some(g) = &deleted {
                    let n = num_of(g.get("id")).max(top(&project));
                    lock(highest()).insert(project.clone(), n);
                    if let Some(name) = is_png(g.get("drawing")) {
                        if !fresh.iter().any(|v| strv(v, "drawing") == name) {
                            let _ = fs::remove_file(notes_dir(&project).join(name));
                        }
                    }
                }
                true
            }) as Kept,
        ))
    })?;
    Ok(out)
}
fn undo(d: &Arc<Desk>, dir: &Path, b: &V) -> Res<V> {
    // 领取、恢复和消费凭据必须串行，否则连按两次可能还原成两条。
    static RESTORING: Mutex<()> = Mutex::new(());
    let _restore = lock(&RESTORING);
    let gone = || bad(404, "撤销不了了");
    let token = b
        .get("token")
        .and_then(V::as_str)
        .filter(|t| {
            t.len() == 36
                && t.bytes()
                    .all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f' | b'-'))
        })
        .ok_or_else(gone)?;
    let bin = d.cache.join("删掉的评论").join(token);
    if !bin.symlink_metadata().is_ok_and(|m| m.is_dir()) {
        return Err(gone());
    }
    let kept = read_json(&bin.join("note.json")).map_err(|_| gone())?;
    if match kept.get("chapterIdentity") {
        Some(id) => id != &chapters::identity(dir)?,
        None => strv(&kept, "dir") != text_of(dir),
    } {
        return Err(gone());
    }
    let note = kept
        .get("note")
        .filter(|n| n.is_object())
        .cloned()
        .ok_or_else(gone)?;
    let next = kept.get("next").cloned();
    let out = edit_notes(d, dir, &mut |l: &mut Vec<V>,
                                       _: Option<&Pic>,
                                       br: &str|
     -> Res<(V, Kept)> {
        if !on(br, &note) {
            return Err(bad(409, "请回到原来的分支再撤销"));
        }
        let mut back = note.clone();
        if has_id(l, back.get("id")).is_some() {
            back["id"] = json!(cid(l
                .iter()
                .map(|x| num_of(x.get("id")))
                .fold(top(dir), f64::max)
                + 1.0));
        }
        if let Some(name) = is_png(note.get("drawing")) {
            if fs::metadata(bin.join("drawing.png")).is_ok() {
                let name = if l
                    .iter()
                    .any(|x| strict_eq(x.get("drawing"), note.get("drawing")))
                {
                    format!("{}.png", strv(&back, "id"))
                } else {
                    name.to_string()
                };
                back["drawing"] = json!(name);
                fs::create_dir_all(notes_dir(dir))?;
                let src = bin.join("drawing.png");
                let dest = notes_dir(dir).join(&name);
                let mut data = vec![];
                regular(&src)?.read_to_end(&mut data)?;
                if dest.symlink_metadata().is_ok() {
                    let mut existing = vec![];
                    regular(&dest)?.read_to_end(&mut existing)?;
                    if existing != data {
                        return Err(bad(409, "标记图同名，无法撤销"));
                    }
                } else {
                    write_new(&dest, &data)?
                }
            }
        }
        let i = has_id(l, next.as_ref()).unwrap_or(l.len());
        l.insert(i, back.clone());
        let (id, created) = (back.get("id").cloned(), note.get("created_at").cloned());
        Ok((
            json!({"id": back.get("id").cloned().unwrap_or(V::Null)}),
            Box::new(move |fresh: &[V]| {
                fresh.iter().any(|x| {
                    id.is_some()
                        && strict_eq(x.get("id"), id.as_ref())
                        && strict_eq(x.get("created_at"), created.as_ref())
                })
            }) as Kept,
        ))
    })?;
    let _ = fs::remove_dir_all(&bin);
    Ok(out)
}

pub fn api(d: &Arc<Desk>, method: &str, path: &str, query: &Q, b: &V) -> Res<V> {
    match (method, path) {
        ("GET", "/api/versions") => versions_for(d, q(query, "project")),
        ("GET", "/api/version") => {
            let (x, _) = version_query(d, query, false)?;
            Ok(normed(
                json!({"v": x.v, "oid": x.oid, "text": x.text, "at": num(x.at), "prompts": x.prompts, "model": x.model, "changes": x.changes}),
            ))
        }
        ("GET", "/api/comments") => Ok(comment_view(d, query)?.0),
        ("POST", "/api/comments") => {
            let dir = comment_project(d, strv(b, "project"))?;
            match b.get("action").and_then(V::as_str) {
                Some("sync") => update_notes(d, &dir, None, b.get("branch").and_then(V::as_str)),
                Some("add") => add(d, &dir, b),
                Some("edit") => edit(d, &dir, b),
                Some("done") => done(d, &dir, b),
                Some("reopen") => reopen(d, &dir, b),
                Some("delete") => delete(d, &dir, b),
                Some("undo") => undo(d, &dir, b),
                _ => Err(bad(400, "没有这个操作")),
            }
        }
        _ => Err(bad(404, "没有这个页面")),
    }
}
pub fn check_notes(dir: &Path) -> Res<()> {
    read_notes(dir).map(|_| ())
}

pub fn relocate(changes: &[(PathBuf, PathBuf)]) {
    let mut seen = lock(highest());
    for (dir, n) in std::mem::take(&mut *seen) {
        let key = chapters::relocated(&dir, changes);
        let cur = seen.entry(key).or_default();
        *cur = cur.max(n);
    }
}
