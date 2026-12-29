// 停进程。只认自己启动的那一个和它的子孙，每个都用 pid 加启动时间核对，绝不按名字找。
// 小双电脑上同时开着别的 claude、codex，认错一个就会断掉 TA 的活。
use crate::*;
use std::thread;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Proc {
    pub pid: i32,
    pub start: u64,
}
#[derive(Clone, Copy)]
struct Info {
    ppid: i32,
    pgid: i32,
    start: u64,
    uid: u32,
}
fn info(pid: i32) -> Option<Info> {
    let mut b: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as i32;
    let got = unsafe {
        libc::proc_pidinfo(
            pid,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut b as *mut libc::proc_bsdinfo).cast(),
            size,
        )
    };
    // 已经结束、只等父进程收尸的不算活着。
    (got == size && b.pbi_status != 5).then(|| Info {
        ppid: b.pbi_ppid as i32,
        pgid: b.pbi_pgid as i32,
        start: b.pbi_start_tvsec * 1_000_000 + b.pbi_start_tvusec,
        uid: b.pbi_uid,
    })
}
// 这次开机的时间。
pub fn booted() -> Option<std::time::SystemTime> {
    let mut t: libc::timeval = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::timeval>();
    let ok = unsafe {
        libc::sysctlbyname(
            c"kern.boottime".as_ptr(),
            (&mut t as *mut libc::timeval).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    } == 0;
    ok.then(|| std::time::UNIX_EPOCH + Duration::from_secs(t.tv_sec as u64))
}
fn all() -> HashMap<i32, Info> {
    let mut pids = vec![0i32; 16384];
    let n = unsafe {
        libc::proc_listallpids(
            pids.as_mut_ptr().cast(),
            (pids.len() * std::mem::size_of::<i32>()) as i32,
        )
    };
    pids.truncate(n.max(0) as usize);
    pids.into_iter()
        .filter(|p| *p > 1)
        .filter_map(|p| Some((p, info(p)?)))
        .collect()
}
// 自己加上已经结束的子进程，一共用了多少 CPU。
fn cpu(pid: i32) -> Duration {
    static BASE: std::sync::OnceLock<(u32, u32)> = std::sync::OnceLock::new();
    #[allow(deprecated)]
    let (up, down) = *BASE.get_or_init(|| unsafe {
        let mut t: libc::mach_timebase_info = std::mem::zeroed();
        libc::mach_timebase_info(&mut t);
        (t.numer.max(1), t.denom.max(1))
    });
    let mut r: libc::rusage_info_v2 = unsafe { std::mem::zeroed() };
    let p = (&mut r as *mut libc::rusage_info_v2).cast();
    if unsafe { libc::proc_pid_rusage(pid, libc::RUSAGE_INFO_V2, p) } != 0 {
        return Duration::ZERO;
    }
    let own = r.ri_user_time + r.ri_system_time;
    let ticks = own + r.ri_child_user_time + r.ri_child_system_time;
    Duration::from_nanos((ticks as u128 * up as u128 / down as u128) as u64)
}
fn in_app(pid: i32) -> bool {
    let mut b = [0u8; 4096];
    let n = unsafe { libc::proc_pidpath(pid, b.as_mut_ptr().cast(), b.len() as u32) };
    String::from_utf8_lossy(&b[..n.max(0) as usize]).contains(".app/Contents/")
}
#[derive(PartialEq)]
enum Sign {
    None,
    Ours,
    Opened, // 用 open 打开的程序，也带着记号，但已经是小双在用的了
}
// 只读环境变量那一段，跳过参数，免得把别人命令行里的同一串字当成记号。
fn sign(pid: i32, mark: &str, buf: &mut [u8]) -> Sign {
    let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
    let mut len = buf.len();
    let ok = unsafe {
        libc::sysctl(
            mib.as_mut_ptr(),
            3,
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    } == 0;
    if !ok || len < 4 {
        return Sign::None;
    }
    let argc = i32::from_ne_bytes(buf[..4].try_into().unwrap()).max(0) as usize;
    let want = format!("{MARK}={mark}");
    let vars = || {
        buf[4..len]
            .split(|b| *b == 0)
            .enumerate()
            .filter(|(i, s)| *i == 0 || !s.is_empty())
            .skip(1 + argc)
            .map(|(_, s)| s)
    };
    // 系统打开的程序都另有这个名字。自己带起来的没有，cli::command 里去掉了。
    if !vars().any(|s| s == want.as_bytes()) {
        Sign::None
    } else if vars().any(|s| s.starts_with(b"XPC_SERVICE_NAME=application.")) {
        Sign::Opened
    } else {
        Sign::Ours
    }
}

// 发之前再核对一次启动时间。
fn signal<'a>(list: impl IntoIterator<Item = &'a Proc>, sig: i32) {
    for p in list {
        if info(p.pid).is_some_and(|i| i.start == p.start) {
            unsafe { libc::kill(p.pid, sig) };
        }
    }
}

pub const MARK: &str = "CUTABLE_RUN";
pub struct Family {
    root: Proc,
    mark: String,
    known: HashSet<Proc>,
    // 刚才还有自己人的进程组。父进程起了新命令就没了的，靠它认。
    // 只认 2 秒内的，时间短，编号来不及被别人用上。
    groups: HashMap<i32, Instant>,
    spent: HashMap<Proc, Duration>,
}
const FRESH: Duration = Duration::from_secs(2);
impl Family {
    pub fn new(pid: u32, mark: &str) -> Option<Self> {
        let pid = pid as i32;
        let root = Proc {
            pid,
            start: info(pid)?.start,
        };
        Some(Self {
            root,
            mark: mark.into(),
            known: HashSet::from([root]),
            groups: HashMap::new(),
            spent: HashMap::new(),
        })
    }
    pub fn record(&self) -> V {
        let mut list: Vec<_> = self.known.iter().map(|p| json!([p.pid, p.start])).collect();
        list.sort_by_key(|p| p[0].as_i64());
        json!({"root":[self.root.pid,self.root.start],"mark":self.mark,"known":list})
    }
    pub fn load(v: &V) -> Option<Self> {
        let one = |v: &V| {
            Some(Proc {
                pid: v[0].as_i64().filter(|p| *p > 1)? as i32,
                start: v[1].as_u64()?,
            })
        };
        Some(Self {
            root: one(&v["root"])?,
            mark: Uuid::parse_str(strv(v, "mark")).ok()?.to_string(),
            known: v["known"].as_array()?.iter().filter_map(one).collect(),
            groups: HashMap::new(),
            spent: HashMap::new(),
        })
    }
    // 看一眼现在还有谁活着，顺着父子关系和进程组往下加。返回名单有没有变。
    pub fn look(&mut self) -> bool {
        self.scan(false)
    }
    fn scan(&mut self, deep: bool) -> bool {
        let before = self.known.clone();
        let all = all();
        let me = std::process::id() as i32;
        let (my_group, uid) = unsafe { (libc::getpgid(0), libc::getuid()) };
        self.known
            .retain(|p| all.get(&p.pid).is_some_and(|i| i.start == p.start));
        // 比它还早启动的，不可能是它的子孙。
        let ours = |pid: i32, i: &Info| pid != me && i.uid == uid && i.start >= self.root.start;
        if deep {
            let mut buf = vec![0u8; 1 << 20];
            let have: HashSet<i32> = self.known.iter().map(|p| p.pid).collect();
            for (pid, i) in &all {
                if ours(*pid, i)
                    && !have.contains(pid)
                    && sign(*pid, &self.mark, &mut buf) == Sign::Ours
                    && !self.apart(i.ppid, &all, &have, &mut buf)
                {
                    self.known.insert(Proc {
                        pid: *pid,
                        start: i.start,
                    });
                }
            }
        }
        self.groups.retain(|_, t| t.elapsed() < FRESH);
        loop {
            let pids: HashSet<i32> = self.known.iter().map(|p| p.pid).collect();
            let now = pids.iter().filter_map(|p| all.get(p)).map(|i| i.pgid);
            self.groups.extend(
                now.filter(|g| *g > 1 && *g != my_group)
                    .map(|g| (g, Instant::now())),
            );
            let groups = &self.groups;
            let more: Vec<Proc> = all
                .iter()
                .filter(|(pid, i)| {
                    !pids.contains(pid)
                        && ours(**pid, i)
                        && (pids.contains(&i.ppid) || groups.contains_key(&i.pgid))
                })
                .map(|(pid, i)| Proc {
                    pid: *pid,
                    start: i.start,
                })
                .collect();
            if more.is_empty() {
                break;
            }
            self.known.extend(more)
        }
        self.known != before
    }
    // 往上找，是不是从 open 打开的程序里起的，比如小双在那个终端里自己开的 claude。说不准的也不碰。
    fn apart(
        &self,
        mut pid: i32,
        all: &HashMap<i32, Info>,
        have: &HashSet<i32>,
        buf: &mut [u8],
    ) -> bool {
        while pid > 1 && !have.contains(&pid) {
            let Some(i) = all.get(&pid) else { return true };
            match sign(pid, &self.mark, buf) {
                Sign::Opened => return true,
                Sign::None if in_app(pid) => return true,
                _ => pid = i.ppid,
            }
        }
        false
    }
    // 离上次问，这一家又用了多少 CPU。
    pub fn worked(&mut self) -> Duration {
        let now: HashMap<Proc, Duration> = self.known.iter().map(|p| (*p, cpu(p.pid))).collect();
        let old = std::mem::replace(&mut self.spent, now);
        let more = self.spent.iter().map(|(p, t)| {
            let before = old.get(p).copied().unwrap_or_default();
            t.saturating_sub(before)
        });
        more.sum()
    }
    pub fn alive(&mut self) -> bool {
        self.scan(true);
        !self.known.is_empty()
    }
    // 先都冻住，看不到新的了再停，免得边停边起。
    fn freeze(&mut self) -> HashSet<Proc> {
        let mut held = HashSet::new();
        loop {
            let more: Vec<Proc> = self.known.difference(&held).copied().collect();
            if more.is_empty() {
                return held;
            }
            signal(&more, libc::SIGSTOP);
            held.extend(more);
            self.scan(true);
        }
    }
    // 先请它们自己走，过了 grace 还在就强停。全走干净才返回 true。
    pub fn stop(&mut self, grace: Duration) -> bool {
        let begin = Instant::now();
        let mut asked = HashSet::<Proc>::new();
        let mut gone = 0;
        // 隔一下再看一次都没人，才算干净：看的那一下可能正好又起了一个。
        while gone < 2 {
            if self.alive() {
                gone = 0;
                if begin.elapsed() > grace + Duration::from_secs(5) {
                    return false;
                }
                if begin.elapsed() >= grace {
                    // 冻住的一个都不能落下，哪怕后来那一眼没看到它。
                    signal(&self.freeze(), libc::SIGKILL)
                } else {
                    let more: Vec<Proc> = self.known.difference(&asked).copied().collect();
                    signal(&more, libc::SIGTERM);
                    asked.extend(more)
                }
            } else {
                gone += 1
            }
            if gone < 2 {
                thread::sleep(Duration::from_millis(40))
            }
        }
        true
    }
    // 停干净了才等它收尸，不然会一直卡着。
    pub fn end(&mut self, child: &mut std::process::Child, grace: Duration) -> bool {
        let clean = self.stop(grace);
        if clean {
            let _ = child.wait();
        }
        clean
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};
    fn spawn(mark: &str, script: &str) -> std::process::Child {
        use std::os::unix::process::CommandExt;
        Command::new("/bin/sh")
            .args(["-c", script])
            .env(MARK, mark)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .process_group(0)
            .spawn()
            .unwrap()
    }
    fn reap(mut c: std::process::Child) {
        thread::spawn(move || c.wait());
    }
    #[test]
    fn stops_only_its_own() {
        let mark = Uuid::new_v4().to_string();
        // 旁边那个长得一样，只是不归它管。
        let mut other = spawn(&Uuid::new_v4().to_string(), "sleep 47 & wait");
        let mine = spawn(&mark, "trap '' TERM; sleep 47 & sleep 48 & wait; sleep 49");
        let mut f = Family::new(mine.id(), &mark).unwrap();
        let mut o = Family::new(other.id(), "x").unwrap();
        reap(mine);
        thread::sleep(Duration::from_millis(200));
        assert!(f.look());
        assert_eq!(f.known.len(), 3);
        o.look();
        assert_eq!(o.known.len(), 2);
        // 落盘再读回来，还认得同一批；启动时间对不上的不认。
        let mut again = Family::load(&f.record()).unwrap();
        let mut stale = f.record();
        for p in stale["known"].as_array_mut().unwrap() {
            p[1] = json!(p[1].as_u64().unwrap() - 1)
        }
        stale["mark"] = json!(Uuid::new_v4().to_string());
        let mut stale = Family::load(&stale).unwrap();
        assert!(stale.stop(Duration::ZERO));
        assert!(again.alive());
        assert_eq!(again.known.len(), 3);
        assert!(again.stop(Duration::from_millis(300)));
        assert!(!f.alive());
        o.scan(false);
        assert_eq!(o.known.len(), 2);
        assert!(o.stop(Duration::from_secs(1)));
        other.wait().unwrap();
    }
    #[test]
    fn kills_all_it_froze() {
        // 冻住以后那一眼没看到它，从名单里掉了，也得停掉。
        let mark = Uuid::new_v4().to_string();
        let c = spawn(&mark, "sleep 45 & wait");
        let mut f = Family::new(c.id(), &mark).unwrap();
        let mut watch = Family::new(c.id(), &mark).unwrap();
        reap(c);
        thread::sleep(Duration::from_millis(150));
        watch.look();
        let held = f.freeze();
        assert_eq!(held.len(), 2);
        f.known.clear();
        signal(&held, libc::SIGKILL);
        thread::sleep(Duration::from_millis(150));
        watch.look();
        assert!(watch.known.is_empty());
    }
    #[test]
    fn counts_cpu() {
        let used = |script: &str| {
            let mark = Uuid::new_v4().to_string();
            let c = spawn(&mark, script);
            let mut f = Family::new(c.id(), &mark).unwrap();
            reap(c);
            thread::sleep(Duration::from_millis(100));
            f.look();
            f.worked();
            let from = Instant::now();
            thread::sleep(Duration::from_millis(600));
            let part = f.worked().as_secs_f64() / from.elapsed().as_secs_f64();
            assert!(f.stop(Duration::ZERO));
            part
        };
        let (busy, idle) = (used("while :; do :; done"), used("sleep 44 & wait"));
        assert!((0.2..1.5).contains(&busy), "一直在算的量成了 {busy}");
        assert!(idle < 0.01, "挂着不动的量成了 {idle}");
    }
    // 给下面那条用的替身：开着不动。
    #[test]
    #[ignore]
    fn nap() {
        if env::var_os("NAP").is_none() {
            let me = env::current_exe().unwrap();
            let mut c = Command::new(me)
                .args(["--ignored", "--exact", "chat::procs::tests::nap"])
                .env("NAP", "1")
                .env("XPC_SERVICE_NAME", "0")
                .spawn()
                .unwrap();
            c.wait().unwrap();
        }
        thread::sleep(Duration::from_secs(12));
    }
    #[test]
    fn spares_opened_apps() {
        // Agent 用 open 打开的程序，和小双在那里面再开的，都不能停。替身没有窗口。
        let mark = Uuid::new_v4().to_string();
        let dir = env::temp_dir().join(format!("cutable-nap-{mark}"));
        let app = dir.join("nap.app/Contents");
        fs::create_dir_all(app.join("MacOS")).unwrap();
        fs::copy(env::current_exe().unwrap(), app.join("MacOS/nap")).unwrap();
        fs::write(
            app.join("Info.plist"),
            r#"<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>local.cutable.nap</string><key>CFBundleExecutable</key><string>nap</string><key>CFBundlePackageType</key><string>APPL</string><key>LSBackgroundOnly</key><true/></dict></plist>"#,
        )
        .unwrap();
        let mine = spawn(&mark, "sleep 43 & wait");
        let mut f = Family::new(mine.id(), &mark).unwrap();
        reap(mine);
        let ok = Command::new("/usr/bin/open")
            .args(["-n", "-g"])
            .arg(dir.join("nap.app"))
            .args(["--args", "--ignored", "--exact", "chat::procs::tests::nap"])
            .env(MARK, &mark)
            .env_remove("XPC_SERVICE_NAME")
            .status()
            .unwrap();
        assert!(ok.success());
        let name = app.join("MacOS/nap");
        let napping = || -> Vec<Proc> {
            let mut b = [0u8; 4096];
            let mut here = |pid: i32| {
                let n = unsafe { libc::proc_pidpath(pid, b.as_mut_ptr().cast(), 4096) };
                let path = String::from_utf8_lossy(&b[..n.max(0) as usize]).into_owned();
                fs::canonicalize(&name).is_ok_and(|n| n == Path::new(&path))
            };
            let list = all().into_iter().filter(|(pid, _)| here(*pid));
            list.map(|(pid, i)| Proc { pid, start: i.start }).collect()
        };
        let end = Instant::now() + Duration::from_secs(8);
        while napping().len() < 2 && Instant::now() < end {
            thread::sleep(Duration::from_millis(50))
        }
        let before = napping();
        let mut buf = vec![0u8; 1 << 20];
        let signs: Vec<bool> = before
            .iter()
            .map(|p| sign(p.pid, &mark, &mut buf) != Sign::None)
            .collect();
        let clean = f.stop(Duration::ZERO);
        let after = napping();
        for p in &after {
            unsafe { libc::kill(p.pid, libc::SIGKILL) };
        }
        let _ = fs::remove_dir_all(&dir);
        assert_eq!(signs, [true, true], "替身没带上记号，这条没测到东西");
        assert!(clean);
        assert_eq!(after.len(), 2, "误停了用 open 打开的程序");
    }
    #[test]
    fn stops_a_busy_spawner() {
        // 一直在起新命令的，停的那一下正好又起了一个，也不能漏。
        for i in 0..60 {
            let mark = Uuid::new_v4().to_string();
            let c = spawn(&mark, "while :; do sleep 46 & sleep 0.002; kill $!; wait; done");
            let mut f = Family::new(c.id(), &mark).unwrap();
            let group = c.id() as i32;
            reap(c);
            thread::sleep(Duration::from_millis(20 + i % 7));
            let grace = if i % 2 == 0 { 0 } else { 300 };
            assert!(f.stop(Duration::from_millis(grace)));
            let left: Vec<i32> = all()
                .iter()
                .filter(|(_, i)| i.pgid == group)
                .map(|(p, _)| *p)
                .collect();
            for p in &left {
                unsafe { libc::kill(*p, libc::SIGKILL) };
            }
            assert!(left.is_empty(), "第 {i} 次漏了 {left:?}");
        }
    }
    #[test]
    fn finds_detached_by_mark() {
        // 外壳转眼就没了，留下的那个父进程是 1，也不在同一组。系统自带的程序看不到环境，所以用 node。
        let node = env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .chain(["/opt/homebrew/bin".into(), "/usr/local/bin".into()])
            .map(|d| d.join("node"))
            .find(|p| executable(p));
        let Some(node) = node else { return };
        let mark = Uuid::new_v4().to_string();
        let script = format!(
            "'{}' -e \"require('child_process').spawn(process.execPath,['-e','setTimeout(()=>{{}},47000)'],{{detached:true,stdio:'ignore'}}).unref()\"",
            node.display()
        );
        let mut c = spawn(&mark, &script);
        let mut f = Family::new(c.id(), &mark).unwrap();
        c.wait().unwrap();
        assert!(f.alive(), "没认出脱离出去的子孙");
        assert!(f.stop(Duration::from_secs(1)));
        assert!(!f.alive());
    }
}
