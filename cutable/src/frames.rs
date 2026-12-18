//! 帧表和播放文件必须成对使用。正偏移 MP4 的副本只放在缓存里。
use super::*;
use std::collections::VecDeque;

pub(super) struct Playback {
    pub media: PathBuf,
    pub info: V,
}

struct Entry {
    key: String,
    result: Mutex<Option<Arc<Playback>>>,
}

// 只在查找时锁住队列。并发的播放器和帧表请求共用一次探测，失败后可以重试。
static TIMING: Mutex<VecDeque<Arc<Entry>>> = Mutex::new(VecDeque::new());

pub(super) fn playback(d: &Desk, file: &Path, ext: &str, key: String) -> Res<Arc<Playback>> {
    let entry = {
        let mut entries = TIMING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if let Some(hit) = entries.iter().find(|e| e.key == key) {
            Arc::clone(hit)
        } else {
            let next = Arc::new(Entry {
                key,
                result: Mutex::new(None),
            });
            if entries.len() >= 128 {
                entries.pop_front();
            }
            entries.push_back(Arc::clone(&next));
            next
        }
    };
    let mut result = entry
        .result
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(hit) = result.as_ref() {
        if hit.media == file || nonempty(&hit.media) {
            return Ok(Arc::clone(hit));
        }
    }
    let clip = Arc::new(inspect(d, file, ext, &entry.key)?);
    *result = Some(Arc::clone(&clip));
    Ok(clip)
}

fn align_start(d: &Desk, file: &Path, key: &str) -> Res<PathBuf> {
    cached(d, key, "aligned.mp4", |tmp| {
        run(
            "ffmpeg",
            &[
                "-v",
                "error",
                "-nostdin",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                "mov",
                "-i",
                &file.to_string_lossy(),
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
                "-c",
                "copy",
                "-movflags",
                "+faststart",
                &tmp.to_string_lossy(),
            ],
            &d.cache,
            120,
        )?;
        Ok(())
    })
}

fn bad_rate() -> ErrMsg {
    bad(422, "读不出这个成片的帧率")
}

fn probe(file: &Path, entries: &str) -> Res<V> {
    let out = run(
        "ffprobe",
        &[
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,matroska,webm",
            "-select_streams",
            "v:0",
            "-show_entries",
            entries,
            "-of",
            "json",
            &file.to_string_lossy(),
        ],
        &env::temp_dir(),
        60,
    )
    .map_err(|_| bad_rate())?;
    serde_json::from_str(&out).map_err(|_| bad_rate())
}

fn number(value: &V) -> Option<f64> {
    value
        .as_f64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|x| x.is_finite())
}

fn fraction(text: &str, sep: char) -> Option<f64> {
    let (a, b) = text.split_once(sep)?;
    let (a, b) = (a.parse::<u64>().ok()?, b.parse::<u64>().ok()?);
    (a > 0 && b > 0).then(|| a as f64 / b as f64)
}

fn inspect(d: &Desk, file: &Path, ext: &str, key: &str) -> Res<Playback> {
    const FIELDS: &str = "format=start_time:stream=width,height,sample_aspect_ratio,r_frame_rate,avg_frame_rate,nb_frames,start_time:stream_side_data=rotation";
    let mut raw = probe(file, FIELDS)?;
    let mut media = file.to_owned();
    // 保留音视频有意错开的起点。只有整体起点与视频起点一致时才无损重封装。
    let start = number(&raw["format"]["start_time"]).unwrap_or_default();
    if ext == "mp4" && start > 0.0 && Some(start) == number(&raw["streams"][0]["start_time"]) {
        if let Ok(aligned) = align_start(d, file, key) {
            raw = probe(&aligned, FIELDS)?;
            media = aligned;
        }
    }
    let info = frame_info(&raw["streams"][0], || probe(&media, "packet=pts_time"))?;
    Ok(Playback { info, media })
}

fn frame_info(video: &V, read_packets: impl FnOnce() -> Res<V>) -> Res<V> {
    let mut width = number(&video["width"]).unwrap_or_default();
    let mut height = number(&video["height"]).unwrap_or_default();
    if width <= 0.0 || height <= 0.0 {
        return Err(bad(422, "读不出这个成片的画面"));
    }
    width *= fraction(strv(video, "sample_aspect_ratio"), ':').unwrap_or(1.0);
    let rotation = video["side_data_list"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|side| number(&side["rotation"]))
        .find(|&r| r != 0.0)
        .unwrap_or_default();
    if rotation.abs() % 180.0 == 90.0 {
        std::mem::swap(&mut width, &mut height);
    }
    let ratio = width / height;
    let start = number(&video["start_time"]).unwrap_or_default();
    let fps = fraction(strv(video, "avg_frame_rate"), '/').unwrap_or_default();
    let rate = fraction(strv(video, "r_frame_rate"), '/').unwrap_or_default();
    let count = number(&video["nb_frames"]).unwrap_or_default() as u64;
    if count > 0 && rate > 0.0 && (fps / rate - 1.0).abs() < 1e-4 {
        return Ok(json!({"ratio":ratio, "start":start, "fps":fps, "count":count}));
    }

    // 变帧率视频按显示时刻排序，B 帧的解码顺序不能用于逐帧定位。
    let packets = read_packets()?;
    let mut times: Vec<_> = packets["packets"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| number(&p["pts_time"]))
        .collect();
    if times.is_empty() {
        return Err(bad_rate());
    }
    times.sort_unstable_by(f64::total_cmp);
    Ok(json!({"ratio":ratio, "start":start, "count":times.len(), "times":times}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_rate_uses_display_aspect_ratio_and_skips_packet_scan() {
        let video = json!({
            "width":720, "height":576, "sample_aspect_ratio":"16:15",
            "side_data_list":[{}, {"rotation":-90}], "start_time":"0.125000",
            "avg_frame_rate":"30000/1001", "r_frame_rate":"30000/1001", "nb_frames":"90"
        });
        let info = frame_info(&video, || panic!("unexpected packet scan")).ok();
        assert_eq!(
            info,
            Some(json!({
                "ratio":0.75, "start":0.125, "fps":30000.0/1001.0, "count":90
            }))
        );
    }

    #[test]
    fn variable_rate_sorts_valid_presentation_timestamps() {
        let video = json!({
            "width":640, "height":320, "avg_frame_rate":"24/1", "r_frame_rate":"30/1", "nb_frames":"4"
        });
        let info = frame_info(&video, || Ok(json!({"packets":[
            {"pts_time":"0.10"}, {"pts_time":"0.00"}, {}, {"pts_time":"NaN"}, {"pts_time":"0.04"}
        ]}))).ok();
        assert_eq!(
            info,
            Some(json!({
                "ratio":2.0, "start":0.0, "count":3, "times":[0.0, 0.04, 0.10]
            }))
        );
    }
}
