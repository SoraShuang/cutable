mod chapters;
mod common;
use common::*;
mod app;
mod archive;
mod chat;
mod driver;
mod folders;
mod imports;
mod library;
mod media;
mod online;
mod setup;
mod versions;
mod window;
mod words;

use app::App;
use axum::{
    body::{to_bytes, Body},
    extract::{Query, Request, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use std::{net::TcpListener, sync::atomic::Ordering, time::Instant};

const CSP:&str="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";
fn json_status(code: u16, v: V) -> Response {
    (
        StatusCode::from_u16(code).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR),
        [
            (header::CONTENT_TYPE, "application/json; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        v.to_string(),
    )
        .into_response()
}
fn json_response(v: V) -> Response {
    json_status(200, v)
}
impl IntoResponse for ErrMsg {
    fn into_response(self) -> Response {
        json_status(self.status, json!({"error":self.msg}))
    }
}
fn asset(p: &str) -> Option<Response> {
    const JS: &str = "text/javascript; charset=utf-8";
    let (data, mime): (&'static [u8], &str) = match p {
        "/" => (
            include_bytes!("../../index.html"),
            "text/html; charset=utf-8",
        ),
        "/player.js" => (include_bytes!("../../player.js"), JS),
        "/raw.js" => (include_bytes!("../../raw.js"), JS),
        "/chat.js" => (include_bytes!("../../chat.js"), JS),
        "/words.js" => (include_bytes!("../../words.js"), JS),
        "/en.json" => (
            include_bytes!("../../en.json"),
            "application/json; charset=utf-8",
        ),
        "/icons.svg" => (include_bytes!("../../icons.svg"), "image/svg+xml"),
        "/logo/models/gpt.svg" => (include_bytes!("../../logo/models/gpt.svg"), "image/svg+xml"),
        "/logo/models/claude.svg" => (
            include_bytes!("../../logo/models/claude.svg"),
            "image/svg+xml",
        ),
        "/logo/models/gemini.svg" => (
            include_bytes!("../../logo/models/gemini.svg"),
            "image/svg+xml",
        ),
        "/logo.png" => (
            include_bytes!("../../logo/cutable-icon/mark.png"),
            "image/png",
        ),
        _ => return None,
    };
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header("X-Content-Type-Options", "nosniff");
    if p == "/" {
        response = response
            .header("X-Frame-Options", "DENY")
            .header("Content-Security-Policy", CSP)
            .header("Cache-Control", "no-store")
    } else {
        response = response.header("Cache-Control", "no-cache")
    }
    Some(response.body(Body::from(data)).unwrap())
}
// 访达的图标是苹果的，不放进程序，用的时候从系统里转一张。
// 只转一次，同时来的一起等；转不出来就一直是 404，页面有别的图标顶上。
fn finder() -> Res<Response> {
    static ICON: OnceLock<Option<Vec<u8>>> = OnceLock::new();
    let icon = ICON.get_or_init(|| {
        let icns = env::var("DESK_FINDER_ICON").ok().filter(|_| is_test());
        let icns = icns.unwrap_or_else(|| {
            "/System/Library/CoreServices/Finder.app/Contents/Resources/Finder.icns".into()
        });
        let out = env::temp_dir().join(format!("cutable-finder-{}.png", Uuid::new_v4()));
        let args = ["-s", "format", "png", "-Z", "128", &icns, "--out"];
        let done = run(
            "/usr/bin/sips",
            &[&args[..], &[out.to_str()?]].concat(),
            Path::new("/"),
            5,
        );
        // 没有源文件时 sips 也说成功，所以看它写出来的东西。
        let png = done.ok().and_then(|_| fs::read(&out).ok());
        let _ = fs::remove_file(&out);
        png.filter(|b| b.starts_with(b"\x89PNG\r\n\x1a\n"))
    });
    let png = icon.as_deref().ok_or_else(|| bad(404, "没有访达图标"))?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "private, max-age=86400"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
        png,
    )
        .into_response())
}
async fn parse_body(body: Body, limit: usize) -> Res<V> {
    let bytes = to_bytes(body, limit * 3)
        .await
        .map_err(|_| bad(413, "内容太大"))?;
    if bytes.is_empty() {
        return Ok(json!({}));
    }
    let s = std::str::from_utf8(&bytes).map_err(|_| bad(400, "请求格式不对"))?;
    if s.encode_utf16().count() > limit {
        return Err(bad(413, "内容太大"));
    }
    serde_json::from_str::<V>(s)
        .ok()
        .filter(|v| v.is_object() || v.is_array())
        .ok_or_else(|| bad(400, "请求格式不对"))
}
// 纯媒体请求可在切库后继续完成。只保留原库的 Arc，长转码不阻塞切库。
struct Reader<'a>(&'a App);
impl Drop for Reader<'_> {
    fn drop(&mut self) {
        self.0.readers.fetch_sub(1, Ordering::Release);
    }
}
async fn handle(
    State(app): State<Arc<App>>,
    Query(query): Query<Q>,
    req: Request,
) -> Res<Response> {
    handle_request(app, query, req, is_test()).await
}

async fn handle_request(app: Arc<App>, query: Q, req: Request, testing: bool) -> Res<Response> {
    let generation = app.generation.load(Ordering::Acquire);
    let (parts, body) = req.into_parts();
    let headers = parts.headers;
    let hdr = |k: &str| headers.get(k).and_then(|s| s.to_str().ok()).unwrap_or("");
    let host = hdr("host");
    if host != format!("127.0.0.1:{}", app.port) && host != format!("localhost:{}", app.port) {
        return Err(bad(403, "只能在本机打开"));
    }
    let path = parts.uri.path().to_owned();
    let method = parts.method.as_str().to_owned();
    // MCP 只给本机 CLI。浏览器即使从自己的页面发来，也不能用这一轮的口令。
    if path == "/agent/mcp" {
        if headers.contains_key("origin")
            || headers.contains_key("sec-fetch-site")
            || headers.contains_key("sec-fetch-dest")
            || headers.get_all("host").iter().count() != 1
            || headers.get_all("authorization").iter().count() != 1
        {
            return Err(bad(403, "只供本机 Agent 使用"));
        }
        let permit = chat::permit(hdr("authorization"))?;
        if method != "POST" {
            return Err(bad(405, "只收 POST"));
        }
        let body = parse_body(body, 500_000).await?;
        return tokio::task::spawn_blocking(move || chat::mcp(permit, body))
            .await
            .map_err(|_| bad(500, "工具调用失败"))?;
    }
    if path.starts_with("/api/") && hdr("authorization").starts_with("Bearer ") {
        return Err(bad(403, "这里只供工作台使用"));
    }
    // 无窗口时不开放安装，非测试应用不开放驱动。先于读取请求体判断。
    let setup = path == "/api/app/setup";
    if setup && (app.window.get().is_none() || !matches!(method.as_str(), "GET" | "POST")) {
        return Err(bad(404, "没有这个页面"));
    }
    let driver = path == "/api/app/test";
    if driver && (!testing || method != "POST") {
        return Err(bad(404, "没有这个页面"));
    }
    if path != "/" && matches!(hdr("sec-fetch-site"), "cross-site" | "same-site")
        || (method == "POST" || setup && !hdr("origin").is_empty())
            && hdr("origin") != format!("http://{host}")
    {
        return Err(bad(403, "不接受其他网站的请求"));
    }
    // 对话能启动全权限的 Agent，读写都要窗口里那个口令。
    if chat::owns(&path) && !chat::allowed(hdr("x-cutable-key")) {
        return Err(bad(403, "请在 CuTable 窗口里用"));
    }
    if setup {
        if !query.is_empty()
            || method == "POST"
                && !hdr("content-type")
                    .split(';')
                    .next()
                    .unwrap_or("")
                    .trim()
                    .eq_ignore_ascii_case("application/json")
        {
            return Err(bad(400, "请求格式不对"));
        }
    }
    if method == "GET" {
        if let Some(r) = asset(&path) {
            return Ok(r);
        }
        if path == "/logo/finder.png" {
            return tokio::task::spawn_blocking(finder)
                .await
                .map_err(|_| bad(500, "请求处理失败"))?;
        }
    }
    // 贴的图原样收，不是 JSON。
    let mut picture = None;
    let b = if method == "POST" && path == "/api/chat/image" {
        let bytes = to_bytes(body, chat::PICTURE * 3).await;
        picture = Some(bytes.map_err(|_| bad(413, "图片太大"))?);
        V::Null
    } else if method == "POST" {
        parse_body(
            body,
            if setup {
                2048
            } else if path == "/api/comments" {
                24_000_000
            } else {
                4_000_000
            },
        )
        .await?
    } else {
        V::Null
    };
    tokio::task::spawn_blocking(move || {
        if app.closing.load(Ordering::Acquire) && path != "/api/app/import" {
            return Err(bad(503, "正在退出"));
        }
        if driver {
            return driver::run(&app, &b).map(json_response);
        }
        if path == "/api/app" || path.starts_with("/api/app/") {
            return app.api(&method, &path, &query, &b, generation);
        }
        if path == "/api/chat/link" {
            return chat::api(None, &method, &path, &query, &b);
        }
        let guard = app
            .desk
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if app.generation.load(Ordering::Acquire) != generation {
            return Err(bad(409, "素材目录已切换"));
        }
        let d = guard
            .as_ref()
            .ok_or_else(|| bad(503, "请先关闭网页版并选择视频素材文件夹"))?;
        d.verify()?;
        if chat::owns(&path) {
            let owned = d.clone();
            drop(guard);
            return match picture {
                Some(bytes) => chat::keep(&owned, &query, &bytes).map(json_response),
                None => chat::api(Some(owned), &method, &path, &query, &b),
            };
        }
        if matches!(
            path.as_str(),
            "/api/frames"
                | "/version/frames"
                | "/version/thumb"
                | "/thumb"
                | "/drawing"
                | "/media"
                | "/version/media"
        ) {
            app.readers.fetch_add(1, Ordering::AcqRel);
            let _reader = Reader(&app);
            let owned = d.clone();
            drop(guard);
            return dispatch(&app.setup, &owned, &method, &path, &query, &b, &headers);
        }
        if method == "POST" && path == "/api/chapter/edit" {
            return chapters::edit(d, &b).map(json_response);
        }
        if method == "POST" && path == "/api/remove" {
            let d = d.clone();
            drop(guard);
            folders::hush(&d, &b["ids"]);
            let view = chapters::view(&d)?;
            let mut v = archive::api(&d, &method, &path, &query, &b)?;
            drop(view);
            let copied = folders::removed(&d, &b["ids"]);
            if copied != json!({}) {
                v["copied"] = copied
            }
            return Ok(json_response(v));
        }
        let _view = chapters::view(d)?;
        dispatch(&app.setup, d, &method, &path, &query, &b, &headers)
    })
    .await
    .map_err(|_| bad(500, "请求处理失败"))?
}
fn dispatch(
    setup: &setup::Setup,
    d: &Arc<Desk>,
    m: &str,
    p: &str,
    query: &Q,
    b: &V,
    headers: &HeaderMap,
) -> Res<Response> {
    if m == "POST" {
        if matches!(p, "/api/chapter" | "/api/raw") {
            folders::waiting(d, strv(b, "id"))?
        }
        let at = match p {
            "/api/comments" | "/api/push" => strv(b, "project").to_owned(),
            "/api/raw" => {
                let mut all = list(d)?.as_array().cloned().unwrap_or_default();
                let v = archive::get_video(d, &mut all, b["id"].as_str())?;
                format!("{}/{}", strv(&v, "folder"), strv(b, "unit"))
            }
            _ => String::new(),
        };
        if !at.is_empty() && folders::pending(d, &d.root.join(at)) {
            return Err(bad(409, "还在复制，好了再改"));
        }
    }
    let mut v = match (m, p) {
        ("GET", "/api/versions" | "/api/version") | ("GET" | "POST", "/api/comments") => {
            versions::api(d, m, p, query, b)?
        }
        ("GET", "/api/review") | ("POST", "/api/push") => online::api(d, m, p, query, b)?,
        (
            "GET",
            "/api/frames" | "/version/frames" | "/version/thumb" | "/drawing" | "/thumb",
        )
        | ("GET" | "HEAD", "/media" | "/version/media") => {
            return media::api(d, m, p, query, headers)
        }
        _ => archive::api(d, m, p, query, b)?,
    };
    if p == "/api/video" && m == "GET" {
        let (dirs, can_thumb) = setup.handoff_tools();
        v["toolDirs"] = json!(dirs);
        v["canThumb"] = json!(can_thumb);
        for c in v["chapters"].as_array_mut().into_iter().flatten() {
            let dir = d.root.join(strv(c, "path"));
            let on = chat::running(d, &dir, c["root"] == true);
            c["chat"] = on.then_some("running").into();
        }
    }
    Ok(json_response(v))
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let start = Instant::now();
    let headless = env::args().any(|s| s == "--headless");
    let (port, guard) = if is_test() {
        library::test_environment()?;
        let port = env::var("PORT")?.parse::<u16>()?;
        let guard = env::var("DESK_GUARD_PORT")
            .ok()
            .map(|s| s.parse::<u16>())
            .transpose()?;
        if matches!(port, 0 | 4400 | 4410)
            || matches!(guard, Some(0 | 4400 | 4410))
            || guard == Some(port)
        {
            return Err("测试请使用独立端口".into());
        }
        (port, guard)
    } else {
        if headless || env::var_os("DESK_DATA").is_some() || env::var_os("DESK_BIN").is_some() {
            return Err("测试必须指定 DESK_ROOT 和 DESK_DATA，或指定 DESK_APP_DATA".into());
        }
        (4410, Some(4400))
    };
    let socket = TcpListener::bind(("127.0.0.1", port))?;
    socket.set_nonblocking(true)?;
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(4)
        .enable_all()
        .build()?;
    let app = Arc::new(App::new(port, guard));
    let task = {
        let _guard = rt.enter();
        if app.acquire()? && !headless {
            app.setup.begin();
        }
        let listener = tokio::net::TcpListener::from_std(socket)?;
        let router = Router::new().fallback(handle).with_state(app.clone());
        rt.spawn(async move { axum::serve(listener, router).await })
    };
    println!(
        "CuTable http://127.0.0.1:{port} {}ms",
        start.elapsed().as_millis()
    );
    if headless {
        rt.block_on(task)??;
    } else {
        window::run(app, start)?
    }
    Ok(())
}
#[cfg(test)]
mod app_tests;
