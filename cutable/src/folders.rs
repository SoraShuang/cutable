// 打开、拖进一个文件夹：认出是什么，列清单，原样复制一份进素材库。原来的文件夹只读。
// 每个文件先写成带编号的临时名，落盘、记账，再换成原名。断在哪一步都能接上，也不会盖掉东西。
mod brief;
mod drafts;
mod scan;
mod table;
mod tools;
pub use drafts::{act as sort, find, get as sorting, hush, led, pic, waiting, Draft};

use crate::*;
use imports::{check, copy_metadata, cstr, Dir};
use std::{
    fs::File,
    os::{
        fd::{AsRawFd, FromRawFd, RawFd},
        macos::fs::MetadataExt as MacMetadata,
    },
    sync::{
        atomic::{AtomicBool, AtomicU8, Ordering},
        LazyLock, MutexGuard, TryLockError,
    },
    thread,
    time::Instant,
};

const EXISTS: &str = "已有同名文件";
const CHANGING: &str = "还在变，没带";
const MANY: usize = 20_000; // 工程里的不算，一个工程自带几万个小文件很平常
const ALL: usize = 300_000;
const DEEP: usize = 12;
const DATALESS: u32 = 0x4000_0000; // 还没从 iCloud 下载
const FRESH: Duration = Duration::from_secs(5); // 刚改过的先等等，可能还在录、还在拷

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}
fn real_dir(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.is_dir())
}
fn id_of(m: &fs::Metadata) -> (u64, u64) {
    (m.dev(), m.ino())
}
// 留一点余地，别把硬盘塞满。
fn reserve() -> u64 {
    let test = env::var("DESK_TEST_RESERVE").ok().filter(|_| is_test());
    test.and_then(|s| s.parse().ok()).unwrap_or(5_000_000_000)
}
// 测试时停在第几个字节，好在半路拔盘、断电。写在这个文件里，删掉就接着抄。
fn hold() -> Option<u64> {
    static FILE: OnceLock<Option<PathBuf>> = OnceLock::new();
    let file = FILE.get_or_init(|| env::var_os("DESK_TEST_HOLD").filter(|_| is_test()).map(Into::into));
    fs::read_to_string(file.as_ref()?).ok()?.parse().ok()
}
// 没下载的 iCloud 文件，一读就会开始下载。这条线程只许碰已经在硬盘上的。
fn stay_local() {
    extern "C" {
        fn setiopolicy_np(kind: i32, scope: i32, policy: i32) -> i32;
    }
    unsafe { setiopolicy_np(3, 1, 1) };
}

// ---------- 认一认 ----------

fn has_project(dir: &Path) -> bool {
    real_dir(&dir.join(".v2"))
        || archive::dirs(dir)
            .iter()
            .any(|s| !matches!(s.as_str(), "原片" | "素材") && real_dir(&dir.join(s).join(".v2")))
}
fn numbered(name: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[0-9]+[-_. ]").unwrap())
        .is_match(name)
}
// 和视频库里算不算一章的规矩一样。
fn units(dir: &Path) -> Vec<String> {
    let mut all = archive::dirs(dir);
    all.retain(|s| {
        !archive::project_name(s)
            && !matches!(s.as_str(), "原片" | "素材" | "BGM" | "封面")
            && (numbered(s) || has_project(&dir.join(s)))
    });
    all.sort_by(|a, b| cmp(a, b));
    all
}
#[derive(PartialEq, Debug)]
enum Shape {
    Video,
    Library,
    Unknown,
}
fn shape(dir: &Path) -> Shape {
    static DAY: OnceLock<Regex> = OnceLock::new();
    let day = DAY.get_or_init(|| Regex::new(r"^\d{1,2}-\d{1,2}(\s|$)").unwrap());
    let subs = archive::dirs(dir);
    let raw = |s: &String| real_dir(&dir.join(s).join("原片"));
    let mark = |s: &String| matches!(s.as_str(), "工作台" | "Graphics_library" | "Music_rep");
    if subs.iter().any(mark) {
        return Shape::Library;
    }
    if real_dir(&dir.join(".v2"))
        || real_dir(&dir.join("原片"))
        || subs
            .iter()
            .any(|s| archive::project_name(s) && real_dir(&dir.join(s).join(".v2")))
    {
        return Shape::Video;
    }
    // 「12-18 片名」是一支视频，「1-片头」是一章。
    if subs
        .iter()
        .any(|s| day.is_match(s) && shape(&dir.join(s)) == Shape::Video)
    {
        return Shape::Library;
    }
    if subs
        .iter()
        .any(|s| numbered(s) && (raw(s) || has_project(&dir.join(s))))
    {
        return Shape::Video;
    }
    if subs.iter().any(raw) {
        return Shape::Library;
    }
    if units(dir).is_empty() || !subs.iter().any(|s| has_project(&dir.join(s))) {
        return Shape::Unknown;
    }
    Shape::Video
}

// 按硬盘编号找，换个写法指到同一处也认得。
fn within(d: &Desk, src: &Path) -> Option<PathBuf> {
    src.ancestors()
        .find(|p| {
            p.symlink_metadata()
                .is_ok_and(|m| id_of(&m) == d.identity && m.is_dir())
        })
        .and_then(|top| src.strip_prefix(top).ok().map(PathBuf::from))
}

pub fn look(d: &Arc<Desk>, path: &Path) -> Res<V> {
    if !real_dir(path) {
        return Err(bad(400, "这不是文件夹"));
    }
    let src = path.canonicalize()?;
    let name = src.file_name().unwrap_or_default().to_string_lossy();
    if let Some(at) = within(d, &src) {
        return inside_library(d, &src, &at);
    }
    let here = id_of(&src.metadata()?);
    let around = |p: &Path| p.metadata().is_ok_and(|m| id_of(&m) == here);
    if d.root.ancestors().any(around) {
        return Err(bad(400, "范围太大，换一个"));
    }
    library::narrow(&src)?;
    if fs::read_dir(&src).is_err() {
        return Err(bad(403, "没有权限读这个文件夹"));
    }
    // 正在复制、正在编排的那一份又拖了一遍，就打开它。
    let again = jobs(d)
        .into_iter()
        .find(|j| !j.is_done() && j.plan.root == src);
    let again = again.map(|j| j.id.clone());
    if let Some(id) = again.or(drafts::from(d, &src).map(|x| x.id.clone())) {
        return Ok(json!({"kind":"open","id":id}));
    }
    match shape(&src) {
        Shape::Library => return Ok(json!({"kind":"library","name":name})),
        Shape::Unknown => return drafts::look(d, src.clone(), &name),
        Shape::Video => (),
    }
    // 单拖一个工程进来，它要用的原片在外面那一层。
    if archive::project_name(&name) {
        return Err(bad(400, "请拖它外面那一层文件夹"));
    }
    let plan = thread::spawn(move || {
        stay_local();
        Plan::read(&src)
    })
    .join()
    .map_err(|_| bad(500, "读不出来"))??;
    let (need, free, clone) = plan.room(d)?;
    let mut out = json!({"kind":"copy", "name":plan.name, "folder":free_name(d, &plan.name)?,
        "files":plan.files(), "bytes":plan.bytes(), "clone":clone, "need":need, "free":free,
        "enough":need == 0 || free >= need + reserve()});
    let ticket = Uuid::new_v4().to_string();
    out["ticket"] = json!(ticket);
    let mut plans = lock(&PLANS);
    plans.retain(|_, (at, _, _)| at.elapsed() < Duration::from_secs(600));
    plans.insert(ticket, (Instant::now(), d.instance, plan));
    Ok(out)
}
type Plans = HashMap<String, (Instant, Uuid, Plan)>;
static PLANS: LazyLock<Mutex<Plans>> = LazyLock::new(Mutex::default);

fn inside_library(d: &Arc<Desk>, src: &Path, at: &Path) -> Res<V> {
    let mut parts = at.iter().map(|s| s.to_string_lossy());
    let Some(top) = parts.next() else {
        return Err(bad(400, "这就是现在的素材库"));
    };
    archive::valid_name(Some(&json!(top)), true)
        .map_err(|_| bad(400, "这个文件夹不是一支视频"))?;
    let ask = json!({"folder":top, "mode":"register"});
    let _view = chapters::view(d)?;
    let mut out = json!({"kind":"open"});
    out["id"] = archive::api(d, "POST", "/api/new", &Q::new(), &ask)?["id"].take();
    let base = src.ancestors().nth(at.iter().count() - 1).unwrap_or(src);
    if let Some(unit) = parts.next().filter(|s| units(base).iter().any(|u| u == s)) {
        out["unit"] = json!(unit)
    }
    Ok(out)
}
fn free_name(d: &Desk, name: &str) -> Res<String> {
    let name = name.replace([':', '\\'], "-");
    let name = name.trim();
    let all = list(d)?;
    let taken = |s: &str| {
        let s = plain(s);
        let mut all = all.as_array().into_iter().flatten();
        all.any(|v| plain(strv(v, "folder")) == s || plain(strv(v, "id")) == s)
    };
    (1..1000)
        .map(|n| match n {
            1 => name.to_owned(),
            n => format!("{name} {n}"),
        })
        .find(|s| {
            archive::valid_name(Some(&json!(s)), true).is_ok()
                && d.root.join(s).symlink_metadata().is_err()
                && !taken(s)
        })
        .ok_or_else(|| bad(400, "请检查名字"))
}

// ---------- 清单 ----------

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Dir,
    File,
    Link,
}
struct Item {
    kind: Kind,
    path: String,
    size: u64,
    unit: usize,
    to: String, // 快捷方式里写的地址，照抄
    from: Option<String>, // 原来在哪。没写就是同一个位置
}
impl Item {
    fn source(&self) -> &str {
        self.from.as_deref().unwrap_or(&self.path)
    }
}
struct Plan {
    root: PathBuf,
    volume: Option<String>,
    inner: Option<PathBuf>, // 在那块硬盘里的位置。插回来可能换了名字，按它找
    name: String,
    units: Vec<String>, // 第一个是 "."，不属于哪一章的都算它的
    items: Vec<Item>,
    skipped: Vec<(String, String)>,
    tell: bool, // Agent 编排的，放好以后让它说一句
}
struct Walk<'a> {
    src: &'a Path,
    dev: u64,
    end: Instant,
    outside: usize,
    plan: Plan,
}
fn too_many() -> ErrMsg {
    bad(400, "里面太多，选其中一个文件夹")
}
fn reason(e: &io::Error) -> &'static str {
    match e.raw_os_error() {
        Some(libc::EACCES | libc::EPERM) => "没有权限读",
        Some(libc::EDEADLK) => "还在 iCloud，没下载",
        Some(libc::ENOENT) => "原文件不在了",
        Some(libc::ELOOP) => "不是普通文件，没带",
        _ => "读不出来",
    }
}
// 只看写法，不真的去找。绝对地址一定指着外面。
fn stays_inside(dir: &str, to: &Path) -> bool {
    let mut deep = dir.split('/').filter(|s| !s.is_empty()).count();
    to.components().all(|c| match c {
        std::path::Component::Normal(_) => {
            deep += 1;
            true
        }
        std::path::Component::CurDir => true,
        std::path::Component::ParentDir if deep > 0 => {
            deep -= 1;
            true
        }
        _ => false,
    })
}
// 记录坏了也不能跑到别处去。
fn safe(path: &str) -> bool {
    let normal = |c| matches!(c, std::path::Component::Normal(_));
    !path.is_empty() && Path::new(path).components().all(normal)
}
fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.into()
    } else {
        format!("{dir}/{name}")
    }
}
fn split(path: &str) -> (&str, &str) {
    path.rsplit_once('/').unwrap_or(("", path))
}
impl<'a> Walk<'a> {
    fn new(src: &'a Path) -> Res<Self> {
        let name = src.file_name().unwrap_or_default();
        Ok(Self {
            src,
            dev: src.metadata()?.dev(),
            end: Instant::now() + Duration::from_secs(20),
            outside: 0,
            plan: Plan {
                root: src.into(),
                volume: library::volume(src),
                inner: mount(src).and_then(|m| src.strip_prefix(m).ok().map(PathBuf::from)),
                name: name.to_string_lossy().into(),
                units: vec![".".into()],
                items: vec![],
                skipped: vec![],
                tell: false,
            },
        })
    }
    fn skip(&mut self, path: &str, why: &str) {
        self.plan.skipped.push((path.into(), why.into()))
    }
    fn push(&mut self, kind: Kind, path: &str, size: u64, to: String) {
        let top = path.split('/').next().unwrap_or_default();
        let unit = self.plan.units.iter().position(|u| u == top).unwrap_or(0);
        let path = path.to_owned();
        self.plan.items.push(Item {
            kind,
            path,
            size,
            unit,
            to,
            from: None,
        });
    }
    fn visit(&mut self, at: &str, deep: usize, project: bool) -> Res<()> {
        let dir = self.src.join(at);
        let project = project || real_dir(&dir.join(".v2"));
        let list = match fs::read_dir(&dir).and_then(|r| r.collect::<io::Result<Vec<_>>>()) {
            Ok(list) => list,
            Err(e) => {
                self.skip(at, reason(&e));
                return Ok(());
            }
        };
        // 读得了才算，读不了的不能当成空文件夹带进来。
        if !at.is_empty() {
            self.push(Kind::Dir, at, 0, String::new())
        }
        let mut names: Vec<_> = list.iter().map(|e| e.file_name()).collect();
        names.sort();
        for raw in &names {
            if stopping() {
                return Err(bad(503, "正在退出"));
            }
            if Instant::now() > self.end {
                return Err(too_many());
            }
            let Some(name) = raw.to_str() else {
                self.skip(&join(at, &raw.to_string_lossy()), "放不进去");
                continue;
            };
            // 访达自己的小文件、别的盘上拆出来的附属信息、上次没抄完的，都不算东西。
            let shadow = |s: &str| names.binary_search(&s.into()).is_ok();
            if name == ".DS_Store"
                || name.strip_prefix("._").is_some_and(shadow)
                || name.starts_with(".cutable-") && name.ends_with(".part")
            {
                continue;
            }
            let path = join(at, name);
            let m = match dir.join(name).symlink_metadata() {
                Ok(m) => m,
                Err(e) => {
                    self.skip(&path, reason(&e));
                    continue;
                }
            };
            if m.is_dir() {
                if m.dev() != self.dev {
                    self.skip(&path, "在另一块盘上，没带");
                } else if deep >= DEEP && !project {
                    return Err(too_many());
                } else {
                    self.visit(&path, deep + 1, project)?
                }
                continue;
            }
            if m.is_symlink() {
                let to = fs::read_link(dir.join(name))?;
                let inside = stays_inside(at, &to);
                // 工程里一个字都不改，快捷方式也照抄。别处指向外面的不带，免得以后顺着它改到外面。
                if !project && !inside {
                    self.skip(&path, "快捷方式指向外面，没带");
                    continue;
                }
                if to.starts_with(self.src) {
                    self.skip(&path, "快捷方式还指着原来的文件夹")
                }
                match to.to_str() {
                    Some(to) => self.push(Kind::Link, &path, 0, to.into()),
                    None => self.skip(&path, "放不进去"),
                }
            } else if m.is_file() {
                self.push(Kind::File, &path, m.len(), String::new())
            } else {
                self.skip(&path, "不是普通文件，没带");
                continue;
            }
            self.outside += usize::from(!project);
            if self.outside > MANY || self.plan.items.len() > ALL {
                return Err(too_many());
            }
        }
        Ok(())
    }
}
impl Plan {
    fn read(src: &Path) -> Res<Self> {
        let mut walk = Walk::new(src)?;
        walk.plan.units.extend(units(src));
        walk.visit("", 0, false)?;
        let mut plan = walk.plan;
        plan.order();
        Ok(plan)
    }
    fn order(&mut self) {
        // 稿子这些最先，再一章一章来，整支共用的最后。有 .v2 才算工程，所以它排在自己那一章的末尾。
        let chaptered = self.units.len() > 1;
        self.items.sort_by_key(|x| {
            let shared = chaptered && x.unit == 0;
            let last = shared && (x.kind == Kind::Dir || x.path.contains('/'));
            let sealed = x.path.split('/').any(|s| s == ".v2");
            (if last { usize::MAX } else { x.unit }, sealed)
        });
    }
    fn files(&self) -> usize {
        self.items.iter().filter(|x| x.kind != Kind::Dir).count()
    }
    fn bytes(&self) -> u64 {
        self.items.iter().map(|x| x.size).sum()
    }
    // 还要占多少、剩多少、是不是同一块能克隆的盘。
    fn room(&self, d: &Desk) -> Res<(u64, u64, bool)> {
        let clone = can_clone(&self.root, &d.root);
        let need = if clone { 0 } else { self.bytes() };
        Ok((need, archive::free_space(&d.root)?, clone))
    }
    fn save(&self, file: &Path) -> Res<()> {
        let items: Vec<V> = self
            .items
            .iter()
            .map(|x| {
                let kind = match x.kind {
                    Kind::Dir => "d",
                    Kind::File => "f",
                    Kind::Link => "l",
                };
                json!([kind, x.path, x.size, x.unit, x.to, x.from])
            })
            .collect();
        let all = json!({"root":self.root, "volume":self.volume, "inner":self.inner, "name":self.name,
            "units":self.units, "items":items, "skipped":self.skipped, "tell":self.tell});
        save_bytes(file, &serde_json::to_vec(&all)?)
    }
    fn load(file: &Path) -> Res<Self> {
        let v = read_json(file)?;
        let broken = || bad(500, "读不出来");
        let units: Vec<String> = serde_json::from_value(v["units"].clone())?;
        let list = v["items"].as_array().ok_or_else(broken)?;
        let items = list.iter().map(|x| {
            let path = x[1].as_str().ok_or_else(broken)?;
            let from = x[5].as_str().map(String::from);
            let unit = x[3].as_u64().unwrap_or(0) as usize;
            if !safe(path) || !from.as_deref().is_none_or(safe) || unit >= units.len() {
                return Err(broken());
            }
            Ok(Item {
                kind: match x[0].as_str() {
                    Some("d") => Kind::Dir,
                    Some("f") => Kind::File,
                    Some("l") => Kind::Link,
                    _ => return Err(broken()),
                },
                path: path.into(),
                size: x[2].as_u64().ok_or_else(broken)?,
                unit,
                to: x[4].as_str().unwrap_or_default().into(),
                from,
            })
        });
        Ok(Self {
            items: items.collect::<Res<_>>()?,
            root: PathBuf::from(strv(&v, "root")),
            volume: v["volume"].as_str().map(String::from),
            inner: v["inner"].as_str().map(PathBuf::from),
            name: strv(&v, "name").into(),
            skipped: serde_json::from_value(v["skipped"].clone())?,
            tell: v["tell"] == true,
            units,
        })
    }
}

// ---------- 硬盘 ----------

fn statfs(p: &Path) -> Option<libc::statfs> {
    let p = cstr(p.to_str()?).ok()?;
    let mut s: libc::statfs = unsafe { std::mem::zeroed() };
    (unsafe { libc::statfs(p.as_ptr(), &mut s) } == 0).then_some(s)
}
fn text(raw: &[libc::c_char]) -> String {
    let bytes: Vec<u8> = raw.iter().map(|c| *c as u8).take_while(|c| *c != 0).collect();
    String::from_utf8_lossy(&bytes).into_owned()
}
fn mount(p: &Path) -> Option<PathBuf> {
    statfs(p).map(|s| text(&s.f_mntonname).into())
}
fn can_clone(a: &Path, b: &Path) -> bool {
    let dev = |p: &Path| p.metadata().ok().map(|m| m.dev());
    dev(a).is_some() && dev(a) == dev(b) && statfs(b).is_some_and(|s| text(&s.f_fstypename) == "apfs")
}
// 本机插着的盘。网络上的不问，断了会卡很久。
fn mounts() -> Vec<PathBuf> {
    let zero: libc::statfs = unsafe { std::mem::zeroed() };
    let mut all = vec![zero; 128];
    let size = std::mem::size_of_val(&all[..]) as i32;
    let n = unsafe { libc::getfsstat(all.as_mut_ptr(), size, libc::MNT_NOWAIT) };
    all.truncate(n.max(0) as usize);
    all.iter()
        .filter(|s| s.f_flags & libc::MNT_LOCAL as u32 != 0)
        .map(|s| text(&s.f_mntonname).into())
        .collect()
}

// ---------- 一次复制 ----------

const RUN: u8 = 0;
const STOP: u8 = 1; // 页面上点的
const QUIT: u8 = 2; // CuTable 要退出或者换库，下次自己接着

enum Halt {
    Stop,
    Quit,
    Away,
    Full,
    Fail(&'static str),
}
#[derive(Default, Clone)]
struct Part {
    files: u64,
    done: u64,
    bad: u64,
    bytes: u64,
    total: u64,
}
#[derive(Default)]
struct Now {
    state: &'static str,
    why: String,
    done: Vec<bool>,
    units: Vec<Part>,
    bad: Vec<(String, String)>,
    need: u64,
    free: u64,
    left: Option<u64>,
}
impl Now {
    fn bytes(&self) -> u64 {
        self.units.iter().map(|u| u.bytes).sum()
    }
    fn rest(&self) -> u64 {
        self.units.iter().map(|u| u.total - u.bytes).sum()
    }
}
struct Job {
    id: String,
    folder: String,
    ino: u64,
    key: String,
    dir: PathBuf, // 记录放的地方
    base: PathBuf,
    library: (PathBuf, (u64, u64)),
    instance: Uuid,
    desk: Arc<Desk>,
    plan: Plan,
    now: Mutex<Now>,
    flag: AtomicU8,
    running: AtomicBool,
}
static JOBS: Mutex<Vec<Arc<Job>>> = Mutex::new(vec![]);
static TURN: Mutex<()> = Mutex::new(()); // 一次只抄一个文件夹

fn store(d: &Desk) -> PathBuf {
    d.data.with_file_name("folders")
}
fn jobs(d: &Desk) -> Vec<Arc<Job>> {
    let all = lock(&JOBS);
    all.iter()
        .filter(|j| j.instance == d.instance)
        .cloned()
        .collect()
}
impl Job {
    fn new(d: &Arc<Desk>, dir: PathBuf, plan: Plan, info: &V) -> Self {
        let folder = strv(info, "folder").to_owned();
        Self {
            id: strv(info, "id").into(),
            ino: info["ino"].as_u64().unwrap_or(0),
            key: dir
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into(),
            base: d.root.join(&folder),
            folder,
            dir,
            library: (d.root.clone(), d.identity),
            instance: d.instance,
            desk: d.clone(),
            now: Mutex::new(Now {
                done: vec![false; plan.items.len()],
                ..Default::default()
            }),
            plan,
            flag: AtomicU8::new(RUN),
            running: AtomicBool::new(false),
        }
    }
    fn load(d: &Arc<Desk>, dir: PathBuf) -> Res<Self> {
        let info = read_json(&dir.join("state.json"))?;
        let plan = Plan::load(&dir.join("plan.json"))?;
        let job = Self::new(d, dir, plan, &info);
        let log = job.log();
        let mut now = lock(&job.now);
        for i in log.keys() {
            now.done[*i] = true
        }
        now.state = match strv(&info, "state") {
            "copy" => "wait",
            "full" => "full",
            "error" => "error",
            "done" => "done",
            _ => "stopped",
        };
        now.why = strv(&info, "why").into();
        job.tally(&mut now);
        if now.state == "done" {
            now.bad = serde_json::from_value(info["bad"].clone()).unwrap_or_default();
        }
        drop(now);
        Ok(job)
    }
    fn part(&self, i: usize) -> String {
        format!(".cutable-{}-{i}.part", self.key)
    }
    fn is_done(&self) -> bool {
        lock(&self.now).state == "done"
    }
    // 记过账的：第几个，写进来时的编号、大小、修改时间。
    fn log(&self) -> HashMap<usize, (u64, u64, i64, i64)> {
        let mut all = HashMap::new();
        let text = fs::read_to_string(self.dir.join("done.log")).unwrap_or_default();
        // 断电时最后一行可能只写了一半，没有换行的不算。
        for line in text.split_inclusive('\n').filter(|l| l.ends_with('\n')) {
            let n: Vec<i64> = line.split_whitespace().flat_map(str::parse).collect();
            match n[..] {
                [i, ino, size, sec, nsec] if (i as usize) < self.plan.items.len() => {
                    all.insert(i as usize, (ino as u64, size as u64, sec, nsec));
                }
                [i] if line.starts_with('x') => {
                    all.remove(&(i as usize));
                }
                _ => (),
            }
        }
        all
    }
    fn tally(&self, now: &mut Now) {
        let mut units = vec![Part::default(); self.plan.units.len()];
        for (x, done) in self.plan.items.iter().zip(&now.done) {
            let u = &mut units[x.unit];
            u.total += x.size;
            if x.kind != Kind::Dir {
                u.files += 1;
                u.done += u64::from(*done);
            }
            if *done {
                u.bytes += x.size
            }
        }
        now.units = units;
        now.bad = self.plan.skipped.clone();
        now.left = None;
    }
    fn show(&self, state: &'static str, why: &str) {
        let mut now = lock(&self.now);
        now.state = state;
        now.why = why.into();
    }
    // 先记下再显示，断电以后看到的不会比显示的旧。
    fn keep(&self, state: &'static str, why: &str) -> Res<()> {
        let mut v = json!({"id":self.id, "folder":self.folder, "ino":self.ino, "state":state, "why":why});
        if state == "done" {
            v["bad"] = json!(lock(&self.now).bad)
        }
        let saved = save(&self.dir.join("state.json"), &v);
        self.show(state, why);
        saved
    }
    fn snapshot(&self) -> V {
        let now = lock(&self.now);
        let sum = |f: fn(&Part) -> u64| now.units.iter().map(f).sum::<u64>();
        let chapters: Vec<V> = self.plan.units.iter().zip(&now.units)
            .filter(|(_, u)| u.files > 0 || self.plan.units.len() == 1)
            .map(|(name, u)| json!({"unit":name, "files":u.files, "done":u.done, "bytes":u.bytes, "total":u.total,
                "ready":now.state == "done" || u.done + u.bad >= u.files}))
            .collect();
        json!({"id":self.id, "name":self.plan.name, "folder":self.folder, "state":now.state, "why":now.why,
            "files":sum(|u| u.files), "done":sum(|u| u.done), "bytes":sum(|u| u.bytes), "total":sum(|u| u.total),
            "left":now.left, "chapters":chapters, "need":now.need, "free":now.free, "badCount":now.bad.len(),
            "bad":now.bad.iter().take(200).map(|(path, why)| json!({"path":path, "why":why})).collect::<Vec<_>>()})
    }
    fn halted(&self) -> Result<(), Halt> {
        match self.flag.load(Ordering::Acquire) {
            _ if stopping() => Err(Halt::Quit),
            QUIT => Err(Halt::Quit),
            STOP => Err(Halt::Stop),
            _ => Ok(()),
        }
    }
    fn nap(&self, time: Duration) -> Result<(), Halt> {
        let end = Instant::now() + time;
        while Instant::now() < end {
            self.halted()?;
            thread::sleep(Duration::from_millis(50))
        }
        Ok(())
    }
    // 原来的文件夹还在不在。同一个位置插着别的盘不算。
    fn alive(&self, root: &Path) -> bool {
        real_dir(root) && library::volume(root) == self.plan.volume
    }
    fn find(&self) -> Option<PathBuf> {
        if self.alive(&self.plan.root) {
            return Some(self.plan.root.clone());
        }
        let (volume, inner) = (self.plan.volume.as_ref()?, self.plan.inner.as_ref()?);
        let mut all = mounts().into_iter();
        let top = all.find(|m| library::volume(m).as_ref() == Some(volume))?;
        Some(top.join(inner)).filter(|p| real_dir(p))
    }
    fn start(self: &Arc<Self>) -> Res<()> {
        if self.running.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        self.flag.store(RUN, Ordering::Release);
        // 停过又点「接着」的，也要记下，不然这时断电，下次打开就不会自己接着。
        if let Err(e) = self.keep("copy", "") {
            self.running.store(false, Ordering::Release);
            self.show("error", "放不进去");
            return Err(e);
        }
        self.show("wait", "");
        let job = self.clone();
        let made = thread::Builder::new()
            .name("cutable-folder".into())
            .spawn(move || {
                let end = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| job.work()));
                if end.is_err() {
                    job.show("error", "读不出来")
                }
                job.running.store(false, Ordering::Release)
            });
        if let Err(e) = made {
            self.running.store(false, Ordering::Release);
            self.show("error", "放不进去");
            return Err(e.into());
        }
        Ok(())
    }
    fn halt(&self, flag: u8) -> Res<()> {
        self.flag.store(flag, Ordering::Release);
        let end = Instant::now() + Duration::from_secs(10);
        while self.running.load(Ordering::Acquire) {
            if Instant::now() > end {
                return Err(bad(409, "正在停下，等一会儿再试"));
            }
            thread::sleep(Duration::from_millis(5))
        }
        Ok(())
    }
    fn forget(&self) {
        lock(&JOBS).retain(|j| !std::ptr::eq(&**j, self));
        if let Err(e) = fs::remove_dir_all(&self.dir) {
            eprintln!("复制记录没删掉：{e}")
        }
    }
    fn work(&self) {
        stay_local();
        let end = loop {
            let turn = loop {
                if let Err(e) = self.halted() {
                    break Err(e);
                }
                match TURN.try_lock() {
                    Ok(t) => break Ok(t),
                    Err(TryLockError::Poisoned(e)) => break Ok(e.into_inner()),
                    Err(TryLockError::WouldBlock) => thread::sleep(Duration::from_millis(50)),
                }
            };
            let end = turn.and_then(|_turn| {
                self.show("copy", "");
                self.pass()
            });
            if !matches!(end, Err(Halt::Away)) {
                break end;
            }
            self.show("away", "硬盘不在，插回来就接着");
            let mut wait = Ok(());
            while wait.is_ok() && self.find().is_none() {
                wait = self.nap(Duration::from_secs(1))
            }
            if let Err(e) = wait {
                break Err(e);
            }
            self.show("wait", "");
        };
        let lost = matches!(end, Ok(())).then(|| lock(&self.now).bad.len());
        let kept = match end {
            // 一个不少，就没什么要说的了，从单子上去掉。
            Ok(()) if lock(&self.now).bad.is_empty() => {
                self.show("done", "");
                self.forget();
                Ok(())
            }
            Ok(()) => self.keep("done", ""),
            Err(Halt::Stop) => self.keep("stopped", ""),
            Err(Halt::Quit | Halt::Away) => {
                self.show("stopped", "");
                Ok(())
            }
            Err(Halt::Full) => {
                let free = archive::free_space(&self.library.0).unwrap_or(0);
                let mut now = lock(&self.now);
                (now.need, now.free) = (now.rest(), free);
                drop(now);
                self.keep("full", "磁盘放不下")
            }
            Err(Halt::Fail(why)) => self.keep("error", why),
        };
        if let Err(e) = kept {
            eprintln!("复制进度没存上：{e}")
        }
        if let (Some(lost), true) = (lost, self.plan.tell) {
            chat::placed(&self.desk, &self.id, &brief::placed(&self.plan, lost))
        }
    }
    // 素材库整个不在，多半是它那块硬盘拔了，当成换库，下次打开自己接着。
    fn moved(&self) -> Halt {
        let (root, id) = &self.library;
        if root.symlink_metadata().is_ok_and(|m| id_of(&m) == *id) {
            Halt::Fail("视频文件夹改名或移走了")
        } else {
            Halt::Quit
        }
    }
    fn open_base(&self) -> Result<Dir, Halt> {
        let dir = Dir::open(&self.base).ok();
        dir.filter(|d| d.id().1 == self.ino)
            .ok_or_else(|| self.moved())
    }
    fn pass(&self) -> Result<(), Halt> {
        let src = self.find().ok_or(Halt::Away)?;
        let base = self.open_base()?;
        let log = self.recover(&base).map_err(|e| fail(&e))?;
        let mut run = Run {
            job: self,
            clone: can_clone(&src, &self.library.0),
            src,
            base,
            log,
            known: (0..)
                .zip(&self.plan.items)
                .filter(|(_, x)| x.kind == Kind::Dir)
                .map(|(i, x)| (x.path.as_str(), i))
                .collect(),
            dirs: HashMap::new(),
            batch: vec![],
            heavy: 0,
            since: Instant::now(),
            late: vec![],
            moved: 0,
            busy: Duration::ZERO,
            calm: None,
        };
        let end = run.all();
        // 停下也好、拔盘也好，已经抄完的先收好。
        let kept = run.flush();
        end.and(kept)?;
        // 换名也落了盘，才能把记录删掉。
        run.settle()
    }
    // 上次断在记账和换名之间的，换名。别的临时文件没抄完，删掉重来。
    fn recover(&self, base: &Dir) -> io::Result<File> {
        let mut file = fs::OpenOptions::new();
        let file = file.append(true).create(true).mode(0o600);
        let mut file = file.open(self.dir.join("done.log"))?;
        // 上次最后一行可能只写了一半，换一行再接着写。
        file.write_all(b"\n")?;
        let log = self.log();
        let mut lost = vec![];
        let dirs: HashSet<&str> = self.plan.items.iter().map(|x| split(&x.path).0).collect();
        let mine = format!(".cutable-{}-", self.key);
        for at in dirs {
            // 先列全再改名，边列边改会漏。列不出来的也不能当成没有。
            let list = match fs::read_dir(self.base.join(at)).and_then(|r| r.collect()) {
                Ok(list) => list,
                Err(e) if matches!(e.raw_os_error(), Some(libc::ENOENT | libc::ENOTDIR)) => vec![],
                Err(e) => return Err(e),
            };
            for e in list as Vec<fs::DirEntry> {
                let name = e.file_name().to_string_lossy().into_owned();
                let i = name.strip_prefix(&mine).and_then(|s| s.strip_suffix(".part"));
                let Some(i) = i.and_then(|s| s.parse::<usize>().ok()) else {
                    continue;
                };
                let Ok(to) = open_dir(base.raw_fd(), at) else {
                    continue;
                };
                let known = log.get(&i).map(|x| x.0);
                let same = known.is_some() && look_at(&to, &name).ok().map(|m| m.st_ino) == known;
                let path = self.plan.items.get(i).map(|x| split(&x.path));
                if let (true, Some((dir, want))) = (same, path) {
                    if dir == at && publish(&to, &name, want).is_ok() {
                        continue;
                    }
                }
                remove(&to, &name);
                if known.is_some() {
                    writeln!(file, "x {i}")?;
                }
                lost.push(i)
            }
        }
        let mut now = lock(&self.now);
        now.done = vec![false; self.plan.items.len()];
        for i in log.keys().filter(|i| !lost.contains(i)) {
            now.done[*i] = true
        }
        self.tally(&mut now);
        Ok(file)
    }
}
fn fail(e: &io::Error) -> Halt {
    match e.raw_os_error() {
        Some(libc::ENOSPC | libc::EDQUOT) => Halt::Full,
        Some(libc::ENOTSUP) => Halt::Fail("素材库的磁盘不支持安全复制"),
        _ => {
            eprintln!("复制停了：{e}");
            Halt::Fail("放不进去")
        }
    }
}

// ---------- 只在认准的文件夹里动手 ----------

fn cvt(rc: i32) -> io::Result<i32> {
    check(rc).map(|_| rc)
}
fn open_at(dir: RawFd, name: &str, flags: i32) -> io::Result<File> {
    let name = cstr(name)?;
    let flags = flags | libc::O_CLOEXEC | libc::O_NONBLOCK;
    let fd = cvt(unsafe { libc::openat(dir, name.as_ptr(), flags, 0o600i32) })?;
    Ok(unsafe { File::from_raw_fd(fd) })
}
// 中间哪一层是快捷方式都不进去。
fn open_dir(base: RawFd, at: &str) -> io::Result<File> {
    let at = if at.is_empty() { "." } else { at };
    open_at(base, at, libc::O_DIRECTORY | libc::O_NOFOLLOW_ANY)
}
fn look_at(dir: &File, name: &str) -> io::Result<libc::stat> {
    let name = cstr(name)?;
    let mut s: libc::stat = unsafe { std::mem::zeroed() };
    let rc = unsafe {
        libc::fstatat(
            dir.as_raw_fd(),
            name.as_ptr(),
            &mut s,
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    cvt(rc).map(|_| s)
}
// 只用来删自己的临时文件。克隆过来还没解锁就断了的，先解锁。
fn remove(dir: &File, name: &str) {
    let Ok(c) = cstr(name) else { return };
    let gone = || check(unsafe { libc::unlinkat(dir.as_raw_fd(), c.as_ptr(), 0) });
    if gone().is_err_and(|e| e.raw_os_error() == Some(libc::EPERM)) {
        if let Ok(f) = open_at(dir.as_raw_fd(), name, libc::O_NOFOLLOW) {
            unsafe { libc::fchflags(f.as_raw_fd(), 0) };
            let _ = gone();
        }
    }
}
// 有同名就失败，不盖。
fn publish(dir: &File, from: &str, to: &str) -> io::Result<()> {
    let (from, to, fd) = (cstr(from)?, cstr(to)?, dir.as_raw_fd());
    check(unsafe { libc::renameatx_np(fd, from.as_ptr(), fd, to.as_ptr(), libc::RENAME_EXCL) })
}
// 整块盘一起落盘，比一个个文件来快得多。
fn settle(dir: RawFd) -> io::Result<()> {
    extern "C" {
        fn fsync_volume_np(fd: i32, flags: i32) -> i32;
    }
    check(unsafe { fsync_volume_np(dir, 3) })
}

struct Made {
    i: usize,
    line: String,
    counted: u64,
}
impl Made {
    fn new(i: usize, ino: u64, size: u64, sec: i64, nsec: i64, counted: u64) -> Self {
        let line = format!("{i} {ino} {size} {sec} {nsec}\n");
        Self { i, line, counted }
    }
}
struct Run<'a> {
    job: &'a Job,
    src: PathBuf,
    base: Dir,
    log: File,
    clone: bool,
    known: HashMap<&'a str, usize>, // 清单里的文件夹是第几个
    dirs: HashMap<String, Arc<File>>,
    batch: Vec<Made>, // 抄完了，还没落盘、没换名
    heavy: u64,
    since: Instant,
    late: Vec<usize>,
    moved: u64,
    busy: Duration,
    calm: Option<Instant>, // 上次出错，确认过盘还在的时候
}
impl Run<'_> {
    fn all(&mut self) -> Result<(), Halt> {
        let plan = &self.job.plan;
        let todo: Vec<usize> = {
            let now = lock(&self.job.now);
            (0..plan.items.len()).filter(|i| !now.done[*i]).collect()
        };
        self.room(reserve())?;
        // 各章的文件夹先建好，左边和首页马上看得到。
        for i in &todo {
            let x = &plan.items[*i];
            if x.kind == Kind::Dir && x.path.matches('/').count() < 2 && !x.path.contains(".v2") {
                self.one(*i, false)?
            }
        }
        let mut unit = usize::MAX;
        for i in todo {
            if plan.items[i].unit != unit {
                self.flush()?; // 一章抄完就能剪，不等后面的
                unit = plan.items[i].unit;
            }
            self.one(i, false)?
        }
        self.flush()?;
        for i in std::mem::take(&mut self.late) {
            self.one(i, true)?
        }
        Ok(())
    }
    // 要占的比剩下的多，就先停。克隆的不占。
    fn room(&self, spare: u64) -> Result<(), Halt> {
        if self.clone {
            return Ok(());
        }
        let need = lock(&self.job.now).rest();
        let free = archive::free_space(&self.job.library.0).map_err(|_| self.job.moved())?;
        if need > 0 && free < need.saturating_add(spare) {
            return Err(Halt::Full);
        }
        Ok(())
    }
    // 建过的不再建。抄完的那一章可能已经改了名，不能又冒出一个空的旧名字。
    fn dir(&mut self, at: &str) -> io::Result<Arc<File>> {
        if let Some(f) = self.dirs.get(at) {
            return Ok(f.clone());
        }
        let made = self.known.get(at);
        let made = made.is_some_and(|i| lock(&self.job.now).done[*i]);
        let f = if at.is_empty() {
            open_dir(self.base.raw_fd(), "")?
        } else {
            let (up, name) = split(at);
            let up = self.dir(up)?;
            let c = cstr(name)?;
            let new = || check(unsafe { libc::mkdirat(up.as_raw_fd(), c.as_ptr(), 0o755) });
            match if made { Ok(()) } else { new() } {
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                _ => (),
            }
            open_at(up.as_raw_fd(), name, libc::O_DIRECTORY | libc::O_NOFOLLOW)?
        };
        let f = Arc::new(f);
        self.dirs.insert(at.into(), f.clone());
        Ok(f)
    }
    fn bad(&self, i: usize, why: &str) {
        let x = &self.job.plan.items[i];
        let mut now = lock(&self.job.now);
        now.bad.push((x.source().into(), why.into()));
        if x.kind != Kind::Dir {
            now.units[x.unit].bad += 1
        }
    }
    fn uncount(&self, i: usize, n: u64) {
        lock(&self.job.now).units[self.job.plan.items[i].unit].bytes -= n
    }
    // 拔硬盘的那一下什么错都可能报，路径也可能还在。多看两秒，盘真的还在才算这个文件的事。
    fn steady(&mut self) -> Result<(), Halt> {
        let calm = |at: Instant| at.elapsed() < Duration::from_secs(10);
        for _ in 0..if self.calm.is_some_and(calm) { 1 } else { 20 } {
            self.here()?;
            if !self.job.alive(&self.src) {
                return Err(Halt::Away);
            }
            self.job.nap(Duration::from_millis(100))?
        }
        self.calm = Some(Instant::now());
        Ok(())
    }
    // 读原来的文件夹出错。
    fn unread(&mut self, i: usize, e: &io::Error) -> Result<(), Halt> {
        if !matches!(e.raw_os_error(), Some(libc::EACCES | libc::EPERM)) {
            self.steady()?
        }
        self.bad(i, reason(e));
        Ok(())
    }
    // 往素材库里写出错。
    fn unsaved(&mut self, i: usize, e: &io::Error) -> Result<(), Halt> {
        let why = match e.raw_os_error() {
            Some(libc::ENOSPC | libc::EDQUOT | libc::ENOTSUP) => return Err(fail(e)),
            Some(libc::EEXIST | libc::ENOTDIR | libc::ELOOP) => EXISTS,
            _ => "放不进去",
        };
        if e.raw_os_error() != Some(libc::EEXIST) {
            self.steady()?
        }
        self.bad(i, why);
        Ok(())
    }
    fn here(&self) -> Result<(), Halt> {
        let open = open_dir(self.base.raw_fd(), "").is_ok();
        if open && self.base.verify().is_ok() {
            return Ok(());
        }
        Err(self.job.moved())
    }
    // 盘已经没了的时候，系统也会说落盘成功。所以落完再看一眼盘还在不在。
    fn settle(&self) -> Result<(), Halt> {
        let done = settle(self.base.raw_fd());
        self.here()?;
        done.map_err(|e| fail(&e))
    }
    fn one(&mut self, i: usize, last: bool) -> Result<(), Halt> {
        self.job.halted()?;
        let x = &self.job.plan.items[i];
        if lock(&self.job.now).done[i] {
            return Ok(());
        }
        if x.kind == Kind::Dir {
            match self.dir(&x.path).and_then(|f| f.metadata()) {
                Ok(m) => {
                    let (sec, nsec) = (m.mtime(), m.mtime_nsec());
                    self.batch.push(Made::new(i, m.ino(), m.len(), sec, nsec, 0))
                }
                Err(e) => self.unsaved(i, &e)?,
            }
            return self.tidy();
        }
        let (at, name) = split(&x.path);
        let to = match self.dir(at) {
            Ok(to) => to,
            Err(e) => return self.unsaved(i, &e),
        };
        if look_at(&to, name).is_ok() {
            self.bad(i, EXISTS);
            return Ok(());
        }
        let part = self.job.part(i);
        let counted = if x.kind == Kind::Link {
            let made = cstr(&x.to).and_then(|link| {
                let part = cstr(&part)?;
                check(unsafe { libc::symlinkat(link.as_ptr(), to.as_raw_fd(), part.as_ptr()) })
            });
            if let Err(e) = made {
                return self.unsaved(i, &e);
            }
            0
        } else {
            match self.file(i, &to, &part, last) {
                Ok(Some(n)) => n,
                Ok(None) => return Ok(()),
                Err(e) => {
                    remove(&to, &part);
                    return Err(e);
                }
            }
        };
        match look_at(&to, &part) {
            Ok(s) => self.batch.push(Made::new(
                i,
                s.st_ino,
                s.st_size as u64,
                s.st_mtime,
                s.st_mtime_nsec,
                counted,
            )),
            Err(e) => {
                self.uncount(i, counted);
                return self.unsaved(i, &e);
            }
        }
        self.tidy()
    }
    // 攒够一批就收一次。文件夹也不能一直开着，系统给的个数有限。
    fn tidy(&mut self) -> Result<(), Halt> {
        if self.batch.is_empty() {
            self.since = Instant::now();
        }
        if self.heavy >= 512 << 20
            || self.batch.len() >= 2000
            || self.dirs.len() >= 64
            || self.since.elapsed() > Duration::from_secs(2)
        {
            self.flush()?
        }
        Ok(())
    }
    // 抄好的回 Some(算过的字节)。不带、晚点再看的回 None。
    fn file(&mut self, i: usize, to: &File, part: &str, last: bool) -> Result<Option<u64>, Halt> {
        let path = self.src.join(self.job.plan.items[i].source());
        let mut open = fs::OpenOptions::new();
        let open = open
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
        let started = Instant::now();
        let (mut from, before) = loop {
            let f = match open.open(&path).and_then(|f| Ok((f.metadata()?, f))) {
                Ok((m, f)) => (f, m),
                Err(e) => return self.unread(i, &e).map(|_| None),
            };
            if !f.1.is_file() {
                self.bad(i, "不是普通文件，没带");
                return Ok(None);
            }
            let changed = UNIX_EPOCH + Duration::new(f.1.mtime().max(0) as u64, f.1.mtime_nsec() as u32);
            // 相机时间不对时会是将来的日期，那种不等。
            let fresh = SystemTime::now()
                .duration_since(changed)
                .is_ok_and(|age| age < FRESH);
            if !fresh {
                break f;
            }
            if !last {
                self.late.push(i);
                return Ok(None);
            }
            if started.elapsed() > FRESH + Duration::from_secs(1) {
                self.bad(i, CHANGING);
                return Ok(None);
            }
            self.job.nap(Duration::from_millis(250))?
        };
        if before.st_flags() & DATALESS != 0 {
            self.bad(i, "还在 iCloud，没下载");
            return Ok(None);
        }
        let mut counted = 0;
        let mut cloned = false;
        if self.clone {
            let c = cstr(part).map_err(|e| fail(&e))?;
            // 2：不带原来的主人，和平时新建的一样。
            let rc = unsafe { libc::fclonefileat(from.as_raw_fd(), to.as_raw_fd(), c.as_ptr(), 2) };
            match check(rc) {
                Ok(()) => cloned = true,
                Err(e) if matches!(e.raw_os_error(), Some(libc::ENOTSUP | libc::EXDEV)) => {
                    self.clone = false
                }
                Err(e) => return self.unsaved(i, &e).map(|_| None),
            }
        }
        if !cloned {
            match self.copy(i, &mut from, to, part, &mut counted) {
                Ok(true) => (),
                Ok(false) => {
                    remove(to, part);
                    self.uncount(i, counted);
                    return Ok(None);
                }
                Err(e) => {
                    self.uncount(i, counted);
                    return Err(e);
                }
            }
        }
        let end = self.finish(i, &from, &before, to, part);
        if !matches!(end, Ok(true)) {
            remove(to, part);
            self.uncount(i, counted)
        }
        end.map(|ok| ok.then_some(counted))
    }
    // 抄完再对一遍：原来的没变，新的一样长。
    fn finish(
        &mut self,
        i: usize,
        from: &File,
        before: &fs::Metadata,
        to: &File,
        part: &str,
    ) -> Result<bool, Halt> {
        let locked = (libc::UF_IMMUTABLE | libc::UF_APPEND) as u32;
        // 原来上了锁，新的这份解开，不然以后改不了名也删不掉。
        let unlock = || {
            let f = open_at(to.as_raw_fd(), part, libc::O_NOFOLLOW)?;
            let flags = f.metadata()?.st_flags() & !locked;
            check(unsafe { libc::fchflags(f.as_raw_fd(), flags) })
        };
        if before.st_flags() & locked != 0 {
            if let Err(e) = unlock() {
                return self.unsaved(i, &e).map(|_| false);
            }
        }
        let size = match look_at(to, part) {
            Ok(m) => m.st_size as u64,
            Err(e) => return self.unsaved(i, &e).map(|_| false),
        };
        let now = match from.metadata() {
            Ok(m) => m,
            Err(e) => return self.unread(i, &e).map(|_| false),
        };
        let key = |m: &fs::Metadata| (m.len(), m.mtime(), m.mtime_nsec());
        if key(&now) != key(before) || size != before.len() {
            self.bad(i, CHANGING);
            return Ok(false);
        }
        Ok(true)
    }
    // 一块一块抄，随时能停。回 false 是这个文件不带了。
    fn copy(
        &mut self,
        i: usize,
        from: &mut File,
        to: &File,
        part: &str,
        counted: &mut u64,
    ) -> Result<bool, Halt> {
        self.room(reserve() / 5)?;
        let x = &self.job.plan.items[i];
        let flags = libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW;
        let mut out = match open_at(to.as_raw_fd(), part, flags) {
            Ok(f) => f,
            Err(e) => return self.unsaved(i, &e).map(|_| false),
        };
        // 几百 GB 走一遍系统缓存，会把别的都挤出去。
        for f in [&*from, &out] {
            unsafe { libc::fcntl(f.as_raw_fd(), libc::F_NOCACHE, 1) };
        }
        let mut buf = vec![0; 4 << 20];
        loop {
            self.job.halted()?;
            while hold().is_some_and(|n| lock(&self.job.now).bytes() >= n) {
                self.job.nap(Duration::from_millis(20))?
            }
            let start = Instant::now();
            let n = match from.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return self.unread(i, &e).map(|_| false),
            };
            if let Err(e) = out.write_all(&buf[..n]) {
                return self.unsaved(i, &e).map(|_| false);
            }
            self.moved += n as u64;
            self.heavy += n as u64;
            self.busy += start.elapsed();
            // 文件比列清单时大了，多出来的不算进度。
            let more = (n as u64).min(x.size - *counted);
            *counted += more;
            let mut now = lock(&self.job.now);
            now.units[x.unit].bytes += more;
            if self.busy.as_secs() >= 4 {
                now.left = Some((now.rest() as f64 / self.moved as f64 * self.busy.as_secs_f64()) as u64)
            }
        }
        if let Err(e) = copy_metadata(from, &out) {
            self.steady()?;
            eprintln!("复制文件信息失败：{}", e.msg);
            self.bad(i, "放不进去");
            return Ok(false);
        }
        Ok(true)
    }
    // 落盘、记账、换名，次序不能变：记了账的一定完整，没记账的一定是临时名。
    fn flush(&mut self) -> Result<(), Halt> {
        self.dirs.clear();
        self.since = Instant::now();
        self.heavy = 0;
        let batch = std::mem::take(&mut self.batch);
        if batch.is_empty() {
            return Ok(());
        }
        self.here()?;
        self.settle()?;
        let text: String = batch.iter().map(|m| m.line.as_str()).collect();
        self.log
            .write_all(text.as_bytes())
            .and_then(|_| self.log.sync_all())
            .map_err(|e| fail(&e))?;
        for m in batch {
            let x = &self.job.plan.items[m.i];
            if x.kind == Kind::Dir {
                lock(&self.job.now).done[m.i] = true;
                continue;
            }
            let (at, name) = split(&x.path);
            let part = self.job.part(m.i);
            let done = self.dir(at).and_then(|to| publish(&to, &part, name));
            if let Err(e) = done {
                // 盘没了的留着账，下次接着换名。盘还在，是真换不成，账也划掉。
                self.unsaved(m.i, &e)?;
                writeln!(self.log, "x {}", m.i).map_err(|e| fail(&e))?;
                if let Ok(to) = self.dir(at) {
                    remove(&to, &part)
                }
                self.uncount(m.i, m.counted);
                continue;
            }
            let mut now = lock(&self.job.now);
            now.done[m.i] = true;
            let u = &mut now.units[x.unit];
            u.done += 1;
            u.bytes += x.size - m.counted;
        }
        self.dirs.clear();
        Ok(())
    }
}

// ---------- 给页面用的 ----------

pub fn status(d: &Desk) -> V {
    let all = jobs(d);
    json!({"items":all.iter().map(|j| j.snapshot()).collect::<Vec<_>>()})
}
pub fn act(d: &Arc<Desk>, b: &V) -> Res<V> {
    if b["ticket"].is_string() {
        return create(d, strv(b, "ticket"));
    }
    let job = jobs(d).into_iter().find(|j| b["id"] == j.id);
    let job = job.ok_or_else(|| bad(404, "没有在复制的文件夹"))?;
    match strv(b, "action") {
        "stop" => {
            if job.running.load(Ordering::Acquire) {
                job.halt(STOP)?
            }
        }
        "go" => job.start()?,
        "clear" if job.is_done() => {
            job.forget();
            return Ok(json!({"ok":true}));
        }
        "clear" => return Err(bad(409, "还没复制完")),
        _ => return Err(bad(400, "操作不对")),
    }
    Ok(job.snapshot())
}
fn create(d: &Arc<Desk>, ticket: &str) -> Res<V> {
    if stopping() {
        return Err(bad(503, "正在退出"));
    }
    let plan = lock(&PLANS)
        .remove(ticket)
        .filter(|(at, desk, _)| at.elapsed() < Duration::from_secs(600) && *desk == d.instance)
        .map(|x| x.2)
        .ok_or_else(|| bad(409, "请重新拖入或选择"))?;
    let _view = chapters::view(d)?;
    let (need, free, _) = plan.room(d)?;
    if need > 0 && free < need + reserve() {
        return Err(bad(409, "磁盘放不下"));
    }
    let dir = store(d).join(Uuid::new_v4().to_string());
    fs::create_dir_all(&dir)?;
    let made = (|| {
        plan.save(&dir.join("plan.json"))?;
        let folder = free_name(d, &plan.name)?;
        let id = archive::api(d, "POST", "/api/new", &Q::new(), &json!({"folder":folder}))?;
        let ino = d.root.join(&folder).symlink_metadata()?.ino();
        let info = json!({"id":id["id"], "folder":folder, "ino":ino, "state":"copy"});
        save(&dir.join("state.json"), &info)?;
        Ok(info)
    })();
    let info = made.inspect_err(|_: &ErrMsg| {
        let _ = fs::remove_dir_all(&dir);
    })?;
    launch(d, dir, plan, &info)
}
fn launch(d: &Arc<Desk>, dir: PathBuf, plan: Plan, info: &V) -> Res<V> {
    let job = Arc::new(Job::new(d, dir, plan, info));
    job.tally(&mut lock(&job.now));
    lock(&JOBS).push(job.clone());
    job.start()?;
    Ok(json!({"id":job.id}))
}
// 打开素材库时，把上次没抄完的接上。
pub fn begin(d: &Arc<Desk>) {
    let Ok(all) = list(d) else { return };
    for e in fs::read_dir(store(d)).into_iter().flatten().flatten() {
        let dir = e.path();
        if !real_dir(&dir) || Uuid::parse_str(&e.file_name().to_string_lossy()).is_err() {
            continue;
        }
        // 还没点开始的，接着编排。
        if !dir.join("state.json").exists() && drafts::resume(d, &dir, &all) {
            continue;
        }
        let job = match Job::load(d, dir.clone()) {
            Ok(job) => Arc::new(job),
            // 还没登记就断了，视频库里没有它，什么都没抄。
            Err(_) if !dir.join("state.json").exists() => {
                let _ = fs::remove_dir_all(dir);
                continue;
            }
            Err(e) => {
                eprintln!("复制进度读不出来：{e}");
                continue;
            }
        };
        let mut all = all.as_array().into_iter().flatten();
        if !all.any(|v| v["id"] == job.id) {
            let _ = fs::remove_dir_all(dir);
            continue;
        }
        let waiting = lock(&job.now).state == "wait";
        lock(&JOBS).push(job.clone());
        if waiting {
            let _ = job.start();
        }
    }
}
pub fn leave(d: &Desk) {
    drafts::leave(d);
    for job in jobs(d) {
        let _ = job.halt(QUIT);
    }
    lock(&JOBS).retain(|j| j.instance != d.instance);
}
// 正在动硬盘的才算忙。等硬盘插回来的不算。
pub fn busy(d: &Desk) -> bool {
    jobs(d)
        .iter()
        .any(|j| j.running.load(Ordering::Acquire) && lock(&j.now).state != "away")
}
// 这个文件夹所在的那一章还没放好，先别动它。
pub fn pending(d: &Desk, dir: &Path) -> bool {
    jobs(d).iter().any(|job| {
        let Ok(at) = dir.strip_prefix(&job.base) else {
            return false;
        };
        let unit = match at.iter().next().map(|s| s.to_string_lossy()) {
            None => 0,
            Some(top) => match job.plan.units.iter().position(|u| *u == top) {
                Some(unit) => unit,
                None if job.plan.items.iter().any(|x| x.path == top) => 0,
                // 抄完以后改过名的，或者后来自己新建的。
                None => return false,
            },
        };
        let now = lock(&job.now);
        let u = &now.units[unit];
        now.state != "done" && u.done + u.bad < u.files
    })
}

// ---------- 抄到一半不要了 ----------

// 自己抄进来的：编号、大小、修改时间都对得上才算。按编号认，抄完以后改过名的也认得。
struct Mine {
    files: HashSet<(u64, u64, i64, i64)>,
    dirs: HashSet<u64>,
}
impl Job {
    // 整个文件夹都是自己抄进来、没被动过的，回 true，连文件夹一起收。不然只挑出自己的。
    fn gather(&self, at: &str, mine: &Mine, out: &mut Vec<PathBuf>) -> bool {
        let mut own = vec![];
        let mut all = true;
        for e in fs::read_dir(self.base.join(at)).into_iter().flatten().flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let path = join(at, &name);
            let Ok(m) = e.metadata() else {
                all = false;
                continue;
            };
            let ours = if m.is_dir() {
                let mut sub = vec![];
                let whole = self.gather(&path, mine, &mut sub) && mine.dirs.contains(&m.ino());
                own.extend(sub);
                whole
            } else {
                let key = (m.ino(), m.len(), m.mtime(), m.mtime_nsec());
                mine.files.contains(&key)
            };
            if ours {
                own.retain(|p: &PathBuf| !p.starts_with(e.path()));
                own.push(e.path())
            } else if name != ".DS_Store" {
                all = false
            }
        }
        out.extend(own);
        all
    }
    fn discard(&self) -> Res<()> {
        let base = self
            .open_base()
            .map_err(|_| bad(409, "视频文件夹改名或移走了"))?;
        self.recover(&base)?;
        let (dirs, files): (Vec<_>, Vec<_>) = self
            .log()
            .into_iter()
            .partition(|(i, _)| self.plan.items[*i].kind == Kind::Dir);
        let mine = Mine {
            files: files.into_iter().map(|x| x.1).collect(),
            dirs: dirs.into_iter().map(|x| x.1 .0).collect(),
        };
        let mut out = vec![];
        if self.gather("", &mine, &mut out) {
            out = vec![self.base.clone()]
        }
        // 单个的快捷方式直接去掉，不交给废纸篓，免得顺着它收走别的。
        let link = |p: &PathBuf| p.symlink_metadata().is_ok_and(|m| m.is_symlink());
        for p in out.iter().filter(|p| link(p)) {
            fs::remove_file(p)?
        }
        out.retain(|p| p.symlink_metadata().is_ok());
        for list in out.chunks(100) {
            let mut args = vec!["-s"];
            args.extend(list.iter().filter_map(|p| p.to_str()));
            run("trash", &args, &self.library.0, 600)?;
        }
        if out.iter().any(|p| p.symlink_metadata().is_ok()) {
            return Err(bad(500, "没能移到废纸篓，请检查权限"));
        }
        Ok(())
    }
}
// 从视频库删掉以后。没抄完的把自己抄进来的收走，抄完的和平时一样留着。
pub fn removed(d: &Arc<Desk>, ids: &V) -> V {
    let mut out = json!({});
    for id in ids.as_array().into_iter().flatten().filter_map(V::as_str) {
        if let Some(how) = drafts::drop_out(d, id) {
            out[id] = json!(how)
        }
    }
    for job in jobs(d) {
        let mut ids = ids.as_array().into_iter().flatten();
        if !ids.any(|id| *id == job.id) {
            continue;
        }
        // 停下来再看一次，可能刚好抄完了。
        let halted = if job.is_done() { Ok(()) } else { job.halt(QUIT) };
        if !job.is_done() {
            let gone = halted.and_then(|_| {
                // 收的时候也算在忙，不让退出、换库。
                job.running.store(true, Ordering::Release);
                let gone = job.discard();
                job.running.store(false, Ordering::Release);
                gone
            });
            if let Err(e) = &gone {
                eprintln!("没抄完的没收走：{e}")
            } else {
                let _ = archive::forget(d, &job.id);
            }
            out[&job.id] = json!(if gone.is_ok() { "trashed" } else { "left" });
        }
        job.forget()
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn temp() -> Temp {
        let p = env::temp_dir().canonicalize().unwrap();
        let p = p.join(format!("cutable-folders-{}", Uuid::new_v4()));
        fs::create_dir(&p).unwrap();
        Temp(p)
    }
    fn put(p: &Path, text: &str) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
        let old = SystemTime::now() - Duration::from_secs(3600);
        File::open(p).unwrap().set_modified(old).unwrap();
    }

    #[test]
    fn links_that_leave_the_folder() {
        for (dir, to, ok) in [
            ("", "a.mp4", true),
            ("1-a/原片", "../b.mp4", true),
            ("1-a/原片", "../../b.mp4", true),
            ("1-a/原片", "../../../b.mp4", false),
            ("", "../b", false),
            ("a", "x/../../../b", false),
            ("a", "/etc/hosts", false),
        ] {
            assert_eq!(stays_inside(dir, Path::new(to)), ok, "{dir} {to}");
        }
    }

    #[test]
    fn tells_video_from_library() {
        let t = temp();
        for (i, (files, want)) in [
            (vec!["原片/a.mp4"], Shape::Video),
            (vec![".v2/a"], Shape::Video),
            (vec!["剪辑工程/.v2/a"], Shape::Video),
            (vec!["1-片头/原片/a.mp4", "2-正片/原片/b.mp4"], Shape::Video),
            (vec!["1-片头/剪辑工程/.v2/a"], Shape::Video),
            (vec!["片头/剪辑工程/.v2/a"], Shape::Video),
            (vec!["工作台/a"], Shape::Library),
            (vec!["12-18 片名/原片/a.mp4"], Shape::Library),
            (vec!["12-18 片名/1-片头/原片/a.mp4"], Shape::Library),
            (vec!["京都/原片/a.mp4", "大阪/原片/a.mp4"], Shape::Library),
            (vec!["12-18 照片/a.jpg"], Shape::Unknown),
            (vec!["a.mp4", "b/c.mp4"], Shape::Unknown),
            (vec!["1-片头/a.mp4"], Shape::Unknown),
        ]
        .into_iter()
        .enumerate()
        {
            let dir = t.0.join(i.to_string());
            for f in &files {
                put(&dir.join(f), "x")
            }
            assert_eq!(shape(&dir), want, "{files:?}");
        }
    }

    // 断电可能停在每一步：抄了一半、抄完没记账、记了账没换名、换了名，还有账只写了半行。
    #[test]
    fn picks_up_wherever_the_power_went() {
        let t = temp();
        let src = t.0.join("源");
        for n in 0..8 {
            put(&src.join(format!("原片/{n}.mp4")), &format!("正片 {n}"))
        }
        let root = t.0.join("库");
        let base = root.join("源");
        fs::create_dir_all(&base).unwrap();
        let d = Arc::new(Desk::new(root, t.0.join("videos.json"), t.0.join("cache")));
        let dir = store(&d).join(Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).unwrap();
        let plan = Plan::read(&src).unwrap();
        plan.save(&dir.join("plan.json")).unwrap();
        let ino = base.metadata().unwrap().ino();
        let info = json!({"id":"a","folder":"源","ino":ino,"state":"copy"});
        save(&dir.join("state.json"), &info).unwrap();

        let job = Job::load(&d, dir.clone()).unwrap();
        let find = |n: usize| {
            let path = format!("原片/{n}.mp4");
            job.plan.items.iter().position(|x| x.path == path).unwrap()
        };
        let to = base.join("原片");
        fs::create_dir(&to).unwrap();
        let line = |i: usize, p: &Path| {
            let m = p.metadata().unwrap();
            let (sec, nsec) = (m.mtime(), m.mtime_nsec());
            Made::new(i, m.ino(), m.len(), sec, nsec, 0).line
        };
        let mut log = String::new();
        // 0：抄了一半，还带着原来的锁。1：抄完了，没记账。
        let part = to.join(job.part(find(0)));
        put(&part, "正");
        let locked = File::open(&part).unwrap();
        let flags = libc::UF_IMMUTABLE as u32;
        assert_eq!(unsafe { libc::fchflags(locked.as_raw_fd(), flags) }, 0);
        put(&to.join(job.part(find(1))), "正片 1");
        // 2：记了账，没换名。
        let part = to.join(job.part(find(2)));
        put(&part, "正片 2");
        log += &line(find(2), &part);
        let kept = part.metadata().unwrap().ino();
        // 3：都好了。4：好了以后被人挪走，不能又冒出来。
        for n in [3, 4] {
            let p = to.join(format!("{n}.mp4"));
            put(&p, &format!("正片 {n}"));
            log += &line(find(n), &p);
        }
        fs::rename(to.join("4.mp4"), t.0.join("挪走.mp4")).unwrap();
        // 5：记了账，换名前被别人占了名字。
        let part = to.join(job.part(find(5)));
        put(&part, "正片 5");
        log += &line(find(5), &part);
        put(&to.join("5.mp4"), "别人的");
        // 别的任务的临时文件不归它管。
        let other = to.join(format!(".cutable-{}-0.part", Uuid::new_v4()));
        put(&other, "别的");
        // 最后一行只写了一半，正好像是第 1 个。
        log += "1";
        fs::write(dir.join("done.log"), log).unwrap();

        let job = Job::load(&d, dir.clone()).unwrap();
        assert!(job.pass().is_ok());
        for n in [0, 1, 2, 3, 6, 7] {
            let text = fs::read_to_string(to.join(format!("{n}.mp4"))).unwrap();
            assert_eq!(text, format!("正片 {n}"));
        }
        assert_eq!(to.join("2.mp4").metadata().unwrap().ino(), kept);
        assert!(!to.join("4.mp4").exists());
        assert_eq!(fs::read_to_string(to.join("5.mp4")).unwrap(), "别人的");
        let left = |p: &Path| {
            let all = fs::read_dir(p).unwrap().flatten();
            all.filter(|e| e.file_name().to_string_lossy().ends_with(".part"))
                .count()
        };
        assert_eq!(left(&to), 1);
        assert!(other.exists());
        {
            let now = lock(&job.now);
            assert_eq!(now.bad, [("原片/5.mp4".into(), EXISTS.into())]);
            assert_eq!(now.done.iter().filter(|x| !**x).count(), 1);
        }
        // 抄完的那一章改了名，再接着抄也不会冒出一个空的旧名字。
        fs::rename(&to, base.join("改名")).unwrap();
        let job = Job::load(&d, dir).unwrap();
        assert!(job.pass().is_ok());
        assert!(!to.exists());
        assert_eq!(lock(&job.now).bad.len(), 1);
        for n in 0..8 {
            let text = fs::read_to_string(src.join(format!("原片/{n}.mp4"))).unwrap();
            assert_eq!(text, format!("正片 {n}"));
        }
        assert_eq!(fs::read_dir(src.join("原片")).unwrap().count(), 8);
    }
}
