// 交接回报和发言在同一份记录里保存。唤醒计时器只决定何时投递，不能替代收件箱。
use super::*;

pub(super) fn queue(c: &mut V, text: String) {
    if c["inbox"].is_null() {
        c["inbox"] = json!([]);
    }
    c["inbox"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":Uuid::new_v4(),"text":text}));
}

// 同时到的几句话只让第一句带上回报。没有收据就保留，断网、按停或重开后仍能重送。
pub(super) fn attach(c: &V, m: &mut V) -> bool {
    let Some(inbox) = c["inbox"].as_array().filter(|a| !a.is_empty()) else {
        return false;
    };
    let mut ids = vec![];
    for report in inbox {
        if !sending(c).any(|s| {
            s["receipts"]
                .as_array()
                .is_some_and(|l| l.contains(&report["id"]))
        }) {
            ids.push(report["id"].clone());
        }
    }
    if ids.is_empty() {
        return false;
    }
    m["receipts"] = json!(ids);
    true
}
fn text(c: &V, m: &V) -> String {
    let Some(ids) = m["receipts"].as_array() else {
        return String::new();
    };
    c["inbox"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|i| ids.contains(&i["id"]))
        .map(|i| strv(i, "text"))
        .collect::<Vec<_>>()
        .join("\n\n")
}
pub(super) fn prepend(c: &V, m: &V, prompt: &mut String) {
    let reports = text(c, m);
    if !reports.is_empty() {
        *prompt =
            format!("【CuTable 自动回报，不是用户的新指令】\n{reports}\n【回报结束】\n\n{prompt}");
    }
}
pub(super) fn accepted(c: &mut V, key: &str) {
    let Some(i) = msgs(c).iter().position(|m| m["key"] == key) else {
        return;
    };
    let m = &c["msgs"][i];
    let Some(ids) = m["receipts"].as_array().cloned() else {
        return;
    };
    if c["notify"].is_string() {
        let report = text(c, m);
        if !report.is_empty() {
            c["msgs"][i]["report"] = json!(report)
        }
    }
    if let Some(inbox) = c["inbox"].as_array_mut() {
        inbox.retain(|r| !ids.contains(&r["id"]));
    }
    // 上轮失败的自动通知已由这条带到，删掉内部占位，不影响任何可见发言。
    msgs(c).retain(|m| {
        !(m["kind"] == "notice"
            && m["status"] == "failed"
            && m["receipts"]
                .as_array()
                .is_some_and(|old| old.iter().all(|id| ids.contains(id))))
    });
    let Some(i) = msgs(c).iter().position(|m| m["key"] == key) else {
        return;
    };
    c["msgs"][i]
        .as_object_mut()
        .unwrap()
        .shift_remove("receipts");
}

// 重开只整理记录，不启动进程。先校验整本记录再改，避免覆盖读不懂的文件。
pub(super) fn interrupted(file: &Path, rooms: &mut [V]) -> bool {
    let mut pending = vec![];
    for c in rooms.iter_mut() {
        let active = matches!(strv(c, "state"), "starting" | "running");
        if c["kind"] == "helper" && active {
            pending.push((
                c["parent"].clone(),
                format!(
                    "帮手「{}」断了，没做完。任务：{}{}",
                    strv(c, "name"),
                    strv(c, "task"),
                    direct(file, c)
                ),
            ));
        }
        if c["kind"] == "chapter" && c["notify"].is_string() {
            let name = Path::new(strv(c, "dir"))
                .file_name()
                .unwrap_or_default()
                .to_string_lossy();
            pending.push((
                c["notify"].clone(),
                format!(
                    "章节「{name}」断了，没做完。任务：{}{}",
                    strv(c, "work"),
                    direct(file, c)
                ),
            ));
        }
        tree::interrupted(c);
        if active {
            c["state"] = json!("stopped");
            c["since"] = V::Null;
            for m in msgs(c) {
                if m["status"] == "sending" {
                    m["status"] = json!("failed")
                }
            }
        }
        steps::trim(c);
    }
    let changed = !pending.is_empty();
    for (id, text) in pending {
        if let Some(parent) = rooms.iter_mut().find(|c| c["id"] == id) {
            queue(parent, text);
        }
    }
    changed
}
fn direct(file: &Path, c: &V) -> String {
    let mut out = String::new();
    for m in c["msgs"].as_array().into_iter().flatten().filter(|m| {
        m["kind"] == "me"
            && m["key"] != c["taskKey"]
            && m["by"].is_null()
            && m["status"] == "sent"
            && m["at"].as_u64() >= c["started"].as_u64()
    }) {
        out.push_str(&format!(
            "\n用户直接说：{}",
            brief::plain(&pics::shown(&pics::dir_of(file, c), &m["show"]))
        ));
    }
    out
}

pub(super) fn files(paths: &[PathBuf], out: &mut Vec<String>) {
    if paths.is_empty() {
        return;
    }
    out.push("这段时间 素材/ 里新多了：".into());
    let mut others = std::collections::BTreeMap::new();
    for (i, path) in paths.iter().enumerate() {
        if i < 12 {
            out.push(path.display().to_string())
        } else if let Some(dir) = path.parent() {
            *others.entry(dir).or_insert(0usize) += 1;
        }
    }
    // 渲染帧可能每个占一个目录，目录本身也要限长。
    if others.len() > 12 {
        out.push(format!("素材/ 里还有 {} 个", paths.len() - 12));
    } else {
        for (dir, n) in others {
            out.push(format!("{} 里还有 {n} 个", dir.display()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keep_until_accepted() {
        let mut parent = json!({"msgs":[]});
        queue(&mut parent, "用户直接说：先画红色".into());
        let mut first = json!({"key":"a","status":"sending"});
        assert!(attach(&parent, &mut first));
        msgs(&mut parent).push(first);
        let mut next = json!({"key":"b","status":"sending"});
        assert!(!attach(&parent, &mut next));
        parent["msgs"][0]["status"] = json!("failed");
        queue(&mut parent, "用户直接说：改成蓝色".into());
        assert!(attach(&parent, &mut next));
        let mut prompt = String::new();
        prepend(&parent, &next, &mut prompt);
        assert!(prompt.contains("先画红色") && prompt.contains("改成蓝色"));
        msgs(&mut parent).push(next);
        queue(&mut parent, "后到的".into());
        accepted(&mut parent, "b");
        assert_eq!(parent["inbox"].as_array().unwrap().len(), 1);
        assert_eq!(parent["inbox"][0]["text"], "后到的");
    }
    #[test]
    fn summarize_shared_files() {
        let paths: Vec<_> = (0..250)
            .map(|i| PathBuf::from(format!("/private/tmp/素材/帧/{i}.png")))
            .collect();
        let mut out = vec![];
        files(&paths, &mut out);
        assert_eq!(out.len(), 14);
        assert!(out[0].contains("这段时间"));
        assert!(out.last().unwrap().ends_with("里还有 238 个"));
    }
}
