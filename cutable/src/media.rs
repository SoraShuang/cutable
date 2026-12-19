//! 本机播放器、缩略图和只读素材库。文件检查、定位与转码在阻塞线程中完成。
use crate::*;
use axum::{
    body::Body,
    http::{header, response::Builder, HeaderMap},
    response::Response,
};
use std::io::{Seek, SeekFrom};
use std::sync::Condvar;
use tokio::io::AsyncReadExt;
use tokio_util::io::ReaderStream;

#[path = "frames.rs"]
mod frames;

pub fn api(
    d: &Arc<Desk>,
    method: &str,
    path: &str,
    query: &Q,
    headers: &HeaderMap,
) -> Res<Response> {
    let head = method == "HEAD";
    match (method, path) {
        ("GET", "/api/music") => Ok(json_response(music(d)?)),
        ("GET", p) if p.starts_with("/gl/") => kit(d, &p[4..], headers),
        ("GET", "/drawing") => drawing(d, query),
        ("GET", "/thumb") => {
            let src = source(d, query, "不能为这个文件生成缩略图", |mime| {
                mime.starts_with("video/") || mime.starts_with("image/")
            })?;
            let jpeg = shrink(d, &src.file, &src.stat, q(query, "big") == "1")?;
            image(&jpeg, "image/jpeg")
        }
        ("GET", "/api/frames") => {
            let src = source(d, query, "不能打开这个文件", |mime| {
                mime.starts_with("video/")
            })?;
            Ok(json_response(src.playback(d)?.info.clone()))
        }
        ("GET" | "HEAD", "/media") => {
            let src = source(d, query, "这种文件不能在这里打开", |_| true)?;
            let file = match src.ext.as_str() {
                "mp4" if q(query, "player") == "1" => src
                    .playback(d)
                    .map(|clip| clip.media.clone())
                    .unwrap_or(src.file),
                "aif" | "aiff" | "aifc" => playable(d, &src.file, &src.stat)?,
                _ => src.file,
            };
            stream_media(&file, src.mime, head, headers)
        }
        ("GET", "/version/thumb") => match version_thumb(d, query) {
            Err(e) if q(query, "v") == "latest" && matches!(e.status, 404 | 422 | 500 | 503) => {
                finish(
                    Response::builder()
                        .status(204)
                        .header(header::CACHE_CONTROL, "no-store"),
                    Body::empty(),
                )
            }
            result => result,
        },
        ("GET", "/version/frames") | ("GET" | "HEAD", "/version/media") => {
            let (file, render) = versions::media(d, query)?;
            let ext = extension(Path::new(&render));
            // 同一散列在不同工程各有一份，不能跨工程借用媒体路径。
            let key = format!("{}|.{ext}", file.display());
            let clip = frames::playback(d, &file, &ext, key)?;
            if path == "/version/frames" {
                return Ok(json_response(clip.info.clone()));
            }
            let mime = media_type(&ext).ok_or_else(|| bad(403, "这种文件不能在这里打开"))?;
            stream_media(&clip.media, mime, head, headers)
        }
        _ => Err(bad(404, "没有这个页面")),
    }
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|s| s.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

fn media_type(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "mp4" | "m4v" | "mov" => "video/mp4",
        "webm" => "video/webm",
        "m4a" | "aif" | "aiff" | "aifc" => "audio/mp4",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => return None,
    })
}

struct Source {
    file: PathBuf,
    stat: fs::Metadata,
    ext: String,
    mime: &'static str,
}

impl Source {
    fn playback(&self, d: &Desk) -> Res<Arc<frames::Playback>> {
        frames::playback(d, &self.file, &self.ext, file_key(&self.file, &self.stat))
    }
}

fn source(d: &Desk, query: &Q, denied: &str, accepts: impl FnOnce(&str) -> bool) -> Res<Source> {
    let file = inside(d, q(query, "path"))?;
    let ext = extension(&file);
    let mime = media_type(&ext)
        .filter(|m| accepts(m))
        .ok_or_else(|| bad(403, denied))?;
    if file.strip_prefix(&d.root).map_or(true, |p| {
        p.iter().any(|n| n.as_encoded_bytes().starts_with(b"."))
    }) {
        return Err(bad(403, denied));
    }
    let stat = fs::symlink_metadata(&file)?;
    if !stat.is_file() {
        return Err(bad(400, "请选择文件"));
    }
    Ok(Source {
        file,
        stat,
        ext,
        mime,
    })
}

fn open_regular(path: &Path) -> Res<(fs::File, fs::Metadata)> {
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let stat = file.metadata()?;
    if !stat.is_file() {
        return Err(bad(404, "没有这个文件"));
    }
    Ok((file, stat))
}

fn response(mime: &str, cache: &str) -> Builder {
    axum::http::Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache)
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
}

fn finish(builder: Builder, body: Body) -> Res<Response> {
    builder.body(body).map_err(|e| bad(500, e.to_string()))
}

// 先打开文件再取长度。即使播放期间同名成片被替换，这次响应仍读同一个文件。
fn stream(
    builder: Builder,
    mut file: fs::File,
    offset: u64,
    length: u64,
    head: bool,
) -> Res<Response> {
    let builder = builder.header(header::CONTENT_LENGTH, length);
    if head || length == 0 {
        return finish(builder, Body::empty());
    }
    if offset > 0 {
        file.seek(SeekFrom::Start(offset))?;
    }
    let reader = tokio::fs::File::from_std(file).take(length);
    finish(
        builder,
        Body::from_stream(ReaderStream::with_capacity(reader, 64 * 1024)),
    )
}

// 按单段 Range 处理，返回左闭右开区间。语法不符时回到完整请求。
fn byte_range(value: &str, size: u64) -> Option<(u64, u64)> {
    let (left, right) = value.strip_prefix("bytes=")?.split_once('-')?;
    if (left.is_empty() && right.is_empty())
        || !left
            .bytes()
            .chain(right.bytes())
            .all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let parse = |s: &str| s.parse::<u64>().unwrap_or(u64::MAX);
    if left.is_empty() {
        return Some((size.saturating_sub(parse(right)), size));
    }
    let end = if right.is_empty() {
        size
    } else {
        parse(right).saturating_add(1).min(size)
    };
    Some((parse(left), end))
}

fn stream_media(path: &Path, mime: &str, head: bool, headers: &HeaderMap) -> Res<Response> {
    let (file, stat) = open_regular(path)?;
    let size = stat.len();
    let builder = response(mime, "private, max-age=60").header(header::ACCEPT_RANGES, "bytes");
    let range = headers
        .get(header::RANGE)
        .and_then(|s| s.to_str().ok())
        .and_then(|s| byte_range(s, size));
    let Some((start, end)) = range else {
        return stream(builder, file, 0, size, head);
    };
    if start >= end {
        let reply = axum::http::Response::builder()
            .status(416)
            .header(header::CONTENT_RANGE, format!("bytes */{size}"));
        return finish(reply, Body::empty());
    }
    let partial = builder.status(206).header(
        header::CONTENT_RANGE,
        format!("bytes {start}-{}/{size}", end - 1),
    );
    stream(partial, file, start, end - start, head)
}

fn image(path: &Path, mime: &str) -> Res<Response> {
    let (file, stat) = open_regular(path)?;
    finish(
        response(mime, "private, max-age=300"),
        Body::from_stream(ReaderStream::new(
            tokio::fs::File::from_std(file).take(stat.len()),
        )),
    )
}

fn drawing(d: &Arc<Desk>, query: &Q) -> Res<Response> {
    let file = if query.contains_key("history") {
        versions::history_image(d, query)?
    } else {
        let dir = versions::comment_project(d, q(query, "project"))?;
        let name = q(query, "name");
        let missing = || bad(404, "没有这张图");
        let stem = name.strip_suffix(".png").ok_or_else(missing)?;
        if !(1..=80).contains(&stem.len())
            || !stem
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        {
            return Err(missing());
        }
        versions::check_notes(&dir)?;
        dir.join(".v2/comments").join(name)
    };
    let stat = fs::symlink_metadata(&file)
        .ok()
        .filter(|m| m.is_file() && m.nlink() == 1)
        .ok_or_else(|| bad(404, "没有这张图"))?;
    let mut response = if q(query, "small") == "1" {
        image(&shrink(d, &file, &stat, false)?, "image/jpeg")?
    } else {
        image(&file, "image/png")?
    };
    if query.contains_key("history") {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
    }
    Ok(response)
}

fn file_key(file: &Path, stat: &fs::Metadata) -> String {
    format!("{}|{}|{}", file.display(), stat.len(), mtime(stat))
}

fn nonempty(file: &Path) -> bool {
    fs::symlink_metadata(file).is_ok_and(|s| s.is_file() && s.len() > 0)
}

// 封面、录音和时间对齐共用两个转码名额。同一目标只允许一个写入者。
static CONVERTING: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());
static READY: Condvar = Condvar::new();

struct Conversion {
    output: PathBuf,
    temp: PathBuf,
}

impl Drop for Conversion {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.temp);
        CONVERTING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .retain(|p| p != &self.output);
        READY.notify_all();
    }
}

fn cached(d: &Desk, key: &str, suffix: &str, make: impl FnOnce(&Path) -> Res<()>) -> Res<PathBuf> {
    let output = d
        .cache
        .join(format!("{}.{suffix}", hex_digest(key.as_bytes())));
    if nonempty(&output) {
        return Ok(output);
    }
    let mut active = CONVERTING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    while active.len() >= 2 || active.contains(&output) {
        if !active.contains(&output) && nonempty(&output) {
            return Ok(output);
        }
        active = READY
            .wait(active)
            .unwrap_or_else(std::sync::PoisonError::into_inner);
    }
    let job = Conversion {
        output: output.clone(),
        temp: d.cache.join(format!("{}.part.{suffix}", Uuid::new_v4())),
    };
    active.push(output.clone());
    drop(active);
    if !nonempty(&output) {
        fs::create_dir_all(&d.cache)?;
        make(&job.temp)?;
        if !nonempty(&job.temp) {
            return Err(bad(500, "没有生成缓存文件"));
        }
        fs::rename(&job.temp, &output)?;
    }
    Ok(output)
}

const MEDIA_FORMATS: &str = "mov,matroska,webm,image2,png_pipe,jpeg_pipe,webp_pipe,gif";
const VIDEO_FORMATS: &str = "mov,matroska,webm";
const VERSION_THUMB_SCALE: &str =
    "scale='min(320,iw)':'min(180,ih)':force_original_aspect_ratio=decrease";

struct Thumb<'a> {
    key: &'a str,
    suffix: &'a str,
    formats: &'a str,
    scale: &'a str,
    video: bool,
    missing_is_503: bool,
}

fn shrink(d: &Desk, file: &Path, stat: &fs::Metadata, big: bool) -> Res<PathBuf> {
    let key = file_key(file, stat);
    shrink_with(
        d,
        file,
        &Thumb {
            key: &key,
            suffix: if big { "big.jpg" } else { "jpg" },
            formats: MEDIA_FORMATS,
            scale: if big { "scale=1600:-2" } else { "scale=640:-2" },
            video: media_type(&extension(file)).is_some_and(|mime| mime.starts_with("video/")),
            missing_is_503: false,
        },
    )
}

fn shrink_with(d: &Desk, file: &Path, spec: &Thumb<'_>) -> Res<PathBuf> {
    cached(d, spec.key, spec.suffix, |temp| {
        if spec.missing_is_503 && find_tool("ffmpeg").is_none() {
            return Err(bad(503, "缺少 ffmpeg，无法生成缩略图"));
        }
        let src = file.to_string_lossy();
        let dst = temp.to_string_lossy();
        let input = [
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            spec.formats,
        ];
        let mut times = vec![0.0];
        if spec.video {
            let mut args = input.to_vec();
            args.extend([
                "-show_entries",
                "format=duration",
                "-of",
                "csv=p=0",
                src.as_ref(),
            ]);
            let seek = run("ffprobe", &args, &d.cache, 10)
                .ok()
                .and_then(|out| out.parse::<f64>().ok())
                .filter(|s| s.is_finite() && *s > 0.0)
                .map_or(1.0, |s| s * 0.12);
            times.insert(0, seek);
        }
        for time in times {
            let mut args = input.to_vec();
            args.push("-nostdin");
            let seconds = time.to_string();
            if time > 0.0 {
                args.extend(["-ss", seconds.as_str()]);
            }
            args.extend([
                "-i",
                src.as_ref(),
                "-frames:v",
                "1",
                "-vf",
                spec.scale,
                "-q:v",
                "3",
                dst.as_ref(),
            ]);
            match run("ffmpeg", &args, &d.cache, 30) {
                Ok(_) if nonempty(temp) => return Ok(()),
                Err(err) if spec.missing_is_503 && err.status == 503 => return Err(err),
                Err(err) if spec.missing_is_503 && err.msg.starts_with("无法运行 ffmpeg") => {
                    return Err(bad(503, "缺少 ffmpeg，无法生成缩略图"));
                }
                _ => {}
            }
            // 极短的视频可能在首次定位时已读完，再试第一帧。
            let _ = fs::remove_file(temp);
        }
        Err(bad(422, "读不到画面，无法生成缩略图"))
    })
}

fn version_thumb(d: &Arc<Desk>, query: &Q) -> Res<Response> {
    let (file, render) = if q(query, "v") == "latest" {
        versions::latest_media(d, query)?
    } else if q(query, "v") == "unsaved" {
        versions::unsaved_media(d, query)?
    } else {
        if q(query, "branch").is_empty() || q(query, "oid").is_empty() {
            return Err(bad(400, "缺少分支或版本标识"));
        }
        versions::media(d, query)?
    };
    let ext = extension(Path::new(&render));
    if !media_type(&ext).is_some_and(|mime| mime.starts_with("video/")) {
        return Err(bad(403, "不能为这个文件生成缩略图"));
    }
    let stat = fs::symlink_metadata(&file)
        .ok()
        .filter(fs::Metadata::is_file)
        .ok_or_else(|| bad(404, "本地找不到这一版成片"))?;
    // file 包含工程路径；已存对象无后缀，按 render 扩展名校验后显式按视频定位。
    let key = format!(
        "version-thumb|{}|{}:{}|.{ext}|320x180|12",
        file_key(&file, &stat),
        stat.ctime(),
        stat.ctime_nsec()
    );
    let jpeg = shrink_with(
        d,
        &file,
        &Thumb {
            key: &key,
            suffix: "vthumb.jpg",
            formats: VIDEO_FORMATS,
            scale: VERSION_THUMB_SCALE,
            video: true,
            missing_is_503: true,
        },
    )?;
    let mut response = image(&jpeg, "image/jpeg")?;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("private, no-cache"),
    );
    Ok(response)
}

fn playable(d: &Desk, file: &Path, stat: &fs::Metadata) -> Res<PathBuf> {
    cached(d, &file_key(file, stat), "m4a", |temp| {
        let encode = |encoder: &str| {
            run(
                "ffmpeg",
                &[
                    "-v",
                    "error",
                    "-nostdin",
                    "-protocol_whitelist",
                    "file",
                    "-format_whitelist",
                    "aiff",
                    "-i",
                    &file.to_string_lossy(),
                    "-vn",
                    "-c:a",
                    encoder,
                    "-b:a",
                    "128k",
                    "-movflags",
                    "+faststart",
                    &temp.to_string_lossy(),
                ],
                &d.cache,
                300,
            )
        };
        encode("aac_at")
            .or_else(|err| {
                if err.msg.contains("Unknown encoder") {
                    let _ = fs::remove_file(temp);
                    encode("aac")
                } else {
                    Err(err)
                }
            })
            .map_err(|err| {
                bad(
                    500,
                    format!(
                        "这段录音转不了：{}",
                        err.msg.chars().take(200).collect::<String>()
                    ),
                )
            })?;
        Ok(())
    })
}

fn kit_type(name: &str) -> Option<&'static str> {
    if name == "render.html" {
        return Some("text/html; charset=utf-8");
    }
    if !matches!(name.split_once('/')?.0, "js" | "css" | "fonts")
        || name.ends_with('/')
        || name.contains('\0')
        || name.split('/').any(|part| part.starts_with('.'))
    {
        return None;
    }
    Some(match Path::new(name).extension()?.to_str()? {
        "js" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "woff2" => "font/woff2",
        _ => return None,
    })
}

fn kit(d: &Desk, name: &str, headers: &HeaderMap) -> Res<Response> {
    let missing = || bad(404, "没有这个文件");
    let mime = kit_type(name).ok_or_else(missing)?;
    let file = inside(d, &format!("Graphics_library/{name}"))?;
    let resolved = file
        .strip_prefix(d.root.join("Graphics_library"))
        .ok()
        .and_then(Path::to_str);
    if resolved.and_then(kit_type) != Some(mime) || !file.is_file() {
        return Err(missing());
    }
    let (reader, stat) = open_regular(&file)?;
    let tag = format!("\"{}-{}\"", stat.len(), mtime(&stat).round() as i64);
    let mut builder = response(mime, "no-cache").header(header::ETAG, tag.as_str());
    if name == "render.html" {
        builder = builder.header(header::CONTENT_SECURITY_POLICY, CSP);
    }
    if headers
        .get(header::IF_NONE_MATCH)
        .is_some_and(|v| v.as_bytes() == tag.as_bytes())
    {
        return finish(builder.status(304), Body::empty());
    }
    stream(builder, reader, 0, stat.len(), false)
}

fn music(d: &Desk) -> Res<V> {
    let dir = d.root.join("Music_rep");
    let missing = || bad(404, "曲库找不到了，应该在「视频素材/Music_rep」");
    if !fs::symlink_metadata(&dir).is_ok_and(|s| s.is_dir()) {
        return Err(missing());
    }
    let library = dir.join("library.json");
    if let Err(err) = fs::symlink_metadata(&library) {
        if err.kind() == io::ErrorKind::NotFound {
            return Err(missing());
        }
    }
    let mut lib = read_json(&library)
        .map_err(|err| bad(500, format!("曲库的 library.json 读不出来：{err}")))?;
    let mut tracks = match lib.get_mut("tracks").map(V::take) {
        Some(V::Array(rows)) => rows,
        Some(V::Null) | None => Vec::new(),
        _ => return Err(bad(500, "曲库的 library.json 读不出来：曲目列表格式不对")),
    };
    let waves = dir.join("data/waves");
    let has_waves = fs::canonicalize(&waves).is_ok_and(|real| real == waves);
    for track in &mut tracks {
        let id = match &track["id"] {
            V::String(s) => s.clone(),
            value => value.to_string(),
        };
        let wave = Path::new(&id)
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|_| has_waves)
            .and_then(|id| read_json(&waves.join(format!("{id}.json"))).ok())
            .and_then(|mut doc| doc.get_mut("db").map(V::take))
            .filter(V::is_array)
            .unwrap_or_else(|| json!([]));
        let file = strv(track, "file");
        let exists = !file.is_empty()
            && !Path::new(file).is_absolute()
            && fs::canonicalize(dir.join(file)).is_ok_and(|p| p.starts_with(&dir) && p.is_file());
        let path = format!("Music_rep/{file}");
        let fields = track
            .as_object_mut()
            .ok_or_else(|| bad(500, "曲库的 library.json 读不出来：曲目格式不对"))?;
        fields.retain(|k, _| {
            !matches!(
                k.as_str(),
                "sha256" | "source_sha256" | "original_path" | "original_name"
            )
        });
        fields.insert("path".into(), V::String(path));
        fields.insert("exists".into(), V::Bool(exists));
        fields.insert("wave".into(), wave);
    }
    Ok(json!({"dir":dir, "tracks":tracks}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn single_range_handles_large_files_and_suffixes() {
        let size = 5_u64 << 30;
        assert_eq!(byte_range("bytes=0-0", size), Some((0, 1)));
        assert_eq!(
            byte_range("bytes=4294967296-", size),
            Some((1_u64 << 32, size))
        );
        assert_eq!(byte_range("bytes=-7", size), Some((size - 7, size)));
        assert_eq!(byte_range("bytes=-7", 2), Some((0, 2)));
        assert_eq!(byte_range("bytes=1-18446744073709551616", 3), Some((1, 3)));
        assert_eq!(byte_range("bytes=-0", size), Some((size, size)));
        assert_eq!(byte_range("bytes=0-", 0), Some((0, 0)));
        assert_eq!(byte_range("bytes=1-2,4-5", size), None);
        assert_eq!(byte_range("bytes=-", size), None);
    }

    #[test]
    fn graphics_library_rejects_hidden_and_non_asset_paths() {
        for name in [
            "js/.env.js",
            "fonts/../js/app.js",
            "dev/app.js",
            "js/x.html",
            "css/\0.css",
        ] {
            assert_eq!(kit_type(name), None);
        }
        assert_eq!(kit_type("fonts/set/a.woff2"), Some("font/woff2"));
    }

    #[test]
    fn version_thumb_requires_branch_and_oid_for_saved() {
        let d = Arc::new(Desk::new(PathBuf::new(), PathBuf::new(), PathBuf::new()));
        for pairs in [
            &[("project", "p"), ("v", "v1"), ("oid", "deadbeef")][..],
            &[("project", "p"), ("branch", "main"), ("v", "v1")][..],
            &[
                ("project", "p"),
                ("branch", ""),
                ("v", "v1"),
                ("oid", "deadbeef"),
            ][..],
            &[
                ("project", "p"),
                ("branch", "main"),
                ("v", "v1"),
                ("oid", ""),
            ][..],
        ] {
            let query: Q = pairs
                .iter()
                .map(|(k, v)| ((*k).into(), (*v).into()))
                .collect();
            assert_eq!(version_thumb(&d, &query).err().map(|e| e.status), Some(400));
        }
    }
}
