use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    io::{BufRead, BufReader, Read, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::{Duration, Instant, SystemTime},
};

struct Worker {
    child: Child,
    replies: mpsc::Receiver<String>,
    last_used: Instant,
}

static WORKER: Mutex<Option<Worker>> = Mutex::new(None);

impl Worker {
    fn start() -> Result<Self, String> {
        let shell =
            PathBuf::from(std::env::var_os("SystemRoot").ok_or("无法定位 Windows 系统目录。")?)
                .join("System32/WindowsPowerShell/v1.0/powershell.exe");
        let mut child = Command::new(shell)
            .args([
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                include_str!("presentation.ps1"),
            ])
            .creation_flags(0x08000000)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stdout = child.stdout.take().unwrap();
        let (tx, replies) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
        let pid = child.id();
        thread::spawn(move || loop {
            thread::sleep(Duration::from_secs(5));
            let Ok(mut slot) = WORKER.try_lock() else {
                continue;
            };
            let Some(worker) = slot.as_ref() else { break };
            if worker.child.id() != pid {
                break;
            }
            if worker.last_used.elapsed() >= Duration::from_secs(30) {
                let mut worker = slot.take().unwrap();
                drop(slot);
                // EOF releases the COM reference without quitting the user's PowerPoint.
                worker.child.stdin.take();
                let _ = worker.child.wait();
                break;
            }
        });
        Ok(Self {
            child,
            replies,
            last_used: Instant::now(),
        })
    }

    fn send(&mut self, message: &str) -> Result<(), String> {
        writeln!(self.child.stdin.as_mut().unwrap(), "{message}").map_err(|e| e.to_string())
    }

    fn convert(
        &mut self,
        source: &Path,
        output: &Path,
        image: &Path,
        active: &dyn Fn() -> bool,
        preview: impl FnOnce(Vec<u8>),
    ) -> Result<(), String> {
        let request = serde_json::json!({"source":office_path(source),"output":office_path(output),"image":office_path(image)});
        self.send(&request.to_string())?;
        let started = Instant::now();
        let receive = |worker: &Self| {
            worker
                .replies
                .recv_timeout(Duration::from_secs(90).saturating_sub(started.elapsed()))
                .map_err(|_| "幻灯片转换超时或服务已退出。".to_string())
        };
        let mut reply = receive(self)?;
        if matches!(reply.as_str(), "opened" | "slide") {
            let export = active();
            self.send(if export { "export" } else { "cancel" })?;
            if export && reply == "slide" {
                if let Ok(bytes) = fs::read(image) {
                    preview(bytes);
                }
            }
            reply = receive(self)?;
        }
        self.last_used = Instant::now();
        match reply.as_str() {
            "done" | "cancelled" => Ok(()),
            _ => Err("无法生成幻灯片页面，请确认已安装并激活 Microsoft PowerPoint，且文件没有密码保护。已切换文字速览。".into()),
        }
    }
}

fn cache_key(path: &Path, size: u64, modified: SystemTime) -> String {
    let mut hash = DefaultHasher::new();
    (path, size, modified).hash(&mut hash);
    format!("{:016x}", hash.finish())
}

fn valid_pdf(path: &Path) -> bool {
    let mut header = [0; 5];
    fs::File::open(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok()
        && &header == b"%PDF-"
}

fn office_path(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(&path).to_string()
    }
}

pub fn render(
    source: &Path,
    cache: &Path,
    active: impl Fn() -> bool,
    preview: impl FnOnce(Vec<u8>),
) -> Result<PathBuf, String> {
    let info = fs::metadata(source).map_err(|error| error.to_string())?;
    let modified = info.modified().map_err(|error| error.to_string())?;
    let key = cache_key(source, info.len(), modified);
    let output = cache.join(format!("{key}.pdf"));
    if valid_pdf(&output) {
        return Ok(output);
    }
    let mut slot = WORKER.lock().map_err(|error| error.to_string())?;
    if !active() {
        return Err("已取消预览".into());
    }
    // Another request may have completed the same deck while we waited.
    if valid_pdf(&output) {
        return Ok(output);
    }
    fs::create_dir_all(cache).map_err(|error| error.to_string())?;
    let pending = cache.join(format!("{key}.pending.pdf"));
    let image = cache.join(format!("{key}.png"));
    for path in [&pending, &image] {
        if path.exists() {
            fs::remove_file(path).map_err(|e| e.to_string())?;
        }
    }
    if slot.is_none() {
        *slot = Some(Worker::start()?);
    }
    let result = slot
        .as_mut()
        .unwrap()
        .convert(source, &pending, &image, &active, preview);
    let _ = fs::remove_file(&image);
    if let Err(error) = result {
        let mut worker = slot.take().unwrap();
        let _ = worker.child.kill();
        let _ = worker.child.wait();
        let _ = fs::remove_file(&pending);
        return Err(error);
    }
    if !active() || !valid_pdf(&pending) {
        let _ = fs::remove_file(&pending);
        return Err("幻灯片转换已取消或未生成有效页面。".into());
    }
    let updated = fs::metadata(source).map_err(|error| error.to_string())?;
    if updated.len() != info.len() || updated.modified().ok() != Some(modified) {
        let _ = fs::remove_file(&pending);
        return Err("转换期间文件发生变化，请重新打开预览。".into());
    }
    if output.exists() {
        fs::remove_file(&output).map_err(|error| error.to_string())?;
    }
    fs::rename(&pending, &output).map_err(|error| error.to_string())?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cache_tracks_source_and_changes() {
        let path = Path::new("deck.pptx");
        let time = SystemTime::UNIX_EPOCH;
        let key = cache_key(path, 1, time);
        assert_eq!(key, cache_key(path, 1, time));
        assert_ne!(key, cache_key(Path::new("other.pptx"), 1, time));
        assert_ne!(key, cache_key(path, 2, time));
        assert_ne!(key, cache_key(path, 1, time + Duration::from_nanos(100)));
    }

    #[test]
    fn com_paths_preserve_local_and_unc_names() {
        assert_eq!(office_path(Path::new(r"\\?\E:\deck.pptx")), r"E:\deck.pptx");
        assert_eq!(
            office_path(Path::new(r"\\?\UNC\server\share\deck.pptx")),
            r"\\server\share\deck.pptx"
        );
    }

    #[test]
    #[ignore = "requires a local PowerPoint installation and SPACEPREVIEW_TEST_PPT"]
    fn converts_real_deck_and_reuses_cache_without_modifying_source() {
        let source = fs::canonicalize(std::env::var("SPACEPREVIEW_TEST_PPT").unwrap()).unwrap();
        let original = fs::read(&source).unwrap();
        let cache =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../test-results/presentation-cache");
        let pdf = render(&source, &cache, || true, |_| {}).unwrap();
        assert!(valid_pdf(&pdf));
        let time = fs::metadata(&pdf).unwrap().modified().unwrap();
        assert_eq!(render(&source, &cache, || true, |_| {}).unwrap(), pdf);
        assert_eq!(fs::metadata(&pdf).unwrap().modified().unwrap(), time);
        assert_eq!(fs::read(source).unwrap(), original);
    }
}
