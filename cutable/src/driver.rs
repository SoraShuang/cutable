// 仅供临时 HOME 下的真窗口验收。HTTP 工作线程等待，主线程只调 WebKit。
use crate::*;
use std::{
    ffi::{c_char, c_void, CStr, CString},
    os::fd::{AsRawFd, FromRawFd},
    sync::mpsc,
};
use tauri::{DragDropEvent, WebviewWindow};

type Reply = extern "C" fn(*mut c_void, *const u8, usize, *const c_char, bool);
type NativeResult = Res<(Vec<u8>, bool)>;
extern "C" {
    fn driver_appearance(view: *mut c_void, mode: i32);
    fn driver_chrome(view: *mut c_void, bounds: *mut f64, rgb: *mut i32);
    fn driver_front(view: *mut c_void);
    fn driver_key(key: *const c_char, shift: bool) -> bool;
    fn driver_menu() -> *mut c_char;
    fn driver_is_expression(code: *const c_char) -> bool;
    fn driver_eval(view: *mut c_void, js: *const c_char, ctx: *mut c_void, cb: Reply);
    fn driver_snapshot(view: *mut c_void, frame: bool, ctx: *mut c_void, cb: Reply);
}

fn appearance_mode(value: &str) -> Option<i32> {
    match value {
        "system" => Some(0),
        "light" => Some(1),
        "dark" => Some(2),
        _ => None,
    }
}

// 无痕测试窗只在首次导航前模拟旧值。记录首次布局和首个绘制回调，不能用加载后的颜色代替。
pub fn startup_script() -> Option<String> {
    // 只在专用测试包中，从第一行页面脚本之前开始记录，能发现一闪而过的安装引导。
    #[cfg(feature = "setup-test")]
    if setup::isolated() {
        return Some(
            r#"
            window.setupScreens = []
            new MutationObserver(changes => {
                for (const change of changes) {
                    for (const el of change.addedNodes) {
                        if (el.dataset?.appScreen) setupScreens.push(el.dataset.appScreen)
                    }
                }
            }).observe(document,{subtree:true,childList:true})
        "#
            .into(),
        );
    }
    if !is_test() || env::var_os("DESK_TEST_APPEARANCE").is_none() {
        return None;
    }
    let theme = json!(env::var("DESK_TEST_THEME").ok());
    Some(format!(
        r#"
        (() => {{
            if (!sessionStorage.seeded) {{
                sessionStorage.seeded = '1'
                const value = {theme}
                if (value !== null) localStorage.theme = value
            }}
            const sample = () => [document.documentElement.dataset.theme,
                getComputedStyle(document.documentElement).colorScheme,
                getComputedStyle(document.body).backgroundColor]
            addEventListener('DOMContentLoaded', () => {{
                window.firstLayout = sample()
            }}, {{once:true}})
            requestAnimationFrame(() => window.firstFrame = sample())
        }})()
    "#
    ))
}

pub fn prepare_window(w: &WebviewWindow) -> tauri::Result<()> {
    if is_test() {
        if let Some(mode) = env::var("DESK_TEST_APPEARANCE")
            .ok()
            .and_then(|s| appearance_mode(&s))
        {
            w.with_webview(move |v| unsafe { driver_appearance(v.inner().cast(), mode) })?;
        }
    }
    Ok(())
}

extern "C" fn receive(
    ctx: *mut c_void,
    data: *const u8,
    len: usize,
    error: *const c_char,
    frame: bool,
) {
    // completionHandler 只调用一次。即使请求已经超时，发送端仍由回调负责释放。
    unsafe {
        let sender = Box::from_raw(ctx.cast::<mpsc::Sender<NativeResult>>());
        let result = if !error.is_null() {
            Err(bad(400, CStr::from_ptr(error).to_string_lossy()))
        } else if data.is_null() {
            Err(bad(500, "窗口没有返回数据"))
        } else {
            Ok((std::slice::from_raw_parts(data, len).to_vec(), frame))
        };
        let _ = sender.send(result);
    }
}

fn native(w: &WebviewWindow, script: Option<CString>, frame: bool) -> NativeResult {
    let (tx, rx) = mpsc::channel::<NativeResult>();
    w.with_webview(move |v| unsafe {
        let ctx = Box::into_raw(Box::new(tx)).cast();
        let view = v.inner().cast();
        match script {
            Some(js) => driver_eval(view, js.as_ptr(), ctx, receive),
            None => driver_snapshot(view, frame, ctx, receive),
        }
    })
    .map_err(|e| bad(500, e.to_string()))?;
    rx.recv_timeout(Duration::from_secs(20))
        .map_err(|_| bad(504, "等待窗口响应超时"))?
}

fn eval(w: &WebviewWindow, code: &str) -> Res<V> {
    // 本机 WebKit 27.2 排序过渡伪元素时可能直接终止 WebContent，JS 的 catch 接不到。
    // 只拒绝诊断脚本里的直接调用，不在页面安装补丁，也不改元素自身的 getAnimations。
    static UNSAFE_QUERY: OnceLock<Regex> = OnceLock::new();
    if UNSAFE_QUERY
        .get_or_init(|| Regex::new(r"\bdocument\s*\??\.\s*getAnimations\s*(?:\?\.)?\s*\(").unwrap())
        .is_match(code)
    {
        return Err(bad(
            400,
            "全页动画查询可能导致 WebKit 退出，请用 trace 记录过渡",
        ));
    }
    // 直接交给 WebKit 的 async 函数，不为驱动放宽页面 CSP。
    let expression = format!(
        "(async () => (\n{}\n))()",
        code.trim().trim_end_matches(';')
    );
    let check = CString::new(expression.as_str()).map_err(|_| bad(400, "脚本包含空字符"))?;
    let invoke = if unsafe { driver_is_expression(check.as_ptr()) } {
        expression
    } else {
        format!("(async () => {{\n{code}\n}})()")
    };
    let script = format!(
        r#"
        let timer;
        try {{
            const value = await Promise.race([
                {invoke},
                new Promise((_, reject) => {{ timer = setTimeout(() => reject(Error('脚本超时')), 15000) }})
            ]);
            return JSON.stringify({{result: value ?? null}});
        }} catch (e) {{
            return JSON.stringify({{error:String(e)}});
        }} finally {{ clearTimeout(timer) }}
    "#
    );
    let script = CString::new(script).map_err(|_| bad(400, "脚本包含空字符"))?;
    let (data, _) = native(w, Some(script), false)?;
    let response: V = serde_json::from_slice(&data)?;
    if let Some(message) = response["error"].as_str() {
        return Err(bad(400, message));
    }
    Ok(response)
}

fn shot(w: &WebviewWindow, home: &Path, name: &str, frame: bool, settle: bool) -> Res<V> {
    let base = name.strip_suffix(".png").unwrap_or(name);
    if base.is_empty()
        || base.starts_with('.')
        || base.len() > 200
        || base.contains(['/', '\\', ':'])
        || base.chars().any(char::is_control)
    {
        return Err(bad(400, "快照只接受文件名"));
    }
    let folder = home.join("shots");
    match fs::create_dir(&folder) {
        Ok(()) => (),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(e) => return Err(e.into()),
    }
    let dir = fs::File::options()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
        .open(&folder)
        .map_err(|_| bad(400, "快照目录无效"))?;
    // WKWebView 的快照不一定包含合成器的 View Transition 图层。
    // 让 hashchange 和数据请求先开始，再等两个连续的稳定帧。卡住就明确报错。
    let started = Instant::now();
    if settle {
        eval(
            w,
            r#"
          if (document.hidden) return
          await new Promise((resolve, reject) => {
            let idle = 0, raf
            const timer = setTimeout(() => {
              cancelAnimationFrame(raf)
              reject(Error('换页未稳定，请检查 trace 或传 settle:false 取即时快照'))
            }, 3000)
            function tick() {
              const busy = document.documentElement.matches(':active-view-transition') ||
                (typeof loading === 'number' && loading > 0)
              idle = busy ? 0 : idle + 1
              if (idle < 2) raf = requestAnimationFrame(tick)
              else { clearTimeout(timer); resolve() }
            }
            raf = requestAnimationFrame(tick)
          })
        "#,
        )?;
    }
    let waited = started.elapsed().as_millis();
    let (bytes, buttons) = native(w, None, frame)?;
    // 目录句柄固定目标，先写独占临时文件，再替换同名快照，绝不跟随已有链接。
    let file = format!("{base}.png");
    let target = CString::new(file.as_str()).unwrap();
    let tmp = CString::new(format!(".{}.tmp", Uuid::new_v4())).unwrap();
    let d = dir.as_raw_fd();
    unsafe {
        let fd = libc::openat(
            d,
            tmp.as_ptr(),
            libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_CLOEXEC,
            0o600i32,
        );
        if fd < 0 {
            return Err(io::Error::last_os_error().into());
        }
        let result = fs::File::from_raw_fd(fd).write_all(&bytes).and_then(|_| {
            if libc::renameat(d, tmp.as_ptr(), d, target.as_ptr()) != 0 {
                Err(io::Error::last_os_error())
            } else {
                Ok(())
            }
        });
        if let Err(e) = result {
            libc::unlinkat(d, tmp.as_ptr(), 0);
            return Err(e.into());
        }
    }
    Ok(json!({"path":folder.join(file),"frame":buttons,"waitedMs":waited}))
}

fn drag(app: &App, home: &Path, b: &V) -> Res<V> {
    let invalid = || bad(400, "请提供临时 HOME 内的绝对路径");
    let mut paths = Vec::new();
    if let Some(input) = b.get("paths") {
        for raw in input.as_array().ok_or_else(invalid)? {
            // /tmp 和 /var 可能是 macOS 的别名，仍要求调用方提供 HOME 内的绝对路径。
            let input = Path::new(raw.as_str().ok_or_else(invalid)?);
            let relative = input
                .strip_prefix(home)
                .or_else(|_| input.strip_prefix(library::home()))
                .map_err(|_| invalid())?;
            if !input.is_absolute()
                || relative
                    .components()
                    .any(|c| c == std::path::Component::ParentDir)
            {
                return Err(invalid());
            }
            let path = home.join(relative);
            if !path.canonicalize().is_ok_and(|p| p.starts_with(home)) {
                return Err(invalid());
            }
            paths.push(path);
        }
    }
    let position =
        tauri::PhysicalPosition::new(b["x"].as_f64().unwrap_or(0.), b["y"].as_f64().unwrap_or(0.));
    let event = match strv(b, "drag") {
        "enter" if !paths.is_empty() => DragDropEvent::Enter { paths, position },
        "drop" if !paths.is_empty() => DragDropEvent::Drop { paths, position },
        "over" => DragDropEvent::Over { position },
        "leave" => DragDropEvent::Leave,
        _ => return Err(bad(400, "拖放参数不对")),
    };
    window::drag_event(app, &event)
}

pub fn run(app: &App, b: &V) -> Res<V> {
    if !is_test() {
        return Err(bad(404, "没有这个页面"));
    }
    library::test_environment()?;
    let home = library::home().canonicalize()?;
    // 拖放不用真窗口，拿到凭据就能接着测。
    if b.get("drag").is_some() {
        return drag(app, &home, b);
    }
    let w = app.window.get().ok_or_else(|| bad(503, "没有测试窗口"))?;
    if b["chrome"] == true {
        let (tx, rx) = mpsc::channel();
        w.with_webview(move |v| {
            let mut bounds = [0.; 4];
            let mut rgb = [0; 3];
            unsafe { driver_chrome(v.inner().cast(), bounds.as_mut_ptr(), rgb.as_mut_ptr()) };
            let [left, right, center, height] = bounds;
            let _ = tx.send(json!({
                "left":left, "right":right, "center":center, "height":height, "background":rgb
            }));
        })
        .map_err(|e| bad(500, e.to_string()))?;
        return rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| bad(504, "读取窗口布局超时"));
    }
    if let Some(value) = b.get("appearance") {
        let mode = value
            .as_str()
            .and_then(appearance_mode)
            .ok_or_else(|| bad(400, "未知的窗口外观"))?;
        w.with_webview(move |v| unsafe { driver_appearance(v.inner().cast(), mode) })
            .map_err(|e| bad(500, e.to_string()))?;
        return Ok(json!({"ok":true}));
    }
    if b["front"] == true {
        w.with_webview(|v| unsafe { driver_front(v.inner().cast()) })
            .map_err(|e| bad(500, e.to_string()))?;
        let end = Instant::now() + Duration::from_secs(3);
        loop {
            let state = eval(
                w,
                "({visibilityState:document.visibilityState, hasFocus:document.hasFocus()})",
            )?["result"]
                .take();
            if state["visibilityState"] == "visible" && state["hasFocus"] == true {
                return Ok(state);
            }
            if Instant::now() >= end {
                return Err(bad(504, format!("测试窗口未获得焦点 {state}")));
            }
            std::thread::sleep(Duration::from_millis(40));
        }
    }
    if let Some(code) = b["eval"].as_str() {
        return eval(w, code);
    }
    if let Some(action @ ("start" | "read" | "stop")) = b["trace"].as_str() {
        let probe = include_str!("../tests/trace.js");
        return Ok(eval(w, &format!("{probe}('{action}')"))?["result"].take());
    }
    if let Some(name) = b["shot"].as_str() {
        return shot(w, &home, name, b["frame"] != false, b["settle"] != false);
    }
    if let Some(size) = b["size"].as_array() {
        let dim = |i: usize, min: u64| {
            size.get(i)
                .and_then(V::as_u64)
                .filter(|n| *n <= 8192)
                .map(|n| n.max(min) as f64)
                .ok_or_else(|| bad(400, "窗口尺寸不对"))
        };
        let err = |e: tauri::Error| bad(500, e.to_string());
        w.set_size(tauri::LogicalSize::new(dim(0, 780)?, dim(1, 560)?))
            .map_err(err)?;
        let actual = w
            .inner_size()
            .map_err(err)?
            .to_logical::<f64>(w.scale_factor().map_err(err)?);
        return Ok(json!({"width":actual.width,"height":actual.height}));
    }
    if b["menu"] == "settings" {
        window::settings(w);
        return Ok(json!({"ok":true}));
    }
    if b["menu"] == "list" {
        let (tx, rx) = mpsc::channel();
        w.run_on_main_thread(move || {
            let list = unsafe {
                let ptr = driver_menu();
                let list = serde_json::from_slice::<V>(CStr::from_ptr(ptr).to_bytes());
                libc::free(ptr.cast());
                list
            };
            let _ = tx.send(list);
        })
        .map_err(|e| bad(500, e.to_string()))?;
        let list = rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| bad(504, "等待窗口响应超时"))?;
        return Ok(json!({"items":list?}));
    }
    if let Some(key) = b["key"].as_str() {
        // 只问本应用的菜单认不认这个快捷键，不往系统里发按键。
        let key = CString::new(key).map_err(|_| bad(400, "按键不对"))?;
        let shift = b["shift"] == true;
        let (tx, rx) = mpsc::channel();
        w.run_on_main_thread(move || {
            let _ = tx.send(unsafe { driver_key(key.as_ptr(), shift) });
        })
        .map_err(|e| bad(500, e.to_string()))?;
        let hit = rx
            .recv_timeout(Duration::from_secs(5))
            .map_err(|_| bad(504, "等待窗口响应超时"))?;
        return Ok(json!({"hit":hit}));
    }
    Err(bad(400, "未知的测试操作"))
}
