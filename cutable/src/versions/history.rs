// 与 cutable/history.mjs 共用磁盘格式。读取时只在内存合并，只有写评论和 sync 才落盘。
use super::*;

fn directory(dir: &Path) -> PathBuf {
    notes_dir(dir).join("cutable-history")
}
fn picture_file(dir: &Path, key: &str) -> PathBuf {
    directory(dir).join(format!("{key}.png"))
}
fn unsafe_path() -> ErrMsg {
    bad(403, "评论历史的位置不对，没有动它")
}
fn broken() -> ErrMsg {
    bad(500, "评论历史读不出来，没有动它")
}
fn is_file(file: &Path) -> Res<bool> {
    match lkind(file)? {
        Some(s) if !s.is_file() || s.nlink() != 1 => Err(unsafe_path()),
        Some(_) => Ok(true),
        None => Ok(false),
    }
}
fn history_path(dir: &Path, create: bool) -> Res<Option<PathBuf>> {
    let base = directory(dir);
    for d in [dir.join(".v2"), notes_dir(dir), base.clone()] {
        match lkind(&d)? {
            None if !create => return Ok(None),
            None if d != dir.join(".v2") => fs::create_dir(&d)?,
            Some(s) if s.is_dir() => (),
            _ => return Err(unsafe_path()),
        }
    }
    let ignore = base.join(".gitignore");
    if create {
        if !is_file(&ignore)? {
            write_new(&ignore, b"*\n")?;
        } else {
            let mut body = String::new();
            regular(&ignore)?.take(65).read_to_string(&mut body)?;
            if body.len() > 64 || body.trim() != "*" {
                return Err(unsafe_path());
            }
        }
    }
    Ok(Some(base.join("index.json")))
}
pub(super) fn valid_key(key: &str) -> bool {
    key.len() == 32 && lower_hex(key)
}
pub(super) fn read(dir: &Path) -> Res<V> {
    let empty = || json!({"schema":1,"entries":[]});
    let Some(file) = history_path(dir, false)? else {
        return Ok(empty());
    };
    if !is_file(&file)? {
        return Ok(empty());
    }
    let book = read_json(&file).map_err(|_| broken())?;
    if book["schema"] != 1 {
        return Err(broken());
    }
    let mut seen = HashSet::new();
    for n in book["entries"].as_array().ok_or_else(broken)? {
        let key = strv(n, "key");
        if !valid_key(key)
            || !seen.insert(key)
            || !n["id"].is_string()
            || !n["branch"].is_string()
            || !n["version"].is_string()
            || !n["oid"].is_null() && !is_oid(strv(n, "oid"))
            || !n["at"].is_number()
            || !n["deleted"].is_null() && !n["deleted"].is_boolean()
            || !tget(n, "deleted")
                && (!n["text"].is_string()
                    || !matches!(strv(n, "source"), "archive" | "prompt")
                    || !n["hasDrawing"].is_boolean())
        {
            return Err(broken());
        }
    }
    Ok(book)
}
pub(super) fn high_water(book: &V) -> f64 {
    book["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|n| num_of(n.get("id")))
        .fold(0., f64::max)
}
fn millis(n: &V) -> u64 {
    (n["at"].as_f64().unwrap_or_default() * 1000.).round() as u64
}
fn key_of(br: &str, n: &V, version: &str) -> String {
    let raw = json!([br, n["id"], strv(n, "created_at"), millis(n), version]).to_string();
    hex(&Sha256::digest(raw.as_bytes()))[..32].to_string()
}
fn point(n: &V) -> (String, String, u64) {
    (
        strv(n, "version").to_owned(),
        strv(n, "id").to_owned(),
        millis(n),
    )
}
pub(super) struct Plan {
    pub history: Vec<V>,
    pub images: HashMap<String, PathBuf>,
    pub pending: bool,
    next: V,
    deleted: Vec<String>,
}
impl Plan {
    pub fn commit(self, dir: &Path, old: &V, publish: impl FnOnce() -> Res<bool>) -> Res<bool> {
        if !self.pending {
            return publish();
        }
        let path = history_path(dir, true)?.ok_or_else(unsafe_path)?;
        // 先准备好历史临时文件，再核对原件并依次原子替换。
        let tmp = path.with_file_name(format!(".{}.tmp", Uuid::new_v4()));
        let staged = (|| -> Res<bool> {
            let mut bytes = serde_json::to_vec_pretty(&self.next)?;
            bytes.push(b'\n');
            write_new(&tmp, &bytes)?;
            if &read(dir)? != old {
                return Err(bad(409, "评论历史已变化，请重试"));
            }
            if !publish()? {
                return Ok(false);
            }
            fs::rename(&tmp, &path)?;
            Ok(true)
        })();
        let _ = fs::remove_file(&tmp);
        if !staged? {
            return Ok(false);
        }
        for key in self.deleted {
            if let Err(e) = fs::remove_file(picture_file(dir, &key)) {
                if e.kind() != io::ErrorKind::NotFound {
                    return Err(e.into());
                }
            }
        }
        Ok(true)
    }
}
fn copy_image(dir: &Path, source: &Path, target: &Path) -> Res<()> {
    let mut data = Vec::new();
    regular(source)?.take(16_000_001).read_to_end(&mut data)?;
    check_png(&data)?;
    history_path(dir, true)?;
    is_file(target)?;
    save_bytes(target, &data)
}

// removed 是本次操作明确删除的记录。外部清理只把原文移入历史，绝不据此推断处理版。
pub(super) fn reconcile(
    desk: &Arc<Desk>,
    dir: &Path,
    br: &str,
    book: &V,
    list: &[V],
    removed: &[V],
    write: bool,
) -> Res<Plan> {
    let mut next = book.clone();
    let entries = next["entries"].as_array_mut().unwrap();
    let refs: HashMap<_, _> = if entries.is_empty() && list.is_empty() && removed.is_empty() {
        HashMap::new()
    } else {
        match refs_of(dir, br) {
            Ok(rows) => rows.into_iter().collect(),
            Err(e) if e.status == 503 => HashMap::new(),
            Err(e) => return Err(e),
        }
    };
    let mut positions: HashMap<String, usize> = entries
        .iter()
        .enumerate()
        .map(|(i, n)| (strv(n, "key").to_owned(), i))
        .collect();
    let mut images = HashMap::new();
    let mut active = HashSet::new();
    let mut missing_copy = false;
    let mut deleted = vec![];
    for (i, n) in list.iter().chain(removed).enumerate() {
        if !on(br, n) || !n["text"].is_string() || !n["version"].is_string() || !n["at"].is_number()
        {
            continue;
        }
        let version = strv(n, "version");
        let mut key = key_of(br, n, version);
        if !positions.contains_key(&key) {
            let first = key_of(br, n, "unsaved");
            if let Some(&idx) = positions.get(&first) {
                if entries[idx]["version"] == "unsaved" || entries[idx]["version"] == version {
                    key = first
                }
            }
        }
        let pos = *positions.entry(key.clone()).or_insert_with(|| {
            entries.push(V::Null);
            entries.len() - 1
        });
        let old = &entries[pos];
        let version = if version == "unsaved" && tget(old, "oid") {
            strv(old, "version")
        } else {
            version
        };
        let oid = refs.get(version);
        if let (Some(prev), Some(now)) = (old["oid"].as_str(), oid) {
            if prev != now {
                continue;
            }
        }
        let mut row = json!({"key":key,"branch":br,"id":n["id"],"version":version,
            "oid":old["oid"].as_str().or(oid.map(String::as_str)), "at":n["at"],"created_at":strv(n,"created_at")});
        if i >= list.len() {
            row["deleted"] = json!(true);
            if is_file(&picture_file(dir, &key))? {
                deleted.push(key);
            }
            entries[pos] = row;
            continue;
        }
        if is_open(n) {
            active.insert(key.clone());
        } else {
            row["done_in"] = n["done_in"].clone();
            if old["done_in"] == n["done_in"] && tget(old, "doneOid") {
                row["doneOid"] = old["doneOid"].clone()
            } else if let Some(done) = refs.get(strv(n, "done_in")) {
                row["doneOid"] = json!(done)
            }
        }
        let dest = picture_file(dir, &key);
        let mut has = tget(old, "hasDrawing") && is_file(&dest)?;
        if !has {
            if let Some(name) = is_png(n.get("drawing")) {
                let source = notes_dir(dir).join(name);
                if is_file(&source)? {
                    missing_copy = true;
                    if write {
                        copy_image(dir, &source, &dest)?
                    }
                    images.insert(key.clone(), source);
                    has = true;
                }
            }
        }
        row["text"] = n["text"].clone();
        row["source"] = json!("archive");
        row["hasDrawing"] = json!(has);
        entries[pos] = row;
    }
    // 原件已被清理时，沿用未存成片的指纹，只找之后第一个完全匹配的版本。
    for n in entries.iter_mut() {
        if n["version"] != "unsaved"
            || !on(br, n)
            || tget(n, "deleted")
            || active.contains(strv(n, "key"))
        {
            continue;
        }
        let Some(hint) = saved_fingerprint(desk, dir, n) else {
            continue;
        };
        let after = vnum(strv(&hint, "after"));
        let mut later: Vec<_> = refs
            .iter()
            .filter(|(v, _)| vnum(v) > after)
            .map(|(v, oid)| (v.clone(), oid.clone()))
            .collect();
        later.sort_by(|a, b| vnum(&a.0).total_cmp(&vnum(&b.0)));
        if let Some(found) = records(dir, &later)?
            .iter()
            .find(|r| r.hash.as_deref() == hint["hash"].as_str())
        {
            n["version"] = json!(found.v);
            n["oid"] = json!(found.oid);
        }
    }
    let mut history = Vec::new();
    let points: HashSet<_> = entries
        .iter()
        .filter(|n| on(br, n) && n["source"] != "prompt")
        .map(point)
        .collect();
    for n in entries.iter() {
        let key = strv(n, "key");
        if !on(br, n)
            || tget(n, "deleted")
            || active.contains(key)
            || n["source"] == "prompt" && points.contains(&point(n))
        {
            continue;
        }
        if tget(n, "oid")
            && !refs.is_empty()
            && refs.get(strv(n, "version")).map(String::as_str) != n["oid"].as_str()
        {
            continue;
        }
        let mut done = strv(n, "done_in");
        if tget(n, "doneOid")
            && !refs.is_empty()
            && refs.get(done).map(String::as_str) != n["doneOid"].as_str()
        {
            done = ""
        }
        let state = if done == "you" {
            "manual"
        } else if is_ver(done) {
            "resolved"
        } else {
            "unknown"
        };
        let file = picture_file(dir, key);
        let has = tget(n, "hasDrawing") && (images.contains_key(key) || is_file(&file)?);
        if has {
            images.entry(key.to_owned()).or_insert(file);
        }
        let mut row = json!({"key":key,"id":n["id"],"version":n["version"],"oid":n["oid"],
            "at":n["at"],"text":n["text"],"source":n["source"],"state":state,"hasDrawing":has});
        if n["version"] == "unsaved"
            && !list
                .iter()
                .any(|x| on(br, x) && x["id"] == n["id"] && x["created_at"] == n["created_at"])
        {
            row["version"] = json!("detached");
        }
        if state != "unknown" {
            row["done_in"] = json!(done)
        }
        history.push(row);
    }
    let next = normed(next);
    Ok(Plan {
        history,
        images,
        pending: missing_copy || &next != book,
        next,
        deleted,
    })
}
