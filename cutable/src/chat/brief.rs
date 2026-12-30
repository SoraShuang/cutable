// 页面没开着时也能派活。章节交接和 index.html、chat.js 用同样的文字。
use super::*;
use std::sync::LazyLock;

const NOTE_RULE: &str = "存版时 --prompt 和说明里只写一句总结，不要放上面的评论原文。评论只留在这台电脑上，存进版本的文字上传时会一起带走。";

// 写了字就跟着那些字的语言走。只点按钮、只贴图时，页面会在 show 里带上界面语言。
fn tongue(lang: &str) -> Option<&'static str> {
    match lang {
        "zh" => Some("用中文回，命令的说明也用中文。"),
        "en" => Some("用英文回，命令的说明也用英文。"),
        "other" => Some("我这次写的不是中文，就别用中文回。我写的是什么语言，你就用什么语言回，命令的说明也一样。"),
        _ => None,
    }
}
// 自动回报只要结果。仅调整回复要求，保留历史和用户原话。
pub(super) fn reply(wake: bool, lang: &str) -> String {
    let tongue = tongue(lang).unwrap_or("我最近写的话是什么语言，你就用什么语言回，命令的说明也一样。CuTable 写的这些提示不算。");
    let first = if wake { "" } else { "收到后先用一句话应一声。" };
    format!("回复要求：{tongue}用平常的文字，不用 Markdown。{first}改完只用一两句说结果，不列步骤，不写路径，不加 v2 规定的英文结尾。存版、上传没成的，说一句。没改成的、改得跟要求不一样的，必须讲。拿不准的先问我。")
}
// 这次该用哪种语言回，和 chat.js 的 tongueOf 一样。带着界面语言就照它，不然看写的字是不是中文。
pub(super) fn lang_of(show: &V) -> &str {
    let lang = strv(show, "lang");
    if !lang.is_empty() {
        return lang;
    }
    let notes = show["notes"].as_array().map_or(&[][..], |n| n);
    let text = strv(show, "text");
    let stock = !notes.is_empty()
        && (matches!(text, "剪这一章" | "继续" | "接着剪")
            || text == format!("改这 {} 条", notes.len()));
    let mine = notes.iter().map(|n| strv(n, "text"));
    let mine: Vec<_> = mine.chain((!stock).then_some(text)).collect();
    static ALL: LazyLock<[Regex; 4]> = LazyLock::new(|| {
        [r"\p{Han}", r"[\p{Hiragana}\p{Katakana}]", r"\p{Latin}+", r"\p{L}+"]
            .map(|re| Regex::new(re).unwrap())
    });
    let [han, kana, latin, words] =
        ALL.each_ref().map(|re| mine.iter().map(|s| re.find_iter(s).count()).sum::<usize>());
    if han > 0 && kana == 0 && han >= latin {
        "zh"
    } else if han + kana > 0 || words >= if words::english() { 1 } else { 3 } {
        "other"
    } else {
        ""
    }
}
// 最近一次发话用的语言。
pub(super) fn last_lang(room: &V) -> &str {
    let mut all = room["msgs"].as_array().into_iter().flatten();
    all.rfind(|m| m["kind"] == "me" && m["hide"] != true && m["status"] != "failed")
        .map_or("", |m| lang_of(&m["show"]))
}

// 素材库里放了《剪辑标准》才让 Agent 去读，别人的电脑上没有这一份。
pub(super) fn skill(root: &Path) -> Option<PathBuf> {
    let skill = root.join("剪辑标准/SKILL.md");
    skill
        .canonicalize()
        .ok()
        .filter(|p| p == &skill && p.is_file())
}

pub(super) fn context(d: &Arc<Desk>, id: &str, unit: &str, dirs: &[PathBuf]) -> Res<V> {
    let q = Q::from([("id".into(), id.into()), ("unit".into(), unit.into())]);
    let mut info = archive::api(d, "GET", "/api/raw", &q, &V::Null)?;
    info["skillPath"] = json!(skill(&d.root));
    info["toolDirs"] = json!(dirs);
    Ok(info)
}

fn note(n: &V) -> String {
    let t = n["at"].as_f64().unwrap_or_default();
    let file = strv(n, "file");
    let gap = if file.is_empty() { "" } else { "  " };
    format!(
        "  {file}{gap}{:.0}:{:02}  {}",
        (t / 60.).floor(),
        (t % 60.).floor() as i64,
        strv(n, "text").replace('\n', "\n    ")
    )
}

fn project(ctx: &V) -> String {
    let mut s = format!(
        "工程 {}/，当前分支 {}",
        strv(ctx, "project"),
        strv(ctx, "branch")
    );
    if let Some(v) = ctx["version"].as_str().filter(|v| !v.is_empty()) {
        s.push_str(&format!("，最新已存 {}", v.to_uppercase()));
    }
    s + "。"
}

fn whole(ctx: &V) -> String {
    let dir = strv(ctx, "dir");
    let skill = strv(ctx, "skillPath");
    let dirs = ctx["toolDirs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_str)
        .collect::<Vec<_>>()
        .join(":");
    let dirs = if dirs.is_empty() {
        "~/.local/bin:/opt/homebrew/bin:/usr/local/bin"
    } else {
        &dirs
    };
    let mut lines = vec![
        if skill.is_empty() {
            "你是剪辑对话。先读 v2，找不到 v2 就运行 v2 guide。".into()
        } else {
            format!("你是剪辑对话。先读 jianji 和 v2，按 jianji 第三节做。找不到 jianji 就读 {skill}，找不到 v2 就运行 v2 guide。")
        },
        format!("本次命令先把 {dirs} 加进 PATH，以便找到工具。"),
        format!("这次剪 {dir}/"),
    ];
    // 与页面的 String.trim 对齐，去掉 BOM，保留 U+0085。
    let brief = strv(ctx, "brief")
        .trim_matches(|c: char| c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}'));
    if !brief.is_empty() {
        lines.push(brief.into())
    }
    for path in ctx["md"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(V::as_str)
    {
        lines.push(format!("先读参考稿 {path}"));
    }
    lines.push(format!("原片 {dir}/原片/"));
    if strv(ctx, "branch").is_empty() {
        lines.push(format!("新建工程 {}/", strv(ctx, "project")));
    } else {
        lines.push(format!("沿用{}", project(ctx)));
        lines.push("从现有剪辑接着改，已满足的原片要求不用重做。不要新建工程或恢复旧版。".into());
    }
    let mut notes: Vec<_> = ctx["notes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|n| n["missing"] != true)
        .collect();
    if !notes.is_empty() {
        let at = |n: &V| n["at"].as_f64().unwrap_or_default();
        notes.sort_by(|a, b| {
            cmp(strv(a, "file"), strv(b, "file")).then_with(|| at(a).total_cmp(&at(b)))
        });
        lines.push(format!("原片评论 {dir}/.raw-comments.json"));
        lines.extend(notes.iter().map(|n| note(n)));
        lines.push("时间从各自原片开头算，原片只读，不把这些评论传给 --resolves。".into());
    }
    lines.push("可以请子 Agent 只读分析。只有主 Agent 能改剪辑、渲染和存版本。".into());
    lines.push("每次完整渲完，先用 v2 save 存一版，检查通过再给我看。".into());
    if !notes.is_empty() {
        lines.push(NOTE_RULE.into())
    }
    lines.join("\n")
}

fn name(agent: &str) -> &'static str {
    match agent {
        "claude" => "Claude",
        "codex" => "Codex",
        _ => "Agent",
    }
}

fn talked(room: &V) -> Vec<&V> {
    let mut all: Vec<_> = room["msgs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| m["hide"] != true && m["status"] != "failed")
        .filter(|m| matches!(strv(m, "kind"), "me" | "agent" | "version"))
        .collect();
    all.sort_by_key(|m| m["at"].as_u64());
    all
}

pub(super) fn plain(show: &V) -> String {
    let mut s = strv(show, "text").to_owned();
    for n in show["notes"].as_array().into_iter().flatten() {
        s.push('\n');
        s.push_str(&note(n));
    }
    for image in show["images"].as_array().into_iter().flatten() {
        if let Some(path) = image["path"].as_str() {
            s.push_str(&format!("\n  贴的图「{path}」"));
        }
    }
    s
}

fn line(m: &V) -> String {
    match strv(m, "kind") {
        "me" => format!("我：{}", plain(&m["show"])),
        "version" => format!("（存了 {}）", strv(m, "v").to_uppercase()),
        _ => format!("{}：{}", name(strv(m, "agent")), strv(m, "text")),
    }
}

pub(super) fn log_path(file: &Path, room: &V) -> PathBuf {
    file.with_file_name(format!("chat-{}.txt", hex_digest(strv(room, "id"))))
}
// 路径只在转述时现算，记录里仍然只存图的编号和宽高。
pub(super) fn history<'a>(file: &Path, room: &'a V) -> std::borrow::Cow<'a, V> {
    let mut result = std::borrow::Cow::Borrowed(room);
    let dir = pics::dir_of(file, room);
    for (i, m) in room["msgs"].as_array().into_iter().flatten().enumerate() {
        if pics::of(&m["show"]).any(|img| img["id"].is_string()) {
            result.to_mut()["msgs"][i]["show"] = pics::shown(&dir, &m["show"]);
        }
    }
    result
}
pub(super) fn log(file: &Path, room: &V) -> Res<String> {
    let history = history(file, room);
    let all = talked(&history);
    if all.is_empty() || strv(room, "id").is_empty() {
        return Ok(String::new());
    }
    // 不把从磁盘读到的 id 直接当作路径。
    let path = log_path(file, room);
    let text = all.into_iter().map(line).collect::<Vec<_>>().join("\n");
    let mut bytes = vec![];
    let same = regular(&path).is_ok_and(|mut f| {
        f.metadata().is_ok_and(|m| m.len() == text.len() as u64)
            && f.read_to_end(&mut bytes).is_ok()
            && bytes == text.as_bytes()
    });
    if !same {
        save_bytes(&path, text.as_bytes())?;
    }
    Ok(path.to_string_lossy().into_owned())
}

// 换回来时，只转述这个 Agent 上次发言之后的内容。
fn after<'a>(all: &'a [&'a V], pred: impl Fn(&&V) -> bool) -> &'a [&'a V] {
    &all[all.iter().rposition(pred).map_or(0, |i| i + 1)..]
}

fn quote(room: &V, agent: &str, known: bool, log: &str) -> String {
    let all = talked(room);
    let mut rest = all.as_slice();
    let was = strv(room, "agent");
    if known {
        rest = after(rest, |m| m["kind"] == "agent" && m["agent"] == agent);
        while rest.first().is_some_and(|m| m["kind"] == "version") {
            rest = &rest[1..]
        }
        let tail = after(rest, |m| m["kind"] == "agent");
        if was == agent && (tail.len() == rest.len() || tail.iter().any(|m| m["kind"] == "me")) {
            return String::new();
        }
    }
    if rest.is_empty() {
        return String::new();
    }
    let list = &rest[rest.len().saturating_sub(20)..];
    let mut names = vec![];
    for m in list.iter().filter(|m| m["kind"] == "agent") {
        let who = name(strv(m, "agent"));
        if !names.contains(&who) {
            names.push(who)
        }
    }
    if names.is_empty() {
        names.push(name(was))
    }
    let who = names.join("、");
    let title = if room["kind"] == "main" {
        format!("这支视频前面是 {who} 在负责，下面是当时的对话：")
    } else if known {
        format!("这一章中间换给 {who} 剪过，下面是当时的对话，做完的已经在工程里：")
    } else {
        format!("这一章前面是 {who} 剪的，下面是当时的对话，做完的已经在工程里：")
    };
    let mut lines = vec![title];
    lines.extend(list.iter().map(|m| line(m)));
    let last: Vec<_> = after(rest, |m| m["kind"] == "me")
        .iter()
        .filter(|m| m["kind"] == "agent")
        .collect();
    if matches!(strv(room, "state"), "stopped" | "failed")
        && (last.len() < 2 || room["effort"] == "persistent")
        && last.iter().all(|m| m["agent"] == was)
        && !room["msgs"]
            .as_array()
            .into_iter()
            .flatten()
            .rfind(|m| m["kind"] == "me" && m["hide"] != true)
            .is_some_and(|m| m["status"] == "failed")
    {
        let reason = if room["state"] == "stopped" {
            "（这一轮被我停下了，没做完）"
        } else {
            "（这一轮出错断了，没做完）"
        };
        lines.push(reason.into());
    }
    if list
        .iter()
        .any(|m| m["show"]["notes"].as_array().is_some_and(|a| !a.is_empty()))
    {
        lines.push(NOTE_RULE.into());
    }
    if rest.len() > 20 && !log.is_empty() {
        lines.push(format!("更早的在 {log}"))
    }
    lines.join("\n")
}

fn join(parts: &[&str]) -> String {
    parts
        .iter()
        .copied()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

pub(super) fn chapter(
    ctx: &V,
    room: &V,
    agent: &str,
    words: &str,
    log: &str,
    reply: &str,
) -> String {
    let known = room["sessions"][agent].is_string();
    let past = quote(room, agent, known, log);
    if known && room["sorted"][agent] != true {
        let place = if strv(ctx, "branch").is_empty() {
            "还没有工程。".into()
        } else {
            project(ctx)
        };
        let text = format!(
            "{words}\n\n现在的位置：章节目录 {}/，{place}",
            strv(ctx, "dir")
        );
        join(&[&past, &text, reply])
    } else {
        join(&[&whole(ctx), &past, words, reply])
    }
}

pub(super) fn main(
    dir: &Path,
    skill: bool,
    room: &V,
    agent: &str,
    words: &str,
    log: &str,
    reply: &str,
) -> String {
    let known = room["sessions"][agent].is_string();
    let past = quote(room, agent, known, log);
    let place = format!("视频文件夹：{}/", dir.display());
    let intro = if known && room["sorted"][agent] != true {
        place
    } else {
        let title = dir.file_name().unwrap_or_default().to_string_lossy();
        let skill = if skill { "先读 jianji，按第二节做。" } else { "" };
        format!("你是《{title}》的主对话。{place}
{skill}只负责整支视频的构思和派活，不动手剪，不渲染，不存版本。
用 chapters 查看各章的名字、进度、版本、成片和剪辑回报。每次先查，章节可能改名。用户也会直接跟某一章说话，看到不是你派的活不用问。
用 cut_chapter 把章名和要求交给那一章。用户明说要剪的直接派，可以几章同时剪。你自己想出来的先问用户。只有用户明说才用 persistent。
用 call_agent 指定名字和任务，请帮手分析或制作素材。派活后不用等，完成时 CuTable 会通知你。")
    };
    join(&[&intro, &past, words, reply])
}

// 编排文件夹。规矩和方案每句都带，见 folders/brief.rs。
pub(super) fn folder(plan: &str, room: &V, agent: &str, words: &str, log: &str, reply: &str) -> String {
    let past = quote(room, agent, room["sessions"][agent].is_string(), log);
    let said = if words.is_empty() {
        "用户刚把这个文件夹拖进来，还没说别的。照上面的规矩看完，交一份方案。".into()
    } else {
        format!("用户说：\n{words}")
    };
    join(&[plan, &past, &said, reply])
}

pub(super) fn helper(dir: &Path, room: &V, words: &str, lang: &str) -> String {
    let tongue = tongue(lang).unwrap_or("最近一句要求是什么语言，就用什么语言回，命令的说明也一样。CuTable 写的这些提示不算。");
    let task = strv(room, "task");
    let place = if room["chapter"].as_u64().is_some_and(|n| n > 0) {
        "章节目录"
    } else {
        "视频文件夹"
    };
    let intro = format!("你是帮手。原始任务：{task}
{place}：{0}/
素材目录：{0}/素材/
只往这个素材目录放新文件，不覆盖已有文件，不碰剪辑工程/、原片/，不剪辑、不存版本，不再叫别的 Agent。做完用一两句说结果和文件名，不写完整路径。

回复要求：{tongue}用平常的文字，不用 Markdown。", dir.display());
    if task == words {
        intro
    } else {
        format!("{intro}\n\n用户补充的要求，以这次为准：\n{words}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::{Command, Stdio};

    #[test]
    fn roles_and_locations() {
        let dir = Path::new("/private/tmp/假视频");
        let reply = reply(false, "");
        let intro = main(dir, true, &V::Null, "claude", "请剪第一章", "", &reply);
        for word in [
            "假视频",
            "jianji",
            "第二节",
            "不渲染",
            "不存版本",
            "chapters",
            "cut_chapter",
            "call_agent",
            "用户明说要剪的直接派",
            "请剪第一章",
            &reply,
        ] {
            assert!(intro.contains(word), "{word}");
        }
        let plain = main(dir, false, &V::Null, "claude", "请剪第一章", "", &reply);
        assert_eq!(plain, intro.replace("先读 jianji，按第二节做。", ""));
        assert!(!plain.contains("jianji"));
        let room = json!({"kind":"helper", "task":"做插图", "chapter":0});
        let job = helper(dir, &room, "做插图", "");
        assert_eq!(job.matches("做插图").count(), 1);
        assert!(job.contains("/private/tmp/假视频/素材/"));
        assert!(job.contains("不碰剪辑工程/、原片/"));
        assert!(job.ends_with("回复要求：最近一句要求是什么语言，就用什么语言回，命令的说明也一样。CuTable 写的这些提示不算。用平常的文字，不用 Markdown。"));
        let change = helper(&dir.join("1-开场"), &room, "改成蓝色", "en");
        assert!(change.contains("回复要求：用英文回，命令的说明也用英文。用平常的文字"));
        assert!(change.contains("/private/tmp/假视频/1-开场/素材/"));
        assert!(change.ends_with("用户补充的要求，以这次为准：\n改成蓝色"));
    }

    #[test]
    fn explain_direct_chats_only_on_first_contact() {
        let dir = Path::new("/private/tmp/假视频");
        let note = "用户也会直接跟某一章说话，看到不是你派的活不用问。";
        let room = json!({"sessions":{"claude":"s"}});
        assert!(main(dir, true, &V::Null, "claude", "开始", "", "").contains(note));
        assert!(!main(dir, true, &room, "claude", "继续", "", "").contains(note));
    }

    #[test]
    fn replies_follow_the_user() {
        let dir = Path::new("/private/tmp/假视频");
        for (lang, tongue) in [
            ("", "我最近写的话是什么语言，你就用什么语言回，命令的说明也一样。CuTable 写的这些提示不算。"),
            ("zh", "用中文回，命令的说明也用中文。"),
            ("en", "用英文回，命令的说明也用英文。"),
        ] {
            for wake in [false, true] {
                let text = reply(wake, lang);
                assert!(text.starts_with(&format!("回复要求：{tongue}用平常的文字，不用 Markdown。")));
                assert_eq!(text.contains("收到后先用一句话应一声。"), !wake);
                // 除了这一句，别处不再写死语言。
                let rest = text.replace(tongue, "") + &main(dir, true, &V::Null, "claude", "", "", "");
                assert!(!rest.contains("中文"));
            }
        }
        let room = json!({"msgs":[
            {"kind":"me", "show":{"text":"剪短"}},
            {"kind":"me", "show":{"text":"继续", "lang":"en"}},
            {"kind":"me", "status":"failed", "show":{"text":"没发成"}},
            {"kind":"me", "hide":true, "show":{"text":"内部通知"}},
            {"kind":"agent", "text":"Done"}
        ]});
        assert_eq!(last_lang(&room), "en");
        assert_eq!(last_lang(&json!({"msgs":[room["msgs"][1], room["msgs"][0]]})), "zh");
        assert_eq!(last_lang(&V::Null), "");
        let notes = json!([{"text":"Too slow here, cut it"}]);
        for (show, lang) in [
            (json!({"text":"Make it a bit faster"}), "other"),
            (json!({"text":"Rends la fin plus courte"}), "other"),
            (json!({"text":"改这 1 条", "notes":notes}), "other"),
            (json!({"text":"改这 1 条", "notes":[{"text":"这里剪短"}]}), "zh"),
            (json!({"text":"重点看这句", "notes":notes}), "zh"),
            (json!({"text":"把 final cut 那段去掉"}), "zh"),
            (json!({"text":"Make 开场 a little shorter"}), "other"),
            (json!({"text":"この部分を短くして"}), "other"),
            (json!({"text":"OK"}), ""),
            (json!({"text":"V3 1:20"}), ""),
            (json!({"text":""}), ""),
        ] {
            assert_eq!(lang_of(&show), lang, "{show}");
        }
    }

    #[test]
    fn chapter_matches_page() {
        let home = Path::new("/private/tmp").join(format!("cutable-brief-{}", Uuid::new_v4()));
        let root = home.join("root");
        let dir = root.join("片/1-开场");
        fs::create_dir_all(dir.join("原片")).unwrap();
        let d = Arc::new(Desk::new(
            root.clone(),
            home.join("videos.json"),
            home.join("缓存"),
        ));
        save(
            &d.data,
            &json!([{"id":"many", "title":"分章", "folder":"片"}]),
        )
        .unwrap();
        let new = context(&d, "many", "1-开场", &[]).unwrap();
        fs::create_dir(root.join("剪辑标准")).unwrap();
        fs::write(root.join("剪辑标准/SKILL.md"), "").unwrap();
        fs::write(dir.join("稿.md"), "").unwrap();
        let mut old = context(
            &d,
            "many",
            "1-开场",
            &[home.join("bin"), home.join("tools")],
        )
        .unwrap();
        old["brief"] = json!("  留开头\n  ");
        old["branch"] = json!("main");
        old["version"] = json!("v13");
        old["notes"] = json!([
            {"file":"片10.mov", "at":3, "text":"后面"},
            {"file":"片2.mov", "at":62, "text":"第一行\n下一行"},
            {"file":"片2.mov", "at":0, "text":"开头"},
            {"file":"旧.mov", "at":30, "text":"不可见", "missing":true}
        ]);
        let mut room = json!({"agent":"claude", "state":"stopped", "sessions":{"claude":"session"}, "msgs":[
            {"kind":"me", "show":{"text":"剪一下", "notes":[{"at":59.95, "text":"缩短\n这里"}]}},
            {"kind":"agent", "agent":"claude", "text":"好"},
            {"kind":"version", "v":"v12"}
        ]});
        let mut cases = vec![];
        let mut check = |ctx: &V, room: &V, agent: &str| {
            let lang = ["", "zh", "en", ""][cases.len() % 4];
            let words = ["接着剪\n谢谢", "接着剪", "接着剪", "Make it shorter"][cases.len() % 4];
            cases.push(json!({"ctx":ctx, "room":room, "agent":agent, "words":words, "lang":lang}));
        };
        check(&new, &V::Null, "claude");
        check(&old, &V::Null, "codex");
        check(&new, &room, "claude");
        check(&old, &room, "codex");
        room["msgs"][0]["show"]["images"] =
            json!([{"path":"/private/tmp/图1.png"},{"path":"/private/tmp/图2.png"}]);
        check(&old, &room, "codex");
        room["msgs"][0]["show"]["text"] = json!("");
        room["msgs"][0]["show"]["notes"] = json!([]);
        check(&old, &room, "codex");
        room["sessions"]["codex"] = json!("session2");
        room["agent"] = json!("codex");
        room["state"] = json!("failed");
        room["effort"] = json!("persistent");
        msgs(&mut room).extend([
            json!({"kind":"me", "show":{"text":"再剪", "notes":[{"file":"片.mov", "at":3600, "text":"用它"}]}}),
            json!({"kind":"agent", "agent":"codex", "text":"收到"}),
            json!({"kind":"agent", "agent":"codex", "text":"剪了一半"}),
        ]);
        check(&old, &room, "claude");
        check(&old, &room, "codex");
        msgs(&mut room).push(json!({"kind":"me", "status":"failed", "show":{"text":"没发成"}}));
        check(&old, &room, "claude");
        for i in 0..24 {
            msgs(&mut room)
                .push(json!({"kind":"agent", "agent":"codex", "text":format!("第{i}句")}));
        }
        check(&old, &room, "claude");
        let mut node = Command::new("node")
            .arg(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/brief.mjs"))
            .env("HOME", &home)
            .env("TMPDIR", &home)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        serde_json::to_writer(node.stdin.take().unwrap(), &cases).unwrap();
        let out = node.wait_with_output().unwrap();
        assert!(out.status.success());
        let from_page: Vec<String> = serde_json::from_slice(&out.stdout).unwrap();
        assert_eq!(cases.len(), from_page.len());
        for (case, expected) in cases.iter().zip(from_page) {
            assert_eq!(
                chapter(
                    &case["ctx"],
                    &case["room"],
                    strv(case, "agent"),
                    strv(case, "words"),
                    "/private/tmp/假对话.txt",
                    &reply(false, lang_of(&json!({"text":case["words"], "lang":case["lang"]})))
                ),
                expected
            );
        }
        room["id"] = json!("../../bad");
        msgs(&mut room)
            .push(json!({"kind":"me", "hide":true, "show":{"text":"内部通知"}, "prompt":"秘密"}));
        let file = home.join("chats.json");
        let path = PathBuf::from(log(&file, &room).unwrap());
        assert_eq!(path.parent(), Some(home.as_path()));
        let ino = fs::metadata(&path).unwrap().ino();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("第0句") && text.contains("第23句"));
        assert!(!text.contains("内部通知") && !text.contains("秘密") && !text.contains("没发成"));
        let again = log(&file, &room).unwrap();
        assert_eq!(fs::metadata(&again).unwrap().ino(), ino);
        assert!(chapter(&old, &room, "claude", "继续", &again, "")
            .contains(&format!("更早的在 {again}")));
        fs::remove_dir_all(home).unwrap();
    }
}
