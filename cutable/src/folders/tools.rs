// 检查 Agent 交的方案。它只写编号、章名和类别，有一处不对就整张退回，说清哪里不对。
// 这里的话都是说给 Agent 听的。
use super::{scan::*, table::*, *};

fn wrong(s: impl Into<String>) -> ErrMsg {
    bad(400, s)
}

// ---------- 编号 ----------

pub(super) fn ids(list: &[usize]) -> String {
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
pub(super) fn numbers(v: &V, len: usize) -> Res<Vec<usize>> {
    let text = v.as_str().map(String::from).or_else(|| v.as_u64().map(|n| n.to_string()));
    let text = text.ok_or_else(|| wrong("files 要写编号，比如 \"1-12,15\""))?;
    let mut out = vec![];
    for part in text.split([',', '，', '、', ' ']).filter(|s| !s.is_empty()) {
        let part = part.trim_start_matches('#');
        let (a, b) = part.split_once(['-', '–', '~']).unwrap_or((part, part));
        let n = |s: &str| s.trim_start_matches('#').parse::<usize>().ok().filter(|n| (1..=len).contains(n));
        let (Some(a), Some(b)) = (n(a), n(b)) else {
            return Err(wrong(format!("没有 {part} 这个编号，只有 1 到 {len}")));
        };
        if a > b {
            return Err(wrong(format!("{part} 写反了")));
        }
        out.extend(a - 1..b)
    }
    if out.is_empty() {
        return Err(wrong("没写编号"));
    }
    out.sort_unstable();
    out.dedup();
    Ok(out)
}

// ---------- 规矩 ----------

// 归类的规矩写死在这里，和《剪辑标准》一致：图片不当原片，共用的只收音乐和封面。
fn fit(i: usize, t: &Thing, what: What) -> Res<What> {
    let n = i + 1;
    if t.stuck {
        return Err(wrong(format!("#{n} 带不进来，不用管它")));
    }
    // 工程整个带，说成原片也算工程。
    let what = if t.sort == Sort::Project && what == What::Raw { What::Project } else { what };
    if (t.sort == Sort::Project) != (what == What::Project) {
        return Err(wrong(format!("#{n} 是{}，不能当{}", brief::named(t), what.word())));
    }
    let sound = matches!(t.sort, Sort::Audio | Sort::Music);
    Ok(match what {
        What::Raw if !sound && t.sort != Sort::Video => What::Clip,
        What::Bgm if !sound => return Err(wrong(format!("#{n} 是{}，不能当 BGM", brief::named(t)))),
        What::Cover if !matches!(t.sort, Sort::Image | Sort::Other) => {
            return Err(wrong(format!("#{n} 是{}，不能当封面", brief::named(t))))
        }
        What::Doc if !matches!(t.sort, Sort::Doc | Sort::Other) => {
            return Err(wrong(format!("#{n} 是{}，不能当稿子", brief::named(t))))
        }
        _ => what,
    })
}
impl Table {
    fn chapter(&self, v: &V) -> Res<u32> {
        let name = v.as_str().unwrap_or("");
        self.find(name).ok_or_else(|| {
            let all: Vec<_> = self.chapters.iter().map(|c| c.1.as_str()).collect();
            wrong(if all.is_empty() { "没有分章，chapter 不用写".into() } else { format!("没有「{name}」这一章，只有：{}", all.join("、")) })
        })
    }
    // 原片、工程一定要归哪一章；共用的一定不归。
    fn at(&self, i: usize, t: &Thing, unit: Option<u32>, what: What) -> Res<At> {
        let what = fit(i, t, what)?;
        if what.shared() || self.chapters.is_empty() {
            return Ok((0, what));
        }
        match unit {
            Some(u) => Ok((u, what)),
            None if what == What::Clip => Ok((0, what)),
            None => Err(wrong(format!("分了章，#{} 要写放哪一章", i + 1))),
        }
    }
    // 全对才换，有不对的就整张退回，几处一次说全。返回哪些没说清。没提到的照旧；头一次交，漏的算拿不准。
    pub fn submit(&self, b: &V, things: &[Thing], first: bool) -> Res<(Self, Vec<usize>)> {
        let mut t = if first { Self::new(things) } else { self.clone() };
        if first {
            t.next = self.next
        }
        let list = |k: &str| -> Res<Vec<V>> {
            match &b[k] {
                V::Null => Ok(vec![]),
                V::Array(a) => Ok(a.clone()),
                // 有的模型会把数组写成一串字。
                V::String(s) => serde_json::from_str(s).map_err(|_| wrong(format!("{k} 要写成数组"))),
                _ => Err(wrong(format!("{k} 要写成数组"))),
            }
        };
        for x in list("rename")? {
            t.rename(t.chapter(&x["from"])?, strv(&x, "to"))?
        }
        for x in list("merge")? {
            t.merge(t.chapter(&x["from"])?, t.chapter(&x["into"])?)
        }
        let names = list("chapters")?;
        let mut orphans = vec![];
        if !names.is_empty() {
            let mut order = vec![];
            for n in &names {
                let name = n.as_str().or(n["name"].as_str()).ok_or_else(|| wrong("chapters 里只写章名"))?;
                let u = match t.find(name) {
                    Some(u) => u,
                    None => t.add(name).map_err(|e| wrong(format!("章名「{name}」不行：{}", e.msg)))?,
                };
                if order.contains(&u) {
                    return Err(wrong(format!("章名「{name}」写了两遍")));
                }
                order.push(u)
            }
            let gone: Vec<u32> = t.chapters.iter().map(|c| c.0).filter(|u| !order.contains(u)).collect();
            t.chapters.sort_by_key(|c| order.iter().position(|u| *u == c.0).unwrap_or(usize::MAX));
            for u in gone {
                orphans.extend((0..things.len()).filter(|i| matches!(t.slots[*i], Slot::Put((v, _)) if v == u)));
                t.drop(u)?
            }
        }
        let mut said: HashMap<usize, usize> = HashMap::new();
        let mut say = |i: usize| -> Res<()> {
            let n = said.entry(i).or_default();
            *n += 1;
            if *n > 1 {
                return Err(wrong(format!("#{} 写了两遍，每个编号只能去一个地方", i + 1)));
            }
            Ok(())
        };
        let what = |v: &V| -> Res<Option<What>> {
            match v.as_str().unwrap_or("") {
                "不带" => Ok(None),
                s => WHATS.iter().find(|x| x.2 == s).map(|x| Some(x.0)).ok_or_else(|| {
                    wrong(format!("没有「{s}」这一类，只有：原片、素材、BGM、封面、稿子、工程、不带"))
                }),
            }
        };
        let unit = |t: &Self, v: &V| -> Res<Option<u32>> {
            match v.as_str() {
                None | Some("") => Ok(None),
                _ => t.chapter(v).map(Some),
            }
        };
        let brief = |v: &V| -> String {
            let s = v.as_str().unwrap_or("").replace(['\n', '\r'], " ");
            s.trim().chars().take(24).collect()
        };
        // 一段编号里夹着本来就不带的，跳过就是。
        let fixed = |i: usize| things[i].no.is_some() && (things[i].stuck || things[i].whole);
        let some = |v: &V| -> Res<Vec<usize>> { Ok(numbers(v, things.len())?.into_iter().filter(|i| !fixed(*i)).collect()) };
        let mut errs: Vec<String> = vec![];
        let mut err = |e: ErrMsg| {
            if !errs.contains(&e.msg) {
                errs.push(e.msg)
            }
        };
        // 分了章，可是没写放哪一章的。
        let mut adrift: Vec<(usize, What)> = vec![];
        for x in list("put")? {
            let head = (|| -> Res<_> { Ok((what(&x["as"])?, unit(&t, &x["chapter"])?, some(&x["files"])?)) })();
            let Ok((to, u, files)) = head.map_err(&mut err) else { continue };
            for i in files {
                let slot = say(i).and_then(|_| match to {
                    None => Ok(Slot::Skip(brief(&x["why"]))),
                    Some(w) => {
                        let w = fit(i, &things[i], w)?;
                        let u = u.or(t.chapters.first().map(|c| c.0).filter(|_| t.chapters.len() == 1));
                        if u.is_none() && !t.chapters.is_empty() && matches!(w, What::Raw | What::Project) {
                            adrift.push((i, w));
                            return Ok(t.slots[i].clone());
                        }
                        t.at(i, &things[i], u, w).map(Slot::Put)
                    }
                });
                if let Ok(slot) = slot.map_err(&mut err) {
                    t.slots[i] = slot
                }
            }
        }
        for x in list("skip")? {
            let Ok(files) = some(&x["files"]).map_err(&mut err) else { continue };
            for i in files {
                if say(i).map_err(&mut err).is_ok() {
                    t.slots[i] = Slot::Skip(brief(&x["why"]))
                }
            }
        }
        for x in list("ask")? {
            let options = x["options"].as_array().cloned().unwrap_or_default();
            let Ok(files) = some(&x["files"]).map_err(&mut err) else { continue };
            for i in files {
                let slot = say(i).and_then(|_| {
                    let mut all: Vec<Option<At>> = vec![];
                    for o in &options {
                        let Some(w) = what(&o["as"])? else { continue };
                        let one = Some(t.at(i, &things[i], unit(&t, &o["chapter"])?, w)?);
                        if !all.contains(&one) {
                            all.push(one)
                        }
                    }
                    if all.is_empty() || all.len() > 3 {
                        return Err(wrong(format!("#{} 拿不准，要给一到三个能放的地方，「不带」会自动加上", i + 1)));
                    }
                    all.push(None);
                    Ok(Slot::Ask(all, None))
                });
                if let Ok(slot) = slot.map_err(&mut err) {
                    t.slots[i] = slot
                }
            }
        }
        if !b["private"].is_null() && b["private"] != "" {
            if let Ok(list) = numbers(&b["private"], things.len()).map_err(&mut err) {
                t.private = list.into_iter().collect()
            }
        }
        // 就几个、章也不多，每一章都列上让用户点。多了就得它自己说清。
        let mut adrift_ids: Vec<usize> = adrift.iter().map(|x| x.0).collect();
        adrift_ids.sort_unstable();
        if adrift.len() > 5 || !adrift.is_empty() && t.chapters.len() > 3 {
            err(wrong(format!("分了章，#{} 要写放哪一章，看不出来的放进 ask，每个可能的章写一项", ids(&adrift_ids))))
        }
        if !errs.is_empty() {
            let more = errs.len().saturating_sub(6);
            errs.truncate(6);
            let tail = if more > 0 { format!("；还有 {more} 处") } else { String::new() };
            return Err(wrong(errs.join("；") + &tail));
        }
        for (i, w) in adrift {
            let all = t.chapters.iter().map(|c| Some((c.0, w))).chain([None]).collect();
            t.slots[i] = Slot::Ask(all, None)
        }
        // 名单里少了一章，里面的文件要说清去哪，不能悄悄不带。
        orphans.retain(|i| !said.contains_key(i));
        if !orphans.is_empty() {
            return Err(wrong(format!("有一章没了，里面的还没说去哪：#{}", ids(&orphans))));
        }
        let mut missed: Vec<usize> = (0..things.len())
            .filter(|i| first && things[*i].no.is_none() && !said.contains_key(i))
            .collect();
        if missed.len() > 20 {
            return Err(wrong(format!("还有 {} 个没说放哪：#{}", missed.len(), ids(&missed))));
        }
        for i in &missed {
            t.slots[*i] = t.unsure(*i, things)
        }
        let asks = t.slots.iter().filter(|s| matches!(s, Slot::Ask(..))).count();
        if asks > 30 {
            return Err(wrong(format!("拿不准的有 {asks} 个，太多了。先用 look_files 放大看看，最多留 30 个")));
        }
        t.settle(things)?;
        missed.extend(adrift_ids);
        missed.sort_unstable();
        Ok((t, missed))
    }
    fn unsure(&self, i: usize, things: &[Thing]) -> Slot {
        let u = self.home(i, things);
        let what = usual(&things[i]);
        let mut all: Vec<Option<At>> = vec![];
        for w in [what, What::Clip] {
            if let Ok(at) = self.at(i, &things[i], u, w) {
                if !all.contains(&Some(at)) {
                    all.push(Some(at))
                }
            }
        }
        all.push(None);
        Slot::Ask(all, None)
    }
    // 空着的章不要。分了章以后，原片不能还写着「不归哪一章」。
    fn settle(&mut self, things: &[Thing]) -> Res<()> {
        let used: HashSet<u32> = self
            .slots
            .iter()
            .flat_map(|s| match s {
                Slot::Put(at) => vec![at.0],
                Slot::Ask(list, _) => list.iter().flatten().map(|a| a.0).collect(),
                Slot::Skip(_) => vec![],
            })
            .collect();
        self.chapters.retain(|c| used.contains(&c.0));
        if self.chapters.is_empty() {
            return Ok(());
        }
        let lost: Vec<usize> = (0..things.len())
            .filter(|i| matches!(self.slots[*i], Slot::Put((0, What::Raw | What::Project))))
            .collect();
        if !lost.is_empty() {
            return Err(wrong(format!("分了章，这些还没说放哪一章：#{}", ids(&lost))));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn some(paths: &[&str]) -> Vec<Thing> {
        let one = |p: &&str| {
            let name = split(p).1;
            let sort = match name.rsplit_once('.').map(|x| x.1) {
                Some("MP4") => Sort::Video,
                Some("mp3") => Sort::Music,
                Some("jpg") => Sort::Image,
                Some("md") => Sort::Doc,
                Some("m4a") => Sort::Audio,
                Some("v2") => Sort::Project,
                _ => Sort::Other,
            };
            let no = name.starts_with("缓存").then(|| "缓存".to_owned());
            Thing { path: p.to_string(), size: 1, sort, whole: sort == Sort::Project || no.is_some(), odd: false, stuck: no.is_some(), no }
        };
        paths.iter().map(one).collect()
    }
    fn wrong_of(t: &Table, b: V, things: &[Thing]) -> String {
        t.submit(&b, things, true).err().map(|e| e.msg).unwrap_or_default()
    }

    #[test]
    fn numbers_both_ways() {
        assert_eq!(numbers(&json!("1-3, 5，#7"), 9).ok(), Some(vec![0, 1, 2, 4, 6]));
        assert_eq!(numbers(&json!(4), 9).ok(), Some(vec![3]));
        assert_eq!(ids(&[0, 1, 2, 4, 6]), "1-3,5,7");
        for s in ["", "0", "10", "3-1", "a", "1-99999999999999999999", "../x"] {
            assert!(numbers(&json!(s), 9).is_err(), "{s}");
        }
    }

    #[test]
    fn whole_table_or_nothing() {
        let things = some(&["第一天/a.MP4", "第一天/b.MP4", "第二天/a.MP4", "图.jpg", "歌.mp3", "稿.md", "缓存"]);
        let t = Table::new(&things);
        for (b, want) in [
            (json!({"put":[{"files":"1-2","as":"原片"},{"files":"2","as":"素材"}]}), "#2 写了两遍"),
            (json!({"put":[{"files":"9","as":"原片"}]}), "没有 9 这个编号"),
            (json!({"put":[{"files":"1","as":"/etc"}]}), "没有「/etc」这一类"),
            (json!({"put":[{"files":"1","as":"原片","chapter":"../外面"}]}), "没有分章"),
            (json!({"chapters":["一","一"],"put":[]}), "写了两遍"),
            (json!({"chapters":[".藏"],"put":[]}), "不行"),
            (json!({"chapters":["一","二","三","四"],"put":[{"files":"1,3","as":"原片"}]}), "#1,3 要写放哪一章"),
            // 几处不对，一次说全。
            (json!({"put":[{"files":"1","as":"BGM"},{"files":"4","as":"工程"},{"files":"9","as":"素材"}]}), "#1 是视频，不能当 BGM；#4 是图片，不能当工程；没有 9"),
            (json!({"put":[{"files":"1","as":"BGM"}]}), "不能当 BGM"),
            (json!({"put":[{"files":"4","as":"工程"}]}), "不能当工程"),
        ] {
            let e = wrong_of(&t, b.clone(), &things);
            assert!(e.contains(want), "{b} → {e}");
        }
        // 图片说成原片，按规矩算素材。漏的算拿不准。不带的缓存夹在中间也没事。
        let b = json!({"chapters":["1-第一天","第二天"],"put":[{"files":"1-2,4","as":"原片","chapter":"第一天"},{"files":"3","as":"原片","chapter":"第二天"},{"files":"5-7","as":"BGM"}]});
        assert!(wrong_of(&t, b, &things).contains("#6 是文字"));
        let b = json!({"chapters":["1-第一天","第二天"],"put":[{"files":"1-2,4","as":"原片","chapter":"第一天"},{"files":"3","as":"原片","chapter":"第二天"},{"files":"5,7","as":"BGM"}]});
        let (t, missed) = t.submit(&b, &things, true).ok().unwrap();
        assert_eq!(missed, [5]);
        assert_eq!(t.units(), [".", "1-第一天", "2-第二天"]);
        let places: Vec<String> = t.places(&things).into_iter().map(|p| p.2).collect();
        assert_eq!(places, ["1-第一天/原片/a.MP4", "1-第一天/原片/b.MP4", "2-第二天/原片/a.MP4", "1-第一天/素材/图.jpg", "BGM/歌.mp3"]);
        // 合成一章以后撞了名。
        let (u1, u2) = (t.chapters[0].0, t.chapters[1].0);
        let mut m = t.clone();
        m.merge(u2, u1);
        let places: Vec<String> = m.places(&things).into_iter().map(|p| p.2).collect();
        assert_eq!(places[2], "1-第一天/原片/第二天/a.MP4");
        assert_eq!(m.chapters.len(), 1);
        // 接着说一句，没提到的照旧。
        let (m, missed) = t.submit(&json!({"merge":[{"from":"第二天","into":"第一天"}],"rename":[]}), &things, false).ok().unwrap();
        assert_eq!((m.chapters.len(), missed.len(), m.slots[4].clone()), (1, 0, Slot::Put((0, What::Bgm))));
        let e = t.submit(&json!({"chapters":["第一天"]}), &things, false).err().unwrap();
        assert!(e.msg.contains("还没说去哪：#3"), "{}", e.msg);
        // 存了再读，一样。
        let again = Table::load(&t.save(), things.len()).unwrap();
        assert_eq!((again.slots, again.chapters), (t.slots.clone(), t.chapters.clone()));
        let mut bad = t.save();
        bad["chapters"][0][1] = json!("../外面");
        assert!(Table::load(&bad, things.len()).is_none());
    }

    // 真的 Claude 头一次就是这样交的：录音和旧工程没说归哪一章。
    #[test]
    fn asks_when_no_chapter_is_given() {
        let things = some(&["旁白.m4a", "第一天/a.MP4", "第二天/a.MP4", "工程.v2"]);
        let b = json!({"chapters":["第一天","第二天"],"put":[{"files":"2","as":"原片","chapter":"第一天"},{"files":"3","as":"原片","chapter":"第二天"},{"files":"1,4","as":"原片"}]});
        let (t, missed) = Table::new(&things).submit(&b, &things, true).ok().unwrap();
        let [a, b] = [0, 1].map(|i| t.chapters[i].0);
        assert_eq!(missed, [0, 3]);
        assert_eq!(t.slots[0], Slot::Ask(vec![Some((a, What::Raw)), Some((b, What::Raw)), None], None));
        assert_eq!(t.slots[3], Slot::Ask(vec![Some((a, What::Project)), Some((b, What::Project)), None], None));
        // 只有一章，就放那一章。
        let b = json!({"chapters":["全部"],"put":[{"files":"1-3","as":"原片"},{"files":"4","as":"工程"}]});
        let (t, missed) = Table::new(&things).submit(&b, &things, true).ok().unwrap();
        assert!(missed.is_empty() && t.slots.iter().all(|s| matches!(s, Slot::Put((u, _)) if *u == t.chapters[0].0)));
    }

    #[test]
    fn hands_and_agent_change_the_same_table() {
        let things = some(&["甲/a.MP4", "乙/A.mp4.MP4", "乙/a.MP4", "丙/a.MP4", "工程.v2", "x/稿.md", "y/稿.md"]);
        let b = json!({"chapters":["甲","乙","丙"],"put":[{"files":"1","as":"原片","chapter":"甲"},{"files":"2-3,5","as":"素材","chapter":"乙"}]});
        assert!(wrong_of(&Table::new(&things), b, &things).contains("#5 是带版本的剪辑工程"));
        let b = json!({"chapters":["甲","乙","丙"],"put":[{"files":"1","as":"原片","chapter":"甲"},{"files":"2-3","as":"原片","chapter":"乙"},{"files":"5","as":"工程","chapter":"乙"},{"files":"6-7","as":"稿子"}],
            "ask":[{"files":"4","options":[{"as":"原片","chapter":"丙"},{"as":"原片","chapter":"甲"},{"as":"不带"}]}]});
        let (mut t, _) = Table::new(&things).submit(&b, &things, true).ok().unwrap();
        let [a, b, c] = [0, 1, 2].map(|i| t.chapters[i].0);
        assert!(t.lands(3).is_none());
        t.choose(3, Some(0)).ok().unwrap();
        assert_eq!(t.lands(3), Some((c, What::Raw)));
        assert!(t.choose(3, Some(9)).is_err() && t.choose(0, None).is_err());
        // 选中的那一章不带了，就算没选；别的选择还在。
        t.drop(c).ok().unwrap();
        assert_eq!(t.slots[3], Slot::Ask(vec![Some((a, What::Raw)), None], None));
        t.drop(b).ok().unwrap();
        assert_eq!(t.slots[1], Slot::Skip("不带这一章".into()));
        t.put(&[1], Some(What::Clip), &things).ok().unwrap();
        assert_eq!(t.slots[1], Slot::Put((a, What::Clip)));
        assert!(t.above(a).is_err());
        let places: Vec<String> = t.places(&things).into_iter().map(|p| p.2).collect();
        assert_eq!(places, ["1-甲/原片/a.MP4", "1-甲/素材/A.mp4.MP4", "稿.md", "素材/y/稿.md"]);
    }
}
