use super::*;

// 一轮记一次起点。不跟软链接，不读文件内容。
#[derive(Default)]
pub(super) struct Files {
    seen: HashSet<PathBuf>,
    pub added: Vec<PathBuf>,
}
fn paths(dir: &Path, found: &mut Vec<PathBuf>, depth: usize) {
    if depth > 16 || ino(dir).is_none() {
        return;
    }
    for e in fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(t) = e.file_type() else { continue };
        if e.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if t.is_dir() && e.file_name() != "node_modules" {
            paths(&e.path(), found, depth + 1);
        }
        if t.is_file() {
            found.push(e.path());
        }
    }
}
impl Files {
    pub(super) fn scan(&mut self, dir: &Path) -> Vec<PathBuf> {
        let mut files = vec![];
        paths(&dir.join("素材"), &mut files, 0);
        files.retain(|p| self.seen.insert(p.clone()));
        files.sort();
        files
    }
}

impl Job {
    pub(super) fn images(&self) {
        if self.round.place.kind() == "main" {
            return;
        }
        let mut files = self.round.files.lock().unwrap();
        let added = files.scan(&self.dir);
        for path in added
            .iter()
            .rev()
            .filter(|path| {
                let ext = path
                    .extension()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .to_ascii_lowercase();
                matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif")
            })
            .take(12)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
        {
            self.record(json!({"kind":"image","path":rel(&self.dir.join("素材"),path)}));
        }
        files.added.extend(added);
    }

    pub(super) fn record(&self, m: V) {
        record(&self.key, &self.round, m)
    }
}
// 编排时一次看、听好几个，只写一句。
pub(super) fn saw(list: &[String], heard: bool) -> Option<V> {
    let (one, n) = (list.first()?, list.len());
    let (icon, text) = match (heard, n) {
        (false, 1) => ("look", format!("看了 {one}")),
        (false, _) => ("look", format!("看了 {one} 等 {n} 个")),
        (true, 1) => ("hear", format!("听了 {one}")),
        (true, _) => ("hear", format!("听了 {one} 等 {n} 个")),
    };
    Some(json!({"kind":"step","icon":icon,"text":text}))
}
pub(super) fn record(key: &Key, round: &Round, mut m: V) {
    // 在内存合并，随下一条回执、正文或收尾一起落盘。
    let mut st = lock();
    let Ok(c) = room(&mut st, key) else {
        return;
    };
    m["key"] = json!(Uuid::new_v4().to_string());
    m["at"] = json!(stamp(c));
    m["round"] = json!(round.serial.to_string());
    let entries = list(c);
    let cap = if m["kind"] == "step" { 60 } else { 12 };
    let mut matching = entries
        .iter()
        .enumerate()
        .rev()
        .filter(|(_, x)| x["round"] == m["round"] && x["kind"] == m["kind"]);
    if let Some((i, _)) = matching.nth(cap - 1) {
        entries.remove(i);
    }
    entries.push(m);
}

pub(super) fn list(c: &mut V) -> &mut Vec<V> {
    if c["steps"].is_null() {
        c["steps"] = json!([])
    }
    c["steps"].as_array_mut().unwrap()
}
pub(super) fn start(c: &mut V, serial: Uuid) {
    let mut recent = c["recentRounds"].as_array().cloned().unwrap_or_default();
    recent.push(json!(serial));
    if recent.len() > 10 {
        recent.drain(..recent.len() - 10);
    }
    c["recentRounds"] = json!(recent);
}
pub(super) fn trim(c: &mut V) {
    // 兼容测试版写在消息中的步骤。分开存，旧版页面只会读到它认识的正文。
    let mut moved = vec![];
    msgs(c).retain_mut(|m| {
        if matches!(strv(m, "kind"), "step" | "image") {
            moved.push(m.take());
            false
        } else {
            true
        }
    });
    if !moved.is_empty() {
        list(c).extend(moved)
    }
    let recent: HashSet<_> = c["recentRounds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_str)
        .map(String::from)
        .collect();
    if let Some(steps) = c.get_mut("steps").and_then(V::as_array_mut) {
        let mut rounds = recent;
        let mut counts = HashMap::new();
        steps.reverse();
        steps.retain(|m| {
            let r = strv(m, "round").to_owned();
            if rounds.len() >= 10 && !rounds.contains(&r) {
                return false;
            }
            rounds.insert(r.clone());
            let cap = if m["kind"] == "image" { 12 } else { 60 };
            let n = counts
                .entry((r, strv(m, "kind").to_owned()))
                .or_insert(0usize);
            *n += 1;
            rounds.len() <= 10 && *n <= cap
        });
        steps.reverse();
    }
}

pub(super) fn claude(host: &dyn Host, c: &V) {
    let input = &c["input"];
    let name = Path::new(strv(input, "file_path"))
        .file_name()
        .unwrap_or_default()
        .to_string_lossy();
    let (icon, text) = match strv(c, "name") {
        "Bash" if input["description"] != input["command"] => {
            ("run", strv(input, "description").to_owned())
        }
        "Read" if !name.is_empty() => ("look", format!("看了 {name}")),
        "Write" | "Edit" | "MultiEdit" if !name.is_empty() => ("edit", format!("改了 {name}")),
        "WebSearch" | "WebFetch" => ("web", "查了网页".into()),
        _ => return,
    };
    host.step(icon, &text);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn latest_ten_rounds_keep_both_limits() {
        let mut c = json!({"msgs":[{"kind":"me","show":{"text":"第一句"}}]});
        for _ in 0..11 {
            let id = Uuid::new_v4();
            start(&mut c, id);
            for kind in ["step", "image"] {
                for _ in 0..66 {
                    list(&mut c).push(json!({"kind":kind,"round":id}));
                }
            }
            trim(&mut c);
        }
        assert_eq!(list(&mut c).len(), 720);
        assert_eq!(
            list(&mut c).iter().filter(|m| m["kind"] == "image").count(),
            120
        );
        for _ in 0..10 {
            start(&mut c, Uuid::new_v4());
            trim(&mut c)
        }
        assert!(list(&mut c).is_empty());
        assert_eq!(c["msgs"][0]["show"]["text"], "第一句");
    }
}
