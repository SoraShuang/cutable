// 在单独的测试进程里设 HOME，不影响并行测试或用户的档案。
use crate::*;
use std::{os::unix::fs::symlink, process::Command};

#[test]
fn isolated_desktop() {
    if env::var("CUTABLE_TEST_PROCESS").as_deref() == Ok("1") {
        desktop_worker();
        return;
    }
    let tmp = env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("cutable-desktop-{}", Uuid::new_v4()));
    fs::create_dir(&tmp).unwrap();
    let status = Command::new(env::current_exe().unwrap())
        .args(["--exact", "app_tests::isolated_desktop", "--nocapture"])
        .env_remove("DESK_DATA")
        .env_remove("DESK_ROOT")
        .env("DESK_APP_DATA", tmp.join("support"))
        .env("HOME", &tmp)
        .env("TMPDIR", &tmp)
        .env("DESK_BIN", &tmp)
        .env("CUTABLE_TEST_PROCESS", "1")
        .status()
        .unwrap();
    fs::remove_dir_all(tmp).unwrap();
    assert!(status.success())
}

fn desktop_worker() {
    assert_eq!(env::var("CUTABLE_TEST_PROCESS").as_deref(), Ok("1"));
    library::test_environment().unwrap();
    let h = library::home();
    let root = h.join("库 A");
    let old = root.join("工作台");
    let other = h.join("库 B");
    fs::create_dir_all(&old).unwrap();
    fs::create_dir_all(&other).unwrap();
    assert!(library::initial().unwrap().is_none());
    // 没选过语言就跟着电脑，页面照例说一遍也不写文件。选过的下次打开还在。
    let lang = library::support().join("lang.json");
    words::load();
    let system = words::english();
    let own = json!(if system { "en" } else { "zh" });
    assert!(!words::set(&own).unwrap() && !lang.exists());
    words::set(&json!("zh")).unwrap();
    assert_eq!(words::say("选择"), "选择");
    assert!(words::set(&json!("en")).unwrap() && !words::set(&json!("en")).unwrap());
    assert_eq!(words::say("设置…"), "Settings…");
    for bad in [V::Null, json!("fr"), json!(1)] {
        assert_eq!(words::set(&bad).unwrap_err().status, 400);
    }
    words::load();
    assert!(words::english());
    assert!(words::set(&json!("zh")).unwrap());
    words::load();
    assert!(!words::english());
    fs::write(&lang, "{").unwrap();
    words::load();
    assert_eq!(words::english(), system);
    assert!(library::check_folder(Path::new("/")).is_err());
    fs::write(other.join("notes.txt"), "1").unwrap();
    assert!(library::check_folder(&other).unwrap().1);
    let videos = old.join("videos.json");
    let trash = old.join("已删除.json");
    let sample =
        br#"[{"id":"a","folder":"A","outlineFile":"1.md","headings":{"1":"A"},"extra":[false]}]"#;
    fs::write(&videos, sample).unwrap();
    fs::write(&trash, b"{").unwrap();
    // 第二份损坏时，第一份已经写进暂存目录，修复后必须能重试。
    assert!(library::choose(root.clone()).is_err());
    assert!(library::initial().unwrap().is_none());
    fs::write(&trash, b"[]").unwrap();
    fs::create_dir(root.join("A")).unwrap();
    let a = library::choose(root.clone()).unwrap();
    assert_eq!(fs::read(&a.data).unwrap(), sample);
    assert_eq!(
        fs::read(a.data.with_file_name("已删除.json")).unwrap(),
        b"[]"
    );
    let mut record = list(&a).unwrap();
    record[0]["title"] = json!("app 标题");
    save(&a.data, &record).unwrap();
    let b = library::choose(other.clone()).unwrap();
    assert_eq!(list(&b).unwrap(), json!([]));
    assert_ne!(a.data, b.data);
    assert_eq!(library::initial().unwrap().unwrap().root, other);
    let note = json!({"id":"c1","created_at":"2026-12-17T10:00:00Z","version":"unsaved"});
    let key = hex_digest(json!([root.join("A"), "main", "c1", note["created_at"]]).to_string());
    let legacy = h.join("Library/Caches/视频工作台/未存评论");
    fs::create_dir_all(&legacy).unwrap();
    let cache = legacy.join(format!("{key}.json"));
    let fp = json!({"hash":"abc","after":"v2"});
    save(&cache, &fp).unwrap();
    let renamed = h.join("改名后的库");
    fs::rename(&root, &renamed).unwrap();
    fs::create_dir(&root).unwrap();
    assert!(a.verify().is_err());
    let current = library::choose(renamed.clone()).unwrap();
    assert_eq!(list(&current).unwrap(), record);
    assert_eq!(
        versions::saved_fingerprint(&current, &renamed.join("A"), &note),
        Some(fp.clone())
    );
    assert_eq!(read_json(&cache).unwrap(), fp);
    assert_eq!(
        fs::read(renamed.join("工作台/videos.json")).unwrap(),
        sample
    );
    let mut invalid = record.clone();
    invalid[0]["folder"] = json!("link/../A");
    save(&current.data, &invalid).unwrap();
    let invalid_name = archive::api(
        &current,
        "POST",
        "/api/chapter",
        &Q::new(),
        &json!({"id":"a","name":"拒绝"}),
    );
    assert!(invalid_name.is_err());
    save(&current.data, &record).unwrap();
    let app = App::new(1, None);
    assert!(app.acquire().unwrap());
    let ticket = app.ticket(vec![other.clone()], false);
    let retry = app
        .api(
            "POST",
            "/api/app/pick",
            &Q::new(),
            &json!({"ticket":ticket}),
            0,
        )
        .unwrap();
    assert_eq!(retry.status(), 409);
    assert!(app
        .api(
            "POST",
            "/api/app/pick",
            &Q::new(),
            &json!({"ticket":ticket}),
            0
        )
        .is_err());
    let video = h.join("片头.mov");
    let text = h.join("说明.txt");
    let folder = h.join("文件夹");
    fs::write(&video, b"same-volume").unwrap();
    fs::write(&text, b"text").unwrap();
    fs::create_dir(&folder).unwrap();
    let ticket = app.ticket(vec![video.clone(), text.clone(), folder.clone()], false);
    let request = json!({"ticket":ticket,"id":"a","unit":"."});
    let start = app
        .api("POST", "/api/app/import", &Q::new(), &request, 0)
        .unwrap();
    let rt = tokio::runtime::Runtime::new().unwrap();
    let bytes = rt.block_on(to_bytes(start.into_body(), 4096)).unwrap();
    let reply: V = serde_json::from_slice(&bytes).unwrap();
    let id = strv(&reply, "task");
    assert!(app
        .api("POST", "/api/app/import", &Q::new(), &request, 0)
        .is_err());
    let d = app.desk.read().unwrap().as_ref().unwrap().clone();
    let status = || imports::status(&d, id, "").unwrap();
    for _ in 0..120 {
        if !imports::busy(&d) {
            break;
        }
        std::thread::sleep(Duration::from_millis(25))
    }
    let done = status();
    assert_eq!(done["state"], "done", "{done}");
    assert_eq!(done["results"][0]["result"], "moved");
    assert_eq!(done["results"][1]["result"], "skipped");
    assert_eq!(done["results"][2]["result"], "skipped");
    assert!(text.exists() && folder.exists() && !video.exists());
    fs::write(&video, b"new").unwrap();
    let clash = imports::status(&d, id, "undo").unwrap();
    assert_eq!(clash["results"][0]["result"], "same-name");
    assert_eq!(clash["undo"], true);
    assert_eq!(fs::read(&video).unwrap(), b"new");
    fs::remove_file(&video).unwrap();
    assert_eq!(imports::status(&d, id, "undo").unwrap()["undo"], false);
    assert_eq!(fs::read(&video).unwrap(), b"same-volume");
    let ticket = app.ticket(vec![video.clone()], false);
    fs::write(&video, b"changed").unwrap();
    assert!(app
        .api(
            "POST",
            "/api/app/import",
            &Q::new(),
            &json!({"ticket":ticket,"id":"a","unit":"."}),
            0
        )
        .is_err());
    let link = h.join("链接");
    symlink(&renamed, &link).unwrap();
    assert!(library::check_folder(&link).is_err());
    fs::remove_file(&current.data).unwrap();
    assert!(library::initial().is_err());
    assert!(list(&current).is_err());
}

// 可选。只在专门创建的空测试卷里创建一个随机子目录，使用前核对卷身份。
#[test]
#[ignore = "由 tests/volume.sh 挂载独立测试卷"]
fn mounted_volume() {
    let Some(mount) = env::var_os("CUTABLE_TEST_VOLUME") else {
        return;
    };
    let mount = fs::canonicalize(mount).unwrap();
    assert!(mount.starts_with("/private/tmp"));
    let dest = env::temp_dir()
        .canonicalize()
        .unwrap()
        .join(format!("cutable-dest-{}", Uuid::new_v4()));
    fs::create_dir(&dest).unwrap();
    assert_ne!(
        dest.metadata().unwrap().dev(),
        mount.metadata().unwrap().dev()
    );
    let src = mount.join(format!("cutable-src-{}", Uuid::new_v4()));
    fs::create_dir(&src).unwrap();
    let data = dest.join("videos.json");
    fs::create_dir(dest.join("A")).unwrap();
    save(&data, &json!([{"id":"a","folder":"A"}])).unwrap();
    let d = Arc::new(Desk::new(dest.clone(), data, dest.join("cache")));
    let small = src.join("跨卷.mp4");
    fs::write(&small, vec![17; 5 << 20]).unwrap();
    let large = src.join("中止.mov");
    fs::File::create(&large).unwrap().set_len(64 << 20).unwrap();
    let local = dest.join("本地.mp4");
    fs::write(&local, b"local").unwrap();
    let start = |paths: Vec<PathBuf>| {
        imports::start(&d, paths, "a", ".").unwrap()["task"]
            .as_str()
            .unwrap()
            .to_owned()
    };
    let await_result = |id: &str| {
        for _ in 0..2000 {
            if !imports::busy(&d) {
                break;
            }
            std::thread::sleep(Duration::from_millis(5))
        }
        imports::status(&d, id, "").unwrap()
    };
    let batch = vec![small.clone(), local.clone()];
    let (preview, moves) = imports::describe(&batch, Some(&dest));
    assert!(!moves && preview[0]["move"] == false && preview[1]["move"] == true);
    let id = start(batch);
    let result = await_result(&id);
    eprintln!("mixed {result}");
    assert_eq!(result["results"][0]["result"], "copied");
    assert_eq!(result["results"][1]["result"], "moved");
    let raw = dest.join("A/原片");
    assert_eq!(
        fs::read(raw.join("跨卷.mp4")).unwrap(),
        fs::read(&small).unwrap()
    );
    assert!(!local.exists());
    imports::status(&d, &id, "undo").unwrap();
    assert!(local.exists() && small.exists() && raw.join("跨卷.mp4").exists());
    let done = await_result(&start(vec![small.clone()]));
    assert_eq!(done["results"][0]["result"], "same-name");
    let id = start(vec![large.clone()]);
    let limit = Instant::now();
    while limit.elapsed() < Duration::from_secs(5) {
        let progress = imports::status(&d, &id, "").unwrap();
        if progress["bytes"].as_u64().unwrap() > 0 {
            eprintln!("cancel {progress}");
            imports::status(&d, &id, "cancel").unwrap();
            break;
        }
        std::thread::sleep(Duration::from_micros(200));
    }
    assert_eq!(await_result(&id)["state"], "cancelled");
    assert_eq!(large.metadata().unwrap().len(), 64 << 20);
    assert_eq!(fs::read_dir(raw).unwrap().count(), 1);
    fs::remove_dir_all(&dest).unwrap();
    fs::remove_dir_all(&src).unwrap();
}

// 测正式请求分支时不启动服务、不占用正式端口、不加载任何档案。
#[test]
fn no_window_driver_in_production() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .build()
        .unwrap();
    let app = Arc::new(App::new(4800, None));
    for path in ["/api/app/test", "/api/app/setup"] {
        for (method, body) in [
            ("POST", r#"{"eval":"1"}"#),
            ("POST", r#"{"appearance":"dark"}"#),
            ("POST", "{"),
            ("GET", ""),
        ] {
            let req = Request::builder()
                .method(method)
                .uri(path)
                .header("host", "127.0.0.1:4800")
                .header("origin", "http://127.0.0.1:4800")
                .body(Body::from(body))
                .unwrap();
            let err = rt
                .block_on(handle_request(app.clone(), Q::new(), req, false))
                .unwrap_err();
            assert_eq!(err.status, 404);
        }
    }
}
