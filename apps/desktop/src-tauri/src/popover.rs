//! When the popover's page loads. Its window is made at start (`tauri.conf.json`), on a blank page of the app
//! (`public/blank.html`): the first web view must be one of the app's own pages (on Linux it serves the app's files for
//! every other one, and the main window takes the system's appearance from it). Its page is the whole app bundle, in a
//! process of its own, and nobody opened it yet, so it doesn't take the site's opening from it: while the main window
//! opens a server it waits for the site to paint. It loads with the app, as it always did, where it has work from the
//! start: agents work on this computer, the server runs here, no site opens (the first run, a start at login), or it never
//! said the menus' words yet. Asked for sooner (its icon, a menu, a page), it loads at once.
//!
//! What is said to it before it listens is kept (the last of each event) and told once it does. What it says of the
//! person's choices, the menus' words and whether the site may notify, is kept on disk too (`popover.json`), so both
//! are right from the app's start.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Url};

use crate::runners::Runners;

pub const NAME: &str = "popover";
/// The site painted this long ago: what it loads right after its first screen is on its way.
const AFTER_PAINT: Duration = Duration::from_secs(1);
/// A site that never paints (offline, its server down) keeps the popover waiting at most this long. Under what a page's
/// request waits for it (`main_window.rs` `LISTEN_TIMEOUT`).
const LOAD_AT_MOST: Duration = Duration::from_secs(6);
const FILE: &str = "popover.json";

#[derive(Default)]
pub struct Popover(Mutex<Inner>);

#[derive(Default)]
struct Inner {
    /// Its page was asked for: it is loading, or there.
    loading: bool,
    /// Its page listens (`this_mac_listening`).
    listening: bool,
    /// What was said meanwhile: the last of each event.
    kept: Vec<(&'static str, Value)>,
}

impl Inner {
    fn keep(&mut self, event: &'static str, payload: Value) {
        self.kept.retain(|(said, _)| *said != event);
        self.kept.push((event, payload));
    }
}

fn lock(app: &AppHandle) -> MutexGuard<'_, Inner> {
    app.state::<Popover>().inner().0.lock().unwrap_or_else(|e| e.into_inner())
}

/// The app's setup is done: its page loads now, or once the site painted (`opens_site`: the main window opens a server).
pub fn start(app: &AppHandle, opens_site: bool) {
    // The first start since the app keeps them: the menus have no words yet.
    let wordless = crate::menus::labels(app).is_empty();
    if !opens_site || wordless || !app.state::<Runners>().is_empty() || crate::local_server::runs(app) {
        load(app);
    } else {
        load_in(app, LOAD_AT_MOST);
    }
}

/// The site painted a screen.
pub fn site_painted(app: &AppHandle) {
    if !lock(app).loading {
        load_in(app, AFTER_PAINT);
    }
}

fn load_in(app: &AppHandle, wait: Duration) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        load(&app);
    });
}

/// Its page loads now, once. From any thread.
pub fn load(app: &AppHandle) {
    let Some(view) = app.get_webview(NAME) else { return };
    if std::mem::replace(&mut lock(app).loading, true) {
        return;
    }
    let dev = app.config().build.dev_url.as_ref().filter(|_| tauri::is_dev());
    if let Err(e) = view.navigate(page(dev, cfg!(target_os = "windows"))) {
        crate::health::note(app, &format!("the popover didn't load: {e}"));
        lock(app).loading = false;
    }
}

/// The app's bundle, where Tauri serves it on each system (`dev`: the dev server).
fn page(dev: Option<&Url>, windows: bool) -> Url {
    let own = if windows { "http://tauri.localhost/" } else { "tauri://localhost/" };
    let base = dev.cloned().unwrap_or_else(|| Url::parse(own).expect("a fixed URL"));
    base.join("index.html").unwrap_or(base)
}

pub fn is_listening(app: &AppHandle) -> bool {
    lock(app).listening
}

/// Its page listens: what was said meanwhile, in order.
pub fn listens(app: &AppHandle) {
    let kept = {
        let mut inner = lock(app);
        inner.loading = true;
        inner.listening = true;
        std::mem::take(&mut inner.kept)
    };
    for (event, payload) in kept {
        let _ = app.emit_to(NAME, event, payload);
    }
}

/// Says `event` to it, now or once it listens.
pub fn tell(app: &AppHandle, event: &'static str, payload: Value) {
    if missed(app, event, &payload) {
        return;
    }
    let _ = app.emit_to(NAME, event, payload);
}

/// An event sent to every web view: kept for the popover when it doesn't listen yet (true).
pub fn missed(app: &AppHandle, event: &'static str, payload: &Value) -> bool {
    let mut inner = lock(app);
    if !inner.listening {
        inner.keep(event, payload.clone());
    }
    !inner.listening
}

/// A menu's choice that is the popover's to make. Before its page was asked for, it is asked for now and hears it.
pub fn act(app: &AppHandle, event: &'static str, action: &str) {
    let waits = {
        let mut inner = lock(app);
        if !inner.loading {
            inner.keep(event, Value::from(action));
        }
        !inner.loading
    };
    if waits {
        load(app);
    } else {
        let _ = app.emit_to(NAME, event, action);
    }
}

// ───────────────────────────── what it said last ─────────────────────────────

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Said {
    /// Every label the menus, the tray and the system's dialogs show, in the app's language.
    pub labels: HashMap<String, String>,
    /// "Let me know about messages and requests"; None: never said.
    pub site_notify: Option<bool>,
}

fn read(dir: &Path) -> Said {
    std::fs::read(dir.join(FILE)).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// What it said the last time the app ran.
pub fn said(app: &AppHandle) -> Said {
    app.path().app_config_dir().map(|dir| read(&dir)).unwrap_or_default()
}

/// It said something: kept for the next start, off the calling thread, written only when it changed.
pub fn remember(app: &AppHandle, change: impl FnOnce(&mut Said) + Send + 'static) {
    let Ok(dir) = app.path().app_config_dir() else { return };
    std::thread::spawn(move || write(&dir, change));
}

fn write(dir: &Path, change: impl FnOnce(&mut Said)) {
    static WRITING: Mutex<()> = Mutex::new(());
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let before = read(dir);
    let mut said = before.clone();
    change(&mut said);
    if said == before {
        return;
    }
    let _ = std::fs::create_dir_all(dir);
    let tmp = dir.join(format!("{FILE}.tmp"));
    if serde_json::to_vec(&said).is_ok_and(|bytes| std::fs::write(&tmp, bytes).is_ok()) {
        let _ = std::fs::rename(&tmp, dir.join(FILE));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn its_page_is_the_apps_own_bundle() {
        assert_eq!(page(None, false).as_str(), "tauri://localhost/index.html");
        assert_eq!(page(None, true).as_str(), "http://tauri.localhost/index.html");
        let dev = "http://localhost:1420".parse().unwrap();
        assert_eq!(page(Some(&dev), true).as_str(), "http://localhost:1420/index.html");
    }

    #[test]
    fn it_starts_on_the_blank_page_the_bundle_has() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let config: Value = serde_json::from_slice(&std::fs::read(root.join("tauri.conf.json")).unwrap()).unwrap();
        let window = &config["app"]["windows"][0];
        assert_eq!((&window["label"], &window["url"]), (&json!(NAME), &json!("blank.html")));
        assert!(root.join("../public/blank.html").exists());
    }

    #[test]
    fn it_waits_less_than_a_page_waits_for_it() {
        assert!(LOAD_AT_MOST + Duration::from_secs(2) < crate::main_window::LISTEN_TIMEOUT);
    }

    #[test]
    fn it_hears_the_last_of_each_event_in_order() {
        let mut inner = Inner::default();
        inner.keep("badge://counts", json!(1));
        inner.keep("workspaces://changed", Value::Null);
        inner.keep("badge://counts", json!(2));
        assert_eq!(inner.kept, [("workspaces://changed", Value::Null), ("badge://counts", json!(2))]);
    }

    #[test]
    fn what_it_said_is_there_at_the_next_start() {
        let dir = std::env::temp_dir().join(format!("agentes-popover-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(read(&dir), Said::default());
        write(&dir, |said| said.site_notify = Some(false));
        write(&dir, |said| said.labels = HashMap::from([("trayOpen".into(), "Abrir".into())]));
        let said = read(&dir);
        assert_eq!((said.site_notify, said.labels["trayOpen"].as_str()), (Some(false), "Abrir"));
        std::fs::write(dir.join(FILE), "{").unwrap();
        assert_eq!(read(&dir), Said::default(), "a broken file says nothing");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
