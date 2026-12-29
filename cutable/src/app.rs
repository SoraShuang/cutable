use crate::*;
use axum::response::Response;
use std::{
    net::TcpListener,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        RwLock,
    },
    time::Instant,
};
use tauri::{Manager, WebviewWindow};

type Stamp = (u64, u64, u64, i64, i64);
fn stamp(p: &Path) -> Option<Stamp> {
    p.symlink_metadata().ok().map(|m| {
        if m.is_dir() {
            (m.dev(), m.ino(), 0, 0, 0)
        } else {
            (m.dev(), m.ino(), m.size(), m.mtime(), m.mtime_nsec())
        }
    })
}
struct Ticket {
    paths: Vec<PathBuf>,
    stamps: Vec<Option<Stamp>>,
    created: Instant,
    confirm: bool,
}
pub struct App {
    pub port: u16,
    pub setup: Arc<setup::Setup>,
    guard: Option<u16>,
    web: Mutex<bool>,
    pub window: OnceLock<WebviewWindow>,
    pub drag_preview: Mutex<(V, bool)>,
    pub zoom: Mutex<f64>,
    pub menu: Mutex<Vec<crate::window::Named>>,
    pub desk: RwLock<Option<Arc<Desk>>>,
    pub generation: AtomicU64,
    pub closing: AtomicBool,
    pub readers: std::sync::atomic::AtomicUsize,
    tickets: Mutex<HashMap<String, Ticket>>,
    picking: Mutex<()>,
}
impl App {
    pub fn new(port: u16, guard: Option<u16>) -> Self {
        Self {
            port,
            setup: Arc::default(),
            guard,
            web: Mutex::new(true),
            window: OnceLock::new(),
            drag_preview: Mutex::new((json!([]), false)),
            zoom: Mutex::new(1.),
            menu: Mutex::default(),
            desk: RwLock::new(None),
            generation: AtomicU64::new(0),
            closing: AtomicBool::new(false),
            readers: std::sync::atomic::AtomicUsize::new(0),
            tickets: Mutex::new(HashMap::new()),
            picking: Mutex::new(()),
        }
    }
    // 先占网页版端口，再读档案。旧标签页即使保留了地址，也只能拿到 503。
    pub fn acquire(&self) -> Res<bool> {
        let mut web = self
            .web
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !*web {
            return Ok(true);
        }
        if let Some(port) = self.guard {
            let sock = match TcpListener::bind(("127.0.0.1", port)) {
                Err(e) if e.kind() == io::ErrorKind::AddrInUse => return Ok(false),
                res => res?,
            };
            sock.set_nonblocking(true)?;
            let listener = tokio::net::TcpListener::from_std(sock)?;
            tokio::spawn(async move {
                let server = axum::Router::new().fallback(|| async {
                    (
                        axum::http::StatusCode::SERVICE_UNAVAILABLE,
                        "CuTable 正在运行",
                    )
                });
                if axum::serve(listener, server).await.is_err() {
                    std::process::abort()
                }
            });
        }
        *web = false;
        *self
            .desk
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = match library::initial() {
            Ok(desk) => desk,
            Err(e) if is_test() => return Err(e),
            Err(e) => {
                eprintln!("读取上次的档案失败：{e}");
                None
            }
        };
        if self.window.get().is_some() {
            self.setup.begin();
        }
        // 拿到端口才能动：同时只有一个 CuTable 在管这些 Agent。
        if !cfg!(test) {
            let desk = self.desk.read();
            let desk = desk.unwrap_or_else(std::sync::PoisonError::into_inner);
            chat::begin(desk.as_deref(), self.port, self.setup.clone());
            if let Some(d) = &*desk {
                folders::begin(d)
            }
        }
        Ok(true)
    }
    pub fn ticket(&self, paths: Vec<PathBuf>, confirm: bool) -> String {
        let id = Uuid::new_v4().to_string();
        let mut tickets = self
            .tickets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        tickets.retain(|_, t| t.created.elapsed() < Duration::from_secs(120));
        let stamps = paths.iter().map(|p| stamp(p)).collect();
        tickets.insert(
            id.clone(),
            Ticket {
                paths,
                stamps,
                created: Instant::now(),
                confirm,
            },
        );
        id
    }
    fn consume(&self, id: &str) -> Res<Ticket> {
        let t = self
            .tickets
            .lock()
            .unwrap()
            .remove(id)
            .filter(|t| t.created.elapsed() < Duration::from_secs(120))
            .ok_or_else(|| bad(409, "请重新拖入或选择"))?;
        if !t
            .paths
            .iter()
            .map(|p| stamp(p))
            .eq(t.stamps.iter().copied())
        {
            return Err(bad(409, "文件已经改变，请重新拖入"));
        }
        Ok(t)
    }
    pub fn busy(&self) -> bool {
        self.setup.busy()
            || self.readers.load(Ordering::Acquire) > 0
            || self.picking.try_lock().is_err()
            || self
                .desk
                .try_write()
                .map_or(true, |d| d.as_ref().is_some_and(active))
    }
    fn tools(&self) -> V {
        if let Some(v) = self.setup.flags() {
            return v;
        }
        V::Object(
            ["v2", "ffmpeg", "ffprobe", "git", "trash"]
                .into_iter()
                .map(|k| (k.to_owned(), V::Bool(find_tool(k).is_some())))
                .collect(),
        )
    }
    fn info(&self) -> V {
        let web = *self
            .web
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut desk = self
            .desk
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let lost = |d: &Arc<Desk>| !d.connected() && !active(d) && chat::leave(d).is_ok();
        if desk.as_ref().is_some_and(lost) {
            if let Some(old) = desk.take() {
                folders::leave(&old)
            }
            self.tickets
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .clear();
            self.generation.fetch_add(1, Ordering::Release);
        }
        let root = desk
            .as_ref()
            .map(|d| d.root.as_path())
            .unwrap_or(Path::new(""));
        let id = desk
            .as_ref()
            .map(|d| {
                if d.managed {
                    d.data
                        .parent()
                        .unwrap()
                        .file_name()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned()
                } else {
                    hex_digest(root.as_os_str().as_encoded_bytes())
                }
            })
            .unwrap_or_default();
        json!({"app":true,"libraryId":id,"state":if web{"web"}else if desk.is_none(){"pick"}else{"ready"},"root":root,"rootName":root.file_name().unwrap_or_default().to_string_lossy(),"tools":self.tools()})
    }
    fn window(&self) -> Res<&WebviewWindow> {
        self.window
            .get()
            .ok_or_else(|| bad(503, "请在 CuTable 窗口操作"))
    }
    fn pick(&self, b: &V) -> Res<Response> {
        let _exclusive = self
            .picking
            .try_lock()
            .map_err(|_| bad(409, "正在选择文件夹"))?;
        let token = strv(b, "ticket");
        let (p, confirmed) = if token.is_empty() {
            let Some(p) = crate::window::folder(self.window()?)? else {
                return Ok(json_response(json!({"cancelled":true})));
            };
            (p, false)
        } else {
            let mut t = self.consume(token)?;
            if t.paths.len() != 1 {
                return Err(bad(400, "请只选一个文件夹"));
            }
            (t.paths.remove(0), t.confirm && b["confirm"] == true)
        };
        let (root, unknown) = library::check_folder(&p)?;
        if unknown && !confirmed {
            let id = self.ticket(vec![root], true);
            return Ok(json_status(
                409,
                json!({"error":"这里不像视频素材文件夹","ticket":id,"confirm":true}),
            ));
        }
        let mut d = self
            .desk
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if d.as_ref().is_some_and(active) {
            return Err(bad(409, "正在上传或导入，请稍后再换"));
        }
        if let Some(old) = &*d {
            chat::leave(old)?;
            folders::leave(old)
        }
        match library::choose(root) {
            Ok(new) => {
                folders::begin(&new);
                *d = Some(new)
            }
            Err(e) => {
                if let Some(old) = &*d {
                    chat::stay(old);
                    folders::begin(old)
                }
                return Err(e);
            }
        }
        self.setup.picked();
        self.tickets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        self.generation.fetch_add(1, Ordering::Release);
        drop(d);
        Ok(json_response(self.info()))
    }
    fn current(&self, generation: u64) -> Res<Arc<Desk>> {
        let desk = self
            .desk
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if generation != self.generation.load(Ordering::Acquire) {
            return Err(bad(409, "素材目录已切换"));
        }
        let d = desk
            .as_ref()
            .ok_or_else(|| bad(503, "请先选择视频素材文件夹"))?;
        d.verify()?;
        Ok(d.clone())
    }
    // 列清单可能要好几秒，这期间不占着素材库的锁，不然整个页面都得等。
    fn folder(&self, b: &V, generation: u64) -> Res<V> {
        let _exclusive = self
            .picking
            .try_lock()
            .map_err(|_| bad(409, "正在选择文件夹"))?;
        let d = self.current(generation)?;
        let token = strv(b, "ticket");
        let path = if token.is_empty() {
            let Some(p) = crate::window::folder(self.window()?)? else {
                return Ok(json!({"cancelled":true}));
            };
            p
        } else {
            let mut t = self.consume(token)?;
            if t.paths.len() != 1 {
                return Err(bad(400, "一次只能拖一个文件夹"));
            }
            t.paths.remove(0)
        };
        let mut out = folders::look(&d, &path)?;
        if out["kind"] == "library" {
            out["ticket"] = json!(self.ticket(vec![path], false))
        }
        Ok(out)
    }
    pub fn api(&self, m: &str, p: &str, query: &Q, b: &V, generation: u64) -> Res<Response> {
        let v = match (m, p) {
            ("GET", "/api/app") => {
                self.acquire()?;
                self.info()
            }
            ("POST", "/api/app/quit") => {
                self.window()?.app_handle().exit(0);
                json!({"ok":true})
            }
            ("POST", "/api/app/drag") => {
                self.window()?
                    .start_dragging()
                    .map_err(|e| bad(500, e.to_string()))?;
                json!({"ok":true})
            }
            ("POST", "/api/app/lang") => {
                if words::set(&b["lang"])? {
                    crate::window::rename(self)
                }
                json!({"ok":true})
            }
            _ if *self
                .web
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner) =>
            {
                return Err(bad(503, "网页版正开着"))
            }
            ("GET" | "POST", "/api/app/setup") => self.setup.api(self.window()?, m, b)?,
            ("POST", "/api/app/tools") => {
                if self.window.get().is_some() {
                    self.setup.check()?;
                }
                self.tools()
            }
            ("POST", "/api/app/pick") => return self.pick(b),
            ("POST", "/api/app/folder") => self.folder(b, generation)?,
            // 停下来可能要等一会儿，也不占锁。
            ("POST", "/api/app/folder/copy") if b["action"] == "stop" => {
                folders::act(&self.current(generation)?, b)?
            }
            _ => {
                let desk = self
                    .desk
                    .read()
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                if generation != self.generation.load(Ordering::Acquire) {
                    return Err(bad(409, "素材目录已切换"));
                }
                let d = desk
                    .as_ref()
                    .ok_or_else(|| bad(503, "请先选择视频素材文件夹"))?;
                d.verify()?;
                match (m, p) {
                    ("GET", "/api/app/folder/copy") => {
                        return Ok(json_response(folders::status(d)))
                    }
                    ("POST", "/api/app/folder/copy") => {
                        return folders::act(d, b).map(json_response)
                    }
                    ("GET", "/api/app/folder/sort") => {
                        return folders::sorting(d, query).map(json_response)
                    }
                    ("POST", "/api/app/folder/sort") => {
                        return folders::sort(d, b).map(json_response)
                    }
                    ("GET", "/api/app/folder/pic") => return folders::pic(d, query),
                    _ => (),
                }
                let _view = chapters::view(d)?;
                match (m, p) {
                    ("GET", "/api/app/import") => imports::status(d, q(query, "task"), "")?,
                    ("POST", "/api/app/import") => match strv(b, "action") {
                        "cancel" | "undo" => {
                            imports::status(d, strv(b, "task"), strv(b, "action"))?
                        }
                        "" => {
                            let t = self.consume(strv(b, "ticket"))?;
                            imports::start(d, t.paths, strv(b, "id"), strv(b, "unit"))?
                        }
                        _ => return Err(bad(400, "操作不对")),
                    },
                    _ => return Err(bad(404, "没有这个页面")),
                }
            }
        };
        Ok(json_response(v))
    }
}
fn active(d: &Arc<Desk>) -> bool {
    online::busy(d) || imports::busy(d) || folders::busy(d)
}
