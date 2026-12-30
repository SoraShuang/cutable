// 「对话」：每章一条，直接用本机的 Claude Code、Codex CLI。
// 每一轮一个进程，接着上次的会话。话、口令、代理地址都不写进日志。
mod brief;
mod reports;
mod steps;
mod tools;
mod tree;
pub use tools::{mcp, permit};
use tree::Source;
mod cli;
mod drive;
mod pics;
mod procs;
use crate::*;
use axum::response::Response;
use drive::{End, Fail, Host, Msg, Word};
pub use pics::MAX as PICTURE;
use procs::Family;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{channel, Receiver, Sender},
        Condvar, MutexGuard,
    },
    thread,
};

// ---------- 口令 ----------
// 每次启动随机一个，窗口脚本交给页面。没有它，谁也叫不动全权限的 Agent。
pub fn secret() -> &'static str {
    static KEY: OnceLock<String> = OnceLock::new();
    KEY.get_or_init(|| {
        is_test()
            .then(|| env::var("DESK_CHAT_KEY").ok().filter(|k| !k.is_empty()))
            .flatten()
            .unwrap_or_else(|| format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple()))
    })
}
pub fn owns(path: &str) -> bool {
    path == "/api/chat" || path.starts_with("/api/chat/")
}
pub fn allowed(key: &str) -> bool {
    hex_digest(key) == hex_digest(secret())
}

// ---------- 共用的状态 ----------
// 启动、停止、退出和清理都按「一条对话」算。章节、主对话、帮手各跑各的。
type Key = (PathBuf, String); // 哪个库的记录，哪一条对话
struct Round {
    place: Place,
    desk: Arc<Desk>,
    token: Mutex<String>, // 只留摘要，每次起 CLI 都换
    serial: Uuid,
    depth: std::sync::atomic::AtomicUsize,
    blocked: Mutex<HashSet<u64>>, // 用户在这一轮中途停掉的章，等 TA 再说话才能重派
    files: Mutex<steps::Files>,
    video: u64, // 在动哪支视频、哪一章，改名和删除前要看
    chapter: u64,
    agent: &'static str,
    model: String,
    tx: Sender<Msg>,
    stop: AtomicBool,
    cascade: AtomicBool,
    closed: AtomicBool, // 正在收尾，新来的话不再递给这个进程
    held: Mutex<Vec<V>>,
    tries: Mutex<HashMap<String, u8>>, // 每句自动递过几次
    folder: Option<Arc<folders::Draft>>, // 在编排这个文件夹，只能看和交方案
    quiet: AtomicBool,                   // 说不成就算了，不留下报错
}
#[derive(Default)]
struct Link {
    agents: HashMap<&'static str, cli::Agent>,
    last: V,
    checking: bool,
    checked: Option<Instant>,
    signing: HashMap<&'static str, Arc<AtomicBool>>, // 正在等人登录；值是取消
    out: HashMap<&'static str, Instant>,             // 刚因为没登录失败过
}
#[derive(Default)]
struct State {
    wakes: HashMap<Key, tree::Batch>,
    logged: HashSet<Key>,
    books: HashMap<PathBuf, V>,
    unsaved_recovery: HashSet<PathBuf>,
    rounds: HashMap<Key, Arc<Round>>,
    places: HashMap<(Uuid, String, String), PathBuf>,
    procs: serde_json::Map<String, V>, // 正在跑的进程，落盘
    link: Link,
    swept: bool,         // 上次异常退出留下的进程已经停干净
    broken: bool,        // 上次的名单读不懂，不知道还有谁在剪
    left: HashSet<Uuid>, // 已经换走的素材库，不再收它的话
}
static STATE: OnceLock<Mutex<State>> = OnceLock::new();
static CHANGED: Condvar = Condvar::new();
fn lock() -> MutexGuard<'static, State> {
    STATE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
fn wait(st: MutexGuard<'static, State>, limit: Duration) -> MutexGuard<'static, State> {
    CHANGED
        .wait_timeout(st, limit)
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .0
}
fn procs_file() -> PathBuf {
    library::support().join("chat-procs.json")
}
fn link_file() -> PathBuf {
    library::support().join("chat-agents.json")
}
fn store(file: &Path, v: &V) -> bool {
    let saved = fs::create_dir_all(file.parent().unwrap()).map_err(Into::into);
    let saved = saved.and_then(|_| save(file, v));
    if let Err(e) = &saved {
        eprintln!("对话记录没存上：{e}")
    }
    saved.is_ok()
}
fn store_procs(st: &State) -> bool {
    store(&procs_file(), &V::Object(st.procs.clone()))
}

// ---------- 打开和退出 ----------
// 上次留下的名单。文件在、却读不懂，就不知道还有谁在剪，返回 None，文件留着。
// 比这次开机还早的不用看，那时的进程不可能还在。
fn leftovers() -> Option<Vec<Family>> {
    let file = procs_file();
    let old = match file.symlink_metadata() {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Some(vec![]),
        m => m.and_then(|m| m.modified()).ok()?,
    };
    if procs::booted().is_some_and(|b| old < b) {
        return Some(vec![]);
    }
    let v = read_json(&file).ok()?;
    v.as_object()?.values().map(Family::load).collect()
}
// 打开时先停掉上次留下的，再放行。两个 Agent 不能同时改一个工程。
pub fn begin(d: Option<&Desk>, port: u16, setup: Arc<setup::Setup>) {
    tools::configure(port, setup);
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        load_link(&mut lock());
        recheck();
        let here = d.and_then(|d| Some(d.data.parent()?.to_path_buf()));
        thread::spawn(|| pics::tidy(here, lock));
        thread::spawn(|| {
            let mut left = loop {
                let old = leftovers();
                lock().broken = old.is_none();
                CHANGED.notify_all();
                if let Some(l) = old {
                    break l;
                }
                if stopping() {
                    return;
                }
                thread::sleep(Duration::from_secs(1))
            };
            loop {
                left.retain_mut(|f| !f.stop(Duration::from_secs(3)));
                if left.is_empty() || stopping() {
                    break;
                }
                thread::sleep(Duration::from_secs(1))
            }
            let mut st = lock();
            if left.is_empty() {
                store_procs(&st);
                st.swept = true;
            }
            CHANGED.notify_all();
        });
    });
}
// 正在退出：不再收新的话。和全局的 STOP 分开，收尾时还要用 git 看有没有新版本。
static QUIT: AtomicBool = AtomicBool::new(false);
fn stopping() -> bool {
    QUIT.load(Ordering::Acquire)
}
pub fn busy() -> bool {
    let st = lock();
    !st.rounds.is_empty() || !st.wakes.is_empty() || !st.link.signing.is_empty()
}
pub fn editing() -> bool {
    lock().rounds.values().any(|r| r.place.kind() == "chapter")
}
pub fn cutting() -> bool {
    let st = lock();
    !st.rounds.is_empty() || !st.wakes.is_empty()
}
// 要换素材库了。还有在剪的就不让换；让换的话，原来那个库从这一刻起不再收话。
pub fn leave(d: &Desk) -> Res<()> {
    let mut st = lock();
    if !st.rounds.is_empty() || !st.wakes.is_empty() {
        return Err(bad(409, "正在剪，停下再换"));
    }
    st.left.insert(d.instance);
    Ok(())
}
// 没换成，还用原来那个。
pub fn stay(d: &Desk) {
    lock().left.remove(&d.instance);
}
// 退出：叫所有还在剪的停下。停干净没有，看 busy()。
pub fn quit() {
    let mut st = lock();
    st.wakes.clear();
    QUIT.store(true, Ordering::Release);
    for r in st.rounds.values() {
        r.stop.store(true, Ordering::Release);
        let _ = r.tx.send(Msg::Stop);
    }
    for c in st.link.signing.values() {
        c.store(true, Ordering::Release)
    }
}

// ---------- 有哪些 Agent ----------
fn load_link(st: &mut State) {
    let v = read_json(&link_file()).unwrap_or_default();
    for kind in cli::KINDS {
        let a = &v["agents"][kind];
        let st_now = match strv(a, "st") {
            "ready" if a["models"].is_array() => "ready",
            "login" => "login",
            "missing" => "missing",
            _ => continue,
        };
        let bin = a["bin"].as_str().map(PathBuf::from);
        if st_now != "missing" && !bin.as_ref().is_some_and(|b| usable(b)) {
            continue;
        }
        st.link.agents.insert(
            kind,
            cli::Agent {
                bin,
                version: a["version"].as_str().map(Into::into),
                st: st_now,
                plan: a["plan"].as_str().map(Into::into),
                models: a["models"].clone(),
                fast: a["fast"].as_bool(),
            },
        );
    }
    if v["last"].is_object() {
        st.link.last = v["last"].clone()
    }
}
fn usable(bin: &Path) -> bool {
    executable(bin) && (!is_test() || bin.starts_with(library::home()))
}
fn save_link(st: &State) {
    let agents: serde_json::Map<String, V> = st
        .link
        .agents
        .iter()
        .map(|(k, a)| {
            let v = json!({"st":a.st,"bin":a.bin,"version":a.version,"plan":a.plan,"models":a.models,"fast":a.fast});
            (k.to_string(), v)
        })
        .collect();
    store(&link_file(), &json!({"agents":agents,"last":st.link.last}));
}
// 在后台重新查一遍，变了才更新。页面从来不等它。
fn recheck() {
    let mut st = lock();
    if st.link.checking || stopping() {
        return;
    }
    st.link.checking = true;
    let before = st.link.agents.clone();
    drop(st);
    thread::spawn(move || {
        let jobs = cli::KINDS.map(|k| {
            let old = before.get(k).cloned();
            (k, thread::spawn(move || cli::check(k, old.as_ref())))
        });
        let found = jobs.map(|(k, j)| (k, j.join().ok().flatten()));
        let mut st = lock();
        for (kind, now) in found {
            learn(&mut st, kind, now)
        }
        st.link.checking = false;
        st.link.checked = Some(Instant::now());
        if st.link.agents != before {
            save_link(&st)
        }
        CHANGED.notify_all();
    });
}
fn learn(st: &mut State, kind: &'static str, now: Option<cli::Agent>) {
    let Some(mut now) = now else { return };
    // 刚因为没登录失败过，它自己却说登录着：先信失败的那次。
    if now.st == "login" {
        st.link.out.remove(kind); // 它自己也说没登录，下回说登录了就是真的
    }
    let out = st.link.out.get(kind);
    if out.is_some_and(|t| t.elapsed() < Duration::from_secs(60)) && now.st == "ready" {
        now.st = "login";
        now.plan = None
    }
    st.link.agents.insert(kind, now);
}
fn link_view(st: &State) -> V {
    let l = &st.link;
    let mut agents = vec![];
    for (kind, name, icon) in [("claude", "Claude", "claude"), ("codex", "Codex", "gpt")] {
        let a = l.agents.get(kind);
        let mut now = a.map_or("missing", |a| a.st);
        if now != "missing" && l.signing.contains_key(kind) {
            now = "signing"
        }
        let mut v = json!({"id":kind,"name":name,"icon":icon,"st":now});
        if let Some(n) = a.and_then(|a| a.version.as_ref()) {
            v["version"] = json!(n)
        }
        if now == "ready" {
            let a = a.unwrap();
            v["models"] = a.models.clone();
            if let Some(name) = &a.plan {
                v["plan"] = json!(name)
            }
            if let Some(on) = a.fast {
                v["fast"] = json!(on)
            }
        }
        agents.push(v)
    }
    let has = |s: &str| agents.iter().any(|a| a["st"] == s);
    let state = if has("ready") {
        "ready"
    } else if has("login") || has("signing") {
        "login"
    } else if l.agents.len() < cli::KINDS.len() && l.checked.is_none() {
        "checking"
    } else {
        "missing"
    };
    json!({"state":state,"agents":agents,"lead":tools::lead(&agents),"last":if l.last.is_null(){V::Null}else{l.last.clone()}})
}
fn link(m: &str, b: &V) -> Res<V> {
    if m == "GET" {
        let st = lock();
        let age = st.link.checked.map(|t| t.elapsed().as_secs_f32());
        // 等着登录的时候勤快点，平时十分钟看一次。
        let l = &st.link.agents;
        let waiting = l.len() < cli::KINDS.len() || l.values().any(|a| a.st == "login");
        let old = age.is_some_and(|s| s > if waiting { 2.5 } else { 600. });
        let v = link_view(&st);
        drop(st);
        if old {
            recheck()
        }
        return Ok(v);
    }
    let kind = kind_of(strv(b, "agent"))?;
    match strv(b, "action") {
        "login" => sign_in(kind)?,
        "cancel" => {
            let mut st = lock();
            if let Some(c) = st.link.signing.get(kind).cloned() {
                c.store(true, Ordering::Release);
                let end = Instant::now() + Duration::from_secs(5);
                while st.link.signing.contains_key(kind) && Instant::now() < end {
                    st = wait(st, Duration::from_millis(200))
                }
            }
        }
        _ => return Err(bad(400, "操作不对")),
    }
    Ok(link_view(&lock()))
}
fn kind_of(s: &str) -> Res<&'static str> {
    cli::KINDS
        .into_iter()
        .find(|k| *k == s)
        .ok_or_else(|| bad(400, "没有这个 Agent"))
}
fn sign_in(kind: &'static str) -> Res<()> {
    let mut st = lock();
    if stopping() {
        return Err(bad(503, "正在退出"));
    }
    if st.link.signing.contains_key(kind) {
        return Ok(());
    }
    let bin = st.link.agents.get(kind).and_then(|a| a.bin.clone());
    let bin = bin.ok_or_else(|| bad(404, "没有装这个 Agent"))?;
    let cancel = Arc::new(AtomicBool::new(false));
    st.link.signing.insert(kind, cancel.clone());
    drop(st);
    let started = cli::login(kind, &bin);
    let (mut child, mut family) = match started {
        Ok(x) => x,
        Err(e) => {
            lock().link.signing.remove(kind);
            return Err(e);
        }
    };
    thread::spawn(move || {
        let end = Instant::now() + Duration::from_secs(600);
        let mut ok = false;
        while !cancel.load(Ordering::Acquire) && Instant::now() < end {
            if let Ok(Some(s)) = child.try_wait() {
                ok = s.success();
                break;
            }
            family.look();
            thread::sleep(Duration::from_millis(100))
        }
        family.end(&mut child, Duration::from_secs(1));
        let now = if ok {
            lock().link.out.remove(kind);
            let old = lock().link.agents.get(kind).cloned();
            cli::check(kind, old.as_ref())
        } else {
            None
        };
        let mut st = lock();
        learn(&mut st, kind, now);
        st.link.signing.remove(kind);
        save_link(&st);
        CHANGED.notify_all();
    });
    Ok(())
}

// ---------- 记录 ----------
fn book_file(d: &Desk) -> PathBuf {
    d.data.with_file_name("chats.json")
}
fn book<'a>(st: &'a mut State, file: &Path) -> Res<&'a mut V> {
    if !st.books.contains_key(file) {
        let broken = |_| bad(500, "对话记录读不出来，没有改动");
        let mut v = if file.try_exists()? {
            read_json(file).map_err(broken)?
        } else {
            json!({"version":1,"chats":[]})
        };
        if v["version"] != 1 {
            return Err(bad(500, "对话记录是新版 CuTable 存的，没有改动"));
        }
        let rooms = v["chats"].as_array_mut().ok_or(()).map_err(broken2)?;
        let mut ids = HashSet::new();
        let mut unique = HashSet::new();
        for room in rooms.iter() {
            if !tree::valid(room)
                || !ids.insert(strv(room, "id").to_string())
                || (room["kind"] != "helper"
                    && !unique.insert((
                        room["video"].as_u64(),
                        room["chapter"].as_u64(),
                        strv(room, "kind").to_owned(),
                    )))
            {
                return Err(broken2(()));
            }
        }
        if reports::interrupted(file, rooms) && save(file, &v).is_err() {
            // 记录能读就先显示。保留恢复后的副本，等能写了再存。
            st.unsaved_recovery.insert(file.into());
        }
        st.books.insert(file.into(), v);
    }
    Ok(st.books.get_mut(file).unwrap())
}
fn broken2(_: ()) -> ErrMsg {
    bad(500, "对话记录读不出来，没有改动")
}
fn msgs(room: &mut V) -> &mut Vec<V> {
    if !room["msgs"].is_array() {
        room["msgs"] = json!([])
    }
    room["msgs"].as_array_mut().unwrap()
}
fn sending(room: &V) -> impl Iterator<Item = &V> {
    let list = room["msgs"].as_array().into_iter().flatten();
    list.filter(|m| m["status"] == "sending")
}

fn write(st: &mut State, key: &Key) -> Res<()> {
    // 换 Agent 时需要整段对话。步骤另按每轮限量，页面仍只取最近 200 条。
    st.logged.remove(key);
    save(&key.0, book(st, &key.0)?)?;
    st.unsaved_recovery.remove(&key.0);
    Ok(())
}
// 只在读取入口补存，不在发送过程中把还可能回滚的消息写进去。
fn retry_recovery(st: &mut State, file: &Path) {
    if st.unsaved_recovery.contains(file) && save(file, &st.books[file]).is_ok() {
        st.unsaved_recovery.remove(file);
    }
}
fn chats(v: &V) -> impl Iterator<Item = &V> {
    v["chats"].as_array().into_iter().flatten()
}
fn room<'a>(st: &'a mut State, key: &Key) -> Res<&'a mut V> {
    let list = book(st, &key.0)?["chats"].as_array_mut().unwrap();
    list.iter_mut()
        .find(|c| c["id"] == key.1)
        .ok_or_else(|| bad(404, "没有这条对话"))
}
// 改一章的记录并存盘。跑到一半存不上时只提一句，不停它。
fn change(key: &Key, f: impl FnOnce(&mut V)) {
    let mut st = lock();
    match room(&mut st, key) {
        Ok(room) => f(room),
        Err(_) => return,
    }
    if let Err(e) = write(&mut st, key) {
        eprintln!("对话记录没存上：{e}")
    }
}

// ---------- 哪一章 ----------
#[derive(Clone)]
struct Place {
    id: String,       // 视频在档案里的 id
    selector: String, // 空串为章，main 为整支，其余为帮手编号
    file: PathBuf,
    video: u64,
    chapter: u64,
    dir: PathBuf,
    root: bool,
}
fn ino(p: &Path) -> Option<u64> {
    p.symlink_metadata()
        .ok()
        .filter(|m| m.is_dir())
        .map(|m| m.ino())
}
// 按目录编号认视频和章节，改名以后还是它。
fn identity(dir: &Path, root: bool) -> Option<(u64, u64)> {
    let base = if root { dir } else { dir.parent()? };
    Some((ino(base)?, ino(dir)?))
}
impl Place {
    // 这一章自己的那条对话。还没聊过就没有。
    fn chat(&self, st: &mut State) -> Res<Option<Key>> {
        let v = book(st, &self.file)?;
        let mut all = chats(v);
        let mine = all.find(|c| {
            c["kind"] == self.kind()
                && c["video"] == self.video
                && c["chapter"].as_u64().unwrap_or(0) == self.chapter
                && (self.kind() != "helper" || c["id"] == self.selector)
        });
        Ok(mine.map(|c| (self.file.clone(), strv(c, "id").to_owned())))
    }
}
fn place(d: &Arc<Desk>, id: &str, unit: &str) -> Res<Place> {
    if id.is_empty() || unit.is_empty() {
        return Err(bad(400, "没说是哪一章"));
    }
    // 页面剪着的时候一直在问。这里不能占着章节锁，不然改别的章名会偶尔被拒。
    let at = (d.instance, id.to_owned(), unit.to_owned());
    let hit = lock().places.get(&at).cloned();
    let dir = match hit.filter(|p| ino(p).is_some()) {
        Some(p) => p,
        None => {
            drop(chapters::view(d)?); // 正在改名就等它改完
            let p = archive::unit_dir(d, id, unit)?;
            lock().places.insert(at, p.clone());
            p
        }
    };
    let root = unit == ".";
    let (video, chapter) = identity(&dir, root).ok_or_else(|| bad(404, "找不到这个目录"))?;
    let file = book_file(d);
    Ok(Place {
        id: id.into(),
        selector: String::new(),
        file,
        video,
        chapter,
        dir,
        root,
    })
}
// 改名、调顺序之后，认过的章节跟着换名字。
pub fn moved(d: &Desk, changes: &[(PathBuf, PathBuf)]) {
    let mut st = lock();
    let old = std::mem::take(&mut st.places);
    for ((instance, id, unit), dir) in old {
        let to = changes
            .iter()
            .find(|c| instance == d.instance && c.0 == dir);
        let Some((_, to)) = to else {
            st.places.insert((instance, id, unit), dir);
            continue;
        };
        let name = to.file_name().unwrap_or_default().to_string_lossy();
        st.places
            .insert((instance, id, name.into_owned()), to.clone());
    }
}
pub fn running(d: &Desk, dir: &Path, root: bool) -> bool {
    let (file, at) = (book_file(d), identity(dir, root));
    let st = lock();
    st.rounds
        .iter()
        .any(|(k, r)| k.0 == file && Some((r.video, r.chapter)) == at)
        || st
            .wakes
            .values()
            .any(|b| b.place.file == file && Some((b.place.video, b.place.chapter)) == at)
}
pub fn running_in(d: &Desk, base: &Path, include_main: bool) -> bool {
    let (file, at) = (book_file(d), ino(base));
    let st = lock();
    st.rounds.iter().any(|(k, r)| {
        k.0 == file && (include_main || r.place.kind() != "main") && Some(r.video) == at
    }) || st.wakes.values().any(|b| {
        b.place.file == file
            && (include_main || b.place.kind() == "chapter")
            && Some(b.place.video) == at
    })
}

// ---------- 版本 ----------
type Versions = Vec<(String, String)>;
fn projects(dir: &Path, root: bool) -> Vec<(String, PathBuf)> {
    let has = |p: &Path| ino(&p.join(".v2")).is_some();
    if has(dir) {
        return vec![(String::new(), dir.into())];
    }
    let Ok(list) = fs::read_dir(dir) else {
        return vec![];
    };
    list.flatten()
        .filter_map(|e| Some((e.file_name().into_string().ok()?, e.path())))
        .filter(|(n, p)| {
            !n.starts_with('.')
                && !matches!(n.as_str(), "原片" | "素材")
                && (!root || archive::project_name(n))
                && ino(p).is_some()
                && has(p)
        })
        .collect()
}
fn snapshot(dir: &Path, root: bool) -> V {
    let list = projects(dir, root).into_iter().map(|(sub, p)| {
        let saved = versions::saved(&p).ok();
        (sub, json!(saved))
    });
    V::Object(list.collect())
}
// 每个工程比 base 里多出来的版本，新的在前。
fn added(dir: &Path, root: bool, base: &V) -> Vec<(String, PathBuf, Versions)> {
    let more = |(sub, p): (String, PathBuf)| {
        let old: Versions = match base.get(&sub) {
            None => vec![],
            // 动手前没读出来的，说不准
            Some(v) => serde_json::from_value(v.clone()).ok()?,
        };
        let mut now = versions::saved(&p).ok()?;
        if old.contains(now.first()?) {
            return None;
        }
        now.retain(|v| !old.contains(v));
        Some((sub, p, now))
    };
    projects(dir, root).into_iter().filter_map(more).collect()
}
// 比动手前新的最后一版。
fn newest(dir: &Path, root: bool, base: &V) -> Option<V> {
    let mut best: Option<(f64, V)> = None;
    for (sub, p, more) in added(dir, root, base) {
        let at = versions::saved_at(&p, &more[0]);
        if best.as_ref().is_none_or(|b| at >= b.0) {
            best = Some((at, json!({"v":more[0].0,"sub":sub})))
        }
    }
    best.map(|b| b.1)
}

// ---------- 读 ----------
fn view(room: &V, agent: &str, d: &Desk, p: &Place, book: &V, steps: bool, log_ready: bool) -> V {
    let dir = &p.dir;
    let who = if agent.is_empty() {
        strv(room, "agent")
    } else {
        agent
    };
    let mut list: Vec<V> = vec![];
    let units = OnceLock::new();
    let pics = pics::dir_of(&book_file(d), room);
    let messages = room["msgs"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .filter(|m| m["hide"] != true)
        .take(200);
    let detail = room["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|_| steps);
    for m in messages.chain(detail) {
        if m["hide"] == true {
            continue;
        }
        let mut m = m.clone();
        if !tree::display(&mut m, p, d, &units) {
            continue;
        }
        let o = m.as_object_mut().unwrap();
        o.shift_remove("round");
        o.shift_remove("speech");
        o.shift_remove("sorting");
        for field in ["receipts", "report", "dispatch", "from"] {
            o.shift_remove(field);
        }
        o.shift_remove("prompt");
        o.shift_remove("hide");
        if let Some(show) = o.get_mut("show") {
            *show = pics::shown(&pics, show)
        }
        if let Some(sub) = o.shift_remove("sub") {
            let p = dir.join(sub.as_str().unwrap_or(""));
            o.insert(
                "project".into(),
                json!(rel(&d.root, &p).trim_end_matches('/')),
            );
        }
        list.push(m);
    }
    list.sort_by_key(|m| m["at"].as_u64());
    let mut out = json!({
        "bound": room["sessions"][who].is_string(),
        "state": if room["state"].is_null(){json!("idle")}else{room["state"].clone()},
        "since": room["since"], "agent": room["agent"], "model": room["model"], "effort": room["effort"], "fast": room["fast"],
        "messages": list,
    });
    if room["error"].is_object() {
        out["error"] = room["error"].clone()
    }
    tree::decorate(&mut out, room, p, book);
    if log_ready && p.kind() == "chapter" && room["id"].is_string() {
        out["log"] = json!(brief::log_path(&p.file, room));
    }
    let rev = hex_digest(out.to_string())[..16].to_owned();
    let mut all = json!({"rev":rev});
    all.as_object_mut()
        .unwrap()
        .extend(out.as_object().unwrap().clone());
    all
}
fn read(d: &Arc<Desk>, p: &Place, agent: &str, steps: bool) -> Res<V> {
    settle(p)?;
    let mut st = lock();
    retry_recovery(&mut st, &p.file);
    let key = p.chat(&mut st)?;
    let mut log_ready = false;
    if let Some(k) = &key {
        if p.kind() == "chapter" {
            log_ready = st.logged.contains(k);
            if !log_ready && brief::log(&p.file, room(&mut st, k)?).is_ok() {
                st.logged.insert(k.clone());
                log_ready = true;
            }
        }
    }
    let book = book(&mut st, &p.file)?;
    let now = key
        .and_then(|k| chats(book).find(|c| c["id"] == k.1))
        .unwrap_or(&V::Null);
    Ok(view(now, agent, d, p, book, steps, log_ready))
}
// 上次异常退出时那一轮没收尾：旧进程停干净以后，补看一次有没有存出新版本。
fn settle(p: &Place) -> Res<()> {
    if p.kind() != "chapter" {
        return Ok(());
    }
    let mut st = lock();
    let Some(key) = p.chat(&mut st)? else {
        return Ok(());
    };
    if !st.swept || st.rounds.contains_key(&key) {
        return Ok(());
    }
    let base = room(&mut st, &key)?["base"].clone();
    drop(st);
    if base.is_null() {
        return Ok(());
    }
    let found = newest(&p.dir, p.root, &base);
    let mut st = lock();
    if st.rounds.contains_key(&key) {
        return Ok(());
    }
    let now = room(&mut st, &key)?;
    if now["base"] == base {
        now["base"] = V::Null;
        add_version(now, found);
        if write(&mut st, &key).is_err() {
            st.unsaved_recovery.insert(key.0);
        }
    }
    Ok(())
}
fn add_version(room: &mut V, found: Option<V>) {
    if let Some(f) = found {
        room["unseen"] = f["v"].clone();
        let m = json!({"key":Uuid::new_v4().to_string(),"kind":"version","at":stamp(room),"v":f["v"],"sub":f["sub"]});
        msgs(room).push(m)
    }
}
// 同一毫秒里来的两条，后来的往后排。
fn stamp(room: &V) -> u64 {
    let last = ["msgs", "steps"]
        .iter()
        .filter_map(|k| room[*k].as_array()?.last()?["at"].as_u64())
        .max();
    now().max(last.map_or(0, |t| t.saturating_add(1)))
}

// ---------- 说 ----------
fn text_of(v: &V, max: usize) -> Option<&str> {
    v.as_str().filter(|s| s.len() <= max)
}
fn clean_show(v: &V, pics: &Path) -> Res<V> {
    let wrong = || bad(400, "请求格式不对");
    let mut out = json!({"text":text_of(&v["text"],100_000).ok_or_else(wrong)?});
    if let Some(list) = v.get("notes").filter(|n| !n.is_null()) {
        let list = list
            .as_array()
            .filter(|l| l.len() <= 1000)
            .ok_or_else(wrong)?;
        let mut notes = vec![];
        for n in list {
            let at = n["at"]
                .as_f64()
                .filter(|t| t.is_finite())
                .ok_or_else(wrong)?;
            let mut one = json!({"at":at,"text":text_of(&n["text"],50_000).ok_or_else(wrong)?});
            if n["at"].is_u64() {
                one["at"] = n["at"].clone()
            }
            if let Some(f) = n["file"].as_str() {
                one["file"] = json!(f)
            }
            notes.push(one)
        }
        out["notes"] = json!(notes)
    }
    match &v["lang"] {
        V::Null => (),
        lang if lang == "zh" || lang == "en" => out["lang"] = lang.clone(),
        _ => return Err(wrong()),
    }
    if let Some(list) = v.get("images").filter(|n| !n.is_null()) {
        let images = pics::pick(pics, list)?;
        if !images.is_empty() {
            out["images"] = json!(images)
        }
    }
    Ok(out)
}
fn send(d: &Arc<Desk>, p: &Place, b: &V) -> Res<V> {
    deliver(d, p, b, Source::Page)
}
// 编排文件夹时，主对话怎么样了。没聊过是 None，说完了是空的，停了写为什么。
pub fn sorting(d: &Desk, video: u64) -> Option<&'static str> {
    let file = book_file(d);
    let mut st = lock();
    let c = chats(book(&mut st, &file).ok()?);
    let c = c.into_iter().find(|c| c["kind"] == "main" && c["video"] == video)?;
    let (key, state) = ((file, strv(c, "id").to_owned()), strv(c, "state"));
    let code = strv(&c["error"], "code");
    let now = match state {
        "stopped" => "stopped",
        "starting" | "running" => "running",
        "failed" => ["quota", "auth", "network", "crash"].into_iter().find(|k| *k == code).unwrap_or("other"),
        _ => "",
    };
    Some(if st.rounds.contains_key(&key) { "running" } else { now })
}
// 刚拖进来的文件夹，CuTable 替用户说第一句，用默认的 Agent 和模型。
pub fn sort(d: &Arc<Desk>, id: &str, name: &str, lang: &str) -> Res<V> {
    let end = Instant::now() + Duration::from_secs(12);
    let mut st = lock();
    while link_view(&st)["state"] == "checking" && Instant::now() < end && !stopping() {
        st = wait(st, Duration::from_millis(200))
    }
    drop(st);
    let p = tree::locate(d, id, ".", "main")?;
    let b = json!({"requestId":Uuid::new_v4(),"show":{"text":name,"lang":lang}});
    deliver(d, &p, &b, Source::Folder)
}
// 放好以后让 Agent 说一句。正忙着、停过、出过错的就不说了。
pub fn placed(d: &Arc<Desk>, id: &str, text: &str) {
    let run = || -> Res<()> {
        let main = tree::locate(d, id, ".", "main");
        let p = main.or_else(|_| place(d, id, "."))?;
        let mut st = lock();
        let idle = match p.chat(&mut st)? {
            Some(key) => room(&mut st, &key)?["state"] == "idle",
            None => false,
        };
        drop(st);
        if idle {
            let b = json!({"requestId":Uuid::new_v4(),"show":{"text":""}});
            deliver(d, &p, &b, Source::Placed(text))?;
        }
        Ok(())
    };
    if let Err(e) = run() {
        eprintln!("放好了，Agent 没说话：{}", e.msg)
    }
}
// 不分章的，这支视频只有一条对话，编排时说过的话都归它。没说成的那句不带过去，免得又当成要剪。
pub fn undivided(d: &Desk, video: u64) {
    let file = book_file(d);
    let mut st = lock();
    let Ok(all) = book(&mut st, &file) else { return };
    let mine = |c: &&V| c["video"] == video && c["kind"] != "helper";
    let rooms: Vec<&V> = chats(all).filter(mine).collect();
    let [c] = rooms[..] else { return };
    let key = (file, strv(c, "id").to_owned());
    if c["kind"] != "main" || st.rounds.contains_key(&key) {
        return;
    }
    let Ok(c) = room(&mut st, &key) else { return };
    let from = pics::dir_of(&key.0, c);
    c["kind"] = json!("chapter");
    c["chapter"] = json!(video);
    c["state"] = json!("idle");
    c["error"] = V::Null;
    msgs(c).retain(|m| m["status"] != "failed");
    let to = pics::dir_of(&key.0, c);
    if from.exists() {
        if let Err(e) = fs::rename(from, to) {
            eprintln!("贴过的图没跟过来：{e}")
        }
    }
    if let Err(e) = write(&mut st, &key) {
        eprintln!("对话记录没存上：{e}")
    }
}
pub fn halt(d: &Arc<Desk>, id: &str) -> Res<V> {
    tree::stop(d, &tree::locate(d, id, ".", "main")?)
}
// 人发话、主对话派活和完成通知都在同一把锁内认领这一轮。
fn deliver(d: &Arc<Desk>, p: &Place, b: &V, source: Source<'_>) -> Res<V> {
    let id = strv(b, "requestId");
    let fine = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':');
    if id.is_empty() || id.len() > 100 || !id.chars().all(fine) {
        return Err(bad(400, "请求格式不对"));
    }
    let page = matches!(source, Source::Page);
    let auto = matches!(source, Source::Wake(..) | Source::Placed(_));
    let backend = p.kind() != "chapter" || !page;
    if p.kind() == "main" && b["effort"] == cli::LONG {
        return Err(bad(400, "主对话没有这一档"));
    }
    let fast = match &b["fast"] {
        V::Null => None,
        V::Bool(on) => Some(*on),
        _ => return Err(bad(400, "请求格式不对")),
    };
    if p.kind() == "main" && b["show"]["notes"].as_array().is_some_and(|n| !n.is_empty()) {
        return Err(bad(400, "主对话没有版本，不能带评论"));
    }
    let pics = pics::dir(p);
    let fresh = if backend {
        b.get("show")
            .map(|v| (strv(v, "text").to_owned(), clean_show(v, &pics)))
    } else {
        match (b.get("prompt"), b.get("show")) {
            (None, _) => None,
            (Some(t), show) => {
                let t = text_of(t, 2_000_000).ok_or_else(|| bad(400, "没有要说的话"))?;
                // 先认是不是发过的，再说图在不在，所以这里不急着报错。
                let show = clean_show(show.unwrap_or(&V::Null), &pics);
                // 只贴图、不写字也行。
                if t.trim().is_empty() && show.as_ref().is_ok_and(|s| s["images"].is_null()) {
                    return Err(bad(400, "没有要说的话"));
                }
                Some((t.to_owned(), show))
            }
        }
    };
    let mut st = lock();
    let end = Instant::now() + Duration::from_secs(12);
    while !st.swept && !st.broken && Instant::now() < end && !stopping() {
        st = wait(st, Duration::from_millis(200))
    }
    if stopping() {
        return Err(bad(503, "正在退出"));
    }
    if st.broken {
        return Err(bad(503, "上次剪到哪读不出来了，重启电脑后再发"));
    }
    if !st.swept {
        return Err(bad(503, "上次的还没停下来，等一会儿再发"));
    }
    drop(st);
    settle(p)?;
    // 还在编排的，只有主对话能说话，每句都带上现在的方案。正在点开始的等它点完。
    let end = Instant::now() + Duration::from_secs(5);
    while folders::find(d, &p.id).is_some_and(|x| x.frozen()) && Instant::now() < end {
        thread::sleep(Duration::from_millis(20))
    }
    let folder = folders::find(d, &p.id);
    if p.kind() != "main" {
        folders::waiting(d, &p.id)?
    }
    let plan = folder.as_ref().map(|x| x.brief());
    // 只在登记这一下占着章节锁：要么改名先做完，要么它看得到这一章在剪。
    let _view = chapters::view(d)?;
    if !p.current() {
        return Err(bad(409, "章节目录已变化，请刷新后再试"));
    }
    if p.kind() == "chapter" && folders::pending(d, &p.dir) {
        return Err(bad(409, "这一章还在复制，好了再剪"));
    }
    let ctx = if backend && p.kind() == "chapter" {
        tools::context(d, p)?
    } else {
        V::Null
    };
    // 和视频库删除按同一顺序拿锁。在旧页面上点发送时也要确认这支视频还在。
    let _data = d.writes.lock().unwrap_or_else(|e| e.into_inner());
    let mut items = list(d)?.as_array().cloned().unwrap_or_default();
    let video = archive::get_video(d, &mut items, Some(&p.id));
    let mut st = lock();
    // 等锁的这会儿，可能正好按了退出，或者换了素材库。
    if stopping() {
        return Err(bad(503, "正在退出"));
    }
    if st.left.contains(&d.instance) {
        return Err(bad(409, "素材目录已切换"));
    }
    let video = video?;
    if ino(&d.root.join(strv(&video, "folder"))) != Some(p.video) {
        return Err(bad(409, "视频目录已变化"));
    }
    // 刚好这时点了开始，方案不能再动。
    let same = folders::find(d, &p.id).is_some() == folder.is_some();
    if !same || folder.as_ref().is_some_and(|x| x.frozen()) {
        return Err(bad(409, "视频目录已变化"));
    }
    // 同一个 requestId 只收一次。
    let known = p.chat(&mut st)?;
    let mut old = None;
    for room in chats(book(&mut st, &p.file)?) {
        let mut list = room["msgs"].as_array().into_iter().flatten();
        if let Some(m) = list.find(|m| m["key"] == id) {
            if known.as_ref().is_none_or(|k| room["id"] != k.1) || m["kind"] != "me" {
                return Err(bad(409, "这条已经发到别的章节了"));
            }
            old = Some(m.clone())
        }
    }
    if let Some(m) = &old {
        if m["status"] != "failed" {
            return Ok(rev_only(&mut st, d, p));
        }
    }
    let mut fresh_words = fresh.is_some();
    let (mut prompt, mut show) = match (fresh, &old) {
        (Some((prompt, show)), _) => (prompt, show?),
        (None, Some(m)) if m["prompt"].is_string() => {
            (strv(m, "prompt").to_owned(), m["show"].clone())
        }
        _ => return Err(bad(400, "没有要说的话")),
    };
    // 编排时说的那句再发一次，规矩和方案都按现在的重写。
    if folder.is_some() || old.as_ref().is_some_and(|m| m["sorting"] == true) {
        fresh_words = true;
        prompt = strv(&show, "text").into()
    }
    let dropped = old.as_ref().is_some_and(|m| m["show"]["folder"] == true);
    if dropped || matches!(source, Source::Folder) {
        show["folder"] = json!(true)
    }
    pics::hold(&pics, &show)?;
    let live = known.as_ref().and_then(|k| st.rounds.get(k).cloned());
    let previous = match &known {
        Some(k) => room(&mut st, k)?.clone(),
        None => V::Null,
    };
    let selected = tools::choose(&st, p, b, &previous, &source, live.as_ref())?;
    let kind = kind_of(strv(&selected, "agent"))?;
    let model = strv(&selected, "model");
    let mut effort = strv(&selected, "effort").to_owned();

    let depth = match &source {
        Source::Page | Source::Folder => 0,
        Source::Placed(text) => {
            if live.is_some() || previous["muted"] == true || previous.is_null() {
                return Err(bad(409, "通知已取消"));
            }
            prompt = text.to_string();
            1
        }
        Source::Tool(caller) => {
            caller.check(&st)?;
            let n = caller.round.depth.load(Ordering::Acquire);
            if previous["muted"] == true
                && (n != 0 || caller.round.blocked.lock().unwrap().contains(&p.chapter))
            {
                return Err(bad(409, "用户已经停下这一章，不能自动重启"));
            }
            if n >= 8 {
                return Err(bad(409, "连续派活次数太多，请先等用户确认"));
            }
            n + 1
        }
        Source::Wake(key, serial) => {
            let batch = st
                .wakes
                .get(*key)
                .filter(|b| {
                    b.serial == *serial && known.as_ref() == Some(*key) && previous["muted"] != true
                })
                .ok_or_else(|| bad(409, "通知已取消"))?;
            prompt="不用先应一声，直接说结果。先看看用户要求里还有没有没做完的。有就接着做，该派下一章就派；没有就用一两句告诉用户。用户没说过的，别自己加。".into();
            batch.depth
        }
    };
    if backend && (old.is_none() || fresh_words) {
        if p.kind() == "helper" && page {
            prompt = brief::plain(&show);
        }
        if prompt.trim().is_empty() && show["images"].is_null() {
            return Err(bad(400, "没有要说的话"));
        }
        if let Source::Tool(caller) = &source {
            if p.kind() == "chapter" {
                let main = room(&mut st, &caller.key)?;
                let dir = pics::dir_of(&p.file, main);
                let mut paths = vec![];
                for m in main["msgs"].as_array().into_iter().flatten() {
                    if m["at"].as_u64() < main["started"].as_u64() {
                        continue;
                    }
                    if m["kind"] == "me" && m["status"] != "failed" {
                        for path in pics::paths(&dir, &m["show"]) {
                            if !prompt.contains(path.to_string_lossy().as_ref())
                                && !paths.contains(&path)
                            {
                                paths.push(path);
                            }
                        }
                    }
                }
                if !paths.is_empty() {
                    prompt.push_str(&format!("\n\n{}", pics::note(&paths)));
                }
            }
        }
        let log = if previous["agent"].is_string() && previous["agent"] != kind {
            brief::log(&p.file, &previous)?
        } else {
            String::new()
        };
        let previous = brief::history(&p.file, &previous);
        // 自动回报没有新的话，照用户最近那句来。
        let lang = if auto { brief::last_lang(&previous) } else { brief::lang_of(&show) };
        let reply = brief::reply(auto, lang);
        // 只拖进来，没说别的。
        let words = if show["folder"] == true { "" } else { prompt.as_str() };
        prompt = match p.kind() {
            "main" if plan.is_some() => {
                brief::folder(plan.as_deref().unwrap_or(""), &previous, kind, words, &log, &reply)
            }
            "main" => {
                let skill = brief::skill(&d.root).is_some();
                brief::main(&p.dir, skill, &previous, kind, &prompt, &log, &reply)
            }
            "chapter" => brief::chapter(&ctx, &previous, kind, &prompt, &log, &reply),
            _ if previous.is_null() => {
                let room = json!({"task":prompt,"chapter":p.chapter});
                brief::helper(&p.dir, &room, &prompt, lang)
            }
            _ => brief::helper(&p.dir, &previous, &prompt, lang),
        };
    }
    let mut usual = String::new();
    // 没说开不开快速，就照这一章上次选的。
    let fast = fast.or(match &known {
        Some(k) => room(&mut st, k)?["fast"].as_bool(),
        None => None,
    });
    let mut speed = None;
    let bin = if let Some(r) = &live {
        if r.stop.load(Ordering::Acquire) {
            return Err(bad(409, "正在停下，等一会儿再发"));
        }
        if r.agent != kind || r.model != model {
            return Err(bad(409, "正在剪，先停下再换 Agent"));
        }
        None
    } else {
        // 模型和思考强度只收清单里有的。
        let a = st.link.agents.get(kind);
        let a = a.ok_or_else(|| bad(503, "还在查有哪些 Agent，等一会儿再发"))?;
        if a.st != "ready" {
            return Err(bad(409, "这个 Agent 还没登录"));
        }
        let m = a.models.as_array().into_iter().flatten();
        let m = m.into_iter().find(|m| m["id"] == model);
        let m = m.ok_or_else(|| bad(400, "没有这个模型"))?;
        let mut levels = m["efforts"].as_array().into_iter().flatten();
        if !effort.is_empty() && !levels.any(|e| e["id"] == effort) {
            return Err(bad(400, "没有这一档思考强度"));
        }
        // 不说用哪一档，Codex 会沿用上一轮的，可能还是要剪几个小时的那种。
        if effort.is_empty() {
            effort = strv(m, "effort").into()
        }
        // 要剪几个小时的那一档只留在选了它的这一章，不当成别的章的默认。
        usual = if effort == cli::LONG {
            strv(m, "effort").into()
        } else {
            effort.clone()
        };
        // 从没选过，照它自己的设置。这个模型没有快速就不提。
        speed = fast.or(a.fast).filter(|_| m["fast"] == true);
        a.bin.clone()
    };
    // 先落盘再动手。存不上就当没发过。
    let new = known.is_none();
    let key = match known {
        Some(k) => k,
        None => {
            let chat = if p.kind() == "helper" {
                p.selector.clone()
            } else {
                Uuid::new_v4().to_string()
            };
            let mut entry = json!({"id":chat,"kind":p.kind(),"parent":null,"video":p.video,"chapter":(p.chapter!=0).then_some(p.chapter),"sessions":{},"msgs":[]});
            if p.kind() == "helper" {
                let Source::Tool(caller) = &source else {
                    return Err(bad(404, "没有这个帮手"));
                };
                entry["name"] = b["name"].clone();
                entry["parent"] = json!(caller.key.1);
                entry["task"] = show["text"].clone();
                entry["taskKey"] = json!(id);
                entry["at"] = json!(now());
            }
            let list = book(&mut st, &p.file)?["chats"].as_array_mut().unwrap();
            list.push(entry);
            (p.file.clone(), chat)
        }
    };
    let serial = Uuid::new_v4();
    let room = room(&mut st, &key)?;
    let before = previous;
    msgs(room).retain(|m| m["key"] != id);
    // 带上当时用的是谁，页面好标出中途换过模型。
    let mut m = json!({"key":id,"kind":"me","at":stamp(room),"agent":kind,"model":model,"show":show,"status":"sending","prompt":prompt});
    if live.is_none() {
        room["started"] = m["at"].clone();
        steps::start(room, serial);
    }
    if !auto {
        room["muted"] = json!(false);
    }
    if folder.is_some() {
        m["sorting"] = json!(true)
    }
    if auto {
        m["kind"] = json!("notice");
        m["hide"] = json!(true);
    }
    if let Source::Tool(caller) = &source {
        if p.kind() == "chapter" {
            m["by"] = json!("main");
            m["from"] = json!(caller.key.1);
            if room["notify"].is_null() {
                room["dispatch"] = json!(id);
            }
            m["dispatch"] = room["dispatch"].clone();
            if room["notify"].is_null() {
                room["dispatchAt"] = room["started"].clone();
                room["work"] = show["text"].clone();
            } else {
                room["work"] = json!(format!("{}\n{}", strv(room, "work"), strv(&show, "text")));
            }
            room["notify"] = json!(caller.key.1);
        }
    }
    let retry = old
        .as_ref()
        .filter(|m| m["by"] == "main" && m["from"].is_string());
    if let Some(old) = retry {
        for k in ["by", "from", "dispatch"] {
            m[k] = old[k].clone()
        }
        if room["notify"].is_null() {
            room["notify"] = old["from"].clone();
            room["dispatch"] = old["dispatch"].clone();
            room["dispatchAt"] = m["at"].clone();
            room["work"] = show["text"].clone();
        }
    }
    let dispatch = room["dispatch"].clone();
    let attached = reports::attach(room, &mut m);
    let said = word(room, &m, &pics);
    msgs(room).push(m);
    room["error"] = V::Null;
    if live.is_none() {
        room["agent"] = json!(kind);
        room["model"] = json!(model);
        room["effort"] = (!effort.is_empty()).then_some(effort.clone()).into();
        // 中途换成没有快速的，上次选的也留着，换回来还照它。
        if speed.is_some() {
            room["fast"] = speed.into()
        }
        room["state"] = json!("starting");
        room["since"] = json!(now());
    }
    let usual = (!usual.is_empty()).then_some(usual);
    let mut pick = json!({"agent":room["agent"],"model":room["model"],"effort":usual});
    let since = room["since"].clone();
    let mut backup = None;
    if let Source::Tool(caller) = &source {
        if p.kind() == "chapter" {
            backup = Some((
                caller.key.clone(),
                tree::card(&mut st, caller, p.chapter, kind, &since, &dispatch)?,
            ));
        }
    }
    if let Some(old) = retry {
        let parent = (key.0.clone(), strv(old, "from").to_owned());
        if let Ok(c) = self::room(&mut st, &parent) {
            backup = Some((parent, c.clone()));
            tree::update_card(c, p.chapter, &old["dispatch"], "running");
        }
    }
    if let Err(e) = write(&mut st, &key) {
        if let Some((k, value)) = backup {
            *self::room(&mut st, &k)? = value;
        }
        let list = book(&mut st, &p.file)?["chats"].as_array_mut().unwrap();
        if let Some(i) = list.iter().position(|c| c["id"] == key.1) {
            if new {
                list.remove(i);
            } else {
                list[i] = before
            }
        }
        return Err(e);
    }
    if auto || attached {
        st.wakes.remove(&key);
    }
    let inserted = live.is_some();
    if let Some(r) = live {
        if page {
            r.quiet.store(false, Ordering::Release);
            r.depth.store(0, Ordering::Release);
            r.blocked.lock().unwrap().clear();
        } else {
            r.depth.fetch_max(depth, Ordering::AcqRel);
        }
        r.tries.lock().unwrap().remove(id); // 人点的重发，重新算次数
        if !r.closed.load(Ordering::Acquire) {
            let _ = r.tx.send(Msg::Say(said));
        }
    } else {
        let (tx, rx) = channel();
        let round = Arc::new(Round {
            place: p.clone(),
            desk: d.clone(),
            token: Default::default(),
            serial,
            depth: depth.into(),
            blocked: Default::default(),
            files: Default::default(),
            video: p.video,
            chapter: p.chapter,
            agent: kind,
            model: model.into(),
            tx,
            stop: AtomicBool::new(false),
            cascade: AtomicBool::new(false),
            closed: AtomicBool::new(true),
            held: Default::default(),
            tries: Default::default(),
            folder,
            quiet: AtomicBool::new(matches!(source, Source::Placed(_))),
        });
        st.rounds.insert(key.clone(), round.clone());
        pick["fast"] = speed.or(st.link.last["fast"].as_bool()).into();
        if page && p.kind() != "helper" && st.link.last != pick {
            st.link.last = pick;
            save_link(&st);
        }
        let job = Job {
            d: d.clone(),
            key,
            dir: p.dir.clone(),
            root: p.root,
            bin: bin.unwrap(),
            effort,
            fast: speed,
            round,
            had: Mutex::new(V::Null),
            expect: Mutex::new(false),
            said: Mutex::new(None),
        };
        thread::spawn(move || {
            // 万一出了岔子，也不能让这一章一直锁着。
            let key = job.key.clone();
            let run = std::panic::AssertUnwindSafe(|| job.work(&rx));
            if std::panic::catch_unwind(run).is_err() {
                clear_left(&key);
                finish(&key, Err(Fail::Other), None);
            }
        });
    }
    if page {
        Ok(rev_only(&mut st, d, p))
    } else {
        Ok(json!({"live":inserted,"agent":kind}))
    }
}
// 记录里的一句，变成要递给 Agent 的。图跟着它走，路径现算，不写进记录。
fn word(c: &V, m: &V, pics: &Path) -> Word {
    let (mut text, images) = (strv(m, "prompt").to_owned(), pics::paths(pics, &m["show"]));
    reports::prepend(c, m, &mut text);
    if !images.is_empty() {
        if !text.is_empty() {
            text += "\n\n"
        }
        text += &pics::note(&images)
    }
    Word {
        key: strv(m, "key").into(),
        text,
        images,
    }
}
fn rev_only(st: &mut State, d: &Desk, p: &Place) -> V {
    let key = p.chat(st).ok().flatten();
    let now = key.and_then(|k| room(st, &k).ok().cloned());
    json!({"rev":view(&now.unwrap_or_default(),"",d,p,st.books.get(&p.file).unwrap_or(&V::Null),false,true)["rev"]})
}
// ---------- 一轮 ----------
struct Job {
    d: Arc<Desk>,
    key: Key,
    dir: PathBuf,
    root: bool,
    bin: PathBuf,
    effort: String,
    fast: Option<bool>,
    round: Arc<Round>,
    had: Mutex<V>,               // 最后一句被收下时，已经有哪些版本
    expect: Mutex<bool>,         // 刚收下一句，等它应声
    said: Mutex<Option<String>>, // 最近说的一句的 key
}
impl Job {
    fn work(&self, rx: &Receiver<Msg>) {
        self.round.files.lock().unwrap().scan(&self.dir);
        let chapter = self.round.place.kind() == "chapter";
        loop {
            let base = if chapter {
                snapshot(&self.dir, self.root)
            } else {
                V::Null
            };
            change(&self.key, |room| {
                room["base"] = base.clone();
            });
            let mut end = self.run(rx);
            if end == Err(Fail::Lost) {
                // 会话找不到了就开新的，把这一章在哪、最近聊的几句带上。
                // 标记一直留到新会话收下，重开时又断网也能在重发时补回交接。
                change(&self.key, |room| {
                    room["sessions"][self.round.agent] = V::Null;
                    room["recover"][self.round.agent] = json!(true);
                });
                end = self.run(rx);
            }
            self.saved();
            let found = if chapter {
                newest(&self.dir, self.root, &self.get("base"))
            } else {
                None
            };
            if end == Err(Fail::Auth) {
                let mut st = lock();
                st.link.out.insert(self.round.agent, Instant::now());
                if let Some(a) = st.link.agents.get_mut(self.round.agent) {
                    a.st = "login";
                    a.plan = None
                }
                save_link(&st)
            }
            if !finish(&self.key, end, found) {
                return;
            }
        }
    }
    fn get(&self, name: &str) -> V {
        let mut st = lock();
        let room = room(&mut st, &self.key).ok();
        room.map_or(V::Null, |r| r[name].clone())
    }
    fn run(&self, rx: &Receiver<Msg>) -> Result<End, Fail> {
        // 上一轮没停干净的先停掉，两个不能同时剪。
        while !clear_left(&self.key) {
            if self.round.stop.load(Ordering::Acquire) {
                return Ok(End::Stopped);
            }
        }
        // 还没被收下的都带上。从这里起，新来的话直接递给进程。
        let mut st = lock();
        while let Ok(m) = rx.try_recv() {
            drop(m)
        }
        if self.round.stop.load(Ordering::Acquire) {
            return Ok(End::Stopped);
        }
        self.round.closed.store(false, Ordering::Release);
        let here = rel(&self.d.root, &self.dir);
        let Ok(room) = room(&mut st, &self.key) else {
            return Err(Fail::Other);
        };
        let session = room["sessions"][self.round.agent]
            .as_str()
            .map(String::from);
        // 存底的那句可能还写着旧路径，所以没有会话也要说一声。
        let pics = pics::dir_of(&self.key.0, room);
        let mut first: Vec<Word> = sending(room).map(|m| word(room, m, &pics)).collect();
        let away = !matches!(strv(room, "dir"), "") && room["dir"] != here;
        if let Some(Word { text, .. }) = first.first_mut() {
            if room["recover"][self.round.agent] == true {
                let skill = brief::skill(&self.d.root).is_some();
                let r = recall(room, &self.dir, skill, &pics, self.round.agent, self.round.folder.is_some());
                *text = format!("{r}\n\n{text}")
            } else if away {
                *text = format!(
                    "这一章的文件夹改名了，现在在：{}\n\n{text}",
                    self.dir.display()
                )
            }
        }
        room["dir"] = json!(here);
        drop(st);
        let token = if self.round.place.kind() != "helper" {
            let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
            *self.round.token.lock().unwrap() = hex_digest(&token);
            token
        } else {
            String::new()
        };
        let start = drive::Start {
            token,
            kind: self.round.agent,
            bin: self.bin.clone(),
            cwd: self.d.root.clone(),
            model: self.round.model.clone(),
            effort: self.effort.clone(),
            fast: self.fast,
            session,
            first,
            look: self.round.folder.is_some(),
        };
        let end = drive::run(start, rx, &self.round.tx, self);
        self.revoke();
        end
    }
}
fn proc_name(key: &Key) -> String {
    format!("{} {}", key.0.display(), key.1)
}
fn forget(key: &Key) {
    let mut st = lock();
    if st.procs.shift_remove(&proc_name(key)).is_some() {
        store_procs(&st);
    }
}
// 记录里还留着的停掉。停干净了才删记录，返回 true。
fn clear_left(key: &Key) -> bool {
    let left = lock().procs.get(&proc_name(key)).and_then(Family::load);
    let clean = left.is_none_or(|mut f| f.stop(Duration::from_secs(3)));
    if clean {
        forget(key)
    }
    clean
}
fn recall(room: &V, dir: &Path, skill: bool, pics: &Path, agent: &str, sorting: bool) -> String {
    let mut lines = vec![
        match strv(room, "kind") {
            "main" if sorting => String::new(), // 每一句里都写着
            "main" => brief::main(dir, skill, &V::Null, agent, "", "", ""),
            "helper" => brief::helper(dir, room, strv(room, "task"), ""),
            _ => format!("接着剪这一章：{}", dir.display()),
        },
        "前面聊过，最近几句：".into(),
    ];
    let list: Vec<&V> = room["msgs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| {
            m["status"] != "sending"
                && m["status"] != "failed"
                && m["hide"] != true
                && matches!(strv(m, "kind"), "me" | "agent")
        })
        .collect();
    for m in &list[list.len().saturating_sub(20)..] {
        if m["kind"] == "me" {
            lines.push(format!(
                "我：{}",
                brief::plain(&pics::shown(pics, &m["show"]))
            ));
        } else {
            lines.push(format!("Agent：{}", strv(m, "text")))
        }
    }
    lines.join("\n")
}
impl Host for Job {
    fn family(&self, f: &Family) -> bool {
        let mut st = lock();
        st.procs.insert(proc_name(&self.key), f.record());
        store_procs(&st)
    }
    fn revoke(&self) {
        self.round.closed.store(true, Ordering::Release);
        self.round.token.lock().unwrap().clear();
    }
    fn clear(&self) {
        forget(&self.key)
    }
    fn may(&self, key: &str) -> bool {
        let mut tries = self.round.tries.lock().unwrap();
        let n = tries.entry(key.into()).or_default();
        *n = n.saturating_add(1);
        *n <= 2
    }
    fn doubt(&self, key: &str) {
        change(&self.key, |room| {
            if let Some(m) = msgs(room).iter_mut().find(|m| m["key"] == key) {
                m["status"] = json!("failed")
            }
        })
    }
    fn accepted(&self, key: &str, session: &str) {
        if self.round.place.kind() == "chapter" {
            *self.had.lock().unwrap() = snapshot(&self.dir, self.root);
        }
        *self.expect.lock().unwrap() = true;
        change(&self.key, |room| {
            if let Some(m) = msgs(room).iter_mut().find(|m| m["key"] == key) {
                m["status"] = json!("sent");
                m.as_object_mut().unwrap().shift_remove("prompt");
            }
            reports::accepted(room, key);
            room["sessions"][self.round.agent] = json!(session);
            if let Some(recover) = room.get_mut("recover").and_then(V::as_object_mut) {
                recover.shift_remove(self.round.agent);
            }
            // 编排时没说过主对话该做什么，放好以后头一句再说。
            if self.round.folder.is_some() {
                room["sorted"][self.round.agent] = json!(true)
            } else if let Some(sorted) = room.get_mut("sorted").and_then(V::as_object_mut) {
                sorted.shift_remove(self.round.agent);
            }
            room["state"] = json!("running")
        })
    }
    fn step(&self, icon: &str, text: &str) {
        if !text.trim().is_empty() {
            self.record(json!({"kind":"step","icon":icon,"text":text.trim()}));
        }
    }
    fn say(&self, text: &str, aloud: bool) {
        let text = text.trim();
        if text.is_empty() {
            return;
        }
        // 说过的都存着，换 Agent 时交接用。页面只看第一句、最后一句，和途中专门跟人说的。
        let short = text.chars().count() <= 60;
        let first = std::mem::take(&mut *self.expect.lock().unwrap());
        let hide = !(aloud || first && short);
        let key = Uuid::new_v4().to_string();
        *self.said.lock().unwrap() = Some(key.clone());
        if hide && self.round.agent == "codex" {
            // 先只算一步，确认为最后一句时再转成正文。不能把所有命令说明再存一遍。
            self.record(json!({"kind":"step","icon":"run","text":text,"speech":key}));
            return;
        }
        let mut st = lock();
        if let Ok(c) = room(&mut st, &self.key) {
            let m = json!({"key":key,"kind":"agent","at":stamp(c),"text":text,"agent":self.round.agent,"hide":hide});
            msgs(c).push(m);
        }
        if !hide {
            let _ = write(&mut st, &self.key);
        }
    }
    fn saved(&self) {
        // 这一档一轮可能几个小时，存一版就说一版。别的档等结束时只说最后一版。
        self.images();
        if self.round.place.kind() != "chapter" || self.effort != cli::LONG {
            return;
        }
        let (old, since) = (self.get("base"), self.get("since").as_f64().unwrap_or(0.));
        let (mut base, mut list) = (old.clone(), vec![]);
        for (sub, p, mut more) in added(&self.dir, self.root, &old) {
            for v in more.iter().rev() {
                // 换到别的分支会冒出一串旧版本，那些不算。
                let at = versions::saved_at(&p, v);
                if at == 0. || at + 60_000. >= since {
                    list.push((at, json!({"v":v.0,"sub":sub})))
                }
            }
            let had: Versions = serde_json::from_value(old[&sub].clone()).unwrap_or_default();
            more.extend(had);
            base[&sub] = json!(more)
        }
        if base == old {
            return;
        }
        list.sort_by(|a, b| a.0.total_cmp(&b.0));
        change(&self.key, |room| {
            for (_, v) in list {
                add_version(room, Some(v))
            }
            room["base"] = base
        })
    }
    fn turn(&self, idle: bool) {
        // 一段结束时把攒着的步骤和发言一起存。后台还有活时先别把这句当作最后一句。
        let key = self.said.lock().unwrap().clone();
        change(&self.key, |room| {
            if idle && sending(room).next().is_some() {
                reveal(room, key.as_deref())
            }
        })
    }
    fn close(&self) -> bool {
        let mut st = lock();
        let Ok(room) = room(&mut st, &self.key) else {
            return true;
        };
        if sending(room).next().is_some() {
            return false;
        }
        self.round.closed.store(true, Ordering::Release);
        true
    }
    fn fresh(&self) -> bool {
        self.round.place.kind() == "chapter"
            && newest(&self.dir, self.root, &self.had.lock().unwrap()).is_some()
    }
}
fn reveal(room: &mut V, key: Option<&str>) {
    let Some(key) = key else { return };
    if let Some(m) = msgs(room)
        .iter_mut()
        .find(|m| m["kind"] == "agent" && m["key"] == key)
    {
        m["hide"] = json!(false);
    } else if let Some(list) = room["steps"].as_array_mut() {
        if let Some(i) = list.iter().position(|m| m["speech"] == key) {
            let step = list.remove(i);
            let m = json!({"key":key,"kind":"agent","at":step["at"],"text":step["text"],"agent":"codex","hide":false});
            let list = msgs(room);
            let i = list.partition_point(|x| x["at"].as_u64() <= m["at"].as_u64());
            list.insert(i, m);
        }
    }
}
fn explain(f: Fail) -> V {
    let (code, text) = match f {
        Fail::Quota(_) => ("quota", "额度用完了"),
        Fail::Auth => ("auth", "登录过期了"),
        Fail::Network => ("network", "连不上网络"),
        Fail::Crash => ("crash", "Agent 意外停了"),
        Fail::Model => ("other", "这个模型现在用不了，换一个试试"),
        Fail::Long => ("other", "这条对话太长，接不下去了"),
        Fail::Busy => ("other", "Agent 那边太忙，过一会儿再试"),
        Fail::Disk => ("other", "记录存不上，没有开始剪"),
        Fail::Other | Fail::Lost => ("other", "出错了，再试一次"),
    };
    let mut e = json!({"code":code,"text":text});
    if let Fail::Quota(Some(at)) = f {
        e["resetAt"] = json!(at)
    }
    e
}
// 收尾。返回 true 表示收尾时又来了话，接着跑下一轮。
fn finish(key: &Key, end: Result<End, Fail>, found: Option<V>) -> bool {
    let mut st = lock();
    let round = st.rounds.get(key).cloned();
    let stop = round
        .as_ref()
        .is_some_and(|r| r.stop.load(Ordering::Acquire));
    let mut again = false;
    if let Ok(room) = room(&mut st, key) {
        if end == Ok(End::Done) {
            let since = msgs(room)
                .iter()
                .rfind(|m| m["status"] == "sent")
                .and_then(|m| m["at"].as_u64());
            let speech = room["steps"]
                .as_array()
                .into_iter()
                .flatten()
                .rfind(|m| m["speech"].is_string());
            let agent = room["msgs"]
                .as_array()
                .into_iter()
                .flatten()
                .rfind(|m| m["kind"] == "agent");
            let last = agent
                .into_iter()
                .chain(speech)
                .max_by_key(|m| m["at"].as_u64())
                .filter(|m| m["at"].as_u64() > since)
                .map(|m| {
                    m["speech"]
                        .as_str()
                        .unwrap_or_else(|| strv(m, "key"))
                        .to_owned()
                });
            reveal(room, last.as_deref());
        }
        add_version(room, found);
        room["base"] = V::Null;
        again = end == Ok(End::Done) && !stop && sending(room).next().is_some();
        if !again {
            room["since"] = V::Null;
            room["state"] = json!("idle");
            let quiet = round.as_ref().is_some_and(|r| r.quiet.load(Ordering::Acquire));
            if end.is_err() && !stop && quiet {
                msgs(room).retain(|m| m["status"] != "sending")
            } else if let Err(f) = end {
                if !stop {
                    room["state"] = json!("failed");
                    room["error"] = explain(f);
                    for m in msgs(room) {
                        if m["status"] == "sending" {
                            m["status"] = json!("failed")
                        }
                    }
                }
            }
            steps::trim(room);
            if stop {
                let cascade = round
                    .as_ref()
                    .is_some_and(|r| r.cascade.load(Ordering::Acquire));
                for m in msgs(room)
                    .iter_mut()
                    .filter(|m| m["status"] == "sending" && (cascade || m["by"] == "main"))
                {
                    m["status"] = json!("failed");
                }
                // 只退回当前对话的草稿，连带停的帮手保留在自己的对话里。
                room["state"] = json!("stopped");
                let pics = pics::dir_of(&key.0, room);
                let back = |m: &V| {
                    // 回到输入框里了，记录里不再提到，从现在起重新算七天。
                    let _ = pics::hold(&pics, &m["show"]);
                    json!({"key":m["key"],"show":pics::shown(&pics, &m["show"])})
                };
                let held: Vec<V> = sending(room)
                    .filter(|m| m["kind"] == "me" && m["by"].is_null())
                    .map(back)
                    .collect();
                msgs(room).retain(|m| m["status"] != "sending");
                if let Some(r) = &round {
                    *r.held.lock().unwrap() = held
                }
            }
        }
    }
    if !again {
        if let Some(r) = &round {
            tree::completed(
                &mut st,
                key,
                &r.desk,
                &r.place,
                r.depth.load(Ordering::Acquire),
                &r.files.lock().unwrap().added,
            );
        }
    }
    if let Err(e) = write(&mut st, key) {
        eprintln!("对话记录没存上：{e}")
    }
    if !again {
        st.rounds.remove(key);
    }
    CHANGED.notify_all();
    again
}

// ---------- 接口 ----------
pub fn keep(d: &Arc<Desk>, query: &Q, bytes: &[u8]) -> Res<V> {
    if bytes.len() > PICTURE {
        return Err(bad(413, "图片太大"));
    }
    let p = tree::locate(d, q(query, "id"), q(query, "unit"), q(query, "room"))?;
    pics::keep(&pics::dir(&p), bytes)
}
fn picture(p: &Place, name: &str) -> Res<Response> {
    let found = pics::read(&pics::dir(p), name);
    let (bytes, mime) = found.ok_or_else(|| bad(404, "图片找不到了"))?;
    let r = Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store");
    Ok(r.body(bytes.into()).unwrap())
}
pub fn api(d: Option<Arc<Desk>>, m: &str, path: &str, query: &Q, b: &V) -> Res<Response> {
    if path == "/api/chat/link" && matches!(m, "GET" | "POST") {
        return Ok(json_response(link(m, b)?));
    }
    let d = d.ok_or_else(|| bad(503, "请先选择视频素材文件夹"))?;
    if m == "GET" && path == "/api/chat/board" {
        return tree::board(&d, q(query, "rev")).map(json_response);
    }
    if m == "POST" && path == "/api/chat/seen" {
        return tree::seen(&d, b).map(json_response);
    }
    let post = matches!(path, "/api/chat/send" | "/api/chat/stop");
    let look = matches!(path, "/api/chat" | "/api/chat/image");
    if !(look && m == "GET" || post && m == "POST") {
        return Err(bad(404, "没有这个页面"));
    }
    let v = if post {
        let p = tree::locate(&d, strv(b, "id"), strv(b, "unit"), strv(b, "room"))?;
        if path.ends_with("send") {
            send(&d, &p, b)?
        } else {
            tree::stop(&d, &p)?
        }
    } else {
        let p = tree::locate(&d, q(query, "id"), q(query, "unit"), q(query, "room"))?;
        if path.ends_with("image") {
            return picture(&p, q(query, "image"));
        }
        let agent = match q(query, "agent") {
            "" => "",
            a => kind_of(a)?,
        };
        let v = read(&d, &p, agent, q(query, "steps") == "1")?;
        if !q(query, "rev").is_empty() && v["rev"] == q(query, "rev") {
            json!({"rev":v["rev"],"same":true})
        } else {
            v
        }
    };
    Ok(json_response(v))
}

#[cfg(test)]
mod tests {
    use super::*;
    // 退出和换库都可能正好夹在「查过了」和「登记」中间。用章节锁把它卡在那儿。
    #[test]
    fn pictures_stay_in_their_library() {
        let base = env::temp_dir().canonicalize().unwrap();
        let base = base.join(format!("cutable-pics-{}", Uuid::new_v4()));
        let desk = |name: &str| {
            let (root, data) = (base.join(name), base.join("libraries").join(name));
            fs::create_dir_all(root.join("片/1-开场")).unwrap();
            fs::create_dir_all(&data).unwrap();
            fs::write(
                data.join("videos.json"),
                r#"[{"id":"p","title":"片","folder":"片"}]"#,
            )
            .unwrap();
            Arc::new(Desk::new(root, data.join("videos.json"), base.join("缓存")))
        };
        let (one, two) = (desk("甲"), desk("乙"));
        let mut raw =
            b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\0\x09\0\0\0\x07\x08\x02\0\0\0crc!".to_vec();
        raw.extend(b"\0\0\0\0IDATcrc!\0\0\0\0IENDcrc!");
        let at = |more: &[(&str, &str)]| -> Q {
            let all = [("id", "p"), ("unit", "1-开场")];
            let all = all.iter().chain(more);
            all.map(|(k, v)| (k.to_string(), v.to_string())).collect()
        };
        let pic = keep(&one, &at(&[]), &raw).unwrap();
        assert_eq!((&pic["w"], &pic["h"]), (&json!(9), &json!(7)));
        assert!(strv(&pic, "path").starts_with(base.join("libraries/甲").to_str().unwrap()));
        let get = |d: &Arc<Desk>| {
            let query = at(&[("image", strv(&pic, "id"))]);
            let r = api(Some(d.clone()), "GET", "/api/chat/image", &query, &V::Null);
            r.map_err(|e| e.status).map(|r| r.status().as_u16())
        };
        // 换到另一个素材文件夹：看不到，也发不出去。换回来还在。
        assert_eq!(get(&one), Ok(200));
        assert_eq!(get(&two), Err(404));
        let p = place(&two, "p", "1-开场").unwrap();
        let show = json!({"text":"看","images":[pic["id"]]});
        let e = clean_show(&show, &pics::dir(&p)).unwrap_err();
        assert_eq!(
            (e.status, e.msg.as_str()),
            (400, "图片找不到了，重新贴一下")
        );
        assert_eq!(get(&one), Ok(200));
        assert!(!base.join("libraries/乙/chat-images").exists());
        fs::remove_dir_all(base).unwrap();
    }
    #[test]
    fn refuses_at_the_last_moment() {
        let dir = env::temp_dir().join(format!("cutable-late-{}", Uuid::new_v4()));
        let root = dir.join("root");
        fs::create_dir_all(root.join("片/1-开场")).unwrap();
        let d = Arc::new(Desk::new(
            root.clone(),
            dir.join("videos.json"),
            dir.join("缓存"),
        ));
        let at = root.join("片/1-开场");
        let (video, chapter) = identity(&at, false).unwrap();
        lock().swept = true;
        let late = |act: &dyn Fn()| {
            let edit = d.chapters.write().unwrap();
            let (owned, dir, file) = (d.clone(), at.clone(), book_file(&d));
            let asked = thread::spawn(move || {
                let p = Place {
                    id: "test".into(),
                    selector: String::new(),
                    file,
                    video,
                    chapter,
                    dir,
                    root: false,
                };
                let b = json!({"requestId":"r1","agent":"claude","model":"opus","prompt":"剪吧","show":{"text":"剪吧"}});
                send(&owned, &p, &b).unwrap_err().to_string()
            });
            thread::sleep(Duration::from_millis(300));
            assert!(!asked.is_finished());
            act();
            drop(edit);
            asked.join().unwrap()
        };
        assert!(late(&|| leave(&d).unwrap()).contains("素材目录已切换"));
        stay(&d);
        assert!(late(&quit).contains("正在退出"));
        assert!(sign_in("claude")
            .unwrap_err()
            .to_string()
            .contains("正在退出"));
        QUIT.store(false, Ordering::Release);
        // 有章节在剪，不让换。
        for (selector, chapter) in [
            ("", chapter),
            ("main", 0),
            ("helper", chapter),
            ("helper", 0),
        ] {
            let (tx, rx) = channel();
            let round = Round {
                place: Place {
                    id: "test".into(),
                    selector: selector.into(),
                    dir: at.clone(),
                    file: book_file(&d),
                    video,
                    chapter,
                    root: false,
                },
                desk: d.clone(),
                token: Default::default(),
                serial: Uuid::new_v4(),
                depth: Default::default(),
                blocked: Default::default(),
                files: Default::default(),
                video,
                chapter,
                agent: "claude",
                model: "opus".into(),
                tx,
                stop: AtomicBool::new(false),
                cascade: AtomicBool::new(false),
                closed: AtomicBool::new(false),
                held: Default::default(),
                tries: Default::default(),
                folder: None,
                quiet: AtomicBool::new(false),
            };
            let key = (book_file(&d), "c".to_owned());
            lock().rounds.insert(key.clone(), Arc::new(round));
            assert!(leave(&d)
                .unwrap_err()
                .to_string()
                .contains("正在剪，停下再换"));
            assert!(!lock().left.contains(&d.instance));
            quit();
            assert!(lock().rounds[&key].stop.load(Ordering::Acquire));
            assert!(matches!(rx.try_recv(), Ok(Msg::Stop)));
            assert!(cutting());
            assert_eq!(editing(), selector.is_empty());
            QUIT.store(false, Ordering::Release);
            lock().rounds.remove(&key);
        }
        assert!(!dir.join("chats.json").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
