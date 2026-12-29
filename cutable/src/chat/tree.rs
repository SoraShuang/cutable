// 一支视频的主对话、章节、帮手和完成通知。持有对话锁时，不再去拿章节锁。
use super::*;

pub(super) enum Source<'a> {
    Page,
    Tool(&'a tools::Permit),
    Wake(&'a Key, Uuid),
    Folder,          // 刚拖进来的文件夹，CuTable 替用户说的
    Placed(&'a str), // 文件都放好了
}

impl Place {
    pub(super) fn kind(&self) -> &'static str {
        match self.selector.as_str() {
            "" => "chapter",
            "main" => "main",
            _ => "helper",
        }
    }
    pub(super) fn unit(&self) -> &str {
        if self.root {
            "."
        } else {
            self.dir.file_name().and_then(|n| n.to_str()).unwrap_or("")
        }
    }
    pub(super) fn current(&self) -> bool {
        if self.chapter == 0 {
            ino(&self.dir) == Some(self.video)
        } else {
            identity(&self.dir, self.root) == Some((self.video, self.chapter))
        }
    }
}

pub(super) fn valid(c: &V) -> bool {
    !strv(c, "id").is_empty()
        && c["video"].is_u64()
        && match strv(c, "kind") {
            "chapter" => c["chapter"].is_u64() && c["parent"].is_null(),
            "helper" => {
                c["parent"].is_string()
                    && c["name"].is_string()
                    && Uuid::parse_str(strv(c, "id"))
                        .is_ok_and(|id| id.to_string() == strv(c, "id"))
            }
            "main" => c["parent"].is_null() && c["chapter"].is_null(),
            _ => false,
        }
        && (c["inbox"].is_null()
            || c["inbox"].as_array().is_some_and(|a| {
                a.iter()
                    .all(|r| r["id"].is_string() && r["text"].is_string())
            }))
        && (c["steps"].is_null()
            || c["steps"].as_array().is_some_and(|a| {
                a.iter()
                    .all(|m| matches!(strv(m, "kind"), "image" | "step"))
            }))
        && c["sessions"].is_object()
        && c["msgs"].as_array().is_some_and(|ms| {
            ms.iter()
                .all(|m| m["key"].is_string() && m["kind"].is_string())
        })
}

pub(super) fn interrupted(c: &mut V) {
    c.as_object_mut().unwrap().shift_remove("notify");
    for m in msgs(c).iter_mut().filter(|m| m["kind"] == "cut") {
        for i in m["items"].as_array_mut().into_iter().flatten() {
            if i["state"] == "running" {
                i["state"] = json!("stopped");
            }
        }
    }
}

fn names(base: &Path) -> HashMap<u64, String> {
    let mut names = HashMap::new();
    if let Some(id) = ino(base) {
        names.insert(id, ".".into());
    }
    for e in fs::read_dir(base).into_iter().flatten().flatten() {
        if let (Some(n), Ok(s)) = (ino(&e.path()), e.file_name().into_string()) {
            names.insert(n, s);
        }
    }
    names
}

pub(super) fn locate(d: &Arc<Desk>, id: &str, unit: &str, selector: &str) -> Res<Place> {
    if selector.is_empty() {
        return place(d, id, unit);
    }
    // 轮询只等待正在进行的目录变更，别把后续扫描也锁住。派活登记前会再次检查目录编号。
    drop(chapters::view(d)?);
    let mut items = list(d)?.as_array().cloned().unwrap_or_default();
    let video = archive::get_video(d, &mut items, Some(id))?;
    let folder = strv(&video, "folder");
    let missing = || bad(404, "没有这条对话");
    if !archive::single_folder(folder) {
        return Err(missing());
    }
    let dir = inside(d, folder)?;
    if dir != d.root.join(folder) {
        return Err(missing());
    }
    let video = ino(&dir).ok_or_else(missing)?;
    let mut p = Place {
        id: id.into(),
        selector: selector.into(),
        file: book_file(d),
        dir,
        chapter: 0,
        root: true,
        video,
    };
    if selector == "main" {
        if !folders::led(d, id) && !chapters::divided(d, folder)? {
            return Err(missing());
        }
    } else {
        let mut st = lock();
        let h = room(&mut st, &(p.file.clone(), selector.into()))?;
        if h["kind"] != "helper" || h["video"] != video {
            return Err(missing());
        }
        p.chapter = h["chapter"].as_u64().unwrap_or(0);
        drop(st);
        if p.chapter != 0 && p.chapter != video {
            let name = names(&p.dir).remove(&p.chapter).ok_or_else(missing)?;
            p.dir.push(name);
            p.root = false;
        }
    }
    Ok(p)
}

fn state(c: &V) -> &'static str {
    match strv(c, "state") {
        "starting" | "running" => "running",
        "failed" => "failed",
        "stopped" => "stopped",
        _ => "done",
    }
}

pub(super) fn decorate(out: &mut V, c: &V, p: &Place, book: &V) {
    out["kind"] = json!(p.kind());
    if p.kind() == "helper" {
        out["name"] = c["name"].clone();
        out["parent"] = if p.chapter == 0 {
            json!({"kind":"main"})
        } else {
            json!({"kind":"chapter","unit":p.unit()})
        };
        return;
    }
    let mut helpers = vec![];
    for h in chats(book)
        .filter(|h| h["kind"] == "helper" && h["parent"] == c["id"] && h["video"] == p.video)
    {
        helpers.push(json!({"id":h["id"],"name":h["name"],"agent":h["agent"],"model":h["model"],"state":state(h),
            "since":h["since"],"at":h["at"]}));
    }
    helpers.reverse();
    out["helpers"] = json!(helpers);
}
pub(super) fn display(
    m: &mut V,
    p: &Place,
    d: &Desk,
    cache: &OnceLock<HashMap<u64, String>>,
) -> bool {
    if m["kind"] == "cut" {
        let units = cache.get_or_init(|| names(&p.dir));
        let Some(items) = m["items"].as_array_mut() else {
            return false;
        };
        items.retain_mut(|i| {
            let Some(name) = i["chapter"].as_u64().and_then(|n| units.get(&n)) else {
                return false;
            };
            *i = json!({"unit":name,"agent":i["agent"],"state":i["state"],"since":i["since"]});
            true
        });
        return !items.is_empty();
    }
    if m["kind"] == "image" {
        m["path"] = json!(rel(&d.root, &p.dir.join("素材").join(strv(m, "path"))));
    }
    true
}

pub(super) fn status(book: &V, c: &V) -> V {
    let helper = chats(book)
        .find(|h| h["kind"] == "helper" && h["parent"] == c["id"] && state(h) == "running");
    let mut line = String::new();
    if let Some(m) = c["msgs"]
        .as_array()
        .into_iter()
        .flatten()
        .rfind(|m| m["kind"] == "agent" && m["hide"] != true)
    {
        line = strv(m, "text")
            .replace(['\n', '\r'], " ")
            .chars()
            .take(80)
            .collect();
    }
    let mut since = &c["since"];
    let active = state(c) == "running";
    if !active {
        if let Some(h) = helper {
            since = &h["since"];
        }
    }
    let s = if active || helper.is_some() {
        Some("running")
    } else if state(c) == "failed" {
        Some("failed")
    } else {
        None
    };
    let mut v = json!({"state":s,"since":since,"agent":c["agent"],"line":line});
    if c["unseen"].is_string() {
        v["v"] = c["unseen"].clone();
    }
    v
}

pub(super) fn board(d: &Arc<Desk>, old: &str) -> Res<V> {
    // 只看档案和目录编号，不为每一章读 Git、缩略图、素材或线上状态。
    // 轮询只等待正在进行的目录变更，别把后续扫描也锁住。派活登记前会再次检查目录编号。
    drop(chapters::view(d)?);
    let mut all = list(d)?.as_array().cloned().unwrap_or_default();
    archive::with_folders(d, &mut all)?;
    let mut videos = json!({});
    let file = book_file(d);
    retry_recovery(&mut lock(), &file);
    for v in all {
        let folder = strv(&v, "folder");
        if !archive::single_folder(folder) {
            continue;
        }
        let base = d.root.join(folder);
        let Some(video) = ino(&base) else { continue };
        let units = names(&base);
        let mut st = lock();
        let book = book(&mut st, &file)?;
        let mut rows = json!({});
        let mut main = None;
        let mut running = 0;
        for c in chats(book).filter(|c| c["video"] == video) {
            if c["kind"] == "main" && state(c) == "running" {
                main = Some("running");
            }
            if c["kind"] != "chapter" {
                continue;
            }
            let Some(unit) = c["chapter"].as_u64().and_then(|n| units.get(&n)) else {
                continue;
            };
            let row = status(book, c);
            if row["state"] == "running" {
                running += 1;
            }
            rows[unit] = row;
        }
        videos[strv(&v, "id")] = json!({"running":running,"main":main,"chapters":rows});
    }
    let rev = hex_digest(videos.to_string())[..16].to_string();
    Ok(if old == rev {
        json!({"rev":rev,"same":true})
    } else {
        json!({"rev":rev,"videos":videos})
    })
}
pub(super) fn seen(d: &Arc<Desk>, b: &V) -> Res<V> {
    let p = place(d, strv(b, "id"), strv(b, "unit"))?;
    settle(&p)?;
    let mut st = lock();
    if let Some(k) = p.chat(&mut st)? {
        let c = room(&mut st, &k)?;
        if !c["unseen"].is_null() {
            let old = c["unseen"].take();
            if let Err(e) = write(&mut st, &k) {
                room(&mut st, &k)?["unseen"] = old;
                return Err(e);
            }
        }
    }
    Ok(json!({"ok":true}))
}

// 同一轮连续派活只放一张卡。存目录编号，给页面时才填现在的名字。
pub(super) fn card(
    st: &mut State,
    caller: &tools::Permit,
    chapter: u64,
    agent: &str,
    since: &V,
    dispatch: &V,
) -> Res<V> {
    let c = room(st, &caller.key)?;
    let before = c.clone();
    let serial = caller.round.serial.to_string();
    let last = msgs(c)
        .iter()
        .rposition(|m| m["hide"] != true && !matches!(strv(m, "kind"), "step" | "image"));
    let index = match last {
        Some(i) if c["msgs"][i]["kind"] == "cut" && c["msgs"][i]["round"] == serial => i,
        _ => {
            let m = json!({"key":Uuid::new_v4().to_string(),"kind":"cut","at":stamp(c),"round":serial,"agent":caller.round.agent,"items":[]});
            msgs(c).push(m);
            msgs(c).len() - 1
        }
    };
    let items = c["msgs"][index]["items"].as_array_mut().unwrap();
    items.retain(|i| i["chapter"] != chapter);
    items.push(json!({"dispatch":dispatch,"chapter":chapter,"agent":agent,"state":"running","since":since}));
    Ok(before)
}

pub(super) fn update_card(c: &mut V, chapter: u64, dispatch: &V, state: &str) {
    for card in msgs(c).iter_mut().filter(|m| m["kind"] == "cut") {
        for item in card["items"].as_array_mut().into_iter().flatten() {
            if item["chapter"] == chapter
                && (item["dispatch"] == *dispatch
                    || item["state"] == "running" && item["dispatch"].is_null())
            {
                item["state"] = json!(state);
            }
        }
    }
}

pub(super) struct Batch {
    pub place: Place,
    pub serial: Uuid,
    pub depth: usize,
}

fn wake(st: &mut State, d: &Arc<Desk>, source: &Place, depth: usize, parent: Key, text: String) {
    let Ok(c) = room(st, &parent) else { return };
    reports::queue(c, text);
    if stopping() || c["muted"] == true {
        return;
    }
    let depth = depth + 1;
    if let Some(batch) = st.wakes.get_mut(&parent) {
        batch.depth = batch.depth.max(depth);
        return;
    }
    let serial = Uuid::new_v4();
    let d = d.clone();
    let mut p = source.clone();
    if p.kind() == "chapter" {
        if !p.root {
            p.dir.pop();
        }
        p.root = true;
        p.chapter = 0;
    }
    p.selector = if p.chapter == 0 {
        "main".into()
    } else {
        String::new()
    };
    st.wakes.insert(
        parent.clone(),
        Batch {
            place: p.clone(),
            serial,
            depth,
        },
    );
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(350));
        let b = json!({"requestId":Uuid::new_v4(),"show":{"text":""}});
        // 到最后一次拿锁时才取走合并的通知。按停会先撤掉这个编号。
        if deliver(&d, &p, &b, Source::Wake(&parent, serial)).is_err() {
            let mut st = lock();
            if st.wakes.get(&parent).is_some_and(|b| b.serial == serial) {
                st.wakes.remove(&parent);
                if !stopping() {
                    if let Ok(c) = room(&mut st, &parent) {
                        if c["muted"] != true && !matches!(state(c), "running" | "failed") {
                            c["state"] = json!("failed");
                            c["error"] = json!({"code":"other","text":"收到回报，没能接着聊"});
                            completed(&mut st, &parent, &d, &p, depth, &[]);
                            let _ = write(&mut st, &parent);
                        }
                    }
                }
            }
        }
    });
}

// 完成时回报的只有这一轮的结果，不从上一轮借用最后一句。
pub(super) fn completed(
    st: &mut State,
    key: &Key,
    d: &Arc<Desk>,
    p: &Place,
    depth: usize,
    files: &[PathBuf],
) {
    let Ok(c) = room(st, key) else { return };
    let helper = c["kind"] == "helper";
    let id = if helper {
        strv(c, "parent").to_owned()
    } else {
        strv(c, "notify").to_owned()
    };
    if id.is_empty() {
        return;
    }
    let mut end = state(c);
    let dispatch = c["dispatch"].clone();
    let name = if helper {
        format!("帮手「{}」", strv(c, "name"))
    } else {
        format!("章节「{}」", p.unit())
    };
    let task = if helper {
        strv(c, "task").to_owned()
    } else {
        strv(c, "work").to_owned()
    };
    let start = c["dispatchAt"]
        .as_u64()
        .or_else(|| c["started"].as_u64())
        .unwrap_or(0);
    let lines: Vec<_> = c["msgs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["at"].as_u64().unwrap_or(0) >= start)
        .collect();
    let missed: Vec<_> = lines
        .iter()
        .filter(|m| {
            m["kind"] == "me"
                && m["status"] == "failed"
                && m["at"].as_u64() >= c["started"].as_u64()
        })
        .map(|m| brief::plain(&pics::shown(&pics::dir_of(&key.0, c), &m["show"])))
        .collect();
    if end == "done" && !missed.is_empty() {
        end = "failed";
    }
    let mut report = vec![format!(
        "{name}（{}）{}。任务：{task}",
        strv(c, "agent"),
        match end {
            "stopped" => "被停下了，请勿自动重启",
            "failed" => "出错了，请勿自动重试",
            _ => "做完了",
        }
    )];
    for s in missed {
        report.push(format!("没收下的话：{s}"))
    }
    for m in &lines {
        if m["kind"] == "me"
            && m["by"].is_null()
            && m["status"] == "sent"
            && m["key"] != c["taskKey"]
        {
            report.push(format!(
                "用户直接说：{}",
                brief::plain(&pics::shown(&pics::dir_of(&key.0, c), &m["show"]))
            ));
        }
        if m["status"] == "sent" {
            if let Some(text) = m["report"].as_str() {
                report.push(text.to_owned());
            }
        }
        if m["kind"] == "version" {
            report.push(format!("新版本：{}", strv(m, "v")));
        }
    }
    if let Some(m) = lines.iter().rfind(|m| m["kind"] == "agent") {
        report.push(format!("最后说：{}", strv(m, "text")));
    }
    reports::files(files, &mut report);
    let parent = (key.0.clone(), id);
    if !helper {
        let waiting = c["muted"] != true
            && (st.wakes.contains_key(key)
                || chats(&st.books[&key.0]).any(|h| h["parent"] == key.1 && state(h) == "running"));
        if waiting && end == "done" {
            return;
        }
        if !waiting {
            if let Ok(c) = room(st, key) {
                c["notify"] = V::Null;
                c["dispatchAt"] = V::Null;
                c["work"] = V::Null;
                for m in msgs(c) {
                    m.as_object_mut().unwrap().shift_remove("report");
                }
            }
        }
        if let Ok(c) = room(st, &parent) {
            update_card(c, p.chapter, &dispatch, end)
        }
    }
    wake(st, d, p, depth, parent, report.join("\n"));
}

pub(super) fn stop(d: &Arc<Desk>, p: &Place) -> Res<V> {
    let mut st = lock();
    let Some(key) = p.chat(&mut st)? else {
        return Ok(json!({"rev":rev_only(&mut st,d,p)["rev"],"held":[]}));
    };
    let mut targets = vec![key.clone()];
    if p.kind() != "helper" {
        let helpers = chats(book(&mut st, &p.file)?)
            .filter(|c| c["parent"] == key.1)
            .map(|c| (p.file.clone(), strv(c, "id").to_owned()));
        targets.extend(helpers);
        st.wakes.remove(&key);
        if p.kind() == "chapter" {
            for r in st
                .rounds
                .values()
                .filter(|r| r.video == p.video && r.place.kind() == "main")
            {
                r.blocked.lock().unwrap().insert(p.chapter);
            }
        }
        let idle = !st.rounds.contains_key(&key);
        let c = room(&mut st, &key)?;
        c["muted"] = json!(true);
        if idle {
            c["state"] = json!("stopped");
            completed(&mut st, &key, d, p, 0, &[]);
        }
    }
    let live: Vec<_> = targets
        .into_iter()
        .filter_map(|k| Some((st.rounds.get(&k)?.clone(), k)))
        .collect();
    for (r, k) in &live {
        if *k != key {
            r.cascade.store(true, Ordering::Release);
        }
        r.stop.store(true, Ordering::Release);
        let _ = r.tx.send(Msg::Stop);
    }
    if p.kind() != "helper" {
        write(&mut st, &key)?;
    }
    let end = Instant::now() + Duration::from_secs(25);
    while live
        .iter()
        .any(|(r, k)| st.rounds.get(k).is_some_and(|x| Arc::ptr_eq(x, r)))
    {
        if Instant::now() > end {
            return Err(bad(504, "还没停下来，再按一次"));
        }
        st = wait(st, Duration::from_millis(200));
    }
    let held = live
        .iter()
        .find(|(_, k)| k == &key)
        .map(|(r, _)| r.held.lock().unwrap().clone())
        .unwrap_or_default();
    let mut out = rev_only(&mut st, d, p);
    out["held"] = json!(held);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 首页那行小字只有 Agent 自己的话，页面照原样显示、不翻。步骤是 CuTable 写的，不能混进来。
    #[test]
    fn line_is_only_what_the_agent_said() {
        let step = json!({"kind":"step", "icon":"look", "text":"看了 稿.md"});
        let mut c = json!({"id":"a", "state":"running", "steps":[step], "msgs":[
            {"kind":"me", "show":{"text":"剪短"}}, step, {"kind":"version", "v":"v1"}
        ]});
        assert_eq!(status(&V::Null, &c)["line"], "");
        c["msgs"][0] = json!({"kind":"agent", "text":"Trimmed\nthe intro."});
        assert_eq!(status(&V::Null, &c)["line"], "Trimmed the intro.");
    }

    #[test]
    fn unaccepted_instruction_cannot_finish_dispatch() {
        let home = Path::new("/private/tmp").join(format!("cutable-status-{}", Uuid::new_v4()));
        let d = Arc::new(Desk::new(
            home.join("root"),
            home.join("videos.json"),
            home.join("cache"),
        ));
        let file = book_file(&d);
        let p = Place {
            id: "test".into(),
            selector: String::new(),
            file: file.clone(),
            video: 12,
            chapter: 13,
            dir: home.join("片/1-开场"),
            root: false,
        };
        let mut st = State::default();
        st.books.insert(file.clone(),json!({"version":1,"chats":[
            {"id":"parent","kind":"main","muted":true,"msgs":[{"kind":"cut","items":[{"chapter":13,"dispatch":"a","state":"running"}]}]},
            {"id":"child","kind":"chapter","notify":"parent","dispatch":"a","work":"剪短","state":"idle","msgs":[{"kind":"me","status":"failed","by":"main","show":{"text":"再删三秒"}}]}
        ]}));
        completed(&mut st, &(file.clone(), "child".into()), &d, &p, 1, &[]);
        let c = room(&mut st, &(file, "parent".into())).unwrap();
        assert_eq!(c["msgs"][0]["items"][0]["state"], "failed");
        assert!(strv(&c["inbox"][0], "text").contains("没收下的话：再删三秒"));
        assert!(st.wakes.is_empty());
    }
    #[test]
    fn old_books_and_incomplete_records() {
        let dir = Path::new("/private/tmp").join(format!("cutable-old-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let file = dir.join("chats.json");
        let old = json!({"version":1,"chats":[{
            "id":"old","kind":"chapter","parent":null,"video":12,"chapter":13,
            "agent":"claude","model":"opus","state":"idle","sessions":{"claude":"session"},
            "msgs":[{"key":"k","kind":"me","show":{"text":"上一版"},"status":"sent"}]
        }]});
        save(&file, &old).unwrap();
        let mut st = State::default();
        assert_eq!(*book(&mut st, &file).unwrap(), old);
        let k = (file.clone(), "old".into());
        write(&mut st, &k).unwrap();
        assert_eq!(read_json(&file).unwrap(), old);

        let mut dup = old.clone();
        dup["chats"]
            .as_array_mut()
            .unwrap()
            .push(old["chats"][0].clone());
        dup["chats"][1]["id"] = json!("second");
        let mut malformed = old.clone();
        malformed["chats"][0]["msgs"][0] = V::Null;
        for bad in [dup, malformed, json!({"version":2,"chats":[]})] {
            save(&file, &bad).unwrap();
            let bytes = fs::read(&file).unwrap();
            let mut st = State::default();
            assert!(book(&mut st, &file).is_err());
            assert!(write(&mut st, &k).is_err());
            assert_eq!(bytes, fs::read(&file).unwrap());
        }
        fs::remove_dir_all(dir).unwrap();
    }
}
