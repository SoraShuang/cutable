// 工具的权限来自这一轮，不接受请求里指定视频、目录、父对话或进程参数。
use super::*;
use axum::response::IntoResponse;

static CONFIG: OnceLock<(u16, Arc<setup::Setup>)> = OnceLock::new();
pub(super) fn configure(port: u16, setup: Arc<setup::Setup>) {
    let _ = CONFIG.set((port, setup));
}
pub(super) fn context(d: &Arc<Desk>, p: &Place) -> Res<V> {
    let dirs = CONFIG
        .get()
        .map(|(_, s)| s.handoff_tools().0)
        .unwrap_or_default();
    brief::context(d, &p.id, p.unit(), &dirs)
}

pub(super) fn connect(c: &mut std::process::Command, kind: &str, token: &str) {
    for k in ["NO_PROXY", "no_proxy"] {
        let old = c
            .get_envs()
            .find(|(n, _)| *n == k)
            .and_then(|(_, v)| v)
            .map(|v| v.to_owned())
            .or_else(|| env::var_os(k))
            .unwrap_or_default();
        let mut entries: Vec<_> = old
            .to_string_lossy()
            .split(',')
            .filter(|v| !v.is_empty())
            .map(String::from)
            .collect();
        for host in ["127.0.0.1", "localhost"] {
            if !entries.iter().any(|n| n == host) {
                entries.push(host.into());
            }
        }
        c.env(k, entries.join(","));
    }
    if token.is_empty() {
        return;
    }
    let url = format!("http://127.0.0.1:{}/agent/mcp", CONFIG.get().unwrap().0);
    c.env("CUTABLE_TOKEN", token);
    if kind == "claude" {
        let config = json!({"mcpServers":{"cutable":{"type":"http","url":url,"alwaysLoad":true,"headers":{"Authorization":"Bearer ${CUTABLE_TOKEN}"}}}});
        c.arg("--mcp-config").arg(config.to_string());
    } else {
        c.args([
            "-c",
            &format!("mcp_servers.cutable.url=\"{url}\""),
            "-c",
            "mcp_servers.cutable.bearer_token_env_var=\"CUTABLE_TOKEN\"",
        ]);
    }
}

pub struct Permit {
    pub(super) key: Key,
    pub(super) round: Arc<Round>,
    digest: String,
    token: String,
}
impl Permit {
    pub(super) fn check(&self, st: &State) -> Res<()> {
        let r = &self.round;
        if stopping()
            || r.stop.load(Ordering::Acquire)
            || r.closed.load(Ordering::Acquire)
            || !st.rounds.get(&self.key).is_some_and(|x| Arc::ptr_eq(x, r))
            || *r.token.lock().unwrap() != self.digest
        {
            return Err(denied());
        }
        Ok(())
    }
}
fn denied() -> ErrMsg {
    bad(403, "这一轮的口令无效")
}
pub fn permit(auth: &str) -> Res<Permit> {
    let token = auth
        .strip_prefix("Bearer ")
        .filter(|t| t.len() == 64)
        .ok_or_else(denied)?;
    let digest = hex_digest(token);
    let st = lock();
    let (key, r) = st
        .rounds
        .iter()
        .find(|(_, r)| *r.token.lock().unwrap() == digest)
        .ok_or_else(denied)?;
    let permit = Permit {
        key: key.clone(),
        round: r.clone(),
        digest,
        token: token.to_owned(),
    };
    permit.check(&st)?;
    Ok(permit)
}

const INSTRUCTIONS: &str = "用户让你叫别的 Agent 或模型帮忙，只用 call_agent，不用自带的子 Agent。用户要能看见它、直接跟它说话。";

// ---------- 编排文件夹 ----------
// 这一轮只有这两样，都改不了硬盘上的东西。
const SORTING: &str = "用 look_files 看，用 arrange_files 交方案。路径和复制都由 CuTable 管。";

fn sort_schema() -> V {
    let text = |s: &str| json!({"type":"string","description":s});
    let object = |p: V, must: &[&str]| json!({"type":"object","properties":p,"required":must});
    let files = text("编号，比如 \"1-12,15\"");
    let kind = json!({"type":"string","enum":["原片","素材","BGM","封面","稿子","工程"]});
    let chapter = text("章名。没分章、整支共用的不写");
    let list = |s: &str, item: V| json!({"type":"array","description":s,"items":item});
    let place = object(json!({"as":kind,"chapter":chapter}), &["as"]);
    json!({"tools":[
        {"name":"look_files", "description":"看文件夹里有什么。写 sheet 看第几张拼图，一张最多 20 格，每格写着编号；写 file 放大看一个。",
            "annotations":{"readOnlyHint":true}, "inputSchema":object(json!({"sheet":{"type":"integer"},"file":text("一个编号")}), &[])},
        {"name":"arrange_files", "description":"交方案，用户马上看得到。头一次每个编号都要说到，以后只写要改的。有一处不对，整张都不收。",
            "inputSchema":object(json!({
                "chapters":list("章名，照先后写，不带编号。不分章就不写。以后再写就是换次序、加章、去掉没写的章", text("章名")),
                "put":list("放哪", object(json!({"files":files,"as":kind,"chapter":chapter}), &["files","as"])),
                "skip":list("不带", object(json!({"files":files,"why":text("为什么，不超过 10 个字")}), &["files","why"])),
                "ask":list("拿不准的，最多 30 个", object(json!({"files":files,"options":list("一到三个能放的地方，「不带」会自动加上", place)}), &["files","options"])),
                "private":text("有密钥、账号、私人聊天的编号，照样要写放哪"),
                "rename":list("给章改名", object(json!({"from":chapter,"to":chapter}), &["from","to"])),
                "merge":list("把一章合进另一章", object(json!({"from":chapter,"into":chapter}), &["from","into"]))
            }), &[])}
    ]})
}
fn sort(p: &Permit, x: &Arc<folders::Draft>, name: &str, args: &V) -> Res<Vec<V>> {
    match name {
        "look_files" => {
            let seen = x.view(args)?;
            for step in [steps::saw(&seen.saw, false), steps::saw(&seen.heard, true)].into_iter().flatten() {
                steps::record(&p.key, &p.round, step)
            }
            let images = seen.images.iter();
            let images = images.map(|i| json!({"type":"image","data":pics::base64(i),"mimeType":"image/jpeg"}));
            Ok([json!({"type":"text","text":seen.text})].into_iter().chain(images).collect())
        }
        "arrange_files" => {
            // 用户再说一句，才重新数交了几次。
            let said = {
                let mut st = lock();
                p.check(&st)?;
                let mut all = room(&mut st, &p.key)?["msgs"].as_array().into_iter().flatten();
                all.rfind(|m| m["kind"] == "me").map_or(String::new(), |m| strv(m, "key").into())
            };
            Ok(vec![json!({"type":"text","text":x.submit(args, &said)?})])
        }
        _ => Err(bad(400, "这条对话不能用这个工具")),
    }
}

fn schema(main: bool) -> V {
    let dir = if main { "视频文件夹下" } else { "这一章" };
    let description = format!("{INSTRUCTIONS}帮手只往{dir}的 素材/ 放新文件，不要让它写进剪辑工程。要用的话，你自己从素材里拿。默认叫另一家。马上返回，做完会发消息给你，不要等。");
    let mut props = json!({"agent":{"type":"string","enum":["claude","codex"]},"model":{"type":"string","description":"例如 opus 或 gpt-6.3-astra"},"effort":{"type":"string","description":"用户没说强度就别填。只有用户最近一次发言点名 Persistent 才可以填 persistent。"}});
    let mut helper = props.clone();
    helper["name"] = json!({"type":"string","description":"帮手的简短名字"});
    helper["task"] = json!({"type":"string","description":"任务，用你回用户的那种语言写"});
    let mut list = vec![
        json!({"name":"call_agent","description":description,"inputSchema":{"type":"object","properties":helper,"required":["name","task"]}}),
    ];
    if main {
        props["chapter"] =
            json!({"type":["string","integer"],"description":"chapters 返回的章节名或章号"});
        props["words"] = json!({"type":"string","description":"原样交给这一章的要求，用你回用户的那种语言写"});
        list.push(json!({"name":"cut_chapter","description":"派给某一章。正在剪时当插话，跟着当前 Agent。只有用户明说才传 effort=persistent。做完会发消息给你，不用等。","inputSchema":{"type":"object","properties":props,"required":["chapter","words"]}}));
        list.push(json!({"name":"chapters","description":"查这支视频当前的章节、进度、版本、成片和剪辑回报路径。","inputSchema":{"type":"object","properties":{}}}));
    }
    json!({"tools":list})
}

pub fn mcp(p: Permit, b: V) -> Res<Response> {
    p.check(&lock())?;
    if b.get("id").is_none() {
        return Ok(StatusCode::ACCEPTED.into_response());
    }
    let mut response = json!({"jsonrpc":"2.0","id":b["id"]});
    let main = p.round.place.kind() == "main";
    let folder = p.round.folder.as_ref();
    let params = &b["params"];
    let result = match strv(&b, "method") {
        "initialize" => {
            json!({"protocolVersion":params["protocolVersion"],"capabilities":{"tools":{}},"instructions":if folder.is_some(){SORTING}else{INSTRUCTIONS},"serverInfo":{"name":"cutable","version":"1"}})
        }
        "ping" => json!({}),
        "tools/list" if folder.is_some() => sort_schema(),
        "tools/list" => schema(main),
        "tools/call" => {
            let args = &params["arguments"];
            // CLI 意外把环境变量带进工具参数时，不能再转述或存档。
            let secret = args.to_string().contains(&p.token);
            let result = if secret {
                Err(denied())
            } else if let Some(x) = folder {
                sort(&p, x, strv(params, "name"), args)
            } else {
                call(&p, strv(params, "name"), args).map(|s| vec![json!({"type":"text","text":s})])
            };
            let failed = result.is_err();
            let content = result.unwrap_or_else(|e| vec![json!({"type":"text","text":e.msg})]);
            json!({"content":content,"isError":failed})
        }
        _ => {
            response["error"] = json!({"code":-32601,"message":"没有这个方法"});
            return Ok(json_response(response));
        }
    };
    response["result"] = result;
    Ok(json_response(response))
}

fn chapters(p: &Permit) -> Res<Vec<V>> {
    let d = &p.round.desk;
    let here = &p.round.place;
    let _view = chapters::view(d)?;
    let q = Q::from([("id".into(), here.id.clone())]);
    let data = archive::api(d, "GET", "/api/video", &q, &V::Null)?;
    if !here.current() || d.root.join(strv(&data, "folder")) != here.dir {
        return Err(bad(409, "视频目录已变化"));
    }
    let mut list = vec![];
    let mut st = lock();
    p.check(&st)?;
    let book = book(&mut st, &p.key.0)?;
    for c in data["chapters"].as_array().into_iter().flatten() {
        let dir = d.root.join(strv(c, "path"));
        let Some(id) = ino(&dir) else { continue };
        let r = chats(book)
            .find(|r| r["kind"] == "chapter" && r["video"] == here.video && r["chapter"] == id)
            .unwrap_or(&V::Null);
        let mut row = tree::status(book, r);
        let project = c["projects"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|pr| pr["path"] == c["use"])
            .unwrap_or(&V::Null);
        row["unit"] = c["name"].clone();
        row["dir"] = json!(dir);
        row["version"] = project["version"].clone();
        row["final"] = json!(project["final"]["path"].as_str().map(|f| d.root.join(f)));
        let report = dir.join("剪辑回报.md");
        let other = d.root.join(strv(project, "path")).join("剪辑回报.md");
        row["report"] = json!(
            if !report.is_file() && !project.is_null() && other.is_file() {
                other
            } else {
                report
            }
        );
        if row["state"].is_null() {
            row["state"] = c["state"].clone();
        }
        list.push(row);
    }
    Ok(list)
}
fn chapter_name(list: &[V], want: &V) -> Res<String> {
    let all: Vec<_> = list.iter().map(|c| strv(c, "unit")).collect();
    let raw = want
        .as_str()
        .map(String::from)
        .unwrap_or_else(|| want.to_string());
    let name = raw.trim();
    if all.contains(&name) {
        return Ok(name.into());
    }
    let number = name
        .trim_start_matches('第')
        .trim_end_matches('章')
        .trim()
        .parse::<u64>()
        .ok();
    let found: Vec<_> = all
        .iter()
        .filter(|n| {
            let Some((num, title)) = n.split_once(['-', '_', '.', ' ']) else {
                return false;
            };
            (!name.is_empty() && name == title.trim())
                || (number.is_some() && num.parse::<u64>().ok() == number)
        })
        .collect();
    if let [n] = found.as_slice() {
        return Ok(n.to_string());
    }
    Err(bad(
        400,
        format!("没对上章节，请用完整章名：{}", all.join("、")),
    ))
}
fn call(p: &Permit, name: &str, args: &V) -> Res<String> {
    let r = &p.round;
    let d = &r.desk;
    let main = r.place.kind() == "main";
    d.verify()?;
    if main && name == "chapters" {
        return Ok(json!(chapters(p)?).to_string());
    }
    if args["effort"] == cli::LONG {
        let mut st = lock();
        p.check(&st)?;
        let c = room(&mut st, &p.key)?;
        // 自动回报会另开一轮，只有用户再次开口才更新强度要求。
        let explicit = c["msgs"]
            .as_array()
            .into_iter()
            .flatten()
            .rfind(|m| m["kind"] == "me" && m["by"].is_null() && m["status"] == "sent")
            .is_some_and(|m| {
                let s = strv(&m["show"], "text").to_ascii_lowercase();
                s.contains("persistent")
                    || s.contains("持久")
                    || s.contains("持续模式")
                    || s.contains("持续档")
            });
        if !explicit {
            return Err(bad(
                400,
                "Persistent 要用户自己选，最近一次发言没有点名。用户没说强度就别填。",
            ));
        }
    }
    let required = |k: &str, max| {
        text_of(&args[k], max)
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| bad(400, format!("请检查 {k}")))
    };
    let (target, text) = match name {
        "call_agent" => {
            required("name", 240)?;
            let mut target = r.place.clone();
            target.selector = Uuid::new_v4().to_string();
            (target, required("task", 100_000)?)
        }
        "cut_chapter" if main => {
            let unit = chapter_name(&chapters(p)?, &args["chapter"])?;
            let target = place(d, &r.place.id, &unit)?;
            if target.video != r.video {
                return Err(bad(409, "视频目录变了"));
            }
            (target, required("words", 100_000)?)
        }
        _ => return Err(bad(400, "这条对话不能用这个工具")),
    };
    let b = json!({"requestId":Uuid::new_v4(),"show":{"text":text},"name":args["name"],"agent":args["agent"],"model":args["model"],"effort":args["effort"]});
    let out = deliver(d, &target, &b, Source::Tool(p))?;
    let agent = strv(&out, "agent");
    let reply = if out["live"] == true {
        format!("这一章正在剪，已把插话递给正在用的 {agent}。")
    } else {
        format!("已交给 {agent}。")
    };
    Ok(format!("{reply}做完会通知你，不用等，可以先收尾。"))
}

pub(super) fn lead(agents: &[V]) -> V {
    let available = agents.iter().filter(|a| a["st"] == "ready").flat_map(|a| {
        a["models"]
            .as_array()
            .into_iter()
            .flatten()
            .map(move |m| (a, m))
    });
    available
        .min_by_key(|(a, m)| match (strv(a, "id"), strv(m, "id")) {
            ("claude", "claude-opus-5-6" | "opus") => 0,
            ("codex", "gpt-6.3-astra") => 1,
            _ => 2,
        })
        .map(|(a, m)| json!({"agent":a["id"],"model":m["id"]}))
        .unwrap_or_default()
}

pub(super) fn choose(
    st: &State,
    p: &Place,
    b: &V,
    prev: &V,
    source: &Source,
    live: Option<&Arc<Round>>,
) -> Res<V> {
    if let Some(r) = live {
        if matches!(source, Source::Page)
            && (b["agent"].is_string() && b["agent"] != r.agent
                || b["model"].is_string() && b["model"] != r.model)
        {
            return Err(bad(409, "正在剪，先停下再换 Agent"));
        }
        return Ok(json!({"agent":prev["agent"],"model":prev["model"],"effort":prev["effort"]}));
    }
    if matches!(source, Source::Wake(..) | Source::Placed(_)) || p.kind() == "helper" && !prev.is_null() {
        if p.kind() == "helper"
            && (b["agent"].is_string() && b["agent"] != prev["agent"]
                || b["model"].is_string() && b["model"] != prev["model"])
        {
            return Err(bad(409, "帮手不能换 Agent 或模型"));
        }
        return Ok(json!({"agent":prev["agent"],"model":prev["model"],"effort":prev["effort"]}));
    }
    if matches!(source, Source::Page) && p.kind() == "chapter" {
        return Ok(json!({"agent":b["agent"],"model":b["model"],"effort":b["effort"]}));
    }
    let mut model = strv(b, "model");
    if model == "claude-opus-5-6"
        && st.link.agents.get("claude").is_some_and(|a| {
            a.models
                .as_array()
                .into_iter()
                .flatten()
                .any(|m| m["id"] == "opus")
        })
    {
        model = "opus";
    }
    let mut agent = strv(b, "agent");
    let mut effort = strv(b, "effort");
    let implicit = agent.is_empty() && model.is_empty();
    let lead = link_view(st)["lead"].clone();
    let default = match source {
        Source::Tool(caller) if p.kind() == "helper" => {
            let other = if caller.round.agent == "claude" {
                "codex"
            } else {
                "claude"
            };
            if implicit {
                agent = if st.link.agents.get(other).is_some_and(|a| a.st == "ready") {
                    other
                } else {
                    caller.round.agent
                };
            }
            &V::Null
        }
        _ if !prev.is_null() => prev,
        _ if p.kind() == "chapter" && st.link.last.is_object() => &st.link.last,
        _ => &lead,
    };
    if implicit && agent.is_empty() {
        agent = strv(default, "agent");
        model = strv(default, "model");
        if effort.is_empty() && strv(default, "effort") != cli::LONG {
            effort = strv(default, "effort");
        }
    }
    if agent.is_empty() && !model.is_empty() {
        agent = cli::KINDS
            .into_iter()
            .find(|k| {
                st.link.agents.get(k).is_some_and(|a| {
                    a.models
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|m| m["id"] == model)
                })
            })
            .ok_or_else(|| bad(400, "没有这个模型"))?;
    }
    if model.is_empty() {
        let a = st
            .link
            .agents
            .get(agent)
            .filter(|a| a.st == "ready")
            .ok_or_else(|| bad(409, "这个 Agent 现在用不了"))?;
        model = a
            .models
            .as_array()
            .into_iter()
            .flatten()
            .map(|m| strv(m, "id"))
            .min_by_key(|m| !matches!(*m, "opus" | "gpt-6.3-astra"))
            .ok_or_else(|| bad(400, "没有这个模型"))?;
    }
    Ok(json!({"agent":agent,"model":model,"effort":effort}))
}
