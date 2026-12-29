// Drag tickets are resolved by the native bridge. Paths never come from web requests.
use crate::*;
use std::os::macos::fs::MetadataExt as MacMetadata;
use std::{
    ffi::CString,
    fs::File,
    os::fd::{AsRawFd, FromRawFd},
    time::Instant,
};

type Id = (u64, u64);
fn identity(m: &fs::Metadata) -> Id {
    (m.dev(), m.ino())
}
fn changed() -> ErrMsg {
    bad(409, "文件或所在目录已改变，请重新拖入")
}

#[derive(PartialEq)]
struct Stamp {
    id: Id,
    len: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl Stamp {
    fn new(m: &fs::Metadata) -> Self {
        Self {
            id: identity(m),
            len: m.len(),
            modified: (m.mtime(), m.mtime_nsec()),
            changed: (m.ctime(), m.ctime_nsec()),
        }
    }
}

struct Source {
    path: PathBuf,
    parent: Id,
    stamp: Stamp,
}

fn name(p: &Path) -> &str {
    p.file_name().and_then(|s| s.to_str()).unwrap_or("")
}

fn inspect(path: &Path, picker: bool) -> Res<Source> {
    let base = name(path);
    if !path.is_absolute() || base.is_empty() {
        return Err(bad(400, "路径无效"));
    }
    if is_test()
        && (!cfg!(test) || env::var_os("CUTABLE_TEST_PROCESS").is_some())
        && !path
            .canonicalize()?
            .starts_with(library::home().canonicalize()?)
    {
        return Err(bad(400, "演示只允许使用临时目录中的文件"));
    }
    let m = fs::symlink_metadata(path)?;
    if m.is_symlink() {
        return Err(bad(400, "不支持链接"));
    }
    if picker && !m.is_dir() {
        return Err(bad(400, "这不是文件夹"));
    }
    if m.is_dir() {
        if !picker {
            return Err(bad(400, "请直接拖入音视频文件，不能拖入文件夹"));
        }
    } else {
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !m.is_file()
            || m.nlink() != 1
            || base.starts_with('.')
            || !matches!(
                ext.as_str(),
                "mp4" | "m4v" | "mov" | "webm" | "m4a" | "mp3" | "wav" | "aif" | "aifc" | "aiff"
            )
        {
            return Err(bad(400, "仅支持普通音视频文件"));
        }
        if m.len() == 0 {
            return Err(bad(400, "文件为空"));
        }
    }
    let parent = fs::symlink_metadata(path.parent().ok_or_else(changed)?)?;
    if !parent.is_dir() {
        return Err(changed());
    }
    Ok(Source {
        path: path.to_owned(),
        parent: identity(&parent),
        stamp: Stamp::new(&m),
    })
}

pub fn describe(files: &[PathBuf], root: Option<&Path>) -> (V, bool) {
    let volume = root.and_then(|p| fs::metadata(p).ok()).map(|m| m.dev());
    let mut all_local = true;
    let mut valid = false;
    let items: Vec<_> = files
        .iter()
        .map(|p| {
            let (size, why, moves) = match inspect(p, root.is_none()) {
                Ok(file) => {
                    valid = true;
                    all_local &= Some(file.stamp.id.0) == volume;
                    (
                        file.stamp.len,
                        String::new(),
                        Some(file.stamp.id.0) == volume,
                    )
                }
                Err(e) => (0, e.msg, false),
            };
            let folder = fs::symlink_metadata(p).is_ok_and(|m| m.is_dir());
            json!({"name":name(p),"move":moves,"size":size,"ok":why.is_empty(),"why":why,"folder":folder})
        })
        .collect();
    (V::Array(items), valid && all_local)
}

// Bind both ends of rename to open directories. Never follow a replaced 原片
// symlink, and never emulate a no-clobber rename with check-then-rename.
pub(crate) struct Dir {
    path: PathBuf,
    id: Id,
    fd: File,
}

pub(crate) fn cstr(s: &str) -> io::Result<CString> {
    CString::new(s).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))
}

pub(crate) fn check(rc: i32) -> io::Result<()> {
    if rc == -1 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

impl Dir {
    pub(crate) fn open(path: &Path) -> io::Result<Self> {
        let fd = File::options()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(path)?;
        Ok(Self {
            path: path.to_owned(),
            id: identity(&fd.metadata()?),
            fd,
        })
    }

    fn raw(unit: &Path) -> Res<Self> {
        let parent = Self::open(unit)?;
        let folder = cstr("原片")?;
        let rc = unsafe { libc::mkdirat(parent.fd.as_raw_fd(), folder.as_ptr(), 0o755) };
        if let Err(e) = check(rc) {
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(e.into());
            }
        }
        let fd = parent.open_at("原片", libc::O_DIRECTORY)?;
        let raw = Self {
            path: unit.join("原片"),
            id: identity(&fd.metadata()?),
            fd,
        };
        parent.verify()?;
        raw.verify()?;
        Ok(raw)
    }

    pub(crate) fn id(&self) -> Id {
        self.id
    }
    pub(crate) fn raw_fd(&self) -> i32 {
        self.fd.as_raw_fd()
    }

    pub(crate) fn verify(&self) -> Res<()> {
        let m = fs::symlink_metadata(&self.path)?;
        if !m.is_dir() || identity(&m) != self.id {
            return Err(changed());
        }
        Ok(())
    }

    fn open_at(&self, base: &str, flags: i32) -> io::Result<File> {
        let base = cstr(base)?;
        let flags = flags | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC;
        let fd = unsafe { libc::openat(self.fd.as_raw_fd(), base.as_ptr(), flags, 0o600i32) };
        check(fd)?;
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    fn free(&self, base: &str) -> Res<()> {
        self.verify()?;
        match fs::symlink_metadata(self.path.join(base)) {
            Ok(_) => Err(duplicate()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    pub(crate) fn rename(&self, from: &str, target: &Dir, to: &str) -> io::Result<()> {
        let (from, to) = (cstr(from)?, cstr(to)?);
        let rc = unsafe {
            libc::renameatx_np(
                self.fd.as_raw_fd(),
                from.as_ptr(),
                target.fd.as_raw_fd(),
                to.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        check(rc)
    }
}

impl Source {
    fn open(&self) -> Res<(Dir, File)> {
        let dir = Dir::open(self.path.parent().ok_or_else(changed)?)?;
        if dir.id != self.parent {
            return Err(changed());
        }
        let f = dir.open_at(name(&self.path), libc::O_RDONLY)?;
        self.verify(&f)?;
        Ok((dir, f))
    }

    fn verify(&self, f: &File) -> Res<()> {
        let m = fs::symlink_metadata(&self.path)?;
        if !m.is_file()
            || m.nlink() != 1
            || Stamp::new(&m) != self.stamp
            || Stamp::new(&f.metadata()?) != self.stamp
        {
            return Err(changed());
        }
        Ok(())
    }
}

const EXISTS: &str = "已有同名文件";
fn duplicate() -> ErrMsg {
    bad(409, EXISTS)
}
fn rename_error(e: io::Error) -> ErrMsg {
    if e.kind() == io::ErrorKind::AlreadyExists {
        duplicate()
    } else if e.kind() == io::ErrorKind::Unsupported {
        bad(400, "磁盘不支持防覆盖移动，文件已跳过")
    } else {
        e.into()
    }
}

// Only reap our own incomplete transfers. A UUID alone isn't proof of ownership:
// the embedded device/inode must match and no process can hold the file lock.
struct Part<'a> {
    dir: &'a Dir,
    base: String,
    id: Id,
    fd: File,
}

impl<'a> Part<'a> {
    fn create(dir: &'a Dir) -> Res<Self> {
        let key = Uuid::new_v4();
        let base = format!(".cutable-{key}.tmp");
        let fd = dir.open_at(
            &base,
            libc::O_RDWR | libc::O_CREAT | libc::O_EXCL | libc::O_EXLOCK,
        )?;
        let id = identity(&fd.metadata()?);
        let mut part = Self { dir, base, id, fd };
        let marked = format!(".cutable-{key}-{}-{}.part", id.0, id.1);
        dir.rename(&part.base, dir, &marked)?;
        part.base = marked;
        Ok(part)
    }

    fn verify(&self) -> Res<()> {
        self.dir.verify()?;
        let m = fs::symlink_metadata(self.dir.path.join(&self.base))?;
        if !m.is_file() || m.nlink() != 1 || identity(&m) != self.id {
            return Err(changed());
        }
        Ok(())
    }
}

impl Drop for Part<'_> {
    fn drop(&mut self) {
        if self.verify().is_ok() {
            if let Ok(n) = cstr(&self.base) {
                unsafe {
                    libc::unlinkat(self.dir.fd.as_raw_fd(), n.as_ptr(), 0);
                }
            }
        }
    }
}

fn cleanup(dir: &Dir) {
    let Ok(entries) = fs::read_dir(&dir.path) else {
        return;
    };
    for entry in entries.flatten() {
        let base = name(&entry.path()).to_owned();
        let Some(marker) = base
            .strip_prefix(".cutable-")
            .and_then(|s| s.strip_suffix(".part"))
        else {
            continue;
        };
        let Some((key, rest)) = marker.split_at_checked(36) else {
            continue;
        };
        if Uuid::parse_str(key).is_err() || !entry.file_type().is_ok_and(|t| t.is_file()) {
            continue;
        }
        let Ok(fd) = dir.open_at(&base, libc::O_RDONLY | libc::O_EXLOCK) else {
            continue;
        };
        let Ok(m) = fd.metadata() else { continue };
        let id = identity(&m);
        if m.uid() == unsafe { libc::geteuid() } && rest == format!("-{}-{}", id.0, id.1) {
            drop(Part { dir, base, id, fd });
        }
    }
}

// fcopyfile without COPYFILE_DATA keeps the chunk loop cancellable. Verify
// quarantine separately so an unsupported destination cannot silently strip it.
fn quarantine(f: &File) -> io::Result<Option<Vec<u8>>> {
    let mut data = vec![0u8; 65536];
    let n = unsafe {
        libc::fgetxattr(
            f.as_raw_fd(),
            c"com.apple.quarantine".as_ptr(),
            data.as_mut_ptr().cast(),
            data.len(),
            0,
            0,
        )
    };
    if n < 0 {
        let e = io::Error::last_os_error();
        return match e.raw_os_error() {
            Some(libc::ENOATTR | libc::ENOTSUP) => Ok(None),
            _ => Err(e),
        };
    }
    data.truncate(n as usize);
    Ok(Some(data))
}

pub(crate) fn copy_metadata(src: &File, dst: &File) -> Res<()> {
    let tag = quarantine(src)?;
    let rc = unsafe {
        libc::fcopyfile(
            src.as_raw_fd(),
            dst.as_raw_fd(),
            std::ptr::null_mut(),
            libc::COPYFILE_STAT | libc::COPYFILE_XATTR,
        )
    };
    // 不把源文件上的用户锁定标志带到临时文件，否则失败后无法清理。
    if dst.metadata()?.st_flags() & libc::UF_IMMUTABLE != 0 {
        check(unsafe { libc::fchflags(dst.as_raw_fd(), 0) })?;
    }
    check(rc)?;
    // Darwin may omit or normalize the quarantine record during fcopyfile.
    // Carry it over explicitly before publishing the destination.
    if let Some(tag) = tag {
        if quarantine(dst)?.as_deref() != Some(tag.as_slice()) {
            let rc = unsafe {
                libc::fsetxattr(
                    dst.as_raw_fd(),
                    c"com.apple.quarantine".as_ptr(),
                    tag.as_ptr().cast(),
                    tag.len(),
                    0,
                    0,
                )
            };
            if rc != 0 || quarantine(dst)?.as_deref() != Some(tag.as_slice()) {
                return Err(bad(409, "目标磁盘无法保留隔离标记"));
            }
        }
    }
    Ok(())
}

struct Restore {
    moved: Source,
    original: PathBuf,
    parent: Id,
}

impl Restore {
    fn capture(src: &Source, dst: &Dir, fd: &File) -> Option<Self> {
        // A rename changes ctime. Record the post-move stamp from the pinned file.
        let stamp = Stamp::new(&fd.metadata().ok()?);
        if stamp.id != src.stamp.id
            || stamp.len != src.stamp.len
            || stamp.modified != src.stamp.modified
        {
            return None;
        }
        let moved = Source {
            path: dst.path.join(name(&src.path)),
            parent: dst.id,
            stamp,
        };
        moved.verify(fd).ok()?;
        Some(Self {
            moved,
            original: src.path.clone(),
            parent: src.parent,
        })
    }

    fn apply(&self) -> Res<()> {
        let (raw, fd) = self.moved.open()?;
        let target = Dir::open(self.original.parent().ok_or_else(changed)?)?;
        if target.id != self.parent {
            return Err(bad(409, "原目录已改变"));
        }
        let base = name(&self.original);
        target.free(base)?;
        raw.verify()?;
        self.moved.verify(&fd)?;
        raw.rename(base, &target, base).map_err(rename_error)?;
        Ok(())
    }
}

struct Job {
    state: &'static str,
    error: Option<String>,
    bytes: u64,
    total: u64,
    results: Vec<V>,
    undo: Vec<Restore>,
    cancel: bool,
    finished: Option<Instant>,
}

impl Job {
    fn new(state: &'static str, total: u64) -> Self {
        Self {
            state,
            error: None,
            bytes: 0,
            total,
            results: vec![],
            undo: vec![],
            cancel: false,
            finished: None,
        }
    }

    fn snapshot(&self) -> V {
        let mut out = json!({"state":self.state, "bytes":self.bytes, "bytesTotal":self.total,
            "results":self.results, "undo":self.finished.is_some() && !self.undo.is_empty()});
        if self.state == "error" {
            out["error"] = json!(self.error)
        }
        out
    }

    fn check_cancel(&self) -> Res<()> {
        if self.cancel || stopping() {
            return Err(bad(409, "已取消"));
        }
        Ok(())
    }

    fn record(&mut self, base: &str, result: &str, why: &str) {
        self.results
            .push(json!({"name":base,"result":result,"why":why}));
    }

    fn failure(&mut self, base: &str, e: ErrMsg) {
        let result = if e.msg == EXISTS {
            "same-name"
        } else {
            "skipped"
        };
        self.record(base, result, &e.msg);
    }
}

type Shared = Arc<Mutex<Job>>;
type Jobs = HashMap<String, (Uuid, Shared)>;

fn jobs() -> std::sync::MutexGuard<'static, Jobs> {
    static JOBS: OnceLock<Mutex<Jobs>> = OnceLock::new();
    let mut jobs = JOBS
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    jobs.retain(|_, (_, j)| {
        !j.lock()
            .unwrap()
            .finished
            .is_some_and(|t| t.elapsed().as_secs() >= 3600)
    });
    jobs
}

fn active(jobs: &Jobs, d: &Desk) -> bool {
    jobs.values().any(|(root, j)| {
        root == &d.instance
            && j.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .finished
                .is_none()
    })
}

pub fn busy(d: &Arc<Desk>) -> bool {
    active(&jobs(), d)
}

enum Outcome {
    Moved(Option<Restore>),
    Copied,
}

fn transfer(src: &Source, dst: &Dir, j: &Mutex<Job>, writes: &Mutex<()>) -> Res<Outcome> {
    let base = name(&src.path);
    let (parent, mut file) = src.open()?;
    dst.free(base)?;
    if src.stamp.id.0 == dst.id.0 {
        let _guard = writes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        j.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .check_cancel()?;
        parent.verify()?;
        dst.verify()?;
        src.verify(&file)?;
        match parent.rename(base, dst, base) {
            Ok(()) => return Ok(Outcome::Moved(Restore::capture(src, dst, &file))),
            Err(e) if e.raw_os_error() == Some(libc::EXDEV) => (),
            Err(e) => return Err(rename_error(e)),
        }
    }
    copy(src, &mut file, dst, j, writes)?;
    Ok(Outcome::Copied)
}

fn copy(src: &Source, file: &mut File, dst: &Dir, j: &Mutex<Job>, writes: &Mutex<()>) -> Res<()> {
    j.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .state = "copying";
    let mut part = Part::create(dst)?;
    let mut buf = vec![0; 1024 * 1024];
    let mut left = src.stamp.len;
    while left > 0 {
        j.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .check_cancel()?;
        let n = left.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..n])?;
        part.fd.write_all(&buf[..n])?;
        left -= n as u64;
        j.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .bytes += n as u64;
    }
    copy_metadata(file, &part.fd)?;
    part.fd.sync_all()?;
    if part.fd.metadata()?.len() != src.stamp.len {
        return Err(changed());
    }
    // Hold the archive lock for publication only, never for the media stream.
    let _guard = writes
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let base = name(&src.path);
    dst.free(base)?;
    src.verify(file)?;
    part.verify()?;
    j.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .check_cancel()?;
    dst.rename(&part.base, dst, base).map_err(rename_error)?;
    Ok(())
}

fn batch(d: Arc<Desk>, dst: Dir, files: Vec<(String, Res<Source>)>, j: Shared) {
    cleanup(&dst);
    // One observation interval for the entire drop, including same-volume moves.
    std::thread::sleep(Duration::from_millis(250));
    for (base, item) in files {
        if stopping()
            || j.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .cancel
        {
            j.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .record(&base, "skipped", "已取消");
            continue;
        }
        let src = match item {
            Ok(src) => src,
            Err(e) => {
                j.lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .failure(&base, e);
                continue;
            }
        };
        j.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .state = if src.stamp.id.0 == dst.id.0 {
            "moving"
        } else {
            "copying"
        };
        let result = transfer(&src, &dst, &j, &d.writes);
        let mut job = j.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        match result {
            Ok(Outcome::Moved(undo)) => {
                job.bytes += src.stamp.len;
                if let Some(undo) = undo {
                    job.undo.push(undo);
                    job.record(&base, "moved", "");
                } else {
                    job.record(&base, "moved", "文件已变化，无法撤销");
                }
            }
            Ok(Outcome::Copied) => job.record(&base, "copied", ""),
            Err(e) => {
                if e.msg != EXISTS && job.error.is_none() {
                    job.error = Some(format!("{base}：{}", e.msg));
                }
                job.failure(&base, e);
            }
        }
    }
    let mut job = j.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    job.state = if job.cancel {
        "cancelled"
    } else if job.error.is_some() {
        "error"
    } else {
        "done"
    };
    job.finished = Some(Instant::now());
}

pub fn start(d: &Arc<Desk>, files: Vec<PathBuf>, id: &str, unit: &str) -> Res<V> {
    if stopping() {
        return Err(bad(503, "正在退出"));
    }
    if files.is_empty() {
        return Err(bad(400, "没有选中文件"));
    }
    folders::waiting(d, id)?;
    let files: Vec<_> = files
        .iter()
        .map(|p| (name(p).to_owned(), inspect(p, false)))
        .collect();
    let _guard = d
        .writes
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if busy(d) {
        return Err(bad(409, "正在导入，请稍后再试"));
    }
    let dir = archive::unit_dir(d, id, unit)?;
    let task = Uuid::new_v4().to_string();
    let mut valid = files.iter().filter_map(|(_, x)| x.as_ref().ok());
    let Some(first) = valid.next() else {
        let mut job = Job::new("done", 0);
        for (base, input) in files {
            if let Err(e) = input {
                job.failure(&base, e)
            }
        }
        job.finished = Some(Instant::now());
        jobs().insert(task.clone(), (d.instance, Arc::new(Mutex::new(job))));
        return Ok(json!({"task":task}));
    };
    let total = valid.fold(first.stamp.len, |n, s| n.saturating_add(s.stamp.len));
    let dst = Dir::raw(&dir)?;
    let state = if first.stamp.id.0 == dst.id.0 {
        "moving"
    } else {
        "copying"
    };
    let job = Arc::new(Mutex::new(Job::new(state, total)));
    jobs().insert(task.clone(), (d.instance, job.clone()));
    let desk = d.clone();
    if let Err(e) = std::thread::Builder::new()
        .name("cutable-import".into())
        .spawn(move || {
            if std::panic::catch_unwind(|| batch(desk, dst, files, job.clone())).is_err() {
                let mut j = job
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                j.state = "error";
                j.error = Some("导入中断".into());
                j.finished = Some(Instant::now());
            }
        })
    {
        jobs().remove(&task);
        return Err(e.into());
    }
    Ok(json!({"task":task}))
}

pub fn status(d: &Arc<Desk>, task: &str, action: &str) -> Res<V> {
    let j = jobs()
        .get(task)
        .filter(|(root, _)| root == &d.instance)
        .map(|(_, j)| j.clone())
        .ok_or_else(|| bad(404, "导入记录不存在或已过期"))?;
    // Keep lock order identical to publication (archive, then job).
    let _guard = (action == "undo").then(|| {
        d.writes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    });
    let mut job = j.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    match action {
        "" => (),
        "cancel" if job.finished.is_none() => {
            job.cancel = true;
            // 等正在复制的线程释放临时文件，再返回最后一批的逐项结果。
            while job.finished.is_none() {
                drop(job);
                std::thread::sleep(Duration::from_millis(10));
                job = j.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            }
        }
        "cancel" => (),
        "undo" => {
            if job.finished.is_none() || job.undo.is_empty() {
                return Err(bad(409, "没有可撤销的移动"));
            }
            job.results.clear();
            for restore in std::mem::take(&mut job.undo) {
                let base = name(&restore.original);
                match restore.apply() {
                    Ok(()) => job.record(base, "moved", "已移回原位置"),
                    Err(e) => {
                        job.failure(base, e);
                        job.undo.push(restore);
                    }
                }
            }
            job.state = "done";
        }
        _ => return Err(bad(400, "无效操作")),
    }
    Ok(job.snapshot())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    struct Temp(PathBuf);
    impl Temp {
        fn new() -> Self {
            let root = env::temp_dir().join(format!("cutable-test-{}", Uuid::new_v4()));
            fs::create_dir(&root).unwrap();
            Self(root)
        }
    }
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn reject_links_folders_and_changed_files() {
        let t = Temp::new();
        let path = t.0.join("a.MOV");
        let link = t.0.join("b.mov");
        fs::write(&path, b"media").unwrap();
        symlink(&path, &link).unwrap();
        let (items, local) = describe(&[path.clone(), link, t.0.clone()], Some(&t.0));
        assert!(local);
        assert_eq!(items[0]["ok"], true);
        assert_eq!(items[1]["ok"], false);
        assert_eq!(items[2]["ok"], false);
        assert_eq!(describe(std::slice::from_ref(&t.0), None).0[0]["ok"], true);
        let src = inspect(&path, false).unwrap();
        fs::write(&path, b"still recording").unwrap();
        assert!(src.open().is_err());
        symlink(&t.0, t.0.join("原片")).unwrap();
        assert!(Dir::raw(&t.0).is_err());
    }

    #[test]
    fn exclusive_move_and_guarded_undo() {
        let t = Temp::new();
        let dst = Dir::raw(&t.0).unwrap();
        let from = t.0.join("in");
        fs::create_dir(&from).unwrap();
        let old = from.join("clip.wav");
        let new = dst.path.join("clip.wav");
        fs::write(&old, b"recording").unwrap();
        fs::write(&new, b"earlier").unwrap();
        let job = Mutex::new(Job::new("moving", 9));
        let writes = Mutex::new(());
        let go = || transfer(&inspect(&old, false).unwrap(), &dst, &job, &writes);
        assert!(matches!(go(), Err(e) if e.msg == duplicate().msg));
        assert!(Dir::open(&from)
            .unwrap()
            .rename("clip.wav", &dst, "clip.wav")
            .is_err());
        assert_eq!(fs::read(&new).unwrap(), b"earlier");
        fs::remove_file(&new).unwrap();
        let Ok(Outcome::Moved(Some(restore))) = go() else {
            panic!("move failed")
        };
        assert!(!old.exists());
        fs::rename(&from, t.0.join("before")).unwrap();
        fs::create_dir(&from).unwrap();
        assert!(restore.apply().is_err());
        fs::remove_dir(&from).unwrap();
        fs::rename(t.0.join("before"), &from).unwrap();
        fs::write(&old, b"new arrival").unwrap();
        assert!(restore.apply().is_err());
        assert_eq!(fs::read(&old).unwrap(), b"new arrival");
        fs::remove_file(&old).unwrap();
        restore.apply().unwrap();
        assert_eq!(fs::read(&old).unwrap(), b"recording");
        let Ok(Outcome::Moved(Some(restore))) = go() else {
            panic!("second move failed")
        };
        fs::write(&new, b"edited").unwrap();
        assert!(restore.apply().is_err());
        assert_eq!(fs::read(&new).unwrap(), b"edited");
    }

    #[test]
    fn chunked_copy_keeps_original_metadata_and_cleans_up_on_cancel() {
        let t = Temp::new();
        let dst = Dir::raw(&t.0).unwrap();
        let path = t.0.join("source.mp4");
        let data = vec![7u8; 1024 * 1024 + 8];
        fs::write(&path, &data).unwrap();
        let tag = b"0081;65000000;CuTable;";
        let f = File::open(&path).unwrap();
        let rc = unsafe {
            libc::fsetxattr(
                f.as_raw_fd(),
                c"com.apple.quarantine".as_ptr(),
                tag.as_ptr().cast(),
                tag.len(),
                0,
                0,
            )
        };
        check(rc).unwrap();
        let expected = quarantine(&f).unwrap();
        assert!(expected.is_some());
        let src = inspect(&path, false).unwrap();
        let (_, mut fd) = src.open().unwrap();
        let j = Mutex::new(Job::new("copying", data.len() as u64));
        let writes = Mutex::new(());
        j.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .cancel = true;
        assert!(copy(&src, &mut fd, &dst, &j, &writes).is_err());
        assert_eq!(fs::read_dir(&dst.path).unwrap().count(), 0);
        j.lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .cancel = false;
        copy(&src, &mut fd, &dst, &j, &writes).unwrap();
        assert_eq!(
            j.lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .bytes,
            data.len() as u64
        );
        let new = dst.path.join("source.mp4");
        assert_eq!(fs::read(&path).unwrap(), data);
        assert_eq!(fs::read(&new).unwrap(), data);
        assert_eq!(quarantine(&File::open(new).unwrap()).unwrap(), expected);
    }

    #[test]
    fn cleanup_requires_matching_identity_and_released_lock() {
        let t = Temp::new();
        let dst = Dir::raw(&t.0).unwrap();
        let other = dst
            .path
            .join(format!(".cutable-{}-1-1.part", Uuid::new_v4()));
        fs::write(&other, b"keep").unwrap();
        let part = Part::create(&dst).unwrap();
        cleanup(&dst);
        assert!(part.verify().is_ok());
        check(unsafe { libc::flock(part.fd.as_raw_fd(), libc::LOCK_UN) }).unwrap();
        cleanup(&dst);
        assert!(!dst.path.join(&part.base).exists());
        assert_eq!(fs::read(other).unwrap(), b"keep");
    }
}

pub fn relocate(d: &Desk, changes: &[(PathBuf, PathBuf)]) {
    for (instance, shared) in jobs().values() {
        if *instance == d.instance {
            for item in &mut shared.lock().unwrap().undo {
                item.moved.path = chapters::relocated(&item.moved.path, changes);
                item.original = chapters::relocated(&item.original, changes);
            }
        }
    }
}
