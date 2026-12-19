mod chapters;
mod common;
use common::*;
mod app;
mod archive;
mod driver;
mod imports;
mod library;
mod media;
mod online;
mod setup;
mod versions;
mod window;

use app::App;
use axum::{
    body::{to_bytes, Body},
    extract::{Query, Request, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use std::{net::TcpListener, sync::atomic::Ordering, time::Instant};

const CSP:&str="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' https://fonts.gstatic.com; connect-src 'self' https://fonts.googleapis.com; frame-ancestors 'none'";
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
        "/kit.js" => (include_bytes!("../../kit.js"), JS),
        "/music.js" => (include_bytes!("../../music.js"), JS),
        "/player.js" => (include_bytes!("../../player.js"), JS),
        "/raw.js" => (include_bytes!("../../raw.js"), JS),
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
    }
    let b = if method == "POST" {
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
    let mut v = match (m, p) {
        ("GET", "/api/versions" | "/api/version") | ("GET" | "POST", "/api/comments") => {
            versions::api(d, m, p, query, b)?
        }
        ("GET", "/api/review") | ("POST", "/api/push") => online::api(d, m, p, query, b)?,
        (
            "GET",
            "/api/frames" | "/api/music" | "/version/frames" | "/version/thumb" | "/drawing"
            | "/thumb",
        )
        | ("GET" | "HEAD", "/media" | "/version/media") => {
            return media::api(d, m, p, query, headers)
        }
        ("GET", s) if s.starts_with("/gl/") => {
            let decoded = percent_encoding::percent_decode_str(s)
                .decode_utf8()
                .map_err(|_| bad(400, "路径不对"))?;
            return media::api(d, m, &decoded, query, headers);
        }
        _ => archive::api(d, m, p, query, b)?,
    };
    if p == "/api/video" && m == "GET" {
        let (dirs, can_thumb) = setup.handoff_tools();
        v["toolDirs"] = json!(dirs);
        v["canThumb"] = json!(can_thumb);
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
