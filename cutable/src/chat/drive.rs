// 跑一轮：起一个 CLI 进程，把话递进去，听它说什么，直到它真的停下。
// Claude 走 stream-json，Codex 走 app-server。两边都能在剪的途中插话、中断。
use super::{cli, pics, procs::Family};
use crate::*;
use std::{
    io::BufRead,
    process::Stdio,
    sync::{
        atomic::AtomicU64,
        mpsc::{channel, Receiver, RecvTimeoutError, Sender},
    },
    thread,
};

pub enum Msg {
    Line(u64, V), // 前面是第几次起的进程，上一个进程迟到的话不算
    Eof(u64),
    Say(Word),
    Stop,
}
// 要递的一句，和贴在里面的图。
pub struct Word {
    pub key: String,
    pub text: String,
    pub images: Vec<PathBuf>,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Fail {
    Quota(Option<u64>),
    Auth,
    Network,
    Crash,
    Model,
    Long,
    Busy,
    Other,
    Disk, // 进程名单存不上
    Lost, // 接着聊的那个会话找不到了
}
#[derive(PartialEq, Debug)]
pub enum End {
    Done,
    Stopped,
}
pub struct Start {
    pub token: String,
    pub kind: &'static str,
    pub bin: PathBuf,
    pub cwd: PathBuf,
    pub model: String,
    pub effort: String,
    pub fast: Option<bool>, // 这个模型没有快速，或者不知道，就是 None
    pub session: Option<String>,
    pub first: Vec<Word>,
    pub look: bool, // 只许用 CuTable 给的工具，硬盘上什么都改不了
}
pub trait Host {
    fn family(&self, f: &Family) -> bool; // 名单变了，落盘。返回存上没有
    fn revoke(&self); // 收尾前作废工具口令
    fn clear(&self); // 全停干净了，记录可以删了
    fn may(&self, key: &str) -> bool; // 还能不能再递。同一句自动递的次数有上限
    fn accepted(&self, key: &str, session: &str);
    fn doubt(&self, key: &str); // 说不准它收没收到，标成没发出去
    fn step(&self, icon: &str, text: &str);
    fn say(&self, text: &str, aloud: bool); // aloud：专门跟人说的，不是自言自语
    fn saved(&self); // 该看看有没有存出新版本了
    fn turn(&self, idle: bool); // 说完了一段，后台可能还有活
    fn close(&self) -> bool; // 想收尾。还有没递进去的话就返回 false
    fn fresh(&self) -> bool; // 最后一句被收下以后，有没有存出新版本
}

struct Pending {
    key: String,
    text: String,
    images: Vec<PathBuf>,
    wire: String,
    sent: bool,
    sure: bool, // 它回话说拿到了
    at: Instant,
}
struct Io<'a> {
    host: &'a dyn Host,
    pipe: Option<Sender<String>>,
    pending: Vec<Pending>,
    unsure: Vec<Pending>, // 标成没发出去的。真收下了再改回来
    session: String,
    tasks: usize,             // 后台还有几件事
    rest: Option<Instant>,    // 它说完一段、停下来的时刻
    offline: Option<Instant>, // 从什么时候开始连不上
    fail: Option<Fail>,
    used: bool, // 有没有收下过话
    stopping: bool,
}
impl Io<'_> {
    fn put(&self, v: V) {
        if let Some(p) = &self.pipe {
            let _ = p.send(format!("{v}\n"));
        }
    }
    fn accept(&mut self, wire: &str) {
        for list in [&mut self.pending, &mut self.unsure] {
            if let Some(i) = list.iter().position(|p| p.sent && p.wire == wire) {
                let p = list.remove(i);
                self.used = true;
                return self.host.accepted(&p.key, &self.session);
            }
        }
    }
    // 下一句要递的。递过两次的不再递。
    fn next(&mut self) -> Option<usize> {
        loop {
            let i = self.pending.iter().position(|p| !p.sent)?;
            let p = &mut self.pending[i];
            p.sent = true;
            p.sure = false;
            p.at = Instant::now();
            if self.host.may(&p.key) {
                return Some(i);
            }
            self.refuse(i)
        }
    }
    // 不递了，标成没发出去。
    fn refuse(&mut self, i: usize) {
        let p = self.pending.remove(i);
        self.host.doubt(&p.key)
    }
    // 递出去了，却说不准它收没收到：不自动重来，要不要重发由人定。
    fn doubt(&mut self, which: impl Fn(&Pending) -> bool) {
        while let Some(i) = self.pending.iter().position(|p| p.sent && which(p)) {
            let p = self.pending.remove(i);
            self.host.doubt(&p.key);
            self.unsure.push(p)
        }
    }
    fn alive(&mut self) {
        self.offline = None
    }
    fn retry(&mut self) {
        self.offline.get_or_insert_with(Instant::now);
    }
    fn rested(&mut self) {
        self.rest = Some(Instant::now());
        if !self.stopping && self.fail.is_none() {
            self.host.turn(self.tasks == 0)
        }
    }
}
trait Talk {
    fn args(&self) -> Vec<String>;
    fn hello(&mut self, io: &mut Io);
    fn pump(&mut self, io: &mut Io); // 把还没递的话递进去
    fn line(&mut self, io: &mut Io, v: &V);
    fn interrupt(&mut self, io: &mut Io);
}

// 只检查 CLI 自己的错误。命令跑得太久或工具超时，不能算成掉线。
fn network_timeout(message: &str) -> bool {
    let text = message.to_ascii_lowercase();
    (text.contains("timed out") || text.contains("timeout"))
        && !["command", "shell", "tool execution", "subprocess"]
            .iter()
            .any(|s| text.contains(s))
        && [
            "workspace routing discovery",
            "request",
            "connect",
            "network",
            "http",
            "websocket",
            "dns",
            "api error",
            "tls handshake",
        ]
        .iter()
        .any(|s| text.contains(s))
}

// ---------- Claude Code ----------
const OURS: &str = "mcp__cutable__";
struct Claude {
    look: bool,
    model: String,
    effort: String,
    resume: bool,
    session: String,
    reset: Option<u64>,
    error: String,
}
impl Claude {
    fn judge(&self, v: &V) -> Fail {
        let text = strv(v, "result");
        let has = |l: &[&str]| l.iter().any(|w| text.contains(w));
        match (self.error.as_str(), v["api_error_status"].as_u64()) {
            ("authentication_failed" | "oauth_org_not_allowed", _) | (_, Some(401 | 403)) => {
                Fail::Auth
            }
            ("rate_limit" | "billing_error", _) | (_, Some(429)) => Fail::Quota(self.reset),
            ("model_not_found", _) => Fail::Model,
            ("overloaded" | "server_error", _) | (_, Some(500..)) => Fail::Busy,
            _ if has(&["/login", "Login expired", "token revoked"]) => Fail::Auth,
            _ if has(&["hit your", "reached your"]) => Fail::Quota(self.reset),
            _ if has(&["Unable to connect", "Connection error"]) => Fail::Network,
            _ if has(&["Prompt is too long"]) => Fail::Long,
            _ if network_timeout(text) => Fail::Network,
            _ => Fail::Other,
        }
    }
}
impl Talk for Claude {
    fn args(&self) -> Vec<String> {
        let mut a: Vec<String> = [
            "-p",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--replay-user-messages",
            "--model",
            &self.model,
        ]
        .map(String::from)
        .to_vec();
        let more: &[&str] = if self.look {
            // 自带的工具一个都不给，别的 MCP 和技能也不带。
            &[
                "--tools",
                "",
                "--strict-mcp-config",
                "--disable-slash-commands",
                "--permission-mode",
                "dontAsk",
                "--allowedTools",
                "mcp__cutable__look_files,mcp__cutable__arrange_files",
            ]
        } else {
            &[
                "--dangerously-skip-permissions",
                "--disallowedTools",
                "AskUserQuestion",
                "Agent",
                "Task", // Claude 旧名，部分版本在工具清单中仍用这个名字
            ]
        };
        a.extend(more.iter().map(|s| s.to_string()));
        if !self.effort.is_empty() {
            a.extend(["--effort".into(), self.effort.clone()])
        }
        a.push(if self.resume { "--resume" } else { "--session-id" }.into());
        a.push(self.session.clone());
        a
    }
    fn hello(&mut self, io: &mut Io) {
        io.session = self.session.clone();
        io.put(json!({"type":"control_request","request_id":"hello","request":{"subtype":"initialize"}}));
        self.pump(io)
    }
    fn pump(&mut self, io: &mut Io) {
        while let Some(i) = io.next() {
            let (wire, p) = (Uuid::new_v4().to_string(), &io.pending[i]);
            // 有一张图不在了，整句都不递，不能少了图还说发出去了。
            let images: Option<Vec<V>> = p.images.iter().map(|i| pics::block(i)).collect();
            let Some(mut content) = images else {
                io.refuse(i);
                continue;
            };
            content.push(json!({"type":"text","text":p.text}));
            io.put(json!({"type":"user","uuid":wire,"message":{"role":"user","content":content}}));
            io.pending[i].wire = wire;
        }
    }
    fn line(&mut self, io: &mut Io, v: &V) {
        match (strv(v, "type"), strv(v, "subtype")) {
            // 它自己开始下一段：后台的活做完了，或者收下了排着的话。
            ("system", "init") => {
                io.rest = None;
                // 动手之前它会报一遍手上有哪些工具。多出一样就不让它干。
                let ours = |t: &V| t.as_str().is_some_and(|t| t.starts_with(OURS));
                if self.look && !v["tools"].as_array().is_some_and(|t| t.iter().all(ours)) {
                    io.fail = Some(Fail::Other)
                }
            }
            ("system", "background_tasks_changed") => {
                io.tasks = v["tasks"].as_array().map_or(0, Vec::len);
                // 刚做完，它通常马上会接着说。
                if io.rest.is_some() {
                    io.rest = Some(Instant::now())
                }
            }
            ("system", "api_retry") => {
                if v["error_status"].is_null() {
                    io.retry()
                }
            }
            ("rate_limit_event", _) => {
                let r = &v["rate_limit_info"];
                if r["status"] == "rejected" {
                    self.reset = r["resetsAt"].as_u64().map(|s| s * 1000)
                }
            }
            ("user", _) if v["isReplay"] == true => {
                io.alive();
                io.accept(strv(v, "uuid"))
            }
            // 有 parent_tool_use_id 的是子 Agent 在说话。
            ("assistant", _) if v["parent_tool_use_id"].is_null() => {
                if v["message"]["model"] == "<synthetic>" || !strv(v, "error").is_empty() {
                    self.error = strv(v, "error").into();
                    return;
                }
                self.error.clear();
                io.alive();
                io.rest = None;
                for c in v["message"]["content"].as_array().into_iter().flatten() {
                    if c["type"] == "text" {
                        io.host.say(strv(c, "text"), false)
                    } else if c["type"] == "tool_use" {
                        super::steps::claude(io.host, c)
                    }
                }
            }
            ("result", kind) => {
                let failed = v["is_error"] == true || kind != "success" || !self.error.is_empty();
                if failed && !io.stopping {
                    let lost = self.resume && v["num_turns"] == 0 && !io.used;
                    io.fail = Some(if lost { Fail::Lost } else { self.judge(v) })
                } else if !io.used && !io.stopping {
                    // 正常说完了一段，头一句当然是收下了，不管它有没有回执。
                    if let Some(w) = io.pending.first().map(|p| p.wire.clone()) {
                        io.accept(&w)
                    }
                }
                io.rested()
            }
            _ => (),
        }
    }
    fn interrupt(&mut self, io: &mut Io) {
        io.put(json!({"type":"control_request","request_id":"stop","request":{"subtype":"interrupt","cancel_queued":true}}))
    }
}
// ---------- Codex app-server ----------
// 编排文件夹时全部关掉的。命令行也关，只读的沙盒再挡一层。
const OFF: [&str; 15] = [
    "plugins",
    "apps",
    "multi_agent",
    "multi_agent_v2",
    "hooks",
    "browser_use",
    "browser_use_external",
    "computer_use",
    "in_app_browser",
    "image_generation",
    "memories",
    "shell_tool",
    "unified_exec",
    "view_image",
    "tool_suggest",
];
struct Codex {
    look: bool,
    model: String,
    effort: String,
    fast: Option<bool>,
    cwd: String,
    thread: Option<String>,
    ready: bool,
    turn: Option<String>,
    starting: bool,
    calls: HashMap<u64, String>,
    next: u64,
    lead: Option<String>,  // 开始这一段的那句
    open: HashSet<String>, // 还没跑完的命令
    subs: HashSet<String>, // 还没说完的子 Agent
    reset: Option<u64>,
}
impl Codex {
    // 这一段说完以后，还在等的事。
    fn waiting(&self, io: &mut Io) {
        if self.turn.is_none() {
            io.tasks = self.open.len() + self.subs.len();
            if io.tasks == 0 && io.rest.is_some() {
                io.rested()
            }
        }
    }
    fn call(&mut self, io: &Io, method: &str, params: V, tag: &str) {
        self.next += 1;
        self.calls.insert(self.next, format!("{method} {tag}"));
        io.put(json!({"id":self.next,"method":method,"params":params}))
    }
    fn open(&mut self, io: &Io, sandbox: &str, config: V) {
        let mut p = json!({"cwd":self.cwd,"approvalPolicy":"never","sandbox":sandbox});
        if !config.is_null() {
            p["config"] = config
        }
        if let Some(t) = self.thread.clone() {
            p["threadId"] = json!(t);
            p["excludeTurns"] = json!(true);
            self.call(io, "thread/resume", p, "")
        } else {
            p["model"] = json!(self.model);
            self.call(io, "thread/start", p, "")
        }
    }
    fn judge(&self, e: &V) -> Fail {
        let i = &e["codexErrorInfo"];
        let status = i
            .as_object()
            .and_then(|o| o.values().find_map(|v| v.get("httpStatusCode")));
        match (i.as_str().unwrap_or(""), status.map(V::as_u64)) {
            ("unauthorized", _) | (_, Some(Some(401 | 403))) => Fail::Auth,
            (s, _) if s == "usageLimitExceeded" || s == "rateLimitExceeded" => {
                Fail::Quota(self.reset)
            }
            (s, _) if s.ends_with("SpendLimitExceeded") => Fail::Quota(self.reset),
            (_, Some(Some(429))) => Fail::Quota(self.reset),
            (_, Some(None)) => Fail::Network,
            ("serverOverloaded" | "internalServerError", _) | (_, Some(Some(500..))) => Fail::Busy,
            ("modelNotFound", _) => Fail::Model,
            ("contextWindowExceeded" | "sessionBudgetExceeded", _) => Fail::Long,
            ("other" | "", _)
                if network_timeout(strv(e, "message"))
                    || network_timeout(strv(e, "additionalDetails")) =>
            {
                Fail::Network
            }
            _ => Fail::Other,
        }
    }
}
// 问人的话可能带着几个问题和选项，正文里没有的补在后面。
fn spoken(item: &V) -> String {
    let mut text = strv(item, "text").to_owned();
    for q in item["questions"].as_array().into_iter().flatten() {
        let title = strv(q, "title");
        if !text.contains(title) {
            text = format!("{text}\n\n{title}")
        }
        for o in q["options"].as_array().into_iter().flatten() {
            let o = o.as_str().unwrap_or("");
            if !text.contains(o) {
                text = format!("{text}\n- {o}")
            }
        }
    }
    text
}
fn input(p: &Pending) -> V {
    let images = p.images.iter();
    let mut list: Vec<V> = images.map(|i| json!({"type":"localImage","path":i})).collect();
    list.push(json!({"type":"text","text":p.text,"text_elements":[]}));
    json!(list)
}
impl Talk for Codex {
    fn args(&self) -> Vec<String> {
        // 内置帮手不在 CuTable 的进程和对话名单中。只关本次进程，帮手自己也不能再派活。
        // Ultra 就是最高思考加自动分派，关了就不是 Ultra，所以留着。
        let mut a = vec!["app-server"];
        if self.look {
            let off = OFF.iter().flat_map(|f| ["-c".into(), format!("features.{f}=false")]);
            let more = [
                "-c",
                "web_search=\"disabled\"",
                "-c",
                "mcp_servers.cutable.default_tools_approval_mode=\"approve\"",
                "-c",
                "mcp_servers.cutable.tool_timeout_sec=300",
            ];
            return ["app-server".into()].into_iter().chain(off).chain(more.map(String::from)).collect();
        }
        if self.effort != "ultra" {
            a.extend(["-c", "features.multi_agent=false", "-c", "features.multi_agent_v2=false"]);
        }
        a.into_iter().map(String::from).collect()
    }
    fn hello(&mut self, io: &mut Io) {
        let who = json!({"clientInfo":{"name":"cutable","title":"CuTable","version":"1"}});
        self.call(io, "initialize", who, "");
        io.put(json!({"method":"initialized"}));
        if self.look {
            // 用户自己配的 MCP 不归沙盒管，先问有哪些，开对话时一个个关掉。
            let ask = json!({"cwd":self.cwd,"excludeOrigins":true});
            return self.call(io, "config/read", ask, "");
        }
        self.open(io, "danger-full-access", V::Null)
    }
    fn pump(&mut self, io: &mut Io) {
        if !self.ready || self.starting || io.stopping {
            return;
        }
        while let Some(i) = io.next() {
            if !io.pending[i].images.iter().all(|i| pics::fine(i)) {
                io.refuse(i);
                continue;
            }
            let (key, input) = (io.pending[i].key.clone(), input(&io.pending[i]));
            io.pending[i].wire = key.clone();
            let mut p = json!({"threadId":io.session,"clientUserMessageId":key,"input":input});
            if let Some(t) = &self.turn {
                p["expectedTurnId"] = json!(t);
                self.call(io, "turn/steer", p, &key);
            } else {
                p["model"] = json!(self.model);
                if !self.effort.is_empty() {
                    p["effort"] = json!(self.effort)
                }
                // 不说的话它沿用上一段的，所以关掉也要明说。
                if let Some(on) = self.fast {
                    p["serviceTier"] = json!(if on { "priority" } else { "default" })
                }
                self.starting = true;
                self.lead = Some(key.clone());
                io.rest = None;
                self.call(io, "turn/start", p, &key);
                return;
            }
        }
    }
    fn line(&mut self, io: &mut Io, v: &V) {
        let method = strv(v, "method");
        if let Some(id) = v.get("id") {
            if !method.is_empty() {
                // 它来问人的，一律说不支持，免得一直等。
                return io.put(json!({"id":id,"error":{"code":-32601,"message":"not supported"}}));
            }
            let Some(tag) = id.as_u64().and_then(|n| self.calls.remove(&n)) else {
                return;
            };
            let (method, key) = tag.split_once(' ').unwrap();
            let failed = v.get("error").is_some();
            match method {
                "thread/start" | "thread/resume" if failed => {
                    let lost = method == "thread/resume" && v["error"]["code"] == -32600;
                    io.fail = Some(if lost {
                        Fail::Lost
                    } else {
                        self.judge(&v["error"])
                    })
                }
                "config/read" if !failed => {
                    let all = v["result"]["config"]["mcp_servers"].as_object();
                    let others = all.into_iter().flatten().map(|x| x.0).filter(|n| *n != "cutable");
                    let off = others.map(|n| (format!("mcp_servers.{n}.enabled"), json!(false)));
                    self.open(io, "read-only", V::Object(off.collect()))
                }
                "thread/start" | "thread/resume" if self.look => {
                    io.session = strv(&v["result"]["thread"], "id").into();
                    if v["result"]["sandbox"]["type"] != "readOnly" {
                        io.fail = Some(Fail::Other);
                        return;
                    }
                    let ask = json!({"threadId":io.session});
                    self.call(io, "mcpServerStatus/list", ask, "")
                }
                "thread/start" | "thread/resume" => {
                    io.session = strv(&v["result"]["thread"], "id").into();
                    self.ready = true;
                    self.pump(io)
                }
                // 关没关掉，再看一眼。看不清楚也不让它干。
                "mcpServerStatus/list" => {
                    let idle = |s: &V| s["tools"].as_object().is_some_and(serde_json::Map::is_empty);
                    let fine = |s: &V| s["name"] == "cutable" || idle(s);
                    let all = v["result"]["data"].as_array();
                    if failed || !v["result"]["nextCursor"].is_null() || !all.is_some_and(|a| a.iter().all(fine)) {
                        io.fail = Some(Fail::Other);
                        return;
                    }
                    self.ready = true;
                    self.pump(io)
                }
                "config/read" => io.fail = Some(Fail::Other),
                "turn/start" => {
                    self.starting = false;
                    if failed {
                        io.fail = Some(self.judge(&v["error"]))
                    } else if self.turn.is_none() && io.rest.is_none() {
                        self.turn = v["result"]["turn"]["id"].as_str().map(String::from)
                    }
                    self.pump(io)
                }
                // 正好赶上它说完，没插进去。留着，下一段再递。
                "turn/steer" if failed => {
                    if let Some(p) = io.pending.iter_mut().find(|p| p.key == key) {
                        p.sent = false
                    }
                    if self.turn.is_none() {
                        self.pump(io)
                    }
                }
                "turn/steer" => {
                    if let Some(p) = io.pending.iter_mut().find(|p| p.key == key) {
                        p.sure = true
                    }
                    if self.turn.is_none() {
                        io.doubt(|p| p.sure)
                    }
                }
                _ => (),
            }
            return;
        }
        let p = &v["params"];
        if method == "account/rateLimits/updated" {
            let r = &p["rateLimits"];
            let full = |w: &&V| w["usedPercent"].as_f64().unwrap_or(0.) >= 100.;
            let one = [&r["primary"], &r["secondary"]];
            let pick = one.iter().find(|w| full(w)).unwrap_or(&one[0]);
            self.reset = pick["resetsAt"].as_u64().map(|s| s * 1000);
            return;
        }
        // 子 Agent 是另外的 thread，也会发同样的消息。它的话不要，只记它说完没有。
        if strv(p, "threadId") != io.session || io.session.is_empty() {
            let sub = strv(p, "threadId");
            let known = match method {
                "turn/started" => !sub.is_empty() && self.subs.insert(sub.into()),
                "turn/completed" | "thread/closed" => self.subs.remove(sub),
                _ => false,
            };
            if known {
                self.waiting(io)
            }
            return;
        }
        let item = &p["item"];
        match method {
            "turn/started" => {
                self.turn = p["turn"]["id"].as_str().map(String::from);
                io.rest = None;
            }
            "item/started" | "item/completed" => {
                let done = method == "item/completed";
                match strv(item, "type") {
                    "userMessage" => return io.accept(strv(item, "clientId")),
                    "agentMessage" if done => {
                        io.host.say(&spoken(item), item["delivery"] == "async")
                    }
                    "commandExecution" if done => {
                        self.open.remove(strv(item, "id"));
                    }
                    "commandExecution" => {
                        self.open.insert(strv(item, "id").into());
                    }
                    _ => (),
                }
                io.alive();
                // 这一段已经说完的话，等的是后台那几条命令。
                self.waiting(io)
            }
            "error" => {
                let f = self.judge(&p["error"]);
                if f == Fail::Auth {
                    io.fail = Some(f) // 它要重试近一分钟，不等了
                } else if p["willRetry"] == true && f == Fail::Network {
                    io.retry()
                }
            }
            "turn/completed" => {
                self.turn = None;
                io.tasks = self.open.len() + self.subs.len();
                let lead = self.lead.take();
                if p["turn"]["status"] == "failed" && !io.stopping {
                    io.fail = Some(self.judge(&p["turn"]["error"]))
                } else if !io.stopping {
                    // 正常说完了，开头那句就是收下了，不管它有没有回执。
                    if let Some(k) = lead {
                        io.accept(&k)
                    }
                    io.doubt(|p| p.sure)
                }
                io.rested();
                if io.fail.is_none() {
                    self.pump(io)
                }
            }
            _ => (),
        }
    }
    fn interrupt(&mut self, io: &mut Io) {
        if let Some(t) = self.turn.clone() {
            let p = json!({"threadId":io.session,"turnId":t});
            self.call(io, "turn/interrupt", p, "")
        }
    }
}

// ---------- 一轮 ----------
fn wait_ms(name: &str, normal: u64) -> Duration {
    let ms = is_test()
        .then(|| env::var(name).ok()?.parse().ok())
        .flatten();
    Duration::from_millis(ms.unwrap_or(normal))
}
pub fn run(s: Start, rx: &Receiver<Msg>, tx: &Sender<Msg>, host: &dyn Host) -> Result<End, Fail> {
    let mark = Uuid::new_v4().to_string();
    let mut talk: Box<dyn Talk> = if s.kind == "claude" {
        Box::new(Claude {
            look: s.look,
            model: s.model,
            effort: s.effort,
            resume: s.session.is_some(),
            session: s.session.unwrap_or_else(|| Uuid::new_v4().to_string()),
            reset: None,
            error: String::new(),
        })
    } else {
        Box::new(Codex {
            look: s.look,
            model: s.model,
            effort: s.effort,
            fast: s.fast,
            cwd: s.cwd.to_string_lossy().into_owned(),
            thread: s.session,
            ready: false,
            turn: None,
            starting: false,
            calls: HashMap::new(),
            next: 0,
            lead: None,
            open: HashSet::new(),
            subs: HashSet::new(),
            reset: None,
        })
    };
    let mut command = cli::command(&s.bin, &mark);
    command.args(talk.args());
    super::tools::connect(&mut command, s.kind, &s.token);
    let mut child = command
        .current_dir(&s.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| Fail::Crash)?;
    let Some(mut family) = Family::new(child.id(), &mark) else {
        let _ = child.wait();
        return Err(Fail::Crash);
    };
    // 先记下 pid 再递话。这样它动手之前，CuTable 重开时就已经认得它。记不下就不开始。
    if !host.family(&family) {
        family.end(&mut child, Duration::from_secs(1));
        return Err(Fail::Disk);
    }
    let mut stdin = child.stdin.take().unwrap();
    let (pipe, lines) = channel::<String>();
    thread::spawn(move || {
        for l in lines {
            if stdin.write_all(l.as_bytes()).is_err() {
                break;
            }
        }
    });
    let out = child.stdout.take().unwrap();
    let feed = tx.clone();
    static SERIAL: AtomicU64 = AtomicU64::new(1);
    let me = SERIAL.fetch_add(1, Ordering::Relaxed);
    thread::spawn(move || {
        for line in io::BufReader::new(out).split(b'\n').map_while(Result::ok) {
            let line = if !s.token.is_empty()
                && line
                    .windows(s.token.len())
                    .any(|s1| s1 == s.token.as_bytes())
            {
                String::from_utf8_lossy(&line)
                    .replace(&s.token, "[已隐藏]")
                    .into_bytes()
            } else {
                line
            };
            if let Ok(v) = serde_json::from_slice::<V>(&line) {
                let _ = feed.send(Msg::Line(me, v));
            }
        }
        let _ = feed.send(Msg::Eof(me));
    });
    let mut io = Io {
        host,
        pipe: Some(pipe),
        pending: vec![],
        unsure: vec![],
        session: String::new(),
        tasks: 0,
        rest: None,
        offline: None,
        fail: None,
        used: false,
        stopping: false,
    };
    let add = |io: &mut Io, w: Word| {
        io.pending.push(Pending {
            key: w.key,
            text: w.text,
            images: w.images,
            wire: String::new(),
            sent: false,
            sure: false,
            at: Instant::now(),
        })
    };
    for m in s.first {
        add(&mut io, m)
    }
    talk.hello(&mut io);

    let offline = wait_ms("DESK_CHAT_OFFLINE", 60_000);
    let grace = wait_ms("DESK_CHAT_GRACE", 1500);
    let quiet = wait_ms("DESK_CHAT_QUIET", 120_000);
    let (mut looked, mut heard) = (Instant::now(), Instant::now());
    let (mut stop, mut eof) = (None::<Instant>, false);
    let (mut gone, mut fresh) = (false, (Instant::now(), false));
    let (mut spent, mut seen) = (Instant::now(), Instant::now());
    family.worked();
    let end = loop {
        match rx.recv_timeout(Duration::from_millis(100)) {
            Ok(Msg::Line(n, _) | Msg::Eof(n)) if n != me => (),
            Ok(Msg::Line(_, v)) => {
                heard = Instant::now();
                talk.line(&mut io, &v)
            }
            Ok(Msg::Eof(_)) => eof = true,
            Ok(Msg::Say(word)) => {
                add(&mut io, word);
                if stop.is_none() {
                    talk.pump(&mut io)
                }
            }
            Ok(Msg::Stop) if stop.is_none() => {
                // 还没动手，或者话说完了只剩后台的活：没什么可中断的，直接停。
                if io.rest.is_some() || !io.used {
                    break Ok(End::Stopped);
                }
                stop = Some(Instant::now());
                io.stopping = true;
                io.rest = None;
                talk.interrupt(&mut io)
            }
            Ok(Msg::Stop) | Err(RecvTimeoutError::Timeout) => (),
            Err(RecvTimeoutError::Disconnected) => break Err(Fail::Crash),
        }
        if looked.elapsed() > Duration::from_millis(700) {
            looked = Instant::now();
            if family.look() {
                host.family(&family);
            }
            // 它有动静就看一眼，在睡就隔久一点。
            let since = seen.elapsed();
            if since > Duration::from_secs(30) || since > Duration::from_secs(2) && heard > seen {
                seen = Instant::now();
                host.saved()
            }
            // 在渲染就会一直用 CPU，也算有动静。闲着的 CLI 和没人看的预览用不到 1%。
            if spent.elapsed() > quiet / 12 {
                if family.worked() > spent.elapsed().mul_f64(0.03) {
                    heard = Instant::now()
                }
                spent = Instant::now()
            }
            // 它带起来的进程可能还占着输出，等不到结尾，所以也看一眼它自己还在不在。
            eof |= gone;
            gone = child.try_wait().ok().flatten().is_some();
        }
        if let Some(t) = stop {
            // 按协议中断，3 秒没动静就不等了。
            if io.rest.is_some() || eof || t.elapsed() > Duration::from_secs(3) {
                break Ok(End::Stopped);
            }
            continue;
        }
        if let Some(f) = io.fail {
            break Err(f);
        }
        if eof {
            let done = io.rest.is_some() && io.tasks == 0;
            break if done { Ok(End::Done) } else { Err(Fail::Crash) };
        }
        if io.offline.is_some_and(|t| t.elapsed() > offline) {
            break Err(Fail::Network);
        }
        if io.pending.is_empty() && !io.used {
            break Ok(End::Done); // 一句都没递成，没什么可等的
        }
        if let Some(t) = io.rest {
            // 说完一阵子了还没回执的，不等了。
            if t.elapsed() > grace * 7 && io.offline.is_none() {
                io.doubt(|p| p.at.elapsed() > grace * 7)
            }
            // 后台还有活就等着。有的活不会自己结束（比如开着预览），太久没动静就算完。
            let still = heard.elapsed();
            if still > quiet && fresh.0.elapsed() > quiet / 2 {
                fresh = (Instant::now(), host.fresh())
            }
            let ready = io.tasks == 0 && t.elapsed() >= grace
                || still > quiet && fresh.1
                || still > quiet * 15;
            if ready && io.pending.is_empty() && host.close() {
                break Ok(End::Done);
            }
        }
    };
    host.revoke();
    // 话已经说完：关掉 stdin 让它自己退。
    io.pipe = None;
    if end == Ok(End::Done) {
        let begin = Instant::now();
        while begin.elapsed() < Duration::from_secs(10) {
            family.look();
            if child.try_wait().ok().flatten().is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(30))
        }
    }
    // 不管怎么结束，留下的都停掉，再放开这一章。停不干净就留着记录，下次先停它。
    family.look();
    host.family(&family);
    if family.end(&mut child, Duration::from_secs(3)) {
        host.clear()
    }
    if end == Ok(End::Done) {
        io.doubt(|_| true)
    }
    end
}

#[cfg(test)]
mod tests {
    use super::*;
    fn claude(error: &str, reset: Option<u64>) -> Claude {
        Claude {
            look: false,
            model: "haiku".into(),
            effort: String::new(),
            resume: false,
            session: "s".into(),
            reset,
            error: error.into(),
        }
    }
    fn codex() -> Codex {
        Codex {
            look: false,
            model: String::new(),
            effort: String::new(),
            fast: None,
            cwd: String::new(),
            thread: None,
            ready: false,
            turn: None,
            starting: false,
            calls: HashMap::new(),
            next: 0,
            lead: None,
            open: HashSet::new(),
            subs: HashSet::new(),
            reset: Some(9),
        }
    }

    #[test]
    fn only_ultra_keeps_its_own_agents() {
        for (effort, off) in [("", true), ("high", true), ("persistent", true), ("ultra", false)] {
            let mut c = codex();
            c.effort = effort.into();
            let args = c.args().join(" ");
            assert!(args.starts_with("app-server"));
            assert_eq!(args.contains("features.multi_agent=false"), off, "{effort}");
            assert_eq!(args.contains("features.multi_agent_v2=false"), off, "{effort}");
        }
    }

    #[test]
    fn network_and_command_timeouts_are_different() {
        let c = codex();
        let failure =
            |message: &str| c.judge(&json!({"codexErrorInfo":"other", "message":message}));
        assert_eq!(
            failure("workspace routing discovery timed out"),
            Fail::Network
        );
        assert_eq!(failure("Connection Timeout"), Fail::Network);
        assert_eq!(
            c.judge(&json!({"message":"Reconnecting...", "additionalDetails":"request timed out"})),
            Fail::Network
        );
        assert_eq!(failure("command timed out after 30000 ms"), Fail::Other);
        assert_eq!(
            failure("shell command timeout: curl https://example.test"),
            Fail::Other
        );
        assert_eq!(failure("timeout"), Fail::Other);
        let a = claude("", None);
        assert_eq!(
            a.judge(&json!({"result":"API Error: Request timed out"})),
            Fail::Network
        );
        assert_eq!(a.judge(&json!({"result":"command timeout"})), Fail::Other);
    }

    // 这些都是录下来的，或者 Codex 接口里写明的。
    #[test]
    fn tells_failures_apart() {
        let j = |error: &str, v: V| claude(error, Some(7)).judge(&v);
        let login = json!({"result":"Not logged in · Please run /login","api_error_status":null});
        assert_eq!(j("authentication_failed", login.clone()), Fail::Auth);
        assert_eq!(j("", login), Fail::Auth);
        assert_eq!(j("", json!({"api_error_status":401})), Fail::Auth);
        assert_eq!(
            j("", json!({"result":"You've hit your limit · resets 5pm"})),
            Fail::Quota(Some(7))
        );
        assert_eq!(j("rate_limit", json!({})), Fail::Quota(Some(7)));
        assert_eq!(
            j("", json!({"result":"API Error: Unable to connect to API"})),
            Fail::Network
        );
        assert_eq!(j("", json!({"api_error_status":529})), Fail::Busy);
        assert_eq!(j("", json!({"result":"别的"})), Fail::Other);
        let c = codex();
        let j = |i: V| c.judge(&json!({"codexErrorInfo":i}));
        assert_eq!(j(json!("usageLimitExceeded")), Fail::Quota(Some(9)));
        assert_eq!(j(json!("projectSpendLimitExceeded")), Fail::Quota(Some(9)));
        assert_eq!(j(json!("unauthorized")), Fail::Auth);
        assert_eq!(
            j(json!({"responseStreamDisconnected":{"httpStatusCode":401}})),
            Fail::Auth
        );
        assert_eq!(
            j(json!({"responseStreamDisconnected":{"httpStatusCode":null}})),
            Fail::Network
        );
        assert_eq!(
            j(json!({"httpConnectionFailed":{"httpStatusCode":503}})),
            Fail::Busy
        );
        assert_eq!(j(json!("contextWindowExceeded")), Fail::Long);
        assert_eq!(j(V::Null), Fail::Other);
    }
}
