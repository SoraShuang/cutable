// 一张「几号文件放哪」的表。Agent 交的、右键改的、自己勾的，都改这一张，走同一套检查。
// 表里没有路径：往哪放由这里按「章/类别/原文件名」拼，所以写不到别处去。
use super::{scan::*, *};
use std::collections::BTreeMap;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(super) enum What {
    Raw,
    Clip,
    Bgm,
    Cover,
    Doc,
    Project,
}
pub(super) const WHATS: [(What, &str, &str); 6] = [
    (What::Raw, "raw", "原片"),
    (What::Clip, "clip", "素材"),
    (What::Bgm, "bgm", "BGM"),
    (What::Cover, "cover", "封面"),
    (What::Doc, "doc", "稿子"),
    (What::Project, "project", "工程"),
];
impl What {
    pub fn key(self) -> &'static str {
        WHATS.iter().find(|x| x.0 == self).unwrap().1
    }
    pub fn word(self) -> &'static str {
        WHATS.iter().find(|x| x.0 == self).unwrap().2
    }
    // 整支共用的，不归哪一章。
    pub fn shared(self) -> bool {
        matches!(self, What::Bgm | What::Cover | What::Doc)
    }
}
pub(super) type At = (u32, What); // 哪一章、哪一类。0 是整支共用；不分章时原片素材也写 0
#[derive(Clone, PartialEq, Debug)]
pub(super) enum Slot {
    Put(At),
    Skip(String),
    Ask(Vec<Option<At>>, Option<usize>), // 给的选择，None 是不带；选了第几个
}
#[derive(Clone, Default)]
pub(super) struct Table {
    pub chapters: Vec<(u32, String)>,
    pub next: u32,
    pub slots: Vec<Slot>,
    pub private: HashSet<usize>,
}
// 和「加一章」一样的规矩。前面自带的编号去掉，放进去时按次序重新编。
pub(super) fn title(name: &str) -> Res<String> {
    static NUM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^[0-9]{1,2}[-_. 、]+(\S.*)$").unwrap());
    let name = name.trim();
    let name = NUM.captures(name).map_or(name, |c| c.get(1).unwrap().as_str());
    let name = name.replace(['/', ':', '\\'], "-");
    archive::valid_name(Some(&json!(name)), false)
}
// 不靠 Agent 时，每个文件最稳妥的去处。
pub(super) fn usual(t: &Thing) -> What {
    match t.sort {
        Sort::Video | Sort::Audio => What::Raw,
        Sort::Doc => What::Doc,
        Sort::Project => What::Project,
        _ => What::Clip,
    }
}
impl Table {
    pub fn new(things: &[Thing]) -> Self {
        let slot = |t: &Thing| match &t.no {
            Some(why) => Slot::Skip(why.clone()),
            None => Slot::Put((0, usual(t))),
        };
        Self { next: 1, slots: things.iter().map(slot).collect(), ..Default::default() }
    }
    pub fn find(&self, name: &str) -> Option<u32> {
        let want = plain(&title(name).ok()?);
        self.chapters.iter().find(|c| plain(&c.1) == want).map(|c| c.0)
    }
    pub fn add(&mut self, name: &str) -> Res<u32> {
        let name = title(name)?;
        if self.find(&name).is_some() {
            return Err(bad(409, "已经有同名章节"));
        }
        self.next += 1;
        self.chapters.push((self.next, name));
        Ok(self.next)
    }
    fn remap(&mut self, f: impl Fn(u32) -> Option<u32>) {
        let one = |at: At| if at.0 == 0 { Some(at) } else { f(at.0).map(|u| (u, at.1)) };
        for s in &mut self.slots {
            match s {
                Slot::Put(at) => match one(*at) {
                    Some(new) => *at = new,
                    None => *s = Slot::Skip("不带这一章".into()),
                },
                Slot::Ask(list, pick) => {
                    let picked = pick.map(|k| list[k]);
                    let mut new: Vec<Option<At>> = vec![];
                    for o in list.iter().map(|o| o.and_then(one)).chain([None]) {
                        if o.is_some() && !new.contains(&o) || o.is_none() && !new.contains(&None) {
                            new.push(o)
                        }
                    }
                    new.sort_by_key(Option::is_none);
                    // 原来选的那一章不带了，就算没选。
                    *pick = picked.and_then(|p| {
                        let now = p.and_then(one);
                        (p.is_none() == now.is_none()).then(|| new.iter().position(|o| *o == now)).flatten()
                    });
                    *list = new
                }
                Slot::Skip(_) => (),
            }
        }
    }
    pub fn rename(&mut self, unit: u32, name: &str) -> Res<()> {
        let name = title(name)?;
        if self.chapters.iter().any(|c| c.0 != unit && plain(&c.1) == plain(&name)) {
            return Err(bad(409, "已经有同名章节"));
        }
        let c = self.chapters.iter_mut().find(|c| c.0 == unit);
        c.ok_or_else(|| bad(409, "这一章已经不在了"))?.1 = name;
        Ok(())
    }
    pub fn merge(&mut self, from: u32, into: u32) {
        if from != into {
            self.chapters.retain(|c| c.0 != from);
            self.remap(|u| Some(if u == from { into } else { u }))
        }
    }
    pub fn above(&self, unit: u32) -> Res<u32> {
        let i = self.chapters.iter().position(|c| c.0 == unit);
        let i = i.ok_or_else(|| bad(409, "这一章已经不在了"))?;
        i.checked_sub(1).map(|i| self.chapters[i].0).ok_or_else(|| bad(409, "前面没有章了"))
    }
    // 最后一章也不带了，就是不分章，只剩整支共用的。
    pub fn drop(&mut self, unit: u32) -> Res<()> {
        if !self.chapters.iter().any(|c| c.0 == unit) {
            return Err(bad(409, "这一章已经不在了"));
        }
        self.chapters.retain(|c| c.0 != unit);
        self.remap(|u| (u != unit).then_some(u));
        Ok(())
    }
    // 原来那个文件夹里的，多半去了哪一章。
    pub fn home(&self, i: usize, things: &[Thing]) -> Option<u32> {
        let dir = split(&things[i].path).0;
        let mut count: BTreeMap<u32, usize> = BTreeMap::new();
        for (t, s) in things.iter().zip(&self.slots) {
            if let (Slot::Put((u, _)), true) = (s, split(&t.path).0 == dir) {
                if *u > 0 {
                    *count.entry(*u).or_default() += 1
                }
            }
        }
        let most = count.into_iter().max_by_key(|x| x.1).map(|x| x.0);
        most.or(self.chapters.first().map(|c| c.0))
    }
    // 右键：当原片、当素材、不带。人说了算，图片当原片也行。
    pub fn put(&mut self, list: &[usize], what: Option<What>, things: &[Thing]) -> Res<()> {
        for i in list {
            let t = &things[*i];
            let Some(what) = what else {
                self.slots[*i] = Slot::Skip(t.no.clone().unwrap_or_default());
                continue;
            };
            if t.stuck || t.whole && t.sort != Sort::Project {
                return Err(bad(409, "这种整件的带不进来"));
            }
            let what = if t.sort == Sort::Project { What::Project } else { what };
            let unit = match self.slots[*i] {
                Slot::Put((u, w)) if u > 0 || !w.shared() && what == What::Clip => u,
                _ => self.home(*i, things).unwrap_or(0),
            };
            self.slots[*i] = Slot::Put((unit, what))
        }
        Ok(())
    }
    pub fn choose(&mut self, i: usize, pick: Option<usize>) -> Res<()> {
        match &mut self.slots[i] {
            Slot::Ask(list, now) if pick.is_none_or(|k| k < list.len()) => {
                *now = pick;
                Ok(())
            }
            _ => Err(bad(409, "这个文件已经不在方案里")),
        }
    }
    // 真的会带进来的，去哪。
    pub fn lands(&self, i: usize) -> Option<At> {
        match &self.slots[i] {
            Slot::Put(at) => Some(*at),
            Slot::Ask(list, Some(k)) => list[*k],
            _ => None,
        }
    }

    // ---------- 存和读 ----------

    pub fn save(&self) -> V {
        let at = |a: &At| json!([a.0, a.1.key()]);
        let slots: Vec<V> = self
            .slots
            .iter()
            .map(|s| match s {
                Slot::Put(a) => at(a),
                Slot::Skip(why) => json!(why),
                Slot::Ask(list, pick) => json!({"of":list.iter().map(|o| o.as_ref().map(at)).collect::<Vec<_>>(),"pick":pick}),
            })
            .collect();
        json!({"chapters":self.chapters,"next":self.next,"slots":slots,"private":self.private})
    }
    pub fn load(v: &V, len: usize) -> Option<Self> {
        let at = |v: &V| -> Option<At> {
            Some((v[0].as_u64()? as u32, WHATS.iter().find(|x| v[1] == x.1)?.0))
        };
        let slot = |v: &V| -> Option<Slot> {
            Some(match v {
                V::Array(_) => Slot::Put(at(v)?),
                V::String(s) => Slot::Skip(s.clone()),
                _ => {
                    let of = v["of"].as_array()?.iter();
                    let of: Vec<_> = of.map(|o| if o.is_null() { Some(None) } else { at(o).map(Some) }).collect::<Option<_>>()?;
                    let pick = v["pick"].as_u64().map(|k| k as usize).filter(|k| *k < of.len());
                    Slot::Ask(of, pick)
                }
            })
        };
        let slots: Vec<Slot> = v["slots"].as_array()?.iter().map(slot).collect::<Option<_>>()?;
        let chapters: Vec<(u32, String)> = serde_json::from_value(v["chapters"].clone()).ok()?;
        // 记录坏了也不能写到别处去。
        let fine = chapters.iter().all(|c| archive::valid_name(Some(&json!(c.1)), false).is_ok());
        (slots.len() == len && fine).then_some(Self {
            chapters,
            next: v["next"].as_u64()? as u32,
            slots,
            private: serde_json::from_value(v["private"].clone()).ok()?,
        })
    }

    // ---------- 拼成要复制的清单 ----------

    pub fn units(&self) -> Vec<String> {
        let numbered = self.chapters.iter().enumerate().map(|(i, c)| format!("{}-{}", i + 1, c.1));
        [".".to_owned()].into_iter().chain(numbered).collect()
    }
    // 几号文件，放到哪。撞名的放进以原来的文件夹命名的子文件夹。比名字时不分大小写，Mac 的硬盘不分。
    pub fn places(&self, things: &[Thing]) -> Vec<(usize, usize, String)> {
        let units = self.units();
        let mut taken: HashSet<String> = HashSet::new();
        let mut out = vec![];
        for (i, t) in things.iter().enumerate() {
            let Some((unit, what)) = self.lands(i) else { continue };
            let u = self.chapters.iter().position(|c| c.0 == unit).map_or(0, |k| k + 1);
            let top = if u == 0 { "" } else { &units[u] };
            let dir = match what {
                What::Raw => join(top, "原片"),
                What::Clip => join(top, "素材"),
                What::Bgm => "BGM".into(),
                What::Cover => "封面".into(),
                What::Doc | What::Project => top.into(),
            };
            let name = t.name();
            let mut tries: Vec<String> = vec![];
            if what == What::Project {
                // 不分章时，只有叫「剪辑工程」的才认得是这支视频的工程。
                if u > 0 && !matches!(name, "原片" | "素材") {
                    tries.push(join(&dir, name))
                }
                tries.push(join(&dir, "剪辑工程"));
                tries.extend((2..1000).map(|n| join(&dir, &format!("剪辑工程-{n}"))))
            } else {
                // 稿子直接放着，名字不能和放东西的文件夹一样。
                if !(dir.is_empty() && matches!(name, "原片" | "素材" | "BGM" | "封面")) {
                    tries.push(join(&dir, name))
                }
                let from: Vec<&str> = split(&t.path).0.split('/').filter(|s| !s.is_empty()).collect();
                let into = if dir.is_empty() { "素材".to_owned() } else { dir.clone() };
                for k in (0..from.len()).rev() {
                    tries.push(format!("{into}/{}/{name}", from[k..].join(" ")))
                }
                tries.extend((2..1000).map(|n| format!("{into}/{}{n}/{name}", from.last().map_or(String::new(), |s| format!("{s} ")))))
            }
            let long = |p: &str| p.split('/').any(|s| s.len() > 240);
            let to = tries.into_iter().find(|p| !long(p) && !taken.contains(&plain(p)));
            if let Some(to) = to {
                taken.insert(plain(&to));
                out.push((i, u, to))
            }
        }
        out
    }
}
