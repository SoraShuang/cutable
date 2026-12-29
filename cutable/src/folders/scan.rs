// 认不出的文件夹里有什么。一个文件一个编号；工程、缓存、程序这些整件算一个，不往里走。
// 只看，不改。还没从 iCloud 下载的不碰。
use super::*;
use std::{
    ffi::{c_char, CString},
    io::{Seek, SeekFrom},
};

extern "C" {
    fn peek_clip(path: *const c_char, picture: bool, secs: *mut f64, shot: *mut f64) -> bool;
    fn peek_frames(path: *const c_char, secs: f64, n: i32, width: i32, to: *const c_char) -> i32;
    fn peek_image(path: *const c_char, width: i32, to: *const c_char) -> bool;
    fn peek_sound(path: *const c_char, speech: *mut f64, music: *mut f64) -> bool;
    fn peek_sheet(cells: *const c_char, to: *const c_char) -> bool;
}
pub(super) const CLOUD: &str = "还在 iCloud，没下载";
const WIDE: i32 = 480;

#[derive(Clone, Copy, PartialEq, Debug)]
pub(super) enum Sort {
    Video,
    Audio,
    Music,
    Image,
    Doc,
    Project,
    Other,
}
const SORTS: [(Sort, &str); 7] = [
    (Sort::Video, "video"),
    (Sort::Audio, "audio"),
    (Sort::Music, "music"),
    (Sort::Image, "image"),
    (Sort::Doc, "doc"),
    (Sort::Project, "project"),
    (Sort::Other, "other"),
];
impl Sort {
    pub fn name(self) -> &'static str {
        SORTS.iter().find(|x| x.0 == self).unwrap().1
    }
}
#[derive(Clone)]
pub(super) struct Thing {
    pub path: String,
    pub size: u64,
    pub sort: Sort,
    pub whole: bool,        // 整个文件夹算一件
    pub odd: bool,          // CuTable 放不了的格式
    pub no: Option<String>, // 不带，和为什么
    pub stuck: bool,        // 想带也带不进来
}
impl Thing {
    pub fn name(&self) -> &str {
        split(&self.path).1
    }
    pub fn seen_by_eye(&self) -> bool {
        matches!(self.sort, Sort::Video | Sort::Image) && !self.stuck
    }
    pub fn save(&self) -> V {
        json!([self.path, self.size, self.sort.name(), self.whole, self.odd, self.no, self.stuck])
    }
    pub fn load(v: &V) -> Option<Self> {
        let path = v[0].as_str().filter(|p| safe(p))?;
        Some(Self {
            path: path.into(),
            size: v[1].as_u64()?,
            sort: SORTS.iter().find(|x| v[2] == x.1)?.0,
            whole: v[3].as_bool()?,
            odd: v[4].as_bool()?,
            no: v[5].as_str().map(String::from),
            stuck: v[6].as_bool()?,
        })
    }
}
#[derive(Clone, Default)]
pub(super) struct Fact {
    pub secs: f64,
    pub shot: f64, // 拍摄的时刻，不知道是 0
    pub music: bool,
    pub twin: Option<usize>, // 和前面哪一个一模一样
    pub head: usize,         // 连着拍的，跟着哪一个
    pub pics: i8,            // 抽了几张画面。-1 是还没抽
}

// ---------- 列清单 ----------

fn ext(name: &str) -> String {
    let (_, ext) = name.rsplit_once('.').unwrap_or_default();
    ext.to_ascii_lowercase()
}
fn sort_of(name: &str) -> (Sort, bool) {
    match ext(name).as_str() {
        "mp4" | "m4v" | "mov" | "webm" => (Sort::Video, false),
        "mts" | "m2ts" | "mkv" | "avi" | "braw" | "r3d" | "mxf" | "insv" | "360" | "mpg" | "mpeg" | "wmv" | "flv"
        | "3gp" | "crm" => (Sort::Video, true),
        "m4a" | "mp3" | "wav" | "aif" | "aifc" | "aiff" => (Sort::Audio, false),
        "flac" | "aac" | "ogg" | "opus" | "wma" | "caf" | "amr" => (Sort::Audio, true),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "heic" | "heif" | "tif" | "tiff" | "bmp" | "psd" | "dng" | "arw"
        | "cr2" | "cr3" | "nef" | "raf" | "orf" | "rw2" => (Sort::Image, false),
        "md" | "txt" | "rtf" | "doc" | "docx" | "pages" | "pdf" | "ppt" | "pptx" | "key" | "fountain" => {
            (Sort::Doc, false)
        }
        _ => (Sort::Other, false),
    }
}
// 单个文件里一定不带的。
fn useless(name: &str) -> Option<&'static str> {
    Some(match ext(name).as_str() {
        "prproj" | "prel" => "Premiere 工程",
        "drp" | "drt" => "达芬奇工程",
        "fcpxml" => "Final Cut 工程",
        "aep" | "aepx" | "veg" | "kdenlive" | "aup3" | "als" | "cpr" | "osp" | "wfp" => "其他剪辑工程",
        "pek" | "cfa" | "prmdc" | "mpgindex" | "tmp" | "part" | "crdownload" => "缓存",
        "dmg" | "pkg" | "exe" | "msi" | "iso" | "apk" | "ipa" | "deb" => "安装包",
        "sh" | "command" | "js" | "mjs" | "ts" | "tsx" | "py" | "rb" | "php" | "swift" | "rs" | "dll" | "dylib"
        | "so" | "jar" | "class" | "o" | "bat" => "程序",
        "thm" | "lrv" | "lrf" | "aae" | "cpi" | "mpl" | "bdm" | "xmp" => "相机附带",
        _ => return None,
    })
}
// 整个文件夹算一件的。
fn bundle(name: &str, inside: &[String]) -> Option<(Sort, Option<&'static str>)> {
    let has = |s: &str| inside.iter().any(|n| n == s);
    if has(".v2") {
        return Some((Sort::Project, None));
    }
    let why = match (name.to_ascii_lowercase().as_str(), ext(name).as_str()) {
        (_, "app" | "xcodeproj" | "framework" | "plugin" | "bundle") => "程序",
        (_, "photoslibrary" | "photolibrary" | "aplibrary" | "lrlibrary" | "lrdata") => "照片图库",
        (_, "fcpbundle" | "fcpproject" | "fcpxmld") => "Final Cut 工程",
        (_, "dra") => "达芬奇工程",
        (_, "imovielibrary" | "imovieproject" | "logicx" | "band" | "screenflow" | "camproj" | "tscproj" | "cmproj") => {
            "其他剪辑工程"
        }
        (_, "pages" | "key" | "rtfd") => return Some((Sort::Doc, None)),
        ("adobe premiere pro auto-save", _) => "Premiere 工程",
        (n, _)
            if n.starts_with("adobe premiere pro ")
                || matches!(
                    n,
                    "node_modules" | "__pycache__" | "cache" | "caches" | "缓存" | "media cache" | "media cache files"
                        | "peak files" | "cacheclip" | "optimizedmedia" | "proxymedia" | "render files" | "$recycle.bin"
                        | "system volume information"
                ) =>
        {
            "缓存"
        }
        ("thmbnl" | "avf_info", _) => "相机附带",
        _ if ["draft_content.json", "draft_info.json", "draft_meta_info.json"].iter().any(|s| has(s)) => "剪映工程",
        _ if ["package.json", "Cargo.toml", "pyproject.toml", "go.mod"].iter().any(|s| has(s)) => "程序",
        _ => return None,
    };
    Some((Sort::Other, Some(why)))
}
struct Hunt<'a> {
    src: &'a Path,
    dev: u64,
    end: Instant,
    out: Vec<Thing>,
}
impl Hunt<'_> {
    fn push(&mut self, path: String, size: u64, (sort, odd): (Sort, bool), whole: bool, no: Option<&str>, stuck: bool) {
        self.out.push(Thing { path, size, sort, whole, odd, no: no.map(String::from), stuck });
    }
    // 一个都不能漏：读不了、放不进去的也占一个编号，写明为什么。
    fn stuck(&mut self, path: String, why: &str) {
        let sort = sort_of(&path);
        self.push(path, 0, sort, false, Some(why), true)
    }
    fn visit(&mut self, at: &str, names: Vec<String>, deep: usize) -> Res<()> {
        let mut dirs = vec![];
        for name in names {
            if stopping() {
                return Err(bad(503, "正在退出"));
            }
            if Instant::now() > self.end || self.out.len() > MANY {
                return Err(too_many());
            }
            // 隐藏的、系统自己放的，不算东西。
            if name.starts_with('.') || matches!(name.as_str(), "Icon\r" | "Thumbs.db" | "desktop.ini") {
                continue;
            }
            let path = join(at, &name);
            let m = match self.src.join(&path).symlink_metadata() {
                Ok(m) => m,
                Err(e) => {
                    self.stuck(path, reason(&e));
                    continue;
                }
            };
            if m.is_dir() {
                if m.dev() != self.dev {
                    self.stuck(path, "在另一块盘上，没带")
                } else {
                    dirs.push((path, name))
                }
            } else if m.is_symlink() {
                self.stuck(path, "快捷方式")
            } else if !m.is_file() {
                self.stuck(path, "不是普通文件，没带")
            } else if m.st_flags() & DATALESS != 0 {
                self.stuck(path, CLOUD)
            } else {
                let card = at.split('/').any(|s| s == "PRIVATE");
                // 网页代码也叫 .ts，大的才是录像。
                let film = ext(&name) == "ts" && m.len() > 5 << 20;
                let sort = if film { (Sort::Video, true) } else { sort_of(&name) };
                let side = card && matches!(sort.0, Sort::Doc | Sort::Other) || ext(&name) == "xml";
                let no = useless(&name).filter(|_| !film).or(side.then_some("相机附带"));
                self.push(path, m.len(), sort, false, no, false)
            }
        }
        for (path, name) in dirs {
            let inside = match self.names(&path) {
                Ok(all) => all,
                Err(e) => {
                    self.stuck(path, reason(&e));
                    continue;
                }
            };
            if let Some((sort, no)) = bundle(&name, &inside) {
                // 要带进来的才量多大。
                let size = if no.is_none() { inner(self.src, &path)?.0.iter().map(|x| x.size).sum() } else { 0 };
                self.push(path, size, (sort, false), true, no, no.is_some())
            } else if deep >= DEEP {
                return Err(too_many());
            } else {
                self.visit(&path, inside, deep + 1)?
            }
        }
        Ok(())
    }
    fn names(&self, at: &str) -> io::Result<Vec<String>> {
        let list = fs::read_dir(self.src.join(at))?.collect::<io::Result<Vec<_>>>()?;
        let mut names: Vec<String> = list.iter().map(|e| e.file_name().to_string_lossy().into()).collect();
        names.sort_by(|a, b| cmp(a, b));
        Ok(names)
    }
}
// 整件里面有什么，一样不少，和第一步抄工程一样。
pub(super) fn inner(src: &Path, at: &str) -> Res<(Vec<Item>, Vec<(String, String)>)> {
    let mut walk = Walk::new(src)?;
    walk.visit(at, 0, true)?;
    Ok((walk.plan.items, walk.plan.skipped))
}
pub(super) fn things(src: &Path) -> Res<Vec<Thing>> {
    let end = Instant::now() + Duration::from_secs(20);
    let mut seek = Hunt { src, dev: src.metadata()?.dev(), end, out: vec![] };
    let top = seek.names("")?;
    seek.visit("", top, 0)?;
    if seek.out.is_empty() {
        return Err(bad(400, "文件夹里没有文件"));
    }
    Ok(seek.out)
}

// ---------- 看一眼 ----------

fn c(p: &Path) -> Option<CString> {
    CString::new(p.as_os_str().as_encoded_bytes()).ok()
}
const FORMATS: &str = "mov,matroska,webm,mpegts,avi,mxf,mpeg,flv,asf,ogg,flac,aac,caf,wav,mp3,aiff,amr";
fn tool(name: &str, args: &[&str], file: &str, rest: &[&str]) -> Option<String> {
    let safe = ["-v", "error", "-protocol_whitelist", "file", "-format_whitelist", FORMATS];
    run(name, &[&safe[..], args, &["-i", file], rest].concat(), Path::new("/"), 20).ok()
}
// 照片里写着的拍摄时间，都在文件开头。
fn photo_time(p: &Path) -> f64 {
    static RE: LazyLock<regex::bytes::Regex> =
        LazyLock::new(|| regex::bytes::Regex::new(r"(?-u)((?:19|20)\d\d):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)").unwrap());
    let mut head = vec![];
    let read = regular(p).and_then(|f| Ok(f.take(128 << 10).read_to_end(&mut head)?));
    let Some(hit) = read.ok().and_then(|_| RE.captures(&head)) else { return 0. };
    let n = |i: usize| std::str::from_utf8(&hit[i]).ok().and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.);
    // 只用来比前后差几秒，不用管每个月几天。
    ((n(1) * 372. + n(2) * 31. + n(3)) * 24. + n(4)) * 3600. + n(5) * 60. + n(6)
}
pub(super) fn probe(src: &Path, t: &Thing) -> Fact {
    let mut f = Fact { pics: -1, ..Default::default() };
    let path = src.join(&t.path);
    let (Some(file), false) = (c(&path), t.stuck || t.whole || t.no.is_some()) else { return f };
    match t.sort {
        Sort::Image => f.shot = photo_time(&path),
        Sort::Video | Sort::Audio => {
            let clip = unsafe { peek_clip(file.as_ptr(), t.sort == Sort::Video, &mut f.secs, &mut f.shot) };
            if !clip {
                let show = ["-show_entries", "format=duration:format_tags=creation_time", "-of", "json"];
                let out = tool("ffprobe", &show, &path.to_string_lossy(), &[]).unwrap_or_default();
                let v: V = serde_json::from_str(&out).unwrap_or_default();
                f.secs = strv(&v["format"], "duration").parse().unwrap_or(0.);
                f.shot = date(strv(&v["format"]["tags"], "creation_time")).max(0) as f64 / 1000.;
            }
            if t.sort == Sort::Audio {
                let (mut speech, mut music) = (0., 0.);
                let heard = unsafe { peek_sound(file.as_ptr(), &mut speech, &mut music) };
                f.music = heard && music > speech;
            }
        }
        _ => (),
    }
    f
}
// 名字看着就是另存的那一份。
fn spare(name: &str) -> bool {
    static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)副本|拷贝|\bcopy\b|\(\d+\)|（\d+）").unwrap());
    RE.is_match(name)
}
// 大小和头尾都一样，算同一个。名字像原来那份的留下，别的算重复。
pub(super) fn twins(src: &Path, things: &[Thing], facts: &mut [Fact]) {
    let mut same: HashMap<u64, Vec<usize>> = HashMap::new();
    for (i, t) in things.iter().enumerate().filter(|(_, t)| t.no.is_none() && !t.whole && t.size > 0) {
        same.entry(t.size).or_default().push(i)
    }
    let print = |t: &Thing| -> Option<String> {
        let mut f = regular(&src.join(&t.path)).ok()?;
        let mut bytes = vec![];
        (&mut f).take(64 << 10).read_to_end(&mut bytes).ok()?;
        f.seek(SeekFrom::Start(t.size.saturating_sub(64 << 10))).ok()?;
        f.take(64 << 10).read_to_end(&mut bytes).ok()?;
        Some(hex_digest(bytes))
    };
    for list in same.values().filter(|l| l.len() > 1) {
        let mut groups: HashMap<String, Vec<usize>> = HashMap::new();
        for i in list {
            if let Some(p) = print(&things[*i]) {
                groups.entry(p).or_default().push(*i)
            }
        }
        for g in groups.values() {
            let head = g.iter().copied().min_by_key(|i| (spare(things[*i].name()), *i));
            for i in g {
                facts[*i].twin = head.filter(|h| h != i)
            }
        }
    }
}
// 连着拍的归一叠。拍摄时间不知道的不归，免得把不相干的叠在一起。太多了就放宽，最后按文件夹归。
pub(super) fn stacks(things: &[Thing], facts: &mut [Fact]) {
    for wide in [1., 10., 60., 0.] {
        let mut last: Option<usize> = None;
        let mut piles = 0;
        for i in 0..things.len() {
            let t = &things[i];
            facts[i].head = i;
            if t.no.is_some() || t.whole || facts[i].twin.is_some() {
                continue;
            }
            let near = last.filter(|p| {
                let (a, b) = (&things[*p], t);
                if split(&a.path).0 != split(&b.path).0 || a.sort != b.sort || !matches!(b.sort, Sort::Video | Sort::Image) {
                    return false;
                }
                let gap = facts[i].shot - facts[*p].shot - facts[*p].secs;
                let most = if b.sort == Sort::Video { 30. } else { 10. };
                wide == 0. || facts[*p].shot > 0. && facts[i].shot > 0. && (-1. ..=most * wide).contains(&gap)
            });
            match near {
                Some(p) => facts[i].head = facts[p].head,
                None => piles += 1,
            }
            last = Some(i)
        }
        if piles <= 800 {
            break;
        }
    }
}
// 抽画面，存成 to-0.jpg 这样。返回几张。
pub(super) fn pictures(src: &Path, t: &Thing, f: &Fact, n: i32, width: i32, to: &Path) -> i8 {
    let path = src.join(&t.path);
    let (Some(file), Some(base)) = (c(&path), c(to)) else { return 0 };
    let first = PathBuf::from(format!("{}-0.jpg", to.display()));
    if t.sort == Sort::Image {
        let out = c(&first).unwrap_or_default();
        return unsafe { peek_image(file.as_ptr(), width, out.as_ptr()) }.into();
    }
    let got = unsafe { peek_frames(file.as_ptr(), f.secs, n, width, base.as_ptr()) };
    if got > 0 {
        return got as i8;
    }
    let at = (f.secs * 0.12).to_string();
    let scale = format!("scale={width}:-2");
    let rest = ["-frames:v", "1", "-vf", &scale, "-q:v", "4", "-y", &first.to_string_lossy()].map(String::from);
    let rest: Vec<&str> = rest.iter().map(String::as_str).collect();
    tool("ffmpeg", &["-nostdin", "-ss", &at], &path.to_string_lossy(), &rest);
    first.metadata().is_ok_and(|m| m.len() > 0).into()
}
pub(super) fn picture(dir: &Path, i: usize, k: i32) -> PathBuf {
    dir.join("pics").join(format!("{i}-{k}.jpg"))
}
pub(super) fn make(src: &Path, dir: &Path, i: usize, t: &Thing, f: &Fact) -> i8 {
    pictures(src, t, f, 3, WIDE, &dir.join("pics").join(i.to_string()))
}
pub(super) fn sheet(cells: &V, to: &Path) -> Option<Vec<u8>> {
    let text = CString::new(cells.to_string()).ok()?;
    let made = unsafe { peek_sheet(text.as_ptr(), c(to)?.as_ptr()) };
    let bytes = made.then(|| fs::read(to).ok()).flatten();
    let _ = fs::remove_file(to);
    bytes
}
// 试读最大的那个，看一秒能读多少。不走系统缓存，不然快得不像话。
pub(super) fn speed(src: &Path, things: &[Thing]) -> Option<f64> {
    let big = things.iter().filter(|t| t.no.is_none() && !t.whole).max_by_key(|t| t.size)?;
    let mut f = regular(&src.join(&big.path)).ok()?;
    unsafe { libc::fcntl(f.as_raw_fd(), libc::F_NOCACHE, 1) };
    let (mut buf, mut n, start) = (vec![0; 4 << 20], 0, Instant::now());
    while start.elapsed() < Duration::from_secs(1) {
        match f.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(k) => n += k,
        }
    }
    (n >= 8 << 20).then(|| n as f64 / start.elapsed().as_secs_f64())
}
