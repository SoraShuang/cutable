// 对话里贴的参考图。跟对话记录放在一起，一条对话一个文件夹，按目录编号认，改名以后还是它。
// 不放进章节和工程，不然会被 v2 存版带走。记录里只写名字和宽高，路径现算。
use crate::*;

pub const MAX: usize = 4 << 20;
const MANY: usize = 4;
const SIDE: u32 = 2000;
const OLD: Duration = Duration::from_secs(7 * 86400);
const SHELF: &str = "chat-images";

pub(super) fn dir(p: &super::Place) -> PathBuf {
    let suffix = if p.selector.is_empty() {
        p.chapter.to_string()
    } else {
        p.selector.clone()
    };
    p.file.with_file_name(SHELF).join(format!("{}-{suffix}", p.video))
}
pub fn dir_of(book: &Path, room: &V) -> PathBuf {
    let n = |k: &str| room[k].as_u64().unwrap_or(0);
    let suffix = match strv(room, "kind") {
        "main" => "main".to_owned(),
        "helper" => strv(room, "id").to_owned(),
        _ => n("chapter").to_string(),
    };
    book.with_file_name(SHELF).join(format!("{}-{suffix}", n("video")))
}
// 上面起的那种名字。清理时别的文件夹一律不碰。
fn ours(name: &std::ffi::OsStr) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let pair = name.to_str().and_then(|n| n.split_once('-'));
    pair.is_some_and(|(a, b)| {
        digits(a) && (digits(b) || b == "main" || Uuid::parse_str(b).is_ok_and(|id| id.to_string() == b))
    })
}
fn lost() -> ErrMsg {
    bad(400, "图片找不到了，重新贴一下")
}
// 只认自己起的名字：一个编号加 .png 或 .jpg。
fn mime(name: &str) -> Option<&'static str> {
    let (id, ext) = name.split_once('.')?;
    let ours = Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id);
    match ext {
        "png" if ours => Some("image/png"),
        "jpg" if ours => Some("image/jpeg"),
        _ => None,
    }
}
// 文件夹和文件都不能是替身，免得读到别处去。
fn real(dir: &Path) -> bool {
    let is_dir = |p: &Path| p.symlink_metadata().is_ok_and(|m| m.is_dir());
    is_dir(dir) && dir.parent().is_some_and(is_dir)
}
fn open(dir: &Path, name: &str) -> Option<(fs::File, &'static str)> {
    let mime = mime(name).filter(|_| real(dir))?;
    Some((regular(&dir.join(name)).ok()?, mime))
}
pub fn read(dir: &Path, name: &str) -> Option<(Vec<u8>, &'static str)> {
    let (file, mime) = open(dir, name)?;
    let mut bytes = vec![];
    file.take(MAX as u64 + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() <= MAX).then_some((bytes, mime))
}

// ---------- 认图 ----------
// 只看文件里写的，不信页面说的。只传了一半的也不算：坏图进了会话，后面可能句句都出错。
fn png(b: &[u8]) -> Option<(u32, u32)> {
    let be = |i: usize| Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?));
    if !b.starts_with(b"\x89PNG\r\n\x1a\n") || be(8)? != 13 || b.get(12..16)? != b"IHDR" {
        return None;
    }
    let (mut at, mut data) = (8, false);
    loop {
        let (size, kind) = (be(at)? as usize, b.get(at + 4..at + 8)?);
        at += size + 12;
        data |= kind == b"IDAT";
        if kind == b"IEND" {
            return (data && at <= b.len()).then_some((be(16)?, be(20)?));
        }
    }
}
fn jpeg(b: &[u8]) -> Option<(u32, u32)> {
    let be = |i: usize| Some(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?));
    if !b.starts_with(b"\xff\xd8\xff") {
        return None;
    }
    let (mut at, mut size) = (2, None);
    loop {
        if *b.get(at)? != 0xff {
            return None;
        }
        match *b.get(at + 1)? {
            0xff => {
                at += 1; // 段和段之间可以垫 ff
                continue;
            }
            0xda => break, // 后面就是画面了
            0xc4 | 0xc8 | 0xcc => (),
            0xc0..=0xcf => size = Some((be(at + 7)?.into(), be(at + 5)?.into())),
            0x00..=0x01 | 0xd0..=0xd9 => return None,
            _ => (),
        }
        at += 2 + be(at + 2)? as usize;
    }
    size.filter(|_| b[at..].windows(2).any(|w| w == b"\xff\xd9"))
}
fn measure(b: &[u8]) -> Option<(&'static str, u32, u32)> {
    let one = png(b).map(|s| ("png", s));
    let (ext, (w, h)) = one.or_else(|| jpeg(b).map(|s| ("jpg", s)))?;
    (w > 0 && h > 0).then_some((ext, w, h))
}

// ---------- 存和取 ----------
pub fn keep(dir: &Path, bytes: &[u8]) -> Res<V> {
    let (ext, w, h) = measure(bytes).ok_or_else(|| bad(400, "这张图打不开，换一张"))?;
    if w.max(h) > SIDE {
        return Err(bad(400, "图片太大"));
    }
    let name = format!("{}.{ext}", Uuid::new_v4());
    let failed = |_| bad(500, "图片没存上，再试一次");
    fs::create_dir_all(dir).map_err(|e| failed(e.into()))?;
    if !real(dir) {
        return Err(bad(500, "图片没存上，再试一次"));
    }
    save_bytes(&dir.join(&name), bytes).map_err(failed)?;
    Ok(json!({"id":name,"w":w,"h":h,"path":dir.join(&name)}))
}
// 页面发来的名字，变成记录里要写的。不是这一章的、不在了的都不收。
pub fn pick(dir: &Path, list: &V) -> Res<Vec<V>> {
    let list = list.as_array().ok_or_else(|| bad(400, "请求格式不对"))?;
    if list.len() > MANY {
        return Err(bad(400, format!("一次最多贴 {MANY} 张图")));
    }
    let one = |i: &V| {
        let name = i.as_str().ok_or_else(|| bad(400, "请求格式不对"))?;
        let (bytes, _) = read(dir, name).ok_or_else(lost)?;
        let (_, w, h) = measure(&bytes).ok_or_else(lost)?;
        Ok(json!({"id":name,"w":w,"h":h}))
    };
    list.iter().map(one).collect()
}
pub fn of(show: &V) -> impl Iterator<Item = &V> {
    show["images"].as_array().into_iter().flatten()
}
// 图还在，而且从现在起重新算七天。要在占着锁的时候叫，和清理错开。
// 有一张丢了，别的也照样算。
pub fn hold(dir: &Path, show: &V) -> Res<()> {
    let mut all = true;
    for i in of(show) {
        match open(dir, strv(i, "id")) {
            Some((file, _)) => drop(file.set_modified(SystemTime::now())),
            None => all = false,
        }
    }
    all.then_some(()).ok_or_else(lost)
}
pub fn paths(dir: &Path, show: &V) -> Vec<PathBuf> {
    of(show).map(|i| dir.join(strv(i, "id"))).collect()
}
// 给页面看的：多带一个路径。图丢了也照样列出来。
pub fn shown(dir: &Path, show: &V) -> V {
    let mut show = show.clone();
    let list = show.get_mut("images").and_then(V::as_array_mut);
    for i in list.into_iter().flatten() {
        let path = dir.join(strv(i, "id"));
        if let Some(i) = i.as_object_mut() {
            i.insert("path".into(), json!(path));
        }
    }
    show
}
// 写给 Agent 的一句：图在哪，怎么用。
pub fn note(images: &[PathBuf]) -> String {
    let list: String = images.iter().map(|p| format!("「{}」", p.display())).collect();
    format!("贴的图在：{list}。要放进片子就先复制进工程，不要改动或移走原图。")
}
fn load(path: &Path) -> Option<(Vec<u8>, &'static str)> {
    let found = read(path.parent()?, path.file_name()?.to_str()?)?;
    measure(&found.0).map(|_| found)
}
// Codex 自己去读，递之前看一眼还是不是好的。
pub fn fine(path: &Path) -> bool {
    load(path).is_some()
}
// Claude 收的图片内容块。
pub fn block(path: &Path) -> Option<V> {
    let (bytes, mime) = load(path)?;
    Some(json!({"type":"image","source":{"type":"base64","media_type":mime,"data":base64(&bytes)}}))
}
pub(super) fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = c.iter().fold(0u32, |n, b| n << 8 | *b as u32) << (8 * (3 - c.len()));
        for i in 0..4 {
            let hit = i <= c.len();
            let at = (n >> (18 - 6 * i) & 63) as usize;
            out.push(if hit { ABC[at] as char } else { '=' })
        }
    }
    out
}

// ---------- 清理 ----------
// 贴了又删、从没发出去的：存了超过七天，而且哪份记录里都找不到它的名字，才清掉。
// 有一份记录读不懂，就不知道里面提没提到，一张都不动，返回 None。
fn stale(homes: &[PathBuf]) -> Option<Vec<PathBuf>> {
    let (mut said, mut shelves) = (String::new(), HashSet::new());
    for home in homes {
        let file = home.join("chats.json");
        match file.symlink_metadata() {
            // 有图却没有记录，说不准是怎么回事，也不动。
            Err(e) if matches!(e.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => {
                continue
            }
            m => m.ok()?,
        };
        let v = read_json(&file).ok()?;
        let rooms = v["chats"].as_array().filter(|_| v["version"] == 1)?;
        if !rooms.iter().all(|r| r["msgs"].is_array()) {
            return None;
        }
        said += &v.to_string();
        // 替身指到别处去的，只看记录，不清。
        if real(home) {
            shelves.insert(home.join(SHELF));
        }
    }
    let list = |dir: &Path| fs::read_dir(dir).into_iter().flatten().flatten();
    // 记录里所有长得像编号的，一次挑出来。
    let named = |w: &&[u8]| [8, 13, 18, 23].iter().all(|&i| w[i] == b'-');
    let said: HashSet<&[u8]> = said.as_bytes().windows(36).filter(named).collect();
    let old = |m: fs::Metadata| {
        let age = m.modified().ok().and_then(|t| t.elapsed().ok());
        m.is_file() && age.is_some_and(|a| a > OLD)
    };
    let rooms = shelves.iter().flat_map(|s| list(s));
    let rooms = rooms.filter(|r| ours(&r.file_name()) && real(&r.path()));
    let pics = rooms.flat_map(|r| list(&r.path())).filter(|p| {
        let name = p.file_name();
        let name = name.to_str().filter(|n| mime(n).is_some());
        let id = name.and_then(|n| n.split('.').next());
        id.is_some_and(|id| !said.contains(id.as_bytes())) && p.path().symlink_metadata().is_ok_and(old)
    });
    Some(pics.map(|p| p.path()).collect())
}
// guard 占着锁。先不占锁看有没有要清的，有才占着锁重看一遍再清，和发话、停下错开。
pub fn tidy<G>(here: Option<PathBuf>, guard: impl Fn() -> G) {
    let mut homes: Vec<PathBuf> = here.into_iter().collect();
    match fs::read_dir(library::support().join("libraries")) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => (),
        Err(_) => return,
        Ok(list) => {
            for e in list {
                let Ok(e) = e else { return };
                homes.push(e.path())
            }
        }
    }
    if stale(&homes).is_some_and(|l| !l.is_empty()) {
        let _held = guard();
        for p in stale(&homes).into_iter().flatten() {
            let _ = fs::remove_file(p);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encodes_like_everyone_else() {
        let all = ["", "f", "fo", "foo", "foob", "fooba", "foobar"].map(|s| base64(s.as_bytes()));
        let want = ["", "Zg==", "Zm8=", "Zm9v", "Zm9vYg==", "Zm9vYmE=", "Zm9vYmFy"];
        assert_eq!(all, want);
        assert_eq!(base64(&[0xfb, 0xff, 0xbf]), "+/+/");
    }
    #[test]
    fn knows_its_own_names() {
        let id = Uuid::new_v4().to_string();
        for s in ["15-main", "15-123", &format!("15-{id}")] {
            assert!(ours(s.as_ref()))
        }
        for s in ["15-main2", "15-", "15-../", "15-0x23", "abc-main"] {
            assert!(!ours(s.as_ref()))
        }
        assert_eq!(mime(&format!("{id}.png")), Some("image/png"));
        assert_eq!(mime(&format!("{id}.jpg")), Some("image/jpeg"));
        for bad in [
            id.clone(),
            format!("{id}.gif"),
            format!("{id}.png.jpg"),
            format!("{}.png", id.to_uppercase()),
            format!("{}.png", id.replace('-', "")),
            format!("{{{id}}}.png"),
            format!("../{id}.png"),
            format!("/{id}.png"),
            format!("{id}.png/"),
            format!("{id}.png\0"),
            String::new(),
            "..".into(),
        ] {
            assert_eq!(mime(&bad), None, "{bad}")
        }
    }
    #[test]
    fn measures_only_whole_pictures() {
        // 段长写得再大、缺了尾巴，都不能崩，也不能当成好的。
        let mut p = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR\0\0\x01\x40\0\0\0\xc8\x08\x02\0\0\0crc!".to_vec();
        p.extend(b"\0\0\0\x02IDATxxcrc!");
        let half = p.clone();
        p.extend(b"\0\0\0\0IENDcrc!");
        assert_eq!(measure(&p), Some(("png", 320, 200)));
        for n in 0..p.len() {
            assert_eq!(measure(&p[..n]), None, "{n}")
        }
        let huge = [&half[..], b"\xff\xff\xff\xffIDAT"].concat();
        assert_eq!(measure(&huge), None);
        let j = b"\xff\xd8\xff\xe0\0\x04ab\xff\xff\xc4\0\x02\xff\xc2\0\x0b\x08\0\xc8\x01\x40\x01\x01\x11\0\xff\xda\0\x02xyz\xff\xd9";
        assert_eq!(measure(j), Some(("jpg", 320, 200)));
        for n in 0..j.len() {
            assert_eq!(measure(&j[..n]), None, "{n}")
        }
        assert_eq!(measure(b"GIF89a\x01\0\x01\0"), None);
        assert_eq!(measure(b"<svg xmlns='http://www.w3.org/2000/svg'/>"), None);
    }
}
