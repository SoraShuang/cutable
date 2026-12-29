// 还没点「开始复制」的：先建一支空视频，看清里面有什么，Agent 编排或者自己勾。
// 每一支的记录放在 folders/<编号>/，点了开始就在同一个地方变成复制任务。
use super::{scan::*, table::*, tools::*, *};
use axum::response::Response;
use std::{collections::VecDeque, sync::Condvar};

const ROW: usize = 5;
const MOST: usize = 600;

#[derive(Default)]
pub(super) struct Mind {
    pub table: Option<Table>, // 有方案了
    on: HashSet<usize>,   // 自己勾的
    pub seen: Vec<bool>,      // Agent 看过的
    pub fails: u8,            // 交了几次都不对
    pub round: String,        // 上面几次是哪一句话以后交的
    asked: bool,          // 交给 Agent 了，或者没有 Agent 可交
}
#[derive(Default)]
pub(super) struct Known {
    pub facts: Vec<Fact>,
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
    pub(super) dir: PathBuf,
    base: PathBuf,
    desk: Arc<Desk>,
    pub(super) root: PathBuf,
    volume: Option<String>,
    inner: Option<PathBuf>,
    pub(super) lang: String,
    pub(super) things: Vec<Thing>,
    pub(super) known: Mutex<Known>,
    pub(super) mind: Mutex<Mind>,
    work: Mutex<Work>,
    made: Condvar,
    gone: AtomicBool,    // 不要了，或者开始复制了
    pub(super) starting: AtomicBool, // 正在开始，不能再让 Agent 动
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
    let lang = match strv(b, "lang") {
        "" => if words::english() { "en" } else { "zh" },
        s @ ("zh" | "en") => s,
        _ => return Err(bad(400, "请求格式不对")),
    };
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
            "lang":lang, "things":things.iter().map(Thing::save).collect::<Vec<_>>()});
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
        let n = things.len();
        let mind = Mind { seen: vec![false; n], ..Default::default() };
        let blank = Fact { pics: -1, ..Default::default() };
        let facts = (0..n).map(|head| Fact { head, ..blank.clone() }).collect();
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
            lang: strv(info, "lang").into(),
            things,
            known: Mutex::new(Known { facts, ..Default::default() }),
            mind: Mutex::new(mind),
            work: Mutex::default(),
            made: Condvar::new(),
            gone: AtomicBool::new(false),
            starting: AtomicBool::new(false),
        })
    }
    // 上次的方案接着用。
    fn recall(&self) {
        let Ok(v) = read_json(&self.dir.join("table.json")) else { return };
        let n = self.things.len();
        let mut mind = lock(&self.mind);
        mind.table = Table::load(&v["table"], n);
        let list = |k: &str| v[k].as_array().into_iter().flatten().filter_map(|x| Some(x.as_u64()? as usize)).filter(|i| *i < n).collect::<Vec<_>>();
        mind.on = list("on").into_iter().collect();
        for i in list("seen") {
            mind.seen[i] = true
        }
        mind.asked = v["asked"] == true;
    }
    pub(super) fn keep(&self, mind: &Mind) -> Res<()> {
        let v = json!({"table":mind.table.as_ref().map(Table::save), "on":mind.on, "asked":mind.asked,
            "seen":(0..mind.seen.len()).filter(|i| mind.seen[*i]).collect::<Vec<_>>()});
        save_bytes(&self.dir.join("table.json"), &serde_json::to_vec(&v)?)
    }
    pub fn frozen(&self) -> bool {
        self.starting.load(Ordering::Acquire)
    }
    pub(super) fn live(&self) -> bool {
        !self.gone.load(Ordering::Acquire) && !stopping()
    }
    // 后台：先把每个文件看一眼，再交给 Agent。没有 Agent 就自己勾。
    fn begin(self: &Arc<Self>) -> Res<()> {
        let x = self.clone();
        let run = move || {
            stay_local();
            x.probe();
            if x.live() && !lock(&x.mind).asked {
                x.ask()
            }
            // 画面在后台慢慢抽，先抽每一叠的头一张。
            if x.live() {
                x.want(&(0..x.things.len()).collect::<Vec<_>>(), false)
            }
        };
        thread::Builder::new().name("cutable-sort".into()).spawn(run)?;
        Ok(())
    }
    fn probe(self: &Arc<Self>) {
        // 录音先听，自己勾那一页要靠它分出音乐。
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
        if !mind.asked {
            mind.on = on
        }
        drop(mind);
        let mut known = lock(&self.known);
        *known = Known { facts, ready: true, speed }
    }
    // 视频和录音，自己勾的时候只列这些。
    fn recorded(&self, i: usize, facts: &[Fact]) -> bool {
        let t = &self.things[i];
        t.no.is_none() && (t.sort == Sort::Video || t.sort == Sort::Audio && !facts[i].music)
    }
    pub(super) fn sort(&self, i: usize, facts: &[Fact]) -> Sort {
        if facts[i].music { Sort::Music } else { self.things[i].sort }
    }
    fn ask(self: &Arc<Self>) {
        // 上次问过了，记录还没存上就断了的，不再问一遍。一家都没连，本来就该自己勾。
        if chat::sorting(&self.desk, self.ino).is_none() {
            if let Err(e) = chat::sort(&self.desk, &self.id, &self.name, &self.lang) {
                eprintln!("没交给 Agent：{}", e.msg)
            }
        }
        let mut mind = lock(&self.mind);
        mind.asked = true;
        if let Err(e) = self.keep(&mind) {
            eprintln!("方案没存上：{e}")
        }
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
                self.made.notify_all();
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
            self.made.notify_all()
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
    // 等每个文件都看过一眼。编号怎么叠，看完才定得下来。
    pub(super) fn known_all(&self) {
        let end = Instant::now() + Duration::from_secs(120);
        while !lock(&self.known).ready && self.live() && Instant::now() < end {
            thread::sleep(Duration::from_millis(50))
        }
    }
    // 等这几个的画面。等太久就先用有的。
    pub(super) fn wait(self: &Arc<Self>, list: &[usize]) {
        self.want(list, true);
        let end = Instant::now() + Duration::from_secs(40);
        loop {
            let left = {
                let known = lock(&self.known);
                list.iter().any(|i| known.facts[*i].pics < 0 && self.things[*i].seen_by_eye())
            };
            if !left || !self.live() || Instant::now() > end {
                return;
            }
            let work = lock(&self.work);
            drop(self.made.wait_timeout(work, Duration::from_millis(200)))
        }
    }

    // ---------- 给页面 ----------

    // 现在是哪一种样子，Agent 忙不忙，为什么要自己勾。
    pub(super) fn state(&self, mind: &Mind) -> (&'static str, bool, &'static str) {
        let ready = lock(&self.known).ready;
        let round = chat::sorting(&self.desk, self.ino);
        let busy = matches!(round, Some("running"));
        if mind.table.is_some() {
            return ("ready", busy, "");
        }
        if !ready || !mind.asked || busy {
            return ("look", busy, "");
        }
        let why = match round {
            Some("") => "plan", // 说完了，可是没交出方案
            Some(code) => code,
            None => "",
        };
        ("pick", false, why)
    }
    fn tile(&self, list: &[usize], known: &Known, mind: &Mind) -> V {
        let i = list[0];
        let (t, f) = (&self.things[i], &known.facts[i]);
        let mut v = json!({"ids":ids(list), "name":t.name(), "kind":self.sort(i, &known.facts).name(), "count":list.len(), "pic":f.pics > 0});
        if f.secs > 0. {
            v["secs"] = json!(f.secs.round())
        }
        let private = match &mind.table {
            Some(t) => list.iter().any(|i| t.private.contains(i)),
            None => false,
        };
        if private {
            v["private"] = json!(true)
        }
        if t.odd && t.no.is_none() {
            v["odd"] = json!(true)
        }
        v
    }
    // 连着拍的叠在一起。被分到别处去的，各叠各的。
    pub(super) fn piles(&self, list: &[usize], known: &Known) -> Vec<Vec<usize>> {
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
    fn tiles(&self, list: &[usize], most: usize, known: &Known, mind: &Mind) -> (Vec<V>, usize, Vec<usize>) {
        let piles = self.piles(list, known);
        let shown = &piles[..piles.len().min(most)];
        let tiles = shown.iter().map(|p| self.tile(p, known, mind)).collect();
        // 一叠也算好几个，点不开的时候「+11」说的是还有几个文件。
        let left = if most == ROW { list.len() - shown.len() } else { piles[shown.len()..].iter().map(Vec::len).sum() };
        (tiles, left, shown.iter().map(|p| p[0]).collect())
    }
    pub(super) fn bytes(&self, list: &[usize]) -> u64 {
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
    pub(super) fn kept(&self) -> Vec<usize> {
        (0..self.things.len()).filter(|i| self.things[*i].no.is_none()).collect()
    }
    pub fn show(self: &Arc<Self>) -> V {
        let mut want = vec![];
        let mind = lock(&self.mind);
        let (state, busy, why) = self.state(&mind);
        let known = lock(&self.known);
        let mut out = json!({"id":self.id, "name":self.name, "folder":self.folder, "state":state, "busy":busy});
        match (&mind.table, state) {
            (Some(t), _) => self.plan(t, &mut out, &known, &mind, &mut want),
            (_, "look") => {
                let list = self.kept();
                let (mut tiles, more, heads) = self.tiles(&list, MOST, &known, &mind);
                for (v, i) in tiles.iter_mut().zip(&heads) {
                    if mind.seen[*i] {
                        v["seen"] = json!(true)
                    }
                }
                out["files"] = json!(list.len());
                out["bytes"] = json!(self.bytes(&list));
                out["seen"] = json!(mind.seen.iter().filter(|s| **s).count());
                out["tiles"] = json!(tiles);
                out["more"] = json!(more);
                if known.ready {
                    want = heads
                }
            }
            _ => {
                out["why"] = json!(why);
                self.boxes(&mut out, &known, &mind, &mut want)
            }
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
    fn plan(&self, t: &Table, out: &mut V, known: &Known, mind: &Mind, want: &mut Vec<usize>) {
        let mut at: HashMap<At, Vec<usize>> = HashMap::new();
        for i in 0..self.things.len() {
            if let Some(to) = t.lands(i) {
                at.entry(to).or_default().push(i)
            }
        }
        let get = |u: u32, w: What| at.get(&(u, w)).cloned().unwrap_or_default();
        let single = [(0, self.name.clone())];
        let rows = if t.chapters.is_empty() { &single[..] } else { &t.chapters[..] };
        let mut chapters = vec![];
        for (u, name) in rows {
            let (raw, clip, project) = (get(*u, What::Raw), get(*u, What::Clip), get(*u, What::Project));
            let all = [&raw[..], &clip, &project].concat();
            let (tiles, more, heads) = self.tiles(&all, ROW, known, mind);
            want.extend(heads);
            let unit = if *u == 0 { ".".into() } else { format!("c{u}") };
            let mut v = json!({"unit":unit, "name":name, "raw":raw.len(), "clip":clip.len(), "bytes":self.bytes(&all), "tiles":tiles, "more":more});
            if !project.is_empty() {
                v["project"] = json!(project.len())
            }
            chapters.push(v)
        }
        out["chapters"] = json!(chapters);
        let clip = if t.chapters.is_empty() { vec![] } else { get(0, What::Clip) };
        let (bgm, cover, doc) = (get(0, What::Bgm), get(0, What::Cover), get(0, What::Doc));
        let all = [&bgm[..], &cover, &doc, &clip].concat();
        out["shared"] = if all.is_empty() {
            V::Null
        } else {
            let (tiles, more, heads) = self.tiles(&all, ROW, known, mind);
            want.extend(heads);
            json!({"bgm":bgm.len(), "cover":cover.len(), "doc":doc.len(), "clip":clip.len(), "bytes":self.bytes(&all), "tiles":tiles, "more":more})
        };
        let mut what: Vec<&str> = vec![];
        let mut count = 0;
        let mut ask = vec![];
        for (i, s) in t.slots.iter().enumerate() {
            match s {
                Slot::Skip(why) => {
                    count += 1;
                    if !why.is_empty() && !what.contains(&why.as_str()) {
                        what.push(why)
                    }
                }
                Slot::Ask(list, pick) => {
                    let mut v = self.tile(&[i], known, mind);
                    v["options"] = json!(labels(t, list));
                    v["pick"] = json!(pick);
                    want.push(i);
                    ask.push(v)
                }
                _ => (),
            }
        }
        out["skip"] = json!({"count":count, "what":what});
        out["ask"] = json!(ask);
        let coming: Vec<usize> = (0..self.things.len()).filter(|i| t.lands(*i).is_some()).collect();
        let bytes = self.bytes(&coming);
        out["files"] = json!(coming.len());
        out["bytes"] = json!(bytes);
        self.room(out, bytes, known)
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
                    let mut v = self.tile(&rest[..n], known, mind);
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
    // 点开一章，或者点开「整支共用」「没带进来」。
    fn open_unit(self: &Arc<Self>, unit: &str) -> Res<V> {
        let mind = lock(&self.mind);
        let known = lock(&self.known);
        let t = mind.table.as_ref().ok_or_else(|| bad(409, "这一章已经不在了"))?;
        let mut out = json!({"unit":unit});
        let mut more = json!({});
        let mut want = vec![];
        let mut put = |key: &str, list: Vec<usize>, always: bool| {
            if list.is_empty() && !always {
                return;
            }
            let (mut tiles, left, heads) = self.tiles(&list, MOST, &known, &mind);
            if key == "skip" {
                for (v, i) in tiles.iter_mut().zip(&heads) {
                    if let Slot::Skip(why) = &t.slots[*i] {
                        v["why"] = json!(why)
                    }
                    if self.things[*i].stuck || self.things[*i].whole && self.things[*i].sort != Sort::Project {
                        v["fixed"] = json!(true)
                    }
                }
            }
            out[key] = json!(tiles);
            if left > 0 {
                more[key] = json!(left)
            }
            want.extend(heads)
        };
        let get = |to: At| (0..self.things.len()).filter(|i| t.lands(*i) == Some(to)).collect::<Vec<_>>();
        match unit {
            "skip" => put("skip", (0..self.things.len()).filter(|i| matches!(t.slots[*i], Slot::Skip(_))).collect(), true),
            "shared" => {
                for w in [What::Bgm, What::Cover, What::Doc] {
                    put(w.key(), get((0, w)), true)
                }
                put("clip", if t.chapters.is_empty() { vec![] } else { get((0, What::Clip)) }, true)
            }
            _ => {
                let u = self.unit(t, unit)?;
                put("raw", get((u, What::Raw)), true);
                put("clip", get((u, What::Clip)), true);
                put("project", get((u, What::Project)), false)
            }
        }
        out["more"] = more;
        drop(known);
        drop(mind);
        self.want(&want, true);
        Ok(out)
    }
    fn unit(&self, t: &Table, unit: &str) -> Res<u32> {
        if unit == "." && t.chapters.is_empty() {
            return Ok(0);
        }
        let u = unit.strip_prefix('c').and_then(|s| s.parse().ok());
        u.filter(|u| t.chapters.iter().any(|c| c.0 == *u)).ok_or_else(|| bad(409, "这一章已经不在了"))
    }

    // ---------- 改 ----------

    fn act(self: &Arc<Self>, b: &V) -> Res<V> {
        let mut mind = lock(&self.mind);
        if self.gone.load(Ordering::Acquire) || self.starting.load(Ordering::Acquire) {
            return Err(bad(404, "没有在复制的文件夹"));
        }
        let old = mind.on.clone();
        if b["action"] == "tick" {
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
        } else {
            let before = mind.table.clone();
            let mut t = before.clone().ok_or_else(|| bad(409, "这个文件已经不在方案里"))?;
            let one = |t: &Table| self.unit(t, strv(b, "unit")).and_then(|u| if u == 0 { Err(bad(400, "操作不对")) } else { Ok(u) });
            match strv(b, "action") {
                "rename" => {
                    let u = one(&t)?;
                    t.rename(u, strv(b, "name"))?
                }
                "merge" => {
                    let u = one(&t)?;
                    let up = t.above(u)?;
                    t.merge(u, up)
                }
                "drop" => {
                    let u = one(&t)?;
                    t.drop(u)?
                }
                "put" => {
                    let what = match strv(b, "as") {
                        "raw" => Some(What::Raw),
                        "clip" => Some(What::Clip),
                        "skip" => None,
                        _ => return Err(bad(400, "操作不对")),
                    };
                    t.put(&numbers(&b["ids"], self.things.len())?, what, &self.things)?
                }
                "choose" => {
                    let pick = match &b["option"] {
                        V::Null => None,
                        v => Some(v.as_u64().ok_or_else(|| bad(400, "请求格式不对"))? as usize),
                    };
                    for i in numbers(&b["ids"], self.things.len())? {
                        t.choose(i, pick)?
                    }
                }
                _ => return Err(bad(400, "操作不对")),
            }
            mind.table = Some(t);
            if let Err(e) = self.keep(&mind) {
                mind.table = before;
                return Err(e);
            }
        }
        drop(mind);
        Ok(self.show())
    }
    // 自己勾的，变成一样的一张表：勾了的原片，别的素材，稿子直接放着，不分章。
    fn ticked(&self, mind: &Mind) -> Table {
        let mut t = Table::new(&self.things);
        for (i, thing) in self.things.iter().enumerate().filter(|(_, t)| t.no.is_none()) {
            let what = match usual(thing) {
                What::Raw if !mind.on.contains(&i) => What::Clip,
                w => w,
            };
            t.slots[i] = Slot::Put((0, what))
        }
        t
    }
    fn start(self: &Arc<Self>) -> Res<V> {
        let busy = || bad(409, "Agent 还在改，等它说完");
        if self.starting.swap(true, Ordering::AcqRel) {
            return Err(busy());
        }
        let made = (|| {
            let mind = lock(&self.mind);
            // 先挂上牌子再看它忙不忙：晚来的话会被挡住，早来的这里看得到。
            let (state, running, _) = self.state(&mind);
            if state == "look" || running {
                return Err(busy());
            }
            // Agent 编排的，放好以后让它说一句。
            let tell = mind.table.is_some();
            let table = mind.table.clone().unwrap_or_else(|| self.ticked(&mind));
            drop(mind);
            if !real_dir(&self.root) || library::volume(&self.root) != self.volume {
                let disk = self.volume != library::volume(&self.desk.root);
                return Err(bad(409, if disk { "硬盘不在，插回来就接着" } else { "原文件不在了" }));
            }
            let plan = self.to_plan(&table, tell)?;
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
            if plan.units.len() == 1 {
                chat::undivided(&self.desk, self.ino)
            }
            let out = launch(&self.desk, self.dir.clone(), plan, &info);
            lock(&DRAFTS).retain(|x| !Arc::ptr_eq(x, self));
            out
        });
        self.starting.store(false, Ordering::Release);
        out
    }
    fn to_plan(&self, t: &Table, tell: bool) -> Res<Plan> {
        let places = t.places(&self.things);
        if places.is_empty() {
            return Err(bad(409, "一个都没带"));
        }
        let units = t.units();
        let (mut items, mut skipped) = (vec![], vec![]);
        let mut dirs: HashSet<String> = HashSet::new();
        let mut folder = |items: &mut Vec<Item>, path: &str, unit: usize| {
            let mut at = String::new();
            for s in path.split('/').filter(|s| !s.is_empty()) {
                at = join(&at, s);
                if dirs.insert(at.clone()) {
                    items.push(Item { kind: Kind::Dir, path: at.clone(), size: 0, unit, to: String::new(), from: None })
                }
            }
        };
        // 每一章都有「原片」，和「加一章」一样。
        for (u, name) in units.iter().enumerate().skip(usize::from(units.len() > 1)) {
            folder(&mut items, &if u == 0 { "原片".into() } else { join(name, "原片") }, u)
        }
        for (i, u, to) in places {
            let thing = &self.things[i];
            folder(&mut items, split(&to).0, u);
            if !thing.whole {
                items.push(Item { kind: Kind::File, path: to, size: thing.size, unit: u, to: String::new(), from: Some(thing.path.clone()) });
                continue;
            }
            let (all, lost) = inner(&self.root, &thing.path)?;
            skipped.extend(lost);
            for x in all {
                let rest = x.path.strip_prefix(&thing.path).unwrap_or_default();
                items.push(Item { path: format!("{to}{rest}"), unit: u, from: Some(x.path.clone()), ..x })
            }
        }
        let mut plan = Plan { root: self.root.clone(), volume: self.volume.clone(), inner: self.inner.clone(), name: self.name.clone(), units, items, skipped, tell };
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
// 选项上写什么：分得清就只写章名，或者只写类别。
pub(super) fn labels(t: &Table, list: &[Option<At>]) -> Vec<V> {
    let some: Vec<At> = list.iter().flatten().copied().collect();
    let units: HashSet<u32> = some.iter().map(|a| a.0).collect();
    let name = |u: u32| t.chapters.iter().find(|c| c.0 == u).map(|c| c.1.clone());
    list.iter()
        .map(|o| {
            let Some((u, what)) = o else { return json!({"label":"不带"}) };
            let alone = some.iter().filter(|a| a.0 == *u).count() == 1;
            match name(*u) {
                Some(n) if units.len() > 1 && alone => json!({"label":n, "own":true}),
                Some(n) if units.len() > 1 => json!({"label":format!("{n} · {}", what.word()), "own":true}),
                None if units.len() > 1 && alone => json!({"label":"整支共用"}),
                _ => json!({"label":what.word()}),
            }
        })
        .collect()
}

// ---------- 接口 ----------

pub fn get(d: &Desk, query: &Q) -> Res<V> {
    let id = q(query, "id");
    if id.is_empty() {
        let one = |x: &Arc<Draft>| {
            let mind = lock(&x.mind);
            let (state, busy, _) = x.state(&mind);
            json!({"id":x.id, "state":state, "busy":busy, "seen":mind.seen.iter().filter(|s| **s).count(), "files":x.kept().len()})
        };
        return Ok(json!({"items":all(d).iter().map(one).collect::<Vec<_>>()}));
    }
    let x = find(d, id).ok_or_else(|| bad(404, "没有在复制的文件夹"))?;
    if !q(query, "unit").is_empty() {
        return x.open_unit(q(query, "unit"));
    }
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
    let bytes = fs::read(picture(&x.dir, i.ok_or_else(none)?, 0)).map_err(|_| none())?;
    let r = Response::builder()
        .header("Content-Type", "image/jpeg")
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "private, max-age=3600");
    Ok(r.body(bytes.into()).unwrap())
}

// 这支视频有主对话：在编排的，或者照方案分了章、正在放进来的。
pub fn led(d: &Desk, id: &str) -> bool {
    find(d, id).is_some() || jobs(d).iter().any(|j| j.id == id && j.plan.tell && j.plan.units.len() > 1)
}
// 不要了的，先让 Agent 停下。
pub fn hush(d: &Arc<Desk>, ids: &V) {
    for id in ids.as_array().into_iter().flatten().filter_map(V::as_str) {
        if find(d, id).is_some() {
            if let Err(e) = chat::halt(d, id) {
                eprintln!("Agent 没停下：{}", e.msg)
            }
        }
    }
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
