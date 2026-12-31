// 还没点「开始复制」的：先建一支空视频，看清里面有什么，再自己勾哪些是原片。
// 每一支的记录放在 folders/<编号>/，点了开始就在同一个地方变成复制任务。
use super::{scan::*, *};
use axum::response::Response;
use std::collections::VecDeque;

const MOST: usize = 600;

#[derive(Default)]
struct Mind {
    on: HashSet<usize>, // 勾上的
    set: bool,          // 默认勾哪些已经定过了，之后只听人的
}
#[derive(Default)]
struct Known {
    facts: Vec<Fact>,
    ready: bool,
    speed: Option<f64>,
}
#[derive(Default)]
struct Work {
    queue: VecDeque<usize>,
    doing: HashSet<usize>,
    hands: usize,
}
pub struct Draft {
    pub id: String,
    pub name: String,
    folder: String,
    ino: u64,
    dir: PathBuf,
    base: PathBuf,
    desk: Arc<Desk>,
    root: PathBuf,
    volume: Option<String>,
    inner: Option<PathBuf>,
    things: Vec<Thing>,
    known: Mutex<Known>,
    mind: Mutex<Mind>,
    work: Mutex<Work>,
    gone: AtomicBool,     // 不要了，或者开始复制了
    starting: AtomicBool, // 正在开始，不能再改
}
static DRAFTS: Mutex<Vec<Arc<Draft>>> = Mutex::new(vec![]);
type Lists = HashMap<String, (Instant, Uuid, PathBuf, Vec<Thing>)>;
static LISTS: LazyLock<Mutex<Lists>> = LazyLock::new(Mutex::default);

fn all(d: &Desk) -> Vec<Arc<Draft>> {
    let all = lock(&DRAFTS);
    all.iter().filter(|x| x.desk.instance == d.instance).cloned().collect()
}
pub fn find(d: &Desk, id: &str) -> Option<Arc<Draft>> {
    all(d).into_iter().find(|x| x.id == id)
}
pub(super) fn from(d: &Desk, src: &Path) -> Option<Arc<Draft>> {
    all(d).into_iter().find(|x| x.root == src)
}

// ---------- 开头 ----------

pub(super) fn look(d: &Desk, src: PathBuf, name: &str) -> Res<V> {
    let from = src.clone();
    let list = thread::spawn(move || {
        stay_local();
        things(&from)
    });
    let list = list.join().map_err(|_| bad(500, "读不出来"))??;
    let kept: Vec<_> = list.iter().filter(|t| t.no.is_none()).collect();
    let ticket = Uuid::new_v4().to_string();
    let out = json!({"kind":"unknown", "name":name, "folder":free_name(d, name)?, "files":kept.len(),
        "bytes":kept.iter().map(|t| t.size).sum::<u64>(), "ticket":ticket});
    let mut lists = lock(&LISTS);
    lists.retain(|_, x| x.0.elapsed() < Duration::from_secs(600));
    lists.insert(ticket, (Instant::now(), d.instance, src, list));
    Ok(out)
}
fn create(d: &Arc<Desk>, b: &V) -> Res<V> {
    if stopping() {
        return Err(bad(503, "正在退出"));
    }
    let (_, _, root, things) = lock(&LISTS)
        .remove(strv(b, "ticket"))
        .filter(|x| x.0.elapsed() < Duration::from_secs(600) && x.1 == d.instance)
        .ok_or_else(|| bad(409, "请重新拖入或选择"))?;
    // 连点两次还是同一支。
    if let Some(x) = from(d, &root) {
        return Ok(json!({"id":x.id}));
    }
    let _view = chapters::view(d)?;
    let dir = store(d).join(Uuid::new_v4().to_string());
    fs::create_dir_all(dir.join("pics"))?;
    let name = root.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let made = (|| {
        let folder = free_name(d, &name)?;
        let id = archive::api(d, "POST", "/api/new", &Q::new(), &json!({"folder":folder}))?;
        let info = json!({"id":id["id"], "folder":folder, "ino":d.root.join(&folder).symlink_metadata()?.ino(), "name":name,
            "root":root, "volume":library::volume(&root), "inner":mount(&root).and_then(|m| root.strip_prefix(m).ok().map(PathBuf::from)),
            "things":things.iter().map(Thing::save).collect::<Vec<_>>()});
        save_bytes(&dir.join("draft.json"), &serde_json::to_vec(&info)?)?;
        Ok(info)
    })();
    let info = made.inspect_err(|_: &ErrMsg| {
        let _ = fs::remove_dir_all(&dir);
    })?;
    let x = Arc::new(Draft::open(d, dir, &info).ok_or_else(|| bad(500, "读不出来"))?);
    lock(&DRAFTS).push(x.clone());
    x.begin()?;
    Ok(json!({"id":x.id}))
}
impl Draft {
    fn open(d: &Arc<Desk>, dir: PathBuf, info: &V) -> Option<Self> {
        let things: Vec<Thing> = info["things"].as_array()?.iter().map(Thing::load).collect::<Option<_>>()?;
        let folder = strv(info, "folder").to_owned();
        let blank = Fact { pics: -1, ..Default::default() };
        let facts = (0..things.len()).map(|head| Fact { head, ..blank.clone() }).collect();
        Some(Self {
            id: strv(info, "id").into(),
            name: strv(info, "name").into(),
            ino: info["ino"].as_u64()?,
            base: d.root.join(&folder),
            folder,
            dir,
            desk: d.clone(),
            root: strv(info, "root").into(),
            volume: info["volume"].as_str().map(String::from),
            inner: info["inner"].as_str().map(PathBuf::from),
            things,
            known: Mutex::new(Known { facts, ..Default::default() }),
            mind: Mutex::default(),
            work: Mutex::default(),
            gone: AtomicBool::new(false),
            starting: AtomicBool::new(false),
        })
    }
    // 上次勾到哪，接着用。
    fn recall(&self) {
        let Ok(v) = read_json(&self.dir.join("table.json")) else { return };
        let on = v["on"].as_array().into_iter().flatten().filter_map(|x| Some(x.as_u64()? as usize));
        let mut mind = lock(&self.mind);
        mind.on = on.filter(|i| *i < self.things.len()).collect();
        mind.set = v["asked"] == true;
    }
    fn keep(&self, mind: &Mind) -> Res<()> {
        let v = json!({"on":mind.on, "asked":mind.set});
        save_bytes(&self.dir.join("table.json"), &serde_json::to_vec(&v)?)
    }
    fn live(&self) -> bool {
        !self.gone.load(Ordering::Acquire) && !stopping()
    }
    // 后台：先把每个文件看一眼，看完就可以勾了。
    fn begin(self: &Arc<Self>) -> Res<()> {
        let x = self.clone();
        let run = move || {
            stay_local();
            x.probe();
            // 画面在后台慢慢抽，先抽每一叠的头一张。
            if x.live() {
                x.want(&(0..x.things.len()).collect::<Vec<_>>(), false)
            }
        };
        thread::Builder::new().name("cutable-sort".into()).spawn(run)?;
        Ok(())
    }
    fn probe(self: &Arc<Self>) {
        // 录音先听，勾的那一页要靠它分出音乐。
        let mut order: Vec<usize> = (0..self.things.len()).collect();
        order.sort_by_key(|i| self.things[*i].sort != Sort::Audio);
        let next = std::sync::atomic::AtomicUsize::new(0);
        thread::scope(|s| {
            for _ in 0..4 {
                s.spawn(|| {
                    stay_local();
                    while self.live() {
                        let Some(i) = order.get(next.fetch_add(1, Ordering::Relaxed)) else { break };
                        let f = probe(&self.root, &self.things[*i]);
                        lock(&self.known).facts[*i] = Fact { head: *i, ..f };
                    }
                });
            }
        });
        let mut facts = lock(&self.known).facts.clone();
        twins(&self.root, &self.things, &mut facts);
        stacks(&self.things, &mut facts);
        let clone = can_clone(&self.root, &self.desk.root);
        let speed = if clone { None } else { speed(&self.root, &self.things) };
        let on = |i: &usize| self.recorded(*i, &facts) && facts[*i].twin.is_none() && !exported(&self.things[*i].path);
        let on: HashSet<usize> = (0..self.things.len()).filter(on).collect();
        let mut mind = lock(&self.mind);
        if self.live() && !mind.set {
            (mind.on, mind.set) = (on, true);
            if let Err(e) = self.keep(&mind) {
                eprintln!("勾的没存上：{}", e.msg)
            }
        }
        drop(mind);
        let mut known = lock(&self.known);
        *known = Known { facts, ready: true, speed }
    }
    // 视频和录音，勾的时候只列这些。
    fn recorded(&self, i: usize, facts: &[Fact]) -> bool {
        let t = &self.things[i];
        t.no.is_none() && (t.sort == Sort::Video || t.sort == Sort::Audio && !facts[i].music)
    }
    fn sort(&self, i: usize, facts: &[Fact]) -> Sort {
        if facts[i].music { Sort::Music } else { self.things[i].sort }
    }
    // ---------- 画面 ----------

    fn want(self: &Arc<Self>, list: &[usize], first: bool) {
        let list: Vec<usize> = {
            let known = lock(&self.known);
            let need = |i: &&usize| known.facts[**i].pics < 0 && self.things[**i].seen_by_eye();
            list.iter().filter(need).copied().collect()
        };
        let mut work = lock(&self.work);
        for i in list.iter().rev().filter(|_| first) {
            work.queue.push_front(*i)
        }
        if !first {
            work.queue.extend(list)
        }
        while work.hands < 3 && work.hands < work.queue.len() {
            let x = self.clone();
            let run = move || {
                stay_local();
                x.draw()
            };
            if thread::Builder::new().name("cutable-pics".into()).spawn(run).is_err() {
                break;
            }
            work.hands += 1
        }
    }
    fn draw(&self) {
        loop {
            let mut work = lock(&self.work);
            let next = if self.live() { work.queue.pop_front() } else { None };
            let Some(i) = next else {
                work.hands -= 1;
                return;
            };
            let f = lock(&self.known).facts[i].clone();
            if f.pics >= 0 || !work.doing.insert(i) {
                continue;
            }
            drop(work);
            let run = || make(&self.root, &self.dir, i, &self.things[i], &f);
            let n = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run)).unwrap_or(0);
            lock(&self.known).facts[i].pics = n;
            lock(&self.work).doing.remove(&i);
        }
    }
    // 不再看了。手上那几张画面写完再走，不然删记录时撞上，删不干净。
    fn quit(&self) {
        self.gone.store(true, Ordering::Release);
        let end = Instant::now() + Duration::from_secs(5);
        while lock(&self.work).hands > 0 && Instant::now() < end {
            thread::sleep(Duration::from_millis(5))
        }
    }
    // ---------- 给页面 ----------

    // 还在看，还是可以勾了。
    fn state(&self) -> &'static str {
        if lock(&self.known).ready { "pick" } else { "look" }
    }
    fn tile(&self, list: &[usize], known: &Known) -> V {
        let i = list[0];
        let (t, f) = (&self.things[i], &known.facts[i]);
        let mut v = json!({"ids":ids(list), "name":t.name(), "kind":self.sort(i, &known.facts).name(), "count":list.len(), "pic":f.pics > 0});
        if f.secs > 0. {
            v["secs"] = json!(f.secs.round())
        }
        if t.odd && t.no.is_none() {
            v["odd"] = json!(true)
        }
        v
    }
    // 连着拍的叠在一起。
    fn piles(&self, list: &[usize], known: &Known) -> Vec<Vec<usize>> {
        let mut out: Vec<Vec<usize>> = vec![];
        let mut at: HashMap<usize, usize> = HashMap::new();
        for i in list {
            let k = *at.entry(known.facts[*i].head).or_insert(out.len());
            if k == out.len() {
                out.push(vec![])
            }
            out[k].push(*i)
        }
        out
    }
    fn bytes(&self, list: &[usize]) -> u64 {
        list.iter().map(|i| self.things[*i].size).sum()
    }
    // 放不放得下，大约多久。
    fn room(&self, out: &mut V, bytes: u64, known: &Known) {
        let clone = can_clone(&self.root, &self.desk.root);
        let need = if clone { 0 } else { bytes };
        let free = archive::free_space(&self.desk.root).unwrap_or(0);
        out["need"] = json!(need);
        out["free"] = json!(free);
        out["enough"] = json!(need == 0 || free >= need + reserve());
        out["left"] = json!(known.speed.filter(|_| need > 0).map(|s| (need as f64 / s).ceil()));
    }
    fn kept(&self) -> Vec<usize> {
        (0..self.things.len()).filter(|i| self.things[*i].no.is_none()).collect()
    }
    fn show(self: &Arc<Self>) -> V {
        let mut want = vec![];
        let state = self.state();
        let mind = lock(&self.mind);
        let known = lock(&self.known);
        let mut out = json!({"id":self.id, "name":self.name, "folder":self.folder, "state":state});
        if state == "look" {
            let list = self.kept();
            let piles = self.piles(&list, &known);
            let (shown, more) = piles.split_at(piles.len().min(MOST));
            out["files"] = json!(list.len());
            out["bytes"] = json!(self.bytes(&list));
            out["tiles"] = shown.iter().map(|p| self.tile(p, &known)).collect();
            out["more"] = json!(more.iter().map(Vec::len).sum::<usize>())
        } else {
            self.boxes(&mut out, &known, &mind, &mut want)
        }
        drop(known);
        drop(mind);
        self.want(&want, true);
        // 磁盘还剩多少一直在变，放得下就不算变了，免得页面每秒白画一遍。
        let mut same = out.clone();
        same["free"] = if out["enough"] == false { json!(out["free"].as_u64().unwrap_or(0) / 100_000_000) } else { V::Null };
        let v = hex_digest(same.to_string())[..16].to_owned();
        out["v"] = json!(v);
        out
    }
    fn group(&self, i: usize) -> String {
        let dir = split(&self.things[i].path).0;
        if dir.is_empty() { self.name.clone() } else { dir.to_owned() }
    }
    fn boxes(&self, out: &mut V, known: &Known, mind: &Mind, want: &mut Vec<usize>) {
        let kept = self.kept();
        let mut groups: Vec<(String, Vec<usize>)> = vec![];
        for i in kept.iter().filter(|i| self.recorded(**i, &known.facts)) {
            let name = self.group(*i);
            match groups.iter_mut().find(|g| g.0 == name) {
                Some(g) => g.1.push(*i),
                None => groups.push((name, vec![*i])),
            }
        }
        let listed: usize = groups.iter().map(|g| g.1.len()).sum();
        let show = |(name, list): &(String, Vec<usize>)| {
            let on = list.iter().filter(|i| mind.on.contains(i)).count();
            // 一叠里有勾有不勾的，拆开放。
            let mut tiles = vec![];
            for pile in self.piles(list, known) {
                let mut rest = &pile[..];
                while !rest.is_empty() {
                    let on = mind.on.contains(&rest[0]);
                    let n = rest.iter().take_while(|i| mind.on.contains(i) == on).count();
                    let mut v = self.tile(&rest[..n], known);
                    v["on"] = json!(on);
                    tiles.push((v, rest[0], n));
                    rest = &rest[n..]
                }
            }
            let more: usize = tiles.iter().skip(MOST).map(|x| x.2).sum();
            tiles.truncate(MOST);
            let heads: Vec<usize> = tiles.iter().map(|x| x.1).collect();
            let tiles: Vec<V> = tiles.into_iter().map(|x| x.0).collect();
            (json!({"name":name, "files":list.len(), "on":on, "tiles":tiles, "more":more}), heads)
        };
        let shown: Vec<_> = groups.iter().map(show).collect();
        want.extend(shown.iter().flat_map(|x| x.1.clone()));
        out["groups"] = json!(shown.into_iter().map(|x| x.0).collect::<Vec<_>>());
        out["rest"] = json!(kept.len() - listed);
        out["files"] = json!(kept.len());
        let bytes = self.bytes(&kept);
        out["bytes"] = json!(bytes);
        self.room(out, bytes, known)
    }
    // ---------- 改 ----------

    fn act(self: &Arc<Self>, b: &V) -> Res<V> {
        let mut mind = lock(&self.mind);
        if self.gone.load(Ordering::Acquire) || self.starting.load(Ordering::Acquire) {
            return Err(bad(404, "没有在复制的文件夹"));
        }
        if b["action"] != "tick" {
            return Err(bad(400, "操作不对"));
        }
        let old = mind.on.clone();
        let list = match b["group"].as_str() {
            Some(name) => {
                let known = lock(&self.known);
                self.kept().into_iter().filter(|i| self.recorded(*i, &known.facts) && self.group(*i) == name).collect()
            }
            None => numbers(&b["ids"], self.things.len())?,
        };
        let on = b["on"].as_bool().ok_or_else(|| bad(400, "请求格式不对"))?;
        for i in list.into_iter().filter(|i| self.things[*i].no.is_none()) {
            if on { mind.on.insert(i); } else { mind.on.remove(&i); }
        }
        if let Err(e) = self.keep(&mind) {
            mind.on = old;
            return Err(e);
        }
        drop(mind);
        Ok(self.show())
    }
    // 几号文件，放到哪：勾了的进「原片」，别的进「素材」，稿子直接放着，工程整个带。
    // 撞名的放进以原来的文件夹命名的子文件夹。比名字时不分大小写，Mac 的硬盘不分。
    fn places(&self, on: &HashSet<usize>) -> Vec<(usize, String)> {
        let mut taken: HashSet<String> = HashSet::new();
        let mut out = vec![];
        for i in self.kept() {
            let t = &self.things[i];
            let name = t.name();
            let mut tries: Vec<String> = vec![];
            if t.sort == Sort::Project {
                // 只有叫「剪辑工程」的才认得是这支视频的工程。
                tries.push("剪辑工程".into());
                tries.extend((2..1000).map(|n| format!("剪辑工程-{n}")))
            } else {
                let dir = match t.sort {
                    Sort::Video | Sort::Audio if on.contains(&i) => "原片",
                    Sort::Doc => "",
                    _ => "素材",
                };
                // 稿子直接放着，名字不能和放东西的文件夹一样。
                if !(dir.is_empty() && matches!(name, "原片" | "素材" | "BGM" | "封面")) {
                    tries.push(join(dir, name))
                }
                let from: Vec<&str> = split(&t.path).0.split('/').filter(|s| !s.is_empty()).collect();
                let into = if dir.is_empty() { "素材" } else { dir };
                for k in (0..from.len()).rev() {
                    tries.push(format!("{into}/{}/{name}", from[k..].join(" ")))
                }
                tries.extend((2..1000).map(|n| format!("{into}/{}{n}/{name}", from.last().map_or(String::new(), |s| format!("{s} ")))))
            }
            let long = |p: &str| p.split('/').any(|s| s.len() > 240);
            if let Some(to) = tries.into_iter().find(|p| !long(p) && !taken.contains(&plain(p))) {
                taken.insert(plain(&to));
                out.push((i, to))
            }
        }
        out
    }
    fn start(self: &Arc<Self>) -> Res<V> {
        let busy = || bad(409, "正在看…");
        if self.starting.swap(true, Ordering::AcqRel) {
            return Err(busy());
        }
        let made = (|| {
            if self.state() == "look" {
                return Err(busy());
            }
            // 牌子已经挂上，晚来的勾会被挡住。
            let on = lock(&self.mind).on.clone();
            if !real_dir(&self.root) || library::volume(&self.root) != self.volume {
                let disk = self.volume != library::volume(&self.desk.root);
                return Err(bad(409, if disk { "硬盘不在，插回来就接着" } else { "原文件不在了" }));
            }
            let plan = self.to_plan(&on)?;
            let (need, free, _) = plan.room(&self.desk)?;
            if need > 0 && free < need + reserve() {
                return Err(bad(409, "磁盘放不下"));
            }
            let _view = chapters::view(&self.desk)?;
            if self.base.symlink_metadata().map_or(0, |m| m.ino()) != self.ino {
                return Err(bad(409, "视频文件夹改名或移走了"));
            }
            plan.save(&self.dir.join("plan.json"))?;
            let info = json!({"id":self.id, "folder":self.folder, "ino":self.ino, "state":"copy"});
            // 有了这一份就是复制任务，断电以后按它接着抄。
            save(&self.dir.join("state.json"), &info)?;
            Ok((plan, info))
        })();
        let out = made.and_then(|(plan, info)| {
            self.quit();
            let out = launch(&self.desk, self.dir.clone(), plan, &info);
            lock(&DRAFTS).retain(|x| !Arc::ptr_eq(x, self));
            out
        });
        self.starting.store(false, Ordering::Release);
        out
    }
    fn to_plan(&self, on: &HashSet<usize>) -> Res<Plan> {
        let places = self.places(on);
        if places.is_empty() {
            return Err(bad(409, "一个都没带"));
        }
        let (mut items, mut skipped) = (vec![], vec![]);
        let mut dirs: HashSet<String> = HashSet::new();
        let mut folder = |items: &mut Vec<Item>, path: &str| {
            let mut at = String::new();
            for s in path.split('/').filter(|s| !s.is_empty()) {
                at = join(&at, s);
                if dirs.insert(at.clone()) {
                    items.push(Item { kind: Kind::Dir, path: at.clone(), size: 0, unit: 0, to: String::new(), from: None })
                }
            }
        };
        // 总有「原片」，和新建一支视频一样。
        folder(&mut items, "原片");
        for (i, to) in places {
            let thing = &self.things[i];
            folder(&mut items, split(&to).0);
            if !thing.whole {
                items.push(Item { kind: Kind::File, path: to, size: thing.size, unit: 0, to: String::new(), from: Some(thing.path.clone()) });
                continue;
            }
            let (all, lost) = inner(&self.root, &thing.path)?;
            skipped.extend(lost);
            for x in all {
                let rest = x.path.strip_prefix(&thing.path).unwrap_or_default();
                items.push(Item { path: format!("{to}{rest}"), unit: 0, from: Some(x.path.clone()), ..x })
            }
        }
        let mut plan = Plan { root: self.root.clone(), volume: self.volume.clone(), inner: self.inner.clone(), name: self.name.clone(), units: vec![".".into()], items, skipped };
        plan.order();
        Ok(plan)
    }
}
// 「导出」「成片」这类文件夹里的，多半是以前做好的。
fn exported(path: &str) -> bool {
    static RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)导出|成片|输出|渲染|^(exports?|exported|renders?|rendered|outputs?|out|finals?|finished|deliver(y|ables|ies)?)$").unwrap()
    });
    split(path).0.split('/').any(|s| RE.is_match(s.trim()))
}
// 编号写成 1-12,15 这样，页面和这里来回传。
fn ids(list: &[usize]) -> String {
    let mut out: Vec<String> = vec![];
    let mut i = 0;
    while i < list.len() {
        let mut j = i;
        while j + 1 < list.len() && list[j + 1] == list[j] + 1 {
            j += 1
        }
        out.push(if i == j { (list[i] + 1).to_string() } else { format!("{}-{}", list[i] + 1, list[j] + 1) });
        i = j + 1
    }
    out.join(",")
}
fn numbers(v: &V, len: usize) -> Res<Vec<usize>> {
    let wrong = || bad(400, "请求格式不对");
    let n = |s: &str| s.parse::<usize>().ok().filter(|n| (1..=len).contains(n)).ok_or_else(wrong);
    let mut out = vec![];
    for part in v.as_str().ok_or_else(wrong)?.split(',') {
        let (a, b) = part.split_once('-').unwrap_or((part, part));
        let (a, b) = (n(a)?, n(b)?);
        if a > b {
            return Err(wrong());
        }
        out.extend(a - 1..b)
    }
    Ok(out)
}

// ---------- 接口 ----------

pub fn get(d: &Desk, query: &Q) -> Res<V> {
    let id = q(query, "id");
    if id.is_empty() {
        let one = |x: &Arc<Draft>| json!({"id":x.id, "state":x.state(), "drawing":lock(&x.work).hands > 0, "files":x.kept().len()});
        return Ok(json!({"items":all(d).iter().map(one).collect::<Vec<_>>()}));
    }
    let x = find(d, id).ok_or_else(|| bad(404, "没有在复制的文件夹"))?;
    let v = x.show();
    Ok(if v["v"] == q(query, "v") { json!({"v":v["v"], "same":true}) } else { v })
}
pub fn act(d: &Arc<Desk>, b: &V) -> Res<V> {
    if b["ticket"].is_string() {
        return create(d, b);
    }
    let x = find(d, strv(b, "id")).ok_or_else(|| bad(404, "没有在复制的文件夹"))?;
    if b["action"] == "start" {
        return x.start();
    }
    x.act(b)
}
pub fn pic(d: &Desk, query: &Q) -> Res<Response> {
    let none = || bad(404, "没有画面");
    let x = find(d, q(query, "id")).ok_or_else(none)?;
    let i = q(query, "n").parse::<usize>().ok().and_then(|n| n.checked_sub(1)).filter(|i| *i < x.things.len());
    let bytes = fs::read(picture(&x.dir, i.ok_or_else(none)?)).map_err(|_| none())?;
    let r = Response::builder()
        .header("Content-Type", "image/jpeg")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=3600");
    Ok(r.body(bytes.into()).unwrap())
}

// 还没点开始的，不能往里加东西。
pub fn waiting(d: &Desk, id: &str) -> Res<()> {
    match find(d, id) {
        Some(_) => Err(bad(409, "还没开始复制")),
        None => Ok(()),
    }
}

// ---------- 打开、退出、不要了 ----------

pub(super) fn resume(d: &Arc<Desk>, dir: &Path, list: &V) -> bool {
    let Ok(info) = read_json(&dir.join("draft.json")) else { return false };
    let mut list = list.as_array().into_iter().flatten();
    if !list.any(|v| v["id"] == info["id"]) {
        return false;
    }
    let Some(x) = Draft::open(d, dir.into(), &info) else { return false };
    let x = Arc::new(x);
    x.recall();
    // 上次抽了一半的画面重新抽。
    let _ = fs::remove_dir_all(dir.join("pics"));
    let _ = fs::create_dir_all(dir.join("pics"));
    lock(&DRAFTS).push(x.clone());
    x.begin().is_ok()
}
pub(super) fn leave(d: &Desk) {
    let mine = all(d);
    for x in &mine {
        x.gone.store(true, Ordering::Release)
    }
    lock(&DRAFTS).retain(|x| x.desk.instance != d.instance);
}
// 从视频库删掉了。里面什么都还没放，空文件夹收走；自己放了东西进去的留着。
pub(super) fn drop_out(d: &Arc<Desk>, id: &str) -> Option<&'static str> {
    let x = find(d, id)?;
    x.quit();
    lock(&DRAFTS).retain(|y| !Arc::ptr_eq(y, &x));
    let _ = fs::remove_dir_all(&x.dir);
    let same = x.base.symlink_metadata().is_ok_and(|m| m.is_dir() && m.ino() == x.ino);
    if same {
        let _ = fs::remove_file(x.base.join(".DS_Store"));
    }
    if same && fs::remove_dir(&x.base).is_ok() {
        let _ = archive::forget(d, &x.id);
        return Some("trashed");
    }
    Some("left")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_both_ways() {
        assert_eq!(numbers(&json!("1-3,5,7"), 9).ok(), Some(vec![0, 1, 2, 4, 6]));
        assert_eq!(ids(&[0, 1, 2, 4, 6]), "1-3,5,7");
        for s in ["", "0", "10", "3-1", "a", "1-99999999999999999999", "../x"] {
            assert!(numbers(&json!(s), 9).is_err(), "{s}");
        }
    }
}
