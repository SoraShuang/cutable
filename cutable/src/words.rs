// 系统画的字：菜单栏、选文件夹、弹窗。和页面用同一本词典，键就是中文原句。
use crate::*;
use std::{
    ffi::{CStr, CString},
    sync::{atomic::AtomicBool, LazyLock},
};

static EN: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../en.json")).unwrap_or_default());
static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn english() -> bool {
    ENGLISH.load(Ordering::Acquire)
}
fn file() -> PathBuf {
    library::support().join("lang.json")
}
extern "C" {
    fn system_chinese() -> bool;
}
// 选过就用选的，没选过跟着电脑，和 words.js 里的 read 一样。
fn choose(saved: &V, chinese: bool) -> bool {
    match saved["lang"].as_str() {
        Some("en") => true,
        Some("zh") => false,
        _ => !chinese,
    }
}
pub fn load() {
    let saved = read_json(&file()).unwrap_or_default();
    ENGLISH.store(choose(&saved, unsafe { system_chinese() }), Ordering::Release)
}
// 返回换没换。页面每次打开都会说一遍，一样就什么都不做。
pub fn set(lang: &V) -> Res<bool> {
    let en = match lang.as_str() {
        Some("en") => true,
        Some("zh") => false,
        _ => return Err(bad(400, "请求格式不对")),
    };
    if ENGLISH.swap(en, Ordering::AcqRel) == en {
        return Ok(false);
    }
    let _ = fs::create_dir_all(library::support());
    if let Err(e) = save(&file(), &json!({"lang":lang})) {
        eprintln!("没记住界面语言：{e}")
    }
    Ok(true)
}
// 词典里没有就照旧写中文。
fn pick<'a>(zh: &'a str, en: bool) -> &'a str {
    EN[zh].as_str().filter(|_| en).unwrap_or(zh)
}
pub fn say(zh: &str) -> &str {
    pick(zh, english())
}
pub fn fill(zh: &str, vals: &[&str]) -> String {
    let mut parts = say(zh).split("{}");
    let mut s = parts.next().unwrap_or_default().to_owned();
    for (i, part) in parts.enumerate() {
        s.push_str(vals.get(i).copied().unwrap_or_default());
        s.push_str(part)
    }
    s
}
// native.m 里的弹窗用，用完由它释放。
#[no_mangle]
extern "C" fn cutable_word(zh: *const libc::c_char) -> *mut libc::c_char {
    let zh = unsafe { CStr::from_ptr(zh) };
    let text = CString::new(say(&zh.to_string_lossy())).unwrap_or_default();
    unsafe { libc::strdup(text.as_ptr()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn language_follows_the_mac_until_chosen() {
        for none in [V::Null, json!({}), json!({"lang":"fr"})] {
            assert!(!choose(&none, true) && choose(&none, false));
        }
        for chinese in [true, false] {
            assert!(choose(&json!({"lang":"en"}), chinese));
            assert!(!choose(&json!({"lang":"zh"}), chinese));
        }
    }

    #[test]
    fn every_system_word_has_english() {
        // 从代码里把句子取出来查词典，漏一句就失败。
        let code = concat!(include_str!("../native.m"), include_str!("setup.rs"));
        let find = Regex::new(r#"(?:\bW\(@|words::(?:say|fill)\(\s*)"([^"]+)""#).unwrap();
        let dialogs: Vec<_> = find.captures_iter(code).collect();
        assert_eq!(dialogs.len(), 20);
        let dialogs = dialogs.iter().map(|c| c.get(1).unwrap().as_str());
        for zh in window::MENU.iter().map(|m| m.1).chain(dialogs) {
            let en = pick(zh, true);
            assert!(en != zh, "词典里没有：{zh}");
            let holes = |s: &str| s.matches("{}").count();
            assert_eq!(holes(zh), holes(en), "{zh} → {en}");
            assert_eq!(pick(zh, false), zh);
        }
        assert_eq!(pick("词典里没有这句", true), "词典里没有这句");
        assert_eq!(
            fill("下载 {}（约 {} MB）", &["ffmpeg、{}", "1.5"]),
            "下载 ffmpeg、{}（约 1.5 MB）"
        );
    }
}
