// 找本机的 claude、codex，备好它们要的环境，读登录状态和模型清单。
// 不读、不存、不转发登录凭据；登录只启动它们官方的命令。
use super::procs::{Family, MARK};
use crate::*;
use std::{
    io::BufRead,
    os::unix::process::CommandExt,
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
};

pub const KINDS: [&str; 2] = ["claude", "codex"];
const PROXIES: [&str; 8] = [
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
];

// ---------- 环境 ----------
#[derive(Clone, Default)]
struct Shell {
    path: Vec<PathBuf>,
    proxies: Vec<(String, String)>,
}
// 从访达打开时没有 PATH、没有代理，问一次登录 shell。卡住就算了，用常见目录。
fn ask_shell(shell: &str, limit: Duration) -> Shell {
    const LINE: &str = "__CUTABLE_ENV__";
    let mut c = Command::new(shell);
    clean(&mut c);
    let mark = Uuid::new_v4().to_string();
    c.args(["-ilc", &format!("echo {LINE}; /usr/bin/env; echo {LINE}")])
        .env(MARK, &mark)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // 另起会话。交互 shell 拿不到终端，也就不会因为抢终端被挂起。
    unsafe {
        c.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let Ok(mut child) = c.spawn() else {
        return Shell::default();
    };
    let mut family = Family::new(child.id(), &mark);
    let out = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut on = false;
        let mut lines = vec![];
        for line in io::BufReader::new(out).split(b'\n').map_while(Result::ok) {
            let line = String::from_utf8_lossy(&line).into_owned();
            if line.trim_end().ends_with(LINE) {
                if on {
                    break;
                }
                on = true;
            } else if on {
                lines.push(line)
            }
        }
        let _ = tx.send(lines);
    });
    let lines = rx.recv_timeout(limit).unwrap_or_default();
    thread::spawn(move || {
        if let Some(f) = &mut family {
            f.end(&mut child, Duration::from_millis(500));
        }
    });
    let mut out = Shell::default();
    for line in lines {
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        if k == "PATH" && out.path.is_empty() {
            out.path = env::split_paths(v).filter(|p| p.is_absolute()).collect()
        } else if PROXIES.contains(&k) && !v.is_empty() && !out.proxies.iter().any(|p| p.0 == k) {
            out.proxies.push((k.into(), v.into()))
        }
    }
    out
}
fn shell() -> &'static Shell {
    static SHELL: OnceLock<Shell> = OnceLock::new();
    SHELL.get_or_init(|| {
        let name = env::var("SHELL")
            .ok()
            .filter(|s| executable(Path::new(s)))
            .unwrap_or_else(|| "/bin/zsh".into());
        ask_shell(&name, Duration::from_secs(5))
    })
}
fn common(home: &Path) -> Vec<PathBuf> {
    [".local/bin", "/opt/homebrew/bin", "/usr/local/bin"]
        .iter()
        .chain(&[".npm-global/bin", ".bun/bin", ".volta/bin"])
        .chain(&["/usr/bin", "/bin", "/usr/sbin", "/sbin"])
        .map(|p| home.join(p))
        .collect()
}
fn dirs(home: &Path, shell: &Shell) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let test = is_test()
        .then(|| env::var_os("DESK_BIN").map(PathBuf::from))
        .flatten();
    test.into_iter()
        .chain(shell.path.iter().cloned())
        .chain(common(home))
        .filter(|p| seen.insert(p.clone()))
        .collect()
}
// 继承来的里面，这几类会让 CLI 以为自己跑在别的 Agent 里。
fn clean(c: &mut Command) {
    for (k, _) in env::vars_os() {
        let name = k.to_string_lossy();
        if ["CLAUDE", "CODEX", "T3", "DESK_", "CUTABLE_", "GIT_"]
            .iter()
            .any(|p| name.starts_with(p))
        {
            c.env_remove(&k);
        }
    }
}
pub fn command(bin: &Path, mark: &str) -> Command {
    let mut c = Command::new(bin);
    clean(&mut c);
    let s = shell();
    if env::var_os("LANG").is_none() {
        c.env("LANG", "en_US.UTF-8");
    }
    if let Ok(path) = env::join_paths(dirs(&library::home(), s)) {
        c.env("PATH", path);
    }
    c.envs(s.proxies.iter().cloned())
        .env(MARK, mark)
        .env_remove("XPC_SERVICE_NAME") // 见 procs::sign
        .process_group(0)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    c
}

// ---------- 找 CLI ----------
// 「2.1.358 (Claude Code)」「codex-cli 0.180.0」里的那个号。
fn number(text: &str) -> Option<&str> {
    text.split_whitespace()
        .find(|w| w.starts_with(|c: char| c.is_ascii_digit()) && w.contains('.'))
}
fn version(text: &str) -> Vec<u64> {
    number(text)
        .map(|w| {
            w.split(|c: char| !c.is_ascii_digit())
                .map_while(|n| n.parse().ok())
                .collect()
        })
        .unwrap_or_default()
}
fn spots(kind: &str, home: &Path, dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut list: Vec<PathBuf> = dirs.iter().map(|d| d.join(kind)).collect();
    if kind == "codex" {
        for base in [PathBuf::from("/Applications"), home.join("Applications")] {
            for app in ["ChatGPT.app", "Codex.app"] {
                list.push(
                    base.join(app)
                        .join("Contents/Resources/codex-cli/bin/codex"),
                )
            }
        }
    }
    let mut seen = HashSet::new();
    list.retain(|p| executable(p) && p.canonicalize().is_ok_and(|p| seen.insert(p)));
    list
}
// 给出选中的那份和它的版本号。Ok(None) 是真的没装；Err 是有，但一时没回话，说不准。
fn find(kind: &str) -> Result<Option<(PathBuf, String)>, ()> {
    let list = if is_test() {
        // 测试只认 DESK_BIN 里那份，绝不碰真的。
        env::var_os("DESK_BIN")
            .map(|d| PathBuf::from(d).join(kind))
            .filter(|p| {
                let (home, real) = (library::home().canonicalize(), p.canonicalize());
                executable(p) && home.is_ok_and(|h| real.is_ok_and(|r| r.starts_with(h)))
            })
            .into_iter()
            .collect()
    } else {
        let home = library::home();
        spots(kind, &home, &dirs(&home, shell()))
    };
    if list.is_empty() {
        return Ok(None);
    }
    let jobs: Vec<_> = list
        .into_iter()
        .map(|p| {
            thread::spawn(move || {
                let text = output(&p, &["--version"], Duration::from_secs(8))?.1;
                let n = version(&text);
                (!n.is_empty()).then_some((n, (p, number(&text)?.to_owned())))
            })
        })
        .collect();
    // 几份里挑版本最新的；一样新就用排在前面的。
    jobs.into_iter()
        .filter_map(|j| j.join().ok().flatten())
        .reduce(|a, b| if b.0 > a.0 { b } else { a })
        .map(|x| Some(x.1))
        .ok_or(())
}
fn output(bin: &Path, args: &[&str], limit: Duration) -> Option<(bool, String)> {
    let mark = Uuid::new_v4().to_string();
    let mut child = command(bin, &mark)
        .args(args)
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let family = Family::new(child.id(), &mark);
    let out = child.stdout.take()?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut text = String::new();
        let _ = out.take(1 << 20).read_to_string(&mut text);
        let _ = tx.send(text);
    });
    // 说完了还得等它退，两样用同一个截止时间。
    let end = Instant::now() + limit;
    let text = rx.recv_timeout(limit).ok();
    let mut done = child.try_wait().ok()?;
    while text.is_some() && done.is_none() && Instant::now() < end {
        thread::sleep(Duration::from_millis(5));
        done = child.try_wait().ok()?
    }
    if done.is_none() {
        family?.end(&mut child, Duration::from_millis(500));
    }
    Some((done?.success(), text?))
}

// ---------- 登录状态和模型 ----------
const EFFORTS: [(&str, &str); 5] = [
    ("low", "Low"),
    ("medium", "Medium"),
    ("high", "High"),
    ("xhigh", "Extra High"),
    ("max", "Max"),
];
// 一轮可能剪几个小时的那一档。
pub const LONG: &str = "persistent";
fn efforts<'a>(ids: impl Iterator<Item = &'a str>) -> V {
    let have: Vec<&str> = ids.filter(|i| !i.is_empty()).collect();
    let known = EFFORTS.iter().filter(|(id, _)| have.contains(id)).copied();
    // 后来才有的几档照它报的先后排在后面，不认识的用原来的名字。
    let more = have.iter().filter(|i| !EFFORTS.iter().any(|e| e.0 == **i));
    let more = more.map(|id| match *id {
        "ultra" => ("ultra", "Ultra"),
        LONG => (LONG, "Persistent"),
        id => (id, id),
    });
    known
        .chain(more)
        .map(|(id, name)| json!({"id":id,"name":name}))
        .collect()
}
fn model(id: &str, name: &str, list: V, default: Option<&str>) -> V {
    let mut m = json!({"id":id,"name":name});
    if list.as_array().is_some_and(|l| !l.is_empty()) {
        if let Some(d) = default.filter(|d| list.as_array().unwrap().iter().any(|e| e["id"] == *d))
        {
            m["effort"] = json!(d)
        }
        m["efforts"] = list;
    }
    m
}
// 清单读不到时，保底给这几个。
fn fallback(kind: &str) -> V {
    let all = || efforts(EFFORTS.iter().map(|e| e.0));
    if kind == "claude" {
        json!([
            model("opus", "Opus", all(), None),
            model("sonnet", "Sonnet", all(), None),
            model("haiku", "Haiku", V::Null, None)
        ])
    } else {
        json!([
            model("gpt-6.3-astra", "GPT-6.3-Astra", all(), Some("medium")),
            model("gpt-6-luna", "GPT-6-Luna", all(), Some("medium"))
        ])
    }
}
// 起一个进程问几句就关。只问状态和清单，不发话，不花额度。
fn ask(
    bin: &Path,
    args: &[&str],
    lines: &[V],
    limit: Duration,
    mut done: impl FnMut(&V) -> bool,
) -> bool {
    let mark = Uuid::new_v4().to_string();
    let Ok(mut child) = command(bin, &mark)
        .args(args)
        .current_dir(library::home())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
    else {
        return false;
    };
    let mut family = Family::new(child.id(), &mark);
    let mut input = child.stdin.take().unwrap();
    for l in lines {
        let _ = writeln!(input, "{l}");
    }
    let out = child.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::BufReader::new(out).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<V>(&line) {
                if tx.send(v).is_err() {
                    break;
                }
            }
        }
    });
    let end = Instant::now() + limit;
    let mut ok = false;
    while let Ok(v) = rx.recv_timeout(end.saturating_duration_since(Instant::now())) {
        if done(&v) {
            ok = true;
            break;
        }
    }
    drop(input);
    drop(rx);
    if let Some(f) = &mut family {
        f.end(&mut child, Duration::from_secs(1));
    }
    ok
}
fn claude_models(bin: &Path) -> Option<V> {
    let base = ["-p", "--input-format", "stream-json"];
    let base = [&base[..], &["--output-format", "stream-json", "--verbose"]].concat();
    let hello = [
        json!({"type":"control_request","request_id":"i1","request":{"subtype":"initialize"}}),
    ];
    let mut found = None;
    // 前一种不加载插件和 MCP，快得多；老版本不认这个参数就用后一种。
    for more in [&["--safe-mode", "--strict-mcp-config"][..], &[]] {
        ask(
            bin,
            &[&base[..], more].concat(),
            &hello,
            Duration::from_secs(12),
            |v| {
                if v["type"] != "control_response" {
                    return false;
                }
                found = v["response"]["response"]["models"].as_array().cloned();
                true
            },
        );
        if found.is_some() {
            break;
        }
    }
    let mut list: Vec<V> = found?
        .iter()
        .filter(|m| m["overflow"] != true && !matches!(strv(m, "value"), "" | "default"))
        .map(|m| {
            let e = m["supportedEffortLevels"].as_array();
            model(
                strv(m, "value"),
                strv(m, "displayName"),
                efforts(e.into_iter().flatten().filter_map(V::as_str)),
                None,
            )
        })
        .collect();
    // 没选过时页面用第一个，所以 Opus 排最前。
    list.sort_by_key(|m| m["id"] != "opus");
    (!list.is_empty()).then(|| json!(list))
}
// 套餐的显示名。只认下面这些，别的都不给，免得把账号里的东西带出去。
// Claude 的取值看 claude auth status；只有用 claude.ai 账号登录的才算。
fn claude_plan(status: &V) -> Option<&'static str> {
    if status["authMethod"] != "claude.ai" {
        return None;
    }
    Some(match status["subscriptionType"].as_str()? {
        "pro" => "Claude Pro",
        "max" => "Claude Max",
        "team" => "Claude Team",
        "enterprise" => "Claude Enterprise",
        _ => return None,
    })
}
// Codex 的取值看 codex app-server generate-ts 里的 PlanType，叫法照它自己的 /status：
// team 现在叫 Business，business 其实是 Enterprise。
fn codex_plan(account: &V) -> Option<&'static str> {
    if account["type"] != "chatgpt" {
        return None;
    }
    Some(match account["planType"].as_str()? {
        "free" => "ChatGPT Free",
        "go" => "ChatGPT Go",
        "plus" => "ChatGPT Plus",
        "pro" => "ChatGPT Pro 200",
        "prolite" => "ChatGPT Pro 100",
        "promax" => "ChatGPT Pro 500",
        "team" | "self_serve_business_usage_based" => "ChatGPT Business",
        "self_serve_business_prolite" => "ChatGPT Business Premium",
        "business"
        | "ent26"
        | "hc_consumption"
        | "law"
        | "finserv"
        | "enterprise"
        | "enterprise_cbp_automation"
        | "enterprise_cbp_usage_based" => "ChatGPT Enterprise",
        "edu" => "ChatGPT Edu",
        "edu_plus" => "ChatGPT Edu Plus",
        "edu_pro" => "ChatGPT Edu Pro",
        _ => return None,
    })
}
// 问出来的一家的情况。
struct Found {
    login: bool,
    plan: Option<&'static str>,
    models: Option<V>,
    fast: Option<bool>, // 它自己的设置里开没开快速
}
fn codex_state(bin: &Path) -> Option<Found> {
    let (mut account, mut plan, mut list, mut conf) = (None, None, None, None);
    ask(
        bin,
        &["app-server"],
        &[
            json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"cutable","title":"CuTable","version":"1"}}}),
            json!({"method":"initialized"}),
            json!({"id":2,"method":"account/read","params":{"refreshToken":false}}),
            json!({"id":3,"method":"model/list","params":{}}),
            json!({"id":4,"method":"config/read","params":{"includeLayers":false}}),
        ],
        Duration::from_secs(15),
        |v| {
            if v["id"] == 2 && v.get("result").is_some() {
                let r = &v["result"];
                account = Some(!r["account"].is_null() || r["requiresOpenaiAuth"] == false);
                plan = codex_plan(&r["account"])
            }
            if v["id"] == 3 {
                list = Some(v["result"]["data"].as_array().cloned().unwrap_or_default())
            }
            if v["id"] == 4 {
                // 各处的设置合起来以后，最后生效的那个值。
                let c = v["result"]["config"].as_object();
                conf = Some(c.map(|c| {
                    let tier = c.get("service_tier").and_then(V::as_str);
                    matches!(tier, Some("priority" | "fast"))
                }))
            }
            account == Some(false) || account.is_some() && list.is_some() && conf.is_some()
        },
    );
    let list: Vec<V> = list
        .unwrap_or_default()
        .iter()
        .filter(|m| m["hidden"] != true && !strv(m, "model").is_empty())
        .map(|m| {
            let e = m["supportedReasoningEfforts"].as_array();
            let mut one = model(
                strv(m, "model"),
                strv(m, "displayName"),
                efforts(e.into_iter().flatten().map(|e| strv(e, "reasoningEffort"))),
                m["defaultReasoningEffort"].as_str(),
            );
            let mut tiers = m["serviceTiers"].as_array().into_iter().flatten();
            if tiers.any(|t| t["id"] == "priority") {
                one["fast"] = json!(true)
            }
            one
        })
        .collect();
    Some(Found {
        login: account?,
        plan,
        models: (!list.is_empty()).then(|| json!(list)),
        fast: conf.flatten(),
    })
}

#[derive(Clone, PartialEq)]
pub struct Agent {
    pub bin: Option<PathBuf>,
    pub version: Option<String>,
    pub st: &'static str,
    pub plan: Option<String>, // 登录着、又认得出才有
    pub models: V,
    pub fast: Option<bool>, // 没选过时开不开快速，只有 Codex 有
}
// 查一遍。一时查不出来就给 None，调用的人沿用上次的结果。
pub fn check(kind: &str, before: Option<&Agent>) -> Option<Agent> {
    let Some((bin, version)) = find(kind).ok()? else {
        return Some(Agent {
            bin: None,
            version: None,
            st: "missing",
            plan: None,
            models: V::Null,
            fast: None,
        });
    };
    let Found {
        login,
        plan,
        models,
        fast,
    } = if kind == "claude" {
        let (_, text) = output(&bin, &["auth", "status"], Duration::from_secs(10))?;
        let status: V = serde_json::from_str(&text).ok()?;
        let login = status["loggedIn"] == true;
        Found {
            login,
            plan: claude_plan(&status),
            models: login.then(|| claude_models(&bin)).flatten(),
            fast: None,
        }
    } else {
        codex_state(&bin)?
    };
    let old = || before.map(|b| b.models.clone()).filter(V::is_array);
    Some(Agent {
        bin: Some(bin),
        version: Some(version),
        st: if login { "ready" } else { "login" },
        plan: plan.filter(|_| login).map(Into::into),
        models: if login {
            models.or_else(old).unwrap_or_else(|| fallback(kind))
        } else {
            V::Null
        },
        fast: fast.or(before.and_then(|b| b.fast)),
    })
}
// 官方登录。它自己打开浏览器，等人在网页上点完就退出。
pub fn login(kind: &str, bin: &Path) -> Res<(Child, Family)> {
    let mark = Uuid::new_v4().to_string();
    let args: &[&str] = if kind == "claude" {
        &["auth", "login"]
    } else {
        &["login"]
    };
    let mut child = command(bin, &mark)
        .args(args)
        .current_dir(library::home())
        .spawn()
        .map_err(|_| bad(500, "登录没打开，再试一次"))?;
    match Family::new(child.id(), &mark) {
        Some(f) => Ok((child, f)),
        None => {
            let _ = child.wait();
            Err(bad(500, "登录没打开，再试一次"))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn temp() -> PathBuf {
        let p = env::temp_dir().join(format!("cutable-cli-{}", Uuid::new_v4()));
        fs::create_dir_all(&p).unwrap();
        p.canonicalize().unwrap()
    }
    fn put(p: &Path, text: &str) {
        use std::os::unix::fs::PermissionsExt;
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
        fs::set_permissions(p, fs::Permissions::from_mode(0o755)).unwrap();
    }
    #[test]
    fn output_never_hangs() {
        // 先关了输出却不退的，到点就停，不会一直等它。
        let p = temp().join("quiet");
        put(&p, "#!/bin/sh\necho 2.1.358\nexec 1>&-\nsleep 41\n");
        let from = Instant::now();
        assert!(output(&p, &[], Duration::from_millis(600)).is_none());
        assert!(from.elapsed() < Duration::from_secs(4));
        put(&p, "#!/bin/sh\necho 2.1.358\nexec 1>&-\nsleep 0.2\n");
        let good = output(&p, &[], Duration::from_secs(5)).unwrap();
        assert_eq!(good, (true, "2.1.358\n".into()));
        fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }
    #[test]
    fn versions_and_spots() {
        assert_eq!(version("2.1.358 (Claude Code)"), [2, 1, 358]);
        assert_eq!(version("codex-cli 0.180.0"), [0, 180, 0]);
        assert!(version("codex-cli 0.180.0") > version("codex-cli 0.99.9"));
        assert!(version("坏的").is_empty());
        assert_eq!(number("2.1.358 (Claude Code)\n"), Some("2.1.358"));
        assert_eq!(number("codex-cli 0.180.0\n"), Some("0.180.0"));
        assert_eq!(number("codex-cli 0.180.0-alpha.5.1"), Some("0.180.0-alpha.5.1"));
        assert_eq!(number("坏的"), None);
        // 访达给的 PATH 里没有它，也能在常见目录和 ChatGPT.app 里找到。
        let home = temp();
        put(&home.join(".local/bin/claude"), "#!/bin/sh\n");
        put(&home.join(".bun/bin/codex"), "#!/bin/sh\n");
        let app = "Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
        put(&home.join(app), "#!/bin/sh\n");
        std::os::unix::fs::symlink(home.join(".bun/bin/codex"), home.join(".local/bin/codex"))
            .unwrap();
        let bare = Shell {
            path: vec!["/usr/bin".into(), "/bin".into()],
            proxies: vec![],
        };
        let dirs = dirs(&home, &bare);
        assert!(spots("claude", &home, &dirs).contains(&home.join(".local/bin/claude")));
        let codex = spots("codex", &home, &dirs);
        assert!(codex.contains(&home.join(app)));
        // 同一份的链接只算一次。
        assert_eq!(codex.iter().filter(|p| p.starts_with(&home)).count(), 2);
        fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn plans() {
        let claude = |how: &str, plan: V| {
            claude_plan(&json!({"loggedIn":true,"authMethod":how,"email":"a@b.c","orgName":"某某","subscriptionType":plan}))
        };
        assert_eq!(claude("claude.ai", json!("max")), Some("Claude Max"));
        assert_eq!(claude("claude.ai", json!("pro")), Some("Claude Pro"));
        // API 密钥登录的，哪怕还留着账号的套餐也不给；不认识的、没有的都不给。
        for how in ["api_key", "api_key_helper", "third_party", "none"] {
            assert_eq!(claude(how, json!("max")), None);
        }
        for odd in [json!("a@b.c"), json!("Max"), json!(""), json!(1), V::Null] {
            assert_eq!(claude("claude.ai", odd), None);
        }
        assert_eq!(claude_plan(&V::Null), None);
        let codex = |kind: &str, plan: V| {
            codex_plan(&json!({"type":kind,"email":"a@b.c","workspaceName":"某某","planType":plan}))
        };
        for (id, name) in [
            ("pro", "ChatGPT Pro 200"),
            ("plus", "ChatGPT Plus"),
            ("team", "ChatGPT Business"),
            ("business", "ChatGPT Enterprise"),
        ] {
            assert_eq!(codex("chatgpt", json!(id)), Some(name));
            assert_eq!(codex("apiKey", json!(id)), None);
        }
        for odd in [json!("unknown"), json!("a@b.c"), json!("Pro"), V::Null] {
            assert_eq!(codex("chatgpt", odd), None);
        }
        assert_eq!(codex_plan(&V::Null), None);
    }
    #[test]
    fn shell_environment() {
        let home = temp();
        let good = home.join("good");
        put(&good, "#!/bin/sh\necho 欢迎\nexport PATH=/x/bin:/usr/bin https_proxy=http://127.0.0.1:1 SECRET=1\nprintf 没换行\nshift\neval \"$1\"\n");
        let s = ask_shell(good.to_str().unwrap(), Duration::from_secs(5));
        assert_eq!(s.path[0], Path::new("/x/bin"));
        assert_eq!(
            s.proxies,
            [("https_proxy".to_owned(), "http://127.0.0.1:1".to_owned())]
        );
        let stuck = home.join("stuck");
        put(&stuck, "#!/bin/sh\ntrap '' TERM\nsleep 53\nsleep 54\n");
        let start = Instant::now();
        let s = ask_shell(stuck.to_str().unwrap(), Duration::from_millis(400));
        assert!(start.elapsed() < Duration::from_millis(900));
        assert!(s.path.is_empty());
        thread::sleep(Duration::from_millis(1500));
        fs::remove_dir_all(home).unwrap();
    }
}
