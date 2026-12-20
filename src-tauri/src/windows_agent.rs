//! In-process Windows integration. The hook only inspects native focus and queues work;
//! Shell COM runs on its own apartment so it can never stall keyboard delivery.
use std::{
    cell::Cell,
    path::Path,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc::{sync_channel, SyncSender},
        OnceLock,
    },
};
use tauri::{AppHandle, Manager};
use windows::{
    core::Interface,
    Win32::{
        Foundation::{E_NOTIMPL, HWND, LPARAM, LRESULT, WPARAM},
        System::{
            Com::{
                CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, IDispatch,
                IServiceProvider, CLSCTX_ALL, COINIT_APARTMENTTHREADED,
            },
            LibraryLoader::GetModuleHandleW,
            Variant::VARIANT,
        },
        UI::{
            Input::KeyboardAndMouse::GetAsyncKeyState,
            Shell::{
                IFolderView2, IShellBrowser, IShellItem, IShellWindows, IWebBrowserApp,
                SID_STopLevelBrowser, ShellWindows, SIGDN_FILESYSPATH, SVGIO_SELECTION,
                SVSI_DESELECTOTHERS, SVSI_ENSUREVISIBLE, SVSI_FOCUSED, SVSI_SELECT, SWC_DESKTOP,
                SWFO_NEEDDISPATCH,
            },
            WindowsAndMessaging::*,
        },
    },
};

static ENABLED: AtomicBool = AtomicBool::new(true);
static RUNNING: AtomicBool = AtomicBool::new(false);
static COM_READY: AtomicBool = AtomicBool::new(false);
static SOURCE_WINDOW: AtomicUsize = AtomicUsize::new(0);
static SOURCE_VIEW: AtomicUsize = AtomicUsize::new(0);
static NAV_GENERATION: AtomicUsize = AtomicUsize::new(0);
thread_local! { static READ_VIEW: Cell<usize> = const { Cell::new(0) }; }
static REQUESTS: OnceLock<SyncSender<(usize, bool)>> = OnceLock::new();
#[derive(Clone, Copy, Default)]
struct SpaceGesture {
    held: bool,
    pending: Option<(usize, bool)>,
}

impl SpaceGesture {
    fn keydown(&mut self, candidate: Option<(usize, bool)>) -> bool {
        if !self.held {
            self.held = true;
            self.pending = candidate;
        }
        self.pending.is_some()
    }

    fn keyup(&mut self) -> Option<(usize, bool)> {
        // Clear state BEFORE sending a request that can change window focus.
        self.held = false;
        self.pending.take()
    }
}

thread_local! { static SPACE: Cell<SpaceGesture> = const { Cell::new(SpaceGesture { held: false, pending: None }) }; }
thread_local! { static SHORTCUT_CONFIG: Cell<u32> = const { Cell::new(32 | (49 << 8)) }; }

pub fn set_enabled(enabled: bool) {
    ENABLED.store(enabled, Ordering::Relaxed);
}
pub fn is_enabled() -> bool {
    ENABLED.load(Ordering::Relaxed)
}

pub fn external_source(handle: usize) {
    cancel_navigation();
    SOURCE_VIEW.store(0, Ordering::Relaxed);
    unsafe {
        let source = HWND(handle as *mut _);
        let mut process = 0;
        GetWindowThreadProcessId(source, Some(&mut process));
        if process != std::process::id() {
            SOURCE_WINDOW.store(handle, Ordering::Relaxed);
        }
        crate::diagnostics::record(format!("external source class={}", class_name(source)));
    }
}
pub fn status() -> serde_json::Value {
    serde_json::json!({"supported": true, "enabled": ENABLED.load(Ordering::Relaxed), "running": RUNNING.load(Ordering::Relaxed) && COM_READY.load(Ordering::Relaxed)})
}

pub fn hide_preview(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    cancel_navigation();
    crate::diagnostics::record("native hide-preview");
    unsafe {
        let was_foreground = GetForegroundWindow().0 == window.hwnd()?.0;
        window.hide()?;
        let source = HWND(SOURCE_WINDOW.swap(0, Ordering::Relaxed) as *mut _);
        // Explicitly return keyboard focus after closing. On blur, preserve the
        // other app the user chose instead of activating Explorer over it.
        if was_foreground && !source.0.is_null() && IsWindow(Some(source)).as_bool() {
            let _ = SetForegroundWindow(source);
        }
    }
    Ok(())
}

unsafe fn class_name(hwnd: HWND) -> String {
    let mut buffer = [0u16; 128];
    let length = GetClassNameW(hwnd, &mut buffer);
    String::from_utf16_lossy(&buffer[..length.max(0) as usize])
}

// Modern Chromium file pickers use a system dialog owned by the browser.
unsafe fn browser_file_dialog(window: HWND) -> bool {
    class_name(window) == "#32770"
        && GetWindow(window, GW_OWNER).is_ok_and(|owner| class_name(owner) == "Chrome_WidgetWin_1")
}

unsafe fn file_list_has_focus(foreground: HWND) -> bool {
    if crate::everything::is_window_class(&class_name(foreground)) {
        return focused_window(foreground)
            .is_some_and(|focus| crate::everything::has_list_focus(foreground, focus));
    }
    if !matches!(
        class_name(foreground).as_str(),
        "CabinetWClass" | "ExploreWClass" | "Progman" | "WorkerW"
    ) && !browser_file_dialog(foreground)
    {
        return false;
    }
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    if GetGUIThreadInfo(GetWindowThreadProcessId(foreground, None), &mut info).is_err() {
        return false;
    }
    // A Shell list can retain a caret after focus returns from the preview.
    // Only the focused control and its ancestry determine whether this is a file list.
    // Edit/address/search controls and the navigation tree retain normal Space input.
    if !matches!(
        class_name(info.hwndFocus).as_str(),
        "DirectUIHWND" | "SysListView32" | "SHELLDLL_DefView"
    ) {
        return false;
    }
    let mut current = info.hwndFocus;
    for _ in 0..12 {
        if class_name(current) == "SHELLDLL_DefView" {
            return true;
        }
        if current == foreground {
            break;
        }
        current = match GetParent(current) {
            Ok(parent) => parent,
            Err(_) => break,
        };
    }
    false
}

unsafe extern "system" fn keyboard_hook(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
    if code >= 0 {
        let key = &*(data.0 as *const KBDLLHOOKSTRUCT);
        let config = crate::shortcut::current();
        if SHORTCUT_CONFIG.replace(config) != config {
            SPACE.set(SpaceGesture::default());
        }
        if key.vkCode == config & 255 {
            if crate::diagnostics::enabled() {
                let foreground = GetForegroundWindow();
                let mut info = GUITHREADINFO {
                    cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                    ..Default::default()
                };
                let _ = GetGUIThreadInfo(GetWindowThreadProcessId(foreground, None), &mut info);
                crate::diagnostics::record(format!("key msg={} time={} flags={} held={} suppress={} fg={:?}/{} focus={} eligible={} enabled={}", message.0, key.time, key.flags.0, SPACE.get().held, SPACE.get().pending.is_some(), foreground, class_name(foreground), class_name(info.hwndFocus), file_list_has_focus(foreground), ENABLED.load(Ordering::Relaxed)));
            }
            if message.0 == WM_KEYUP as usize || message.0 == WM_SYSKEYUP as usize {
                let mut gesture = SPACE.get();
                let pending = gesture.keyup();
                SPACE.set(gesture);
                if let Some(request) = pending {
                    if ENABLED.load(Ordering::Relaxed) {
                        if let Some(sender) = REQUESTS.get() {
                            let queued = sender.try_send(request);
                            crate::diagnostics::record(format!(
                                "release request queued={}",
                                queued.is_ok()
                            ));
                        }
                    }
                    return LRESULT(1);
                }
            } else if message.0 == WM_KEYDOWN as usize || message.0 == WM_SYSKEYDOWN as usize {
                let foreground = GetForegroundWindow();
                let eligible = ENABLED.load(Ordering::Relaxed)
                    && crate::shortcut::matches(
                        config,
                        GetAsyncKeyState(0x11) < 0,
                        GetAsyncKeyState(0x12) < 0,
                        GetAsyncKeyState(0x5B) < 0 || GetAsyncKeyState(0x5C) < 0,
                    )
                    && file_list_has_focus(foreground);
                let candidate =
                    eligible.then(|| (foreground.0 as usize, GetAsyncKeyState(0x10) < 0));
                let mut gesture = SPACE.get();
                let suppress = gesture.keydown(candidate);
                SPACE.set(gesture);
                if suppress {
                    return LRESULT(1);
                }
            }
        }
    }
    CallNextHookEx(None, code, message, data)
}

unsafe fn focused_window(foreground: HWND) -> Option<HWND> {
    let mut info = GUITHREADINFO {
        cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
        ..Default::default()
    };
    GetGUIThreadInfo(GetWindowThreadProcessId(foreground, None), &mut info).ok()?;
    (!info.hwndFocus.0.is_null()).then_some(info.hwndFocus)
}

unsafe fn folder_from_browser(
    dispatch: IDispatch,
    foreground: HWND,
    desktop: bool,
) -> windows::core::Result<Option<(IFolderView2, HWND)>> {
    if !desktop {
        let browser: IWebBrowserApp = dispatch.cast()?;
        if browser.HWND()?.0 != foreground.0 as isize {
            return Ok(None);
        }
    }
    let provider: IServiceProvider = dispatch.cast()?;
    let browser: IShellBrowser = provider.QueryService(&SID_STopLevelBrowser)?;
    let view = browser.QueryActiveShellView()?;
    let view_window = view.GetWindow()?;
    if !IsWindowVisible(view_window).as_bool() {
        return Ok(None);
    }
    if !desktop && !IsChild(foreground, view_window).as_bool() {
        return Ok(None);
    }
    let folder: IFolderView2 = view.cast()?;
    Ok(Some((folder, view_window)))
}

unsafe fn paths_from_browser(
    dispatch: IDispatch,
    foreground: HWND,
    desktop: bool,
) -> windows::core::Result<Vec<String>> {
    let Some((folder, view_window)) = folder_from_browser(dispatch, foreground, desktop)? else {
        return Ok(Vec::new());
    };
    // Capture only the tab holding keyboard focus. Navigation later uses this
    // captured view while our preview window owns foreground focus.
    if !desktop
        && !focused_window(foreground)
            .is_some_and(|focus| focus == view_window || IsChild(view_window, focus).as_bool())
    {
        return Ok(Vec::new());
    }
    READ_VIEW.set(view_window.0 as usize);
    if folder.ItemCount(SVGIO_SELECTION)? == 0 {
        return Ok(Vec::new());
    }
    let items = folder.GetSelection(false)?;
    let mut paths = Vec::new();
    let count = items.GetCount()?;
    let mut directories = 0;
    let mut filesystem_items = 0;
    for index in 0..count.min(100) {
        let item = items.GetItemAt(index)?;
        if let Ok(raw) = item.GetDisplayName(SIGDN_FILESYSPATH) {
            let path = raw.to_string();
            CoTaskMemFree(Some(raw.0.cast()));
            if let Ok(path) = path {
                filesystem_items += 1;
                if Path::new(&path).is_file() {
                    paths.push(path);
                } else if Path::new(&path).is_dir() {
                    directories += 1;
                    paths.push(path);
                }
            }
        }
    }
    crate::diagnostics::record(format!("selection items={count} files={} directories={directories} filesystem_items={filesystem_items}", paths.len()));
    if paths.is_empty() && count > 0 {
        let message = if filesystem_items == 0 {
            "所选项目没有本地文件路径，暂不支持此类系统图标预览。"
        } else {
            "所选文件不存在或无法读取，请检查文件是否可访问。"
        };
        return Err(windows::core::Error::new(E_NOTIMPL, message));
    }
    Ok(paths)
}

// The address bar uses shell names for known folders, including redirected desktops.
fn picker_folder(address: &str) -> Option<std::path::PathBuf> {
    use windows::Win32::UI::Shell::*;
    let id = match address {
        "桌面" | "Desktop" => FOLDERID_Desktop,
        "下载" | "下載" | "Downloads" => FOLDERID_Downloads,
        "文档" | "文件" | "Documents" => FOLDERID_Documents,
        "图片" | "圖片" | "Pictures" => FOLDERID_Pictures,
        "音乐" | "音樂" | "Music" => FOLDERID_Music,
        "视频" | "影片" | "Videos" => FOLDERID_Videos,
        _ => return Some(address.into()),
    };
    unsafe {
        let raw = SHGetKnownFolderPath(&id, KF_FLAG_DEFAULT, None).ok()?;
        let path = raw.to_string().ok();
        CoTaskMemFree(Some(raw.0.cast()));
        path.map(Into::into)
    }
}

// Resolve a visible filename only if it uniquely identifies an entry. Explorer can hide
// extensions, so a displayed name may match either the complete name or a stem.
fn dialog_file(folder: &Path, label: &str) -> Option<String> {
    if !matches!(folder.components().next(), Some(std::path::Component::Prefix(prefix))
        if matches!(prefix.kind(), std::path::Prefix::Disk(_)))
        || !folder.is_absolute()
        || label.is_empty()
        || label.contains(['/', '\\', ':'])
    {
        return None;
    }
    let mut found = None;
    let mut entries = std::fs::read_dir(folder).ok()?;
    for entry in entries.by_ref().take(10_000) {
        let path = entry.ok()?.path();
        let matches = |name: Option<&std::ffi::OsStr>| name.is_some_and(|name| name == label);
        if matches(path.file_name()) || (matches(path.file_stem()) && path.is_file()) {
            if found.is_some() || !(path.is_file() || path.is_dir()) {
                return None;
            }
            found = path.to_str().map(str::to_owned);
        }
    }
    if entries.next().is_some() {
        return None;
    }
    found
}

unsafe fn dialog_selection(window: HWND) -> windows::core::Result<Vec<String>> {
    use windows::Win32::UI::Accessibility::*;
    if GetForegroundWindow() != window || !file_list_has_focus(window) {
        return Ok(Vec::new());
    }
    let ui: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_ALL)?;
    let root = ui.ElementFromHandle(window)?;
    let focus = ui.GetFocusedElement()?;
    // Focus can be on a cell inside the row, or on the list after navigation.
    let walker = ui.ControlViewWalker()?;
    let mut row = focus.clone();
    for _ in 0..5 {
        let kind = row.CurrentControlType()?;
        if kind == UIA_ListItemControlTypeId || kind == UIA_ListControlTypeId {
            break;
        }
        if ui.CompareElements(&row, &root)?.as_bool() {
            return Ok(Vec::new());
        }
        row = walker.GetParentElement(&row)?;
    }
    let kind = row.CurrentControlType()?;
    let list = if kind == UIA_ListItemControlTypeId {
        let item: IUIAutomationSelectionItemPattern =
            row.GetCurrentPatternAs(UIA_SelectionItemPatternId)?;
        item.CurrentSelectionContainer()?
    } else if kind == UIA_ListControlTypeId {
        row.clone()
    } else {
        return Ok(Vec::new());
    };
    let selection: IUIAutomationSelectionPattern =
        list.GetCurrentPatternAs(UIA_SelectionPatternId)?;
    let items = selection.GetCurrentSelection()?;
    let count = items.Length()?;
    let target = match count {
        0 if kind == UIA_ListItemControlTypeId => row,
        1 => {
            let selected = items.GetElement(0)?;
            if kind == UIA_ListItemControlTypeId && !ui.CompareElements(&row, &selected)?.as_bool()
            {
                return Ok(Vec::new());
            }
            selected
        }
        _ => return Ok(Vec::new()),
    };
    let label = target.CurrentName()?.to_string();
    let condition = ui.CreatePropertyCondition(
        UIA_ClassNamePropertyId,
        &VARIANT::from(windows::core::BSTR::from("ToolbarWindow32")),
    )?;
    let elements = root.FindAll(TreeScope_Descendants, &condition)?;
    let mut folder = None;
    for index in 0..elements.Length()?.min(2048) {
        let element = elements.GetElement(index)?;
        let name = element.CurrentName()?.to_string();
        // Ignore unrelated toolbars and hidden address bars from the previous view.
        if element.CurrentIsOffscreen()?.as_bool() {
            continue;
        }
        let path = ["Address:", "地址:", "地址：", "位址:", "位址："]
            .iter()
            .find_map(|prefix| name.strip_prefix(prefix));
        if let Some(path) = path {
            if folder
                .replace((element, name.clone(), path.trim().to_owned()))
                .is_some()
            {
                return Ok(Vec::new());
            }
        }
    }
    let Some((address, original, folder)) = folder else {
        return Ok(Vec::new());
    };
    let file = picker_folder(&folder).and_then(|path| dialog_file(&path, &label));
    let current = selection.GetCurrentSelection()?;
    // The picker reuses its top-level HWND across navigation, even when
    // the new folder contains a row with exactly the same display name.
    if GetForegroundWindow() != window
        || !file_list_has_focus(window)
        || address.CurrentName()?.to_string() != original
        || current.Length()? != count
        || (count == 1
            && !ui
                .CompareElements(&target, &current.GetElement(0)?)?
                .as_bool())
        || target.CurrentName()?.to_string() != label
        || !ui
            .CompareElements(&focus, &ui.GetFocusedElement()?)?
            .as_bool()
    {
        return Ok(Vec::new());
    }
    Ok(file.into_iter().collect())
}

unsafe fn selected_paths(foreground: HWND) -> windows::core::Result<Vec<String>> {
    if browser_file_dialog(foreground) {
        READ_VIEW.set(0);
        return dialog_selection(foreground);
    }
    if crate::everything::is_window_class(&class_name(foreground)) {
        READ_VIEW.set(0);
        let (paths, list) = crate::everything::selected_paths(foreground)?;
        READ_VIEW.set(list.0 as usize);
        return Ok(paths);
    }
    let shell: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)?;
    if matches!(class_name(foreground).as_str(), "Progman" | "WorkerW") {
        let empty = VARIANT::default();
        let location = VARIANT::from(0i32); // CSIDL_DESKTOP
        let mut handle = 0;
        let desktop = shell.FindWindowSW(
            &location,
            &empty,
            SWC_DESKTOP,
            &mut handle,
            SWFO_NEEDDISPATCH,
        )?;
        return paths_from_browser(desktop, foreground, true);
    }
    let mut selection_error = None;
    for index in 0..shell.Count()? {
        if let Ok(dispatch) = shell.Item(&VARIANT::from(index)) {
            match paths_from_browser(dispatch, foreground, false) {
                Ok(paths) if !paths.is_empty() => return Ok(paths),
                Err(error) => selection_error = Some(error),
                _ => (),
            }
        }
    }
    selection_error.map_or_else(|| Ok(Vec::new()), Err)
}

pub fn start(app: AppHandle) {
    let (sender, receiver) = sync_channel::<(usize, bool)>(1);
    if REQUESTS.set(sender).is_err() {
        return;
    }
    std::thread::spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_APARTMENTTHREADED).is_err() {
            return;
        }
        COM_READY.store(true, Ordering::Relaxed);
        while let Ok((handle, text)) = receiver.recv() {
            crate::diagnostics::record("worker received");
            let foreground = HWND(handle as *mut _);
            // Focus was validated when the key was pressed. Rechecking child focus here
            // used to silently discard an accepted press during Explorer focus changes.
            if GetForegroundWindow() != foreground {
                crate::diagnostics::record("worker cancelled: foreground changed");
                continue;
            }
            let paths = read_selection(
                || GetForegroundWindow() == foreground,
                || selected_paths(foreground),
                || std::thread::sleep(std::time::Duration::from_millis(30)),
            );
            match paths {
                Ok(paths) if !paths.is_empty() && GetForegroundWindow() == foreground => {
                    crate::diagnostics::record(format!("selection count={}", paths.len()));
                    let source_view = READ_VIEW.get();
                    let file_manager = !browser_file_dialog(foreground);
                    if app.get_webview_window("main").is_some() {
                        let preview_app = app.clone();
                        let _ = app.run_on_main_thread(move || {
                            // The COM result may have waited in the UI queue.
                            if GetForegroundWindow().0 as usize != handle {
                                crate::diagnostics::record("UI cancelled: foreground changed");
                                return;
                            }
                            cancel_navigation();
                            SOURCE_VIEW.store(source_view, Ordering::Relaxed);
                            SOURCE_WINDOW.store(handle, Ordering::Relaxed);
                            // Share startup queuing with Open With / single-instance requests.
                            // A successful emit before the WebView subscribes otherwise loses the file.
                            crate::show_preview_files(&preview_app, paths, text, file_manager);
                        });
                    }
                }
                result => {
                    let message = match result {
                        Err(error) => format!("{}", error.message()),
                        _ => "没有读取到文件或文件夹，请选中项目后再按 Space。".into(),
                    };
                    crate::diagnostics::record(format!("selection unavailable: {message}"));
                }
            }
        }
    });
    std::thread::spawn(move || unsafe {
        let module = GetModuleHandleW(None).ok().map(|m| m.into());
        if let Ok(hook) = SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_hook), module, 0) {
            RUNNING.store(true, Ordering::Relaxed);
            let mut message = MSG::default();
            while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
            let _ = UnhookWindowsHookEx(hook);
            RUNNING.store(false, Ordering::Relaxed);
        }
    });
}

// Explorer can publish a new selection just after a click. Retry the same press
// briefly on the COM worker, never on the keyboard hook, and stop if the user leaves.
fn read_selection(
    mut still_current: impl FnMut() -> bool,
    mut read: impl FnMut() -> windows::core::Result<Vec<String>>,
    mut pause: impl FnMut(),
) -> windows::core::Result<Vec<String>> {
    for attempt in 0..4 {
        if !still_current() {
            return Ok(Vec::new());
        }
        let result = read();
        if result.as_ref().is_ok_and(|paths| !paths.is_empty()) || attempt == 3 {
            return result;
        }
        pause();
    }
    unreachable!()
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "set SPACEPREVIEW_TEST_PICKER to the expected path or - for no preview"]
    fn reads_browser_picker_selection() {
        let expected = std::env::var("SPACEPREVIEW_TEST_PICKER").unwrap();
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap();
            let window = GetForegroundWindow();
            assert!(browser_file_dialog(window));
            let result = selected_paths(window);
            CoUninitialize();
            let paths = result.unwrap();
            if expected == "-" {
                assert!(paths.is_empty());
            } else {
                assert_eq!(paths, vec![expected]);
            }
        }
    }

    #[test]
    fn dialog_requires_an_unambiguous_local_filename() {
        let folder =
            std::env::temp_dir().join(format!("spacepreview-dialog-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        let first = folder.join("演示.txt");
        let second = folder.join("演示.pdf");
        std::fs::write(&first, b"demo").unwrap();
        assert_eq!(
            super::dialog_file(&folder, "演示"),
            first.to_str().map(str::to_owned)
        );
        assert!(super::dialog_file(&folder, "../演示.txt").is_none());
        std::fs::write(&second, b"demo").unwrap();
        assert!(super::dialog_file(&folder, "演示").is_none());
        assert_eq!(
            super::dialog_file(&folder, "演示.txt"),
            first.to_str().map(str::to_owned)
        );
        std::fs::remove_file(first).unwrap();
        std::fs::remove_file(second).unwrap();
        std::fs::remove_dir(folder).unwrap();
    }

    #[test]
    fn picker_resolves_folders_and_same_names_after_navigation() {
        let root = std::env::temp_dir().join(format!("spacepreview-nav-{}", std::process::id()));
        let sub = root.join("项目.v2");
        std::fs::create_dir_all(&sub).unwrap();
        assert_eq!(dialog_file(&root, "项目.v2").as_deref(), sub.to_str());
        assert!(dialog_file(&root, "项目").is_none());
        for dir in [&root, &sub] {
            std::fs::write(dir.join("Alpha.txt"), b"demo").unwrap();
        }
        for dir in [&root, &sub, &root] {
            assert_eq!(
                dialog_file(dir, "Alpha").as_deref(),
                dir.join("Alpha.txt").to_str()
            );
        }
        assert!(picker_folder("桌面").unwrap().is_absolute());
        for dir in [&sub, &root] {
            std::fs::remove_file(dir.join("Alpha.txt")).unwrap();
            std::fs::remove_dir(dir).unwrap();
        }
    }

    use super::*;

    #[test]
    fn consecutive_previews_dispatch_once_on_release_and_reset_before_focus_changes() {
        let mut gesture = SpaceGesture::default();
        for source in [1, 2, 3, 4, 5] {
            assert!(gesture.keydown(Some((source, false))));
            // Holding Space must neither dispatch early nor replace the captured source.
            assert!(gesture.keydown(Some((99, true))));
            assert_eq!(gesture.keyup(), Some((source, false)));
            assert!(!gesture.held);
            assert_eq!(gesture.pending, None);
            // The preview can now appear/disappear without losing a required key-up.
            assert_eq!(gesture.keyup(), None);
        }
    }

    #[test]
    fn typing_and_closing_in_preview_do_not_arm_an_explorer_request() {
        let mut gesture = SpaceGesture::default();
        assert!(!gesture.keydown(None));
        assert!(!gesture.keydown(Some((1, false))));
        assert_eq!(gesture.keyup(), None);
        assert!(gesture.keydown(Some((2, true))));
        assert_eq!(gesture.keyup(), Some((2, true)));
    }

    #[test]
    fn one_press_waits_for_explorer_to_publish_selection() {
        let mut reads = 0;
        let paths = read_selection(
            || true,
            || {
                reads += 1;
                Ok(if reads < 3 {
                    vec![]
                } else {
                    vec!["next.txt".into()]
                })
            },
            || {},
        )
        .unwrap();
        assert_eq!(paths, vec!["next.txt"]);
        assert_eq!(reads, 3);
    }

    #[test]
    fn selection_retry_is_bounded_and_does_not_steal_focus() {
        let mut reads = 0;
        read_selection(
            || true,
            || {
                reads += 1;
                Ok(vec![])
            },
            || {},
        )
        .unwrap();
        assert_eq!(reads, 4);
        let active = Cell::new(true);
        let mut reads = 0;
        let paths = read_selection(
            || active.get(),
            || {
                reads += 1;
                Ok(vec![])
            },
            || active.set(false),
        )
        .unwrap();
        assert!(paths.is_empty());
        assert_eq!(reads, 1);
    }

    #[test]
    fn unrelated_windows_never_qualify_for_space_preview() {
        unsafe {
            assert!(!file_list_has_focus(HWND::default()));
        }
    }

    #[test]
    #[ignore = "requires an interactive Windows user session"]
    fn shell_com_and_keyboard_hook_are_available() {
        // Register a pass-through hook, never inject keys or modify Explorer selection.
        unsafe extern "system" fn passthrough(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
            CallNextHookEx(None, code, w, l)
        }
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED).unwrap();
            let shell: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL).unwrap();
            assert!(shell.Count().unwrap() >= 0);
            let mut desktop_handle = 0;
            let desktop = shell
                .FindWindowSW(
                    &VARIANT::from(0i32),
                    &VARIANT::default(),
                    SWC_DESKTOP,
                    &mut desktop_handle,
                    SWFO_NEEDDISPATCH,
                )
                .unwrap();
            match paths_from_browser(desktop, HWND(desktop_handle as isize as *mut _), true) {
                Ok(paths) => println!(
                    "Desktop Shell connection ready; selected regular files: {}",
                    paths.len()
                ),
                Err(error) if error.code() == E_NOTIMPL => println!(
                    "Desktop Shell connection ready; selection is not a supported regular file"
                ),
                Err(error) => panic!("Desktop Shell connection failed: {error}"),
            }
            for index in 0..shell.Count().unwrap() {
                if let Ok(dispatch) = shell.Item(&VARIANT::from(index)) {
                    if let Ok(browser) = dispatch.cast::<IWebBrowserApp>() {
                        if let Ok(handle) = browser.HWND() {
                            let hwnd = HWND(handle.0 as *mut _);
                            let mut info = GUITHREADINFO {
                                cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
                                ..Default::default()
                            };
                            let _ =
                                GetGUIThreadInfo(GetWindowThreadProcessId(hwnd, None), &mut info);
                            println!("Shell view: window={}, focus={}, caret={}, eligible={}, selected_files={:?}", class_name(hwnd), class_name(info.hwndFocus), !info.hwndCaret.0.is_null(), file_list_has_focus(hwnd), paths_from_browser(dispatch, hwnd, false).map(|paths| paths.len()));
                        }
                    }
                }
            }
            let module = GetModuleHandleW(None).unwrap();
            let hook = SetWindowsHookExW(WH_KEYBOARD_LL, Some(passthrough), Some(module.into()), 0)
                .unwrap();
            UnhookWindowsHookEx(hook).unwrap();
            windows::Win32::System::Com::CoUninitialize();
        }
    }
}

pub fn cancel_navigation() {
    NAV_GENERATION.fetch_add(1, Ordering::SeqCst);
}

pub async fn navigate(
    app: AppHandle,
    path: std::path::PathBuf,
    direction: i32,
) -> Result<Option<String>, String> {
    let generation = NAV_GENERATION.load(Ordering::SeqCst);
    let source = SOURCE_WINDOW.load(Ordering::Relaxed);
    let source_view = SOURCE_VIEW.load(Ordering::Relaxed);
    let preview = app
        .get_webview_window("main")
        .ok_or("预览窗口已关闭")?
        .hwnd()
        .map_err(|e| e.to_string())?
        .0 as usize;
    tauri::async_runtime::spawn_blocking(move || unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|e| e.to_string())?;
        struct Apartment;
        impl Drop for Apartment {
            fn drop(&mut self) {
                unsafe { CoUninitialize() };
            }
        }
        let _apartment = Apartment;
        let valid = || {
            source != 0
                && source_view != 0
                && NAV_GENERATION.load(Ordering::SeqCst) == generation
                && SOURCE_WINDOW.load(Ordering::Relaxed) == source
                && SOURCE_VIEW.load(Ordering::Relaxed) == source_view
                && GetForegroundWindow().0 as usize == preview
        };
        let run = || -> windows::core::Result<Option<String>> {
            if crate::everything::is_window_class(&class_name(HWND(source as *mut _))) {
                return crate::everything::navigate(
                    HWND(source_view as *mut _),
                    &path,
                    direction,
                    valid,
                );
            }
            let shell: IShellWindows = CoCreateInstance(&ShellWindows, None, CLSCTX_ALL)?;
            let foreground = HWND(source as *mut _);
            let desktop = matches!(class_name(foreground).as_str(), "Progman" | "WorkerW");
            let mut views = Vec::new();
            if desktop {
                let mut handle = 0;
                views.push(shell.FindWindowSW(
                    &VARIANT::from(0i32),
                    &VARIANT::default(),
                    SWC_DESKTOP,
                    &mut handle,
                    SWFO_NEEDDISPATCH,
                )?);
            } else {
                for index in 0..shell.Count()? {
                    if let Ok(view) = shell.Item(&VARIANT::from(index)) {
                        views.push(view);
                    }
                }
            }
            for dispatch in views {
                let Ok(Some((folder, view))) = folder_from_browser(dispatch, foreground, desktop)
                else {
                    continue;
                };
                if view.0 as usize != source_view {
                    continue;
                }
                let index = folder.GetFocusedItem()?;
                let current: IShellItem = folder.GetItem(index)?;
                let item_path = |item: &IShellItem| -> windows::core::Result<String> {
                    let raw = item.GetDisplayName(SIGDN_FILESYSPATH)?;
                    let result = raw.to_string();
                    CoTaskMemFree(Some(raw.0.cast()));
                    Ok(result?)
                };
                if !valid()
                    || std::fs::canonicalize(item_path(&current)?).ok().as_ref() != Some(&path)
                {
                    break;
                }
                // The generated wrapper discards S_FALSE; inspect it before using the index.
                let mut next = -1;
                let result = (Interface::vtable(&folder).GetVisibleItem)(
                    Interface::as_raw(&folder),
                    index,
                    (direction < 0).into(),
                    &mut next,
                );
                result.ok()?;
                if result == windows::Win32::Foundation::S_FALSE || next < 0 || next == index {
                    return Ok(None);
                }
                let item: IShellItem = folder.GetItem(next)?;
                let next_path = item_path(&item)?;
                if !valid() {
                    return Ok(None);
                }
                folder.SelectItem(
                    next,
                    (SVSI_SELECT.0 | SVSI_DESELECTOTHERS.0 | SVSI_FOCUSED.0 | SVSI_ENSUREVISIBLE.0)
                        as u32,
                )?;
                return Ok(Some(next_path));
            }
            Err(windows::core::Error::new(
                E_NOTIMPL,
                "资源管理器视图或选择已改变，请重新选中文件后预览。",
            ))
        };
        run().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}
