//! The notifications this app shows for its servers' pages while its window isn't in front: how many, how several that
//! come together read as one, their sound, and taking one down once it was read somewhere else.
//!
//! Linux shows them through the notification plugin, and macOS through its own center (`notices_mac.rs`). On Windows the app makes its own toast: the plugin hears a
//! click only while the toast is on screen, plays nothing and can't take one down. Ours carries a link of the app's own
//! (`agenteschat://desktop/open`), which Windows opens from the Action Center too, even with the app closed.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_notification::{Action, ActionType, NotificationExt};

/// One notification: `url`, the page of a server of the app's list a click opens. `stop`: the server, workspace and
/// phone its Stop button takes back. `id`: the inbox's own, to take it down once read. `sound`: the system's.
#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub id: Option<String>,
    pub title: String,
    pub body: String,
    pub url: Url,
    pub stop: Option<Value>,
    pub sound: bool,
}

/// At most one every 3 seconds and 60 an hour, only while the window isn't in front, and only while the person wants
/// them (Preferences › General). What comes sooner waits for the gap and shows as one: dropped, a mention a second
/// after a message was never told.
pub struct Notices(Mutex<State>);

struct State {
    on: bool,
    sent: VecDeque<Instant>,
    waiting: Vec<Notice>,
}

impl Default for Notices {
    fn default() -> Self {
        Self(Mutex::new(State { on: true, sent: VecDeque::new(), waiting: Vec::new() }))
    }
}

const GAP: Duration = Duration::from_secs(3);
const PER_HOUR: usize = 60;
/// The lines of a notification that says several.
const LINES: usize = 4;
const BODY_MAX: usize = 240;

/// The Stop button's action type (`main_window::stop_from_notices`).
pub const STOP_ACTIONS: &str = "device-stop";

/// The system's sound for a message, by the name each one knows it by.
#[cfg(target_os = "linux")]
const SOUND: &str = "message-new-instant";
#[cfg(not(target_os = "linux"))]
const SOUND: &str = "default";

#[derive(Debug, PartialEq)]
enum Turn {
    Now,
    /// Within the gap: shown with whatever else comes, when it ends.
    In(Duration),
    /// The hour's are spent.
    Never,
}

fn turn(sent: &mut VecDeque<Instant>, now: Instant) -> Turn {
    while sent.front().is_some_and(|t| now.duration_since(*t) > Duration::from_secs(3600)) {
        sent.pop_front();
    }
    if sent.len() >= PER_HOUR {
        return Turn::Never;
    }
    match sent.back().map(|t| now.duration_since(*t)) {
        Some(since) if since < GAP => Turn::In(GAP - since),
        _ => Turn::Now,
    }
}

/// Several as one: the newest's title and page, and a line for each of the last few, under whom it is from when that
/// isn't the title's.
fn merged(mut waiting: Vec<Notice>) -> Option<Notice> {
    let last = waiting.pop()?;
    if waiting.is_empty() {
        return Some(last);
    }
    let sound = last.sound || waiting.iter().any(|n| n.sound);
    let stop = last.stop.clone();
    waiting.push(last.clone());
    let from = waiting.len().saturating_sub(LINES);
    let lines: Vec<String> = waiting[from..]
        .iter()
        .map(|n| match (n.title == last.title, n.body.is_empty()) {
            (true, _) => n.body.clone(),
            (false, true) => n.title.clone(),
            (false, false) => format!("{}: {}", n.title, n.body),
        })
        .filter(|line| !line.is_empty())
        .collect();
    let body: String = lines.join("\n").chars().take(BODY_MAX).collect();
    Some(Notice { body, sound, stop, ..last })
}

fn state(app: &AppHandle) -> tauri::State<'_, Notices> {
    app.state::<Notices>()
}

pub fn system(app: &AppHandle, title: impl Into<String>, body: impl Into<String>) {
    let _ = app.notification().builder().title(title.into()).body(body.into()).show();
}

pub fn enabled(app: &AppHandle) -> bool {
    state(app).0.lock().unwrap_or_else(|e| e.into_inner()).on
}

pub fn turn_on(app: &AppHandle, on: bool) {
    state(app).0.lock().unwrap_or_else(|e| e.into_inner()).on = on;
}

/// A call must ring immediately, including while messages wait for the next
/// gap. It still counts toward the same hourly limit.
fn next_turn(sent: &mut VecDeque<Instant>, now: Instant, ring: bool) -> Turn {
    match turn(sent, now) {
        Turn::In(_) if ring => Turn::Now,
        other => other,
    }
}

/// Shows it, or lets it wait for the gap after the last one. `in_front`: whether the window is, asked again then.
pub fn show(app: &AppHandle, notice: Notice, in_front: fn(&AppHandle) -> bool, ring: bool) {
    if in_front(app) {
        return;
    }
    let now = Instant::now();
    let wait = {
        let notices = state(app);
        let mut state = notices.0.lock().unwrap_or_else(|e| e.into_inner());
        if !state.on {
            return;
        }
        match next_turn(&mut state.sent, now, ring) {
            Turn::Never => return,
            Turn::Now if ring || state.waiting.is_empty() => {
                state.sent.push_back(now);
                None
            }
            due => {
                state.waiting.push(notice.clone());
                // One thread waits for the gap, however many come meanwhile.
                if state.waiting.len() > 1 {
                    return;
                }
                Some(if let Turn::In(left) = due { left } else { Duration::ZERO })
            }
        }
    };
    let Some(left) = wait else {
        return present(app, &notice);
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let mut wait = left;
        let together = loop {
            std::thread::sleep(wait);
            let notices = state(&app);
            let mut state = notices.0.lock().unwrap_or_else(|e| e.into_inner());
            let now = Instant::now();
            if !state.on || state.waiting.is_empty() {
                state.waiting.clear();
                return;
            }
            match turn(&mut state.sent, now) {
                Turn::Never => { state.waiting.clear(); return; }
                Turn::In(left) => { wait = left; continue; }
                Turn::Now => {
                    state.sent.push_back(now);
                    break std::mem::take(&mut state.waiting);
                }
            }
        };
        if in_front(&app) {
            return;
        }
        if let Some(notice) = merged(together) {
            present(&app, &notice);
        }
    });
}

/// Read, done or snoozed somewhere: the ones still waiting are forgotten and the ones on screen leave.
pub fn clear(app: &AppHandle, ids: &[String]) {
    {
        let notices = state(app);
        let mut state = notices.0.lock().unwrap_or_else(|e| e.into_inner());
        state.waiting.retain(|n| n.id.as_ref().is_none_or(|id| !ids.contains(id)));
    }
    #[cfg(windows)]
    toast::remove(&app.config().identifier, ids);
    #[cfg(target_os = "macos")]
    crate::notices_mac::remove(ids);
    let _ = app.notification().remove_active(ids.iter().map(|id| number(id)).collect());
}

/// The plugin names a notification by a number: the inbox's id as one, the same each time.
fn number(id: &str) -> i32 {
    let hash = id.bytes().fold(0x811c_9dc5_u32, |h, b| (h ^ u32::from(b)).wrapping_mul(0x0100_0193));
    i32::from_ne_bytes(hash.to_ne_bytes())
}

fn present(app: &AppHandle, notice: &Notice) {
    #[cfg(target_os = "macos")]
    if crate::notices_mac::show(notice, crate::menus::labels(app).get("notifyStop").map(String::as_str)) {
        return;
    }
    // The Stop button needs the app to hear it, which only the plugin's does. In a development build Windows knows no
    // app to show a toast for.
    #[cfg(windows)]
    if notice.stop.is_none() && !tauri::is_dev() && toast::show(&app.config().identifier, notice).is_ok() {
        return;
    }
    let mut builder =
        app.notification().builder().title(&notice.title).body(&notice.body).extra("url", notice.url.as_str());
    if let Some(id) = &notice.id {
        builder = builder.id(number(id));
    }
    if notice.sound {
        builder = builder.sound(SOUND);
    }
    if let (Some(stop), Some(label)) = (&notice.stop, crate::menus::labels(app).get("notifyStop").cloned()) {
        let stop_type = ActionType::builder(STOP_ACTIONS).actions(vec![Action::builder("stop", label).build()]).build();
        let _ = app.notification().register_action_types(vec![stop_type]);
        builder = builder.action_type_id(STOP_ACTIONS).extra("stop", stop);
    }
    let _ = builder.show();
}

/// The link a Windows toast carries, and the page it opens (`page_of`).
#[cfg(any(windows, test))]
fn open_link(page: &Url) -> String {
    let mut link = Url::parse("educupos://desktop/open").expect("a fixed URL");
    link.query_pairs_mut().append_pair("url", page.as_str());
    link.to_string()
}

/// The page of a notification's link, only on a server of the app's list: any program can open one of our links.
pub fn page_of(link: &Url, servers: &[String]) -> Option<Url> {
    if !crate::deep_link::accept(link) || link.host_str() != Some("desktop") || link.path() != "/open" {
        return None;
    }
    let page: Url = link.query_pairs().find(|(key, _)| key == "url")?.1.parse().ok()?;
    servers.contains(&page.origin().ascii_serialization()).then_some(page)
}

#[cfg(any(windows, test))]
fn escaped(text: &str) -> String {
    text.chars()
        .filter(|c| !c.is_control() || *c == '\n')
        .map(|c| match c {
            '&' => "&amp;".into(),
            '<' => "&lt;".into(),
            '>' => "&gt;".into(),
            '"' => "&quot;".into(),
            '\'' => "&apos;".into(),
            c => c.to_string(),
        })
        .collect()
}

/// A toast as Windows reads it: two texts, the page a click opens, and its sound or none.
#[cfg(any(windows, test))]
fn toast_xml(notice: &Notice) -> String {
    let audio =
        if notice.sound { r#"<audio src="ms-winsoundevent:Notification.IM"/>"# } else { r#"<audio silent="true"/>"# };
    format!(
        r#"<toast activationType="protocol" launch="{}"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual>{audio}</toast>"#,
        escaped(&open_link(&notice.url)),
        escaped(&notice.title),
        escaped(&notice.body),
    )
}

#[cfg(windows)]
mod toast {
    use windows::core::{Result, HSTRING};
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};

    use super::Notice;

    const GROUP: &str = "inbox";

    /// `app`: the id the installer gives the app's shortcut, which is whose toast it is.
    pub fn show(app: &str, notice: &Notice) -> Result<()> {
        let xml = XmlDocument::new()?;
        xml.LoadXml(&HSTRING::from(super::toast_xml(notice)))?;
        let toast = ToastNotification::CreateToastNotification(&xml)?;
        if let Some(id) = &notice.id {
            toast.SetTag(&HSTRING::from(id.as_str()))?;
            toast.SetGroup(&HSTRING::from(GROUP))?;
        }
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app))?.Show(&toast)
    }

    pub fn remove(app: &str, ids: &[String]) {
        let Ok(history) = ToastNotificationManager::History() else {
            return;
        };
        for id in ids {
            // One already gone is no failure.
            let _ =
                history.RemoveGroupedTagWithId(&HSTRING::from(id.as_str()), &HSTRING::from(GROUP), &HSTRING::from(app));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn notice(title: &str, body: &str) -> Notice {
        Notice {
            id: Some(format!("{title}-{body}")),
            title: title.into(),
            body: body.into(),
            url: "https://os.example.com/org/1/notifications?a=1&b=2".parse().unwrap(),
            stop: None,
            sound: false,
        }
    }

    #[test]
    fn a_call_passes_the_gap_but_not_the_hourly_limit() {
        let now = Instant::now();
        let mut sent = VecDeque::from([now]);
        let later = now + Duration::from_secs(1);
        assert!(matches!(next_turn(&mut sent, later, false), Turn::In(_)));
        assert_eq!(next_turn(&mut sent, later, true), Turn::Now);
        sent.resize(PER_HOUR, later);
        assert_eq!(next_turn(&mut sent, later, true), Turn::Never);
    }

    #[test]
    fn one_at_a_time_and_sixty_an_hour() {
        let mut sent = VecDeque::new();
        let start = Instant::now();
        assert_eq!(turn(&mut sent, start), Turn::Now);
        sent.push_back(start);
        assert_eq!(turn(&mut sent, start + Duration::from_secs(1)), Turn::In(Duration::from_secs(2)));
        let mut at = start;
        for _ in 1..PER_HOUR {
            at += Duration::from_secs(4);
            assert_eq!(turn(&mut sent, at), Turn::Now);
            sent.push_back(at);
        }
        assert_eq!(turn(&mut sent, at + Duration::from_secs(10)), Turn::Never, "60 an hour");
        assert_eq!(turn(&mut sent, start + Duration::from_secs(3601)), Turn::Now, "an hour later the oldest is gone");
    }

    #[test]
    fn what_came_together_reads_as_one() {
        assert_eq!(merged(vec![]), None);
        let one = notice("Ana", "Hi");
        assert_eq!(merged(vec![one.clone()]), Some(one.clone()));
        let mut call = notice("Bia mentioned you", "Look at this");
        call.sound = true;
        let all = merged(vec![one, notice("Bia mentioned you", "And this"), call.clone()]).unwrap();
        assert_eq!((all.title.as_str(), all.sound), ("Bia mentioned you", true));
        assert_eq!(all.body, "Ana: Hi\nAnd this\nLook at this");
        assert_eq!((all.id, all.url), (call.id, call.url));
        let many = (0..9).map(|n| notice("Ana", &n.to_string())).collect();
        assert_eq!(merged(many).unwrap().body, "5\n6\n7\n8");
    }

    #[test]
    fn a_notice_keeps_its_number() {
        assert_eq!(number("0198f000-0000-7000-8000-000000000001"), number("0198f000-0000-7000-8000-000000000001"));
        assert_ne!(number("a"), number("b"));
    }

    #[test]
    fn a_link_opens_only_the_apps_own_servers() {
        let servers = ["https://os.example.com".to_string()];
        let page = notice("Ana", "Hi").url;
        let link: Url = open_link(&page).parse().unwrap();
        assert_eq!(page_of(&link, &servers), Some(page));
        let other: Url = open_link(&"https://evil.example.com/org/1".parse().unwrap()).parse().unwrap();
        assert_eq!(page_of(&other, &servers), None);
        for bad in ["agenteschat://desktop/open", "agenteschat://pair?url=https%3A%2F%2Fos.example.com%2F"] {
            assert_eq!(page_of(&bad.parse().unwrap(), &servers), None);
        }
    }

    #[test]
    fn a_toast_says_the_words_as_words() {
        let mut said = notice("Ana & <b>", "\"Hi\"\u{7}\nthere");
        let quiet = toast_xml(&said);
        assert!(quiet.contains("<text>Ana &amp; &lt;b&gt;</text><text>&quot;Hi&quot;\nthere</text>"), "{quiet}");
        assert!(quiet.contains(r#"launch="educupos://desktop/open?url=https%3A%2F%2Fos.example.com"#), "{quiet}");
        assert!(quiet.contains(r#"<audio silent="true"/>"#));
        said.sound = true;
        assert!(toast_xml(&said).contains("ms-winsoundevent:Notification.IM"));
    }
}
