use crate::*;
use std::{ffi::CStr, sync::atomic::AtomicBool, sync::Once, thread};
use tauri::{
    menu::{Menu, MenuItem, MenuItemKind, PredefinedMenuItem},
    webview::NewWindowResponse,
    DragDropEvent, Manager, RunEvent, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

extern "C" {
    fn configure_webview(view: *mut libc::c_void);
    fn show_initial_window(view: *mut libc::c_void, loaded: bool) -> bool;
    fn confirm_stop(installing: bool) -> bool;
    fn confirm_cutting(editing: bool) -> bool;
    fn pick_folder() -> *mut libc::c_char;
    fn align_buttons(view: *mut libc::c_void, inset: f64, extra: f64);
    fn accept_plain_plus();
    fn speak_system_menu(chinese: bool);
}

pub fn folder(window: &WebviewWindow) -> Res<Option<PathBuf>> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            use std::os::unix::ffi::OsStrExt;
            let path = unsafe {
                let ptr = pick_folder();
                if ptr.is_null() {
                    None
                } else {
                    let path =
                        PathBuf::from(std::ffi::OsStr::from_bytes(CStr::from_ptr(ptr).to_bytes()));
                    libc::free(ptr.cast());
                    Some(path)
                }
            };
            let _ = tx.send(path);
        })
        .map_err(|e| bad(500, e.to_string()))?;
    rx.recv().map_err(|_| bad(500, "窗口已经关闭"))
}
fn send(w: &WebviewWindow, name: &str, data: &V) {
    let _ = w.eval(format!(
        "window.dispatchEvent(new CustomEvent('cutable:{name}',{{detail:{data}}}))"
    ));
}
pub fn settings(w: &WebviewWindow) {
    send(w, "settings", &json!({}))
}

// 页面顶栏高 44。Tao 的 y 是标题栏容器比按钮多出的高度，比按钮中心距顶边多 2 点。
const BAR_CENTER: f64 = 22.;
const TAO_INSET: f64 = BAR_CENTER + 2.;

// 档位和浏览器一样。大小存在应用数据目录，下次打开沿用，不随素材库切换。
const ZOOMS: [f64; 10] = [0.67, 0.75, 0.8, 0.9, 1., 1.1, 1.25, 1.5, 1.75, 2.];
fn zoom_file() -> PathBuf {
    library::support().join("zoom.json")
}
fn saved_zoom() -> f64 {
    read_json(&zoom_file())
        .ok()
        .and_then(|v| v["zoom"].as_f64())
        .filter(|z| ZOOMS.contains(z))
        .unwrap_or(1.)
}
fn apply_zoom(w: &WebviewWindow, zoom: f64) {
    // 顶栏标题要给红绿灯留位，红绿灯不随页面缩放，所以页面得知道倍数。
    let _ = w.eval(format!(
        "document.documentElement.style.setProperty('--zoom',{zoom})"
    ));
    let _ = w.set_zoom(zoom);
    let _ = w.with_webview(move |v| unsafe {
        align_buttons(v.inner().cast(), TAO_INSET, BAR_CENTER * (zoom - 1.))
    });
}
pub fn zoom(app: &App, item: &str) -> bool {
    let Some(w) = app.window.get() else {
        return false;
    };
    let mut zoom = app
        .zoom
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let next = match item {
        "zoom-in" => ZOOMS.into_iter().find(|z| *z > *zoom),
        "zoom-out" => ZOOMS.into_iter().rev().find(|z| *z < *zoom),
        "zoom-reset" => Some(1.),
        _ => return false,
    };
    if let Some(next) = next.filter(|z| *z != *zoom) {
        *zoom = next;
        apply_zoom(w, next);
        let _ = fs::create_dir_all(library::support());
        if let Err(e) = save(&zoom_file(), &json!({"zoom":next})) {
            eprintln!("没记住界面大小：{e}")
        }
    }
    true
}

// 菜单项和它的中文名。前一列是 Tauri 给的原名，About、Hide、Quit 后面还跟着应用名。
pub type Named = (MenuItemKind<tauri::Wry>, &'static str);
pub const MENU: [(&str, &str); 24] = [
    ("About ", "关于 CuTable"),
    ("Settings…", "设置…"),
    ("Services", "服务"),
    ("Hide Others", "隐藏其他"),
    ("Hide ", "隐藏 CuTable"),
    ("Quit ", "退出 CuTable"),
    ("File", "文件"),
    ("Close Window", "关闭窗口"),
    ("Edit", "编辑"),
    ("Undo", "撤销"),
    ("Redo", "重做"),
    ("Cut", "剪切"),
    ("Copy", "复制"),
    ("Paste", "粘贴"),
    ("Select All", "全选"),
    ("View", "显示"),
    ("Zoom In", "放大"),
    ("Zoom Out", "缩小"),
    ("Actual Size", "实际大小"),
    ("Toggle Full Screen", "进入全屏幕"),
    ("Window", "窗口"),
    ("Minimize", "最小化"),
    ("Zoom", "缩放"),
    ("Help", "帮助"),
];
fn name_menu(items: Vec<MenuItemKind<tauri::Wry>>, all: &mut Vec<Named>) -> tauri::Result<()> {
    for item in items {
        let text = match &item {
            MenuItemKind::Submenu(m) => {
                name_menu(m.items()?, all)?;
                m.text()?
            }
            MenuItemKind::MenuItem(m) => m.text()?,
            MenuItemKind::Predefined(m) => m.text()?,
            _ => continue,
        };
        // 菜单库会用 & 标字母键，比之前先去掉。
        let text = text.replace('&', "");
        let mut names = MENU.iter();
        if let Some((_, zh)) =
            names.find(|(en, _)| text == *en || en.ends_with(' ') && text.starts_with(en))
        {
            all.push((item, zh))
        }
    }
    Ok(())
}
// 只换标题，快捷键和点了做什么都不动。
fn retitle(menu: &[Named]) {
    for (item, zh) in menu {
        let text = words::say(zh);
        let _ = match item {
            MenuItemKind::Submenu(m) => m.set_text(text),
            MenuItemKind::MenuItem(m) => m.set_text(text),
            MenuItemKind::Predefined(m) => m.set_text(text),
            _ => Ok(()),
        };
    }
}
pub fn rename(app: &App) {
    let menu = app.menu.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some(w) = app.window.get() else { return };
    let done = w.run_on_main_thread(move || {
        retitle(&menu);
        unsafe { speak_system_menu(!words::english()) }
    });
    if let Err(e) = done {
        eprintln!("菜单栏没换语言：{e}")
    }
}

// 真实拖放和测试驱动共享预览、凭据和事件。WKWebView 返回窗口点，除以缩放倍数才是 CSS 像素。
pub fn drag_event(app: &App, drag: &DragDropEvent) -> Res<V> {
    let mut preview = app.drag_preview.lock().unwrap();
    let mut ticket = String::new();
    let (phase, x, y) = match drag {
        DragDropEvent::Enter { paths, position } | DragDropEvent::Drop { paths, position } => {
            let desk = app.desk.try_read().map_err(|_| bad(409, "正在换库"))?;
            *preview = imports::describe(paths, desk.as_ref().map(|d| d.root.as_path()));
            let phase = if matches!(drag, DragDropEvent::Drop { .. }) {
                ticket = app.ticket(paths.clone(), false);
                "drop"
            } else {
                "enter"
            };
            (phase, position.x, position.y)
        }
        DragDropEvent::Over { position } => ("over", position.x, position.y),
        DragDropEvent::Leave => ("leave", 0., 0.),
        _ => return Err(bad(400, "未知的拖放事件")),
    };
    let zoom = *app
        .zoom
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let detail = json!({
        "phase":phase, "ticket":ticket, "x":x/zoom, "y":y/zoom,
        "move":preview.1, "items":preview.0
    });
    if matches!(phase, "drop" | "leave") {
        *preview = (json!([]), false)
    }
    drop(preview);
    if let Some(w) = app.window.get() {
        send(w, "drag", &detail)
    }
    Ok(detail)
}
fn outside(url: &tauri::Url, origin: &str) {
    if is_test() {
        return;
    }
    if matches!(url.scheme(), "https" | "http")
        && (url.origin().ascii_serialization() != origin || url.path() == "/drawing")
    {
        let _ = std::process::Command::new("/usr/bin/open")
            .arg(url.as_str())
            .spawn()
            .map(|mut child| {
                thread::spawn(move || {
                    let _ = child.wait();
                })
            });
    }
}
fn shutdown(app: &Arc<App>) {
    static WAIT: AtomicBool = AtomicBool::new(false);
    if WAIT.swap(true, Ordering::AcqRel) {
        return;
    }
    let Some(w) = app.window.get() else { return };
    let Ok(desk) = app.desk.try_read() else {
        WAIT.store(false, Ordering::Release);
        return;
    };
    let transferring = desk
        .as_ref()
        .is_some_and(|d| imports::busy(d) || online::uploading(d));
    drop(desk);
    let installing = app.setup.busy();
    if (transferring || installing) && !unsafe { confirm_stop(installing) } {
        WAIT.store(false, Ordering::Release);
        return;
    }
    if chat::cutting() && !unsafe { confirm_cutting(chat::editing()) } {
        WAIT.store(false, Ordering::Release);
        return;
    }
    let _ = w.eval("document.activeElement?.blur()");
    let app = app.clone();
    chat::quit();
    thread::spawn(move || {
        // Agent 和它带起来的进程停干净了再往下走。
        while chat::busy() {
            thread::sleep(Duration::from_millis(50))
        }
        STOP.store(true, Ordering::Release);
        app.setup.stop();
        thread::sleep(Duration::from_millis(250));
        app.closing.store(true, Ordering::Release);
        while app.busy() {
            thread::sleep(Duration::from_millis(100))
        }
        if let Some(w) = app.window.get() {
            w.app_handle().exit(0)
        }
    });
}

// 加载完成与超时共用一次显窗机会。两者都到主线程再判定，避免刷新、切库抢焦点。
fn reveal(w: &WebviewWindow, once: Arc<Once>, loaded: bool, start: Instant) {
    if once.is_completed() {
        return;
    }
    let test = is_test().then(|| w.clone());
    let _ = w.with_webview(move |v| {
        once.call_once(|| {
            let focus = unsafe { show_initial_window(v.inner().cast(), loaded) };
            if let Some(test) = test {
                eprintln!(
                    "CuTable shown {}ms loaded={loaded} focus={focus} visible={}",
                    start.elapsed().as_millis(),
                    test.is_visible().unwrap_or(false)
                );
            }
        });
    });
}

pub fn run(app: Arc<App>, start: Instant) -> tauri::Result<()> {
    let state = app.clone();
    let menu_app = app.clone();
    let names = app.clone();
    words::load();
    *app.zoom.lock().unwrap() = saved_zoom();
    let tauri = tauri::Builder::default()
        .activate_ignoring_other_apps(false)
        .menu(move |handle| {
            let menu = Menu::default(handle)?;
            if let Some(MenuItemKind::Submenu(first)) = menu.items()?.first() {
                first.set_text("CuTable")?;
                first.insert(
                    &MenuItem::with_id(handle, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?,
                    2,
                )?;
                first.insert(&PredefinedMenuItem::separator(handle)?, 3)?;
            }
            for item in menu.items()? {
                if let MenuItemKind::Submenu(view) = item {
                    if view.text()? == "View" {
                        let add = |id, text, key| MenuItem::with_id(handle, id, text, true, Some(key));
                        view.prepend_items(&[
                            &add("zoom-in", "Zoom In", "Cmd+NumpadAdd")?,
                            &add("zoom-out", "Zoom Out", "Cmd+-")?,
                            &add("zoom-reset", "Actual Size", "Cmd+0")?,
                            &PredefinedMenuItem::separator(handle)?,
                        ])?;
                    }
                }
            }
            let mut named = names.menu.lock().unwrap();
            name_menu(menu.items()?, &mut named)?;
            retitle(&named);
            Ok(menu)
        })
        .on_menu_event(move |handle, event| {
            if !zoom(&menu_app, event.id().as_ref()) && event.id().as_ref() == "settings" {
                if let Some(w) = handle.get_webview_window("main") {
                    settings(&w)
                }
            }
        })
        .setup(move |tauri| {
            let origin = format!("http://127.0.0.1:{}", state.port);
            let url = WebviewUrl::External(origin.parse()?);
            let external = origin.clone();
            let page = origin.clone();
            let origin_key = origin.clone();
            let initial = tauri::LogicalSize::new(1280., 820.);
            let once = Arc::new(Once::new());
            let ready = once.clone();
            let loaded = state.clone();
            let mut builder = WebviewWindowBuilder::new(tauri, "main", url)
                .title("CuTable")
                .visible(false)
                // 让 Wry 关闭 WebKit 默认的白底。建窗后在 configure_webview 设动态底色。
                .background_color(tauri::window::Color(255, 255, 255, 255))
                .inner_size(initial.width, initial.height)
                .min_inner_size(780., 560.)
                .center()
                .title_bar_style(tauri::TitleBarStyle::Overlay)
                .hidden_title(true)
                .traffic_light_position(tauri::LogicalPosition::new(16., TAO_INSET))
                .incognito(is_test())
                .on_navigation(move |url| {
                    if url.origin().ascii_serialization() == origin {
                        return true;
                    }
                    outside(url, &origin);
                    false
                })
                .on_new_window(move |url, _| {
                    outside(&url, &external);
                    NewWindowResponse::Deny
                })
                .on_page_load(move |window, load| {
                    if !matches!(load.event(), tauri::webview::PageLoadEvent::Finished)
                        || load.url().origin().ascii_serialization() != page
                        || load.url().path() != "/"
                    {
                        return;
                    }
                    // 换库会重新加载页面。首次加载时赶在显示窗口之前。
                    apply_zoom(&window, *loaded.zoom.lock().unwrap());
                    if is_test() {
                        eprintln!("CuTable loaded {}ms", start.elapsed().as_millis());
                        if !ready.is_completed() && env::var_os("DESK_TEST_SKIP_READY").is_some() {
                            return;
                        }
                    }
                    reveal(&window, ready.clone(), true, start);
                });
            // 口令只给自己的首页，不写进 HTML，也不给别的地址。
            builder = builder.initialization_script(format!(
                "if(location.origin==={}&&location.pathname==='/')Object.defineProperty(window,'__cutableKey',{{value:{}}})",
                json!(origin_key),
                json!(chat::secret())
            ));
            if let Some(script) = driver::startup_script() {
                builder = builder.initialization_script(script);
            }
            let w = builder.build()?;
            // macOS 在居中 overlay 窗口时可能把高度向上取整一行。
            if w.inner_size()?.to_logical::<f64>(w.scale_factor()?).height > initial.height {
                w.set_size(initial)?;
            }
            state.window.set(w.clone()).ok();
            apply_zoom(&w, *state.zoom.lock().unwrap());
            w.with_webview(|v| unsafe {
                configure_webview(v.inner().cast());
                accept_plain_plus();
                speak_system_menu(!words::english())
            })?;
            driver::prepare_window(&w)?;
            let fallback = w.clone();
            thread::spawn(move || {
                thread::sleep(Duration::from_millis(1500));
                reveal(&fallback, once, false, start);
            });
            let owner = state.clone();
            w.on_window_event(move |event| {
                if let WindowEvent::DragDrop(drag) = event {
                    let _ = drag_event(&owner, drag);
                }
            });
            if is_test() {
                eprintln!(
                    "WK {} window {}ms visible={}",
                    tauri::webview_version().unwrap_or_default(),
                    start.elapsed().as_millis(),
                    w.is_visible()?
                )
            }
            Ok(())
        })
        .build(tauri::generate_context!())?;
    tauri.run(move |_, event| match event {
        RunEvent::WindowEvent {
            event: WindowEvent::CloseRequested { api, .. },
            ..
        } => {
            api.prevent_close();
            shutdown(&app)
        }
        RunEvent::ExitRequested { api, .. }
            if !app.closing.load(Ordering::Acquire) || app.busy() =>
        {
            api.prevent_exit();
            shutdown(&app)
        }
        _ => (),
    });
    Ok(())
}
