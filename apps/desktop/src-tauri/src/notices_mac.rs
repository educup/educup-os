//! macOS: this app's notifications through UNUserNotificationCenter. The notification plugin still sends them through
//! NSUserNotification, which Apple retired: on macOS 26 they never show, though the person allowed them. This one also
//! takes a notification down once it was read, and hears a click on one from Notification Center.

use std::ffi::{c_char, CStr, CString};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::OnceLock;

use block2::Block;
use objc2::rc::autoreleasepool;
use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
use objc2::{msg_send, sel};
use serde_json::{json, Value};
use tauri::{AppHandle, Url};

use crate::always_on::notification_center;
use crate::notices::Notice;

/// `UNNotificationPresentationOptionBanner | List | Sound`: the app's own window may be the one in front (the popover)
/// while the main one isn't.
const PRESENT: usize = 1 << 4 | 1 << 3 | 1 << 1;
/// `UNNotificationDefaultActionIdentifier`: the notification itself was clicked.
const TAP: &str = "com.apple.UNNotificationDefaultActionIdentifier";
const STOP: &str = "stop";
/// The category of a notification with a Stop button.
const STOPS: &str = "device-stop";
/// Where a notification carries its page and its Stop, as JSON.
const KEPT: &str = "notice";

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Hears the clicks, from the app's start: one that opened the app comes right after it.
pub fn listen(app: &AppHandle) {
    let Some(center) = notification_center() else { return };
    if APP.set(app.clone()).is_err() {
        return;
    }
    let Some(object) = AnyClass::get(c"NSObject") else { return };
    let Some(mut builder) = ClassBuilder::new(c"AgentesNoticesDelegate", object) else { return };
    // SAFETY: the two methods have the signatures UNUserNotificationCenterDelegate gives them. The center keeps its
    // delegate weakly, so the one made here is never released.
    unsafe {
        builder.add_method(
            sel!(userNotificationCenter:willPresentNotification:withCompletionHandler:),
            will_present as extern "C-unwind" fn(_, _, _, _, _),
        );
        builder.add_method(
            sel!(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:),
            did_receive as extern "C-unwind" fn(_, _, _, _, _),
        );
        let class = builder.register();
        let delegate: *mut AnyObject = msg_send![class, new];
        let _: () = msg_send![center, setDelegate: delegate];
    }
}

extern "C-unwind" fn will_present(
    _this: &AnyObject,
    _cmd: Sel,
    _center: *mut AnyObject,
    _notification: *mut AnyObject,
    done: *mut Block<dyn Fn(usize)>,
) {
    // SAFETY: the framework's block, alive for the call.
    if let Some(done) = unsafe { done.as_ref() } {
        done.call((PRESENT,));
    }
}

extern "C-unwind" fn did_receive(
    _this: &AnyObject,
    _cmd: Sel,
    _center: *mut AnyObject,
    response: *mut AnyObject,
    done: *mut Block<dyn Fn()>,
) {
    // SAFETY: a UNNotificationResponse alive for the call; each getter answers an object of its own or nil, and a
    // message to nil answers nil.
    let (action, kept) = unsafe {
        let action: *mut AnyObject = msg_send![response, actionIdentifier];
        let notification: *mut AnyObject = msg_send![response, notification];
        let request: *mut AnyObject = msg_send![notification, request];
        let content: *mut AnyObject = msg_send![request, content];
        let info: *mut AnyObject = msg_send![content, userInfo];
        let kept: *mut AnyObject = msg_send![info, objectForKey: string(KEPT)];
        (text(action), text(kept))
    };
    if let (Some(app), Ok(kept)) = (APP.get(), serde_json::from_str::<Value>(&kept)) {
        match action.as_str() {
            TAP => {
                if let Some(url) = kept["url"].as_str().and_then(|url| url.parse::<Url>().ok()) {
                    crate::main_window::open_notice(app, url);
                }
            }
            STOP => crate::main_window::stop_phone(app, kept["stop"].clone()),
            _ => {}
        }
    }
    // SAFETY: the framework's block, alive for the call.
    if let Some(done) = unsafe { done.as_ref() } {
        done.call(());
    }
}

/// Shows it; false where there is no notification center (a development build outside a bundle).
pub fn show(notice: &Notice, stop_label: Option<&str>) -> bool {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let Some(center) = notification_center() else { return false };
    let id = notice
        .id
        .clone()
        .unwrap_or_else(|| format!("notice-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let kept = json!({ "url": notice.url.as_str(), "stop": notice.stop }).to_string();
    // SAFETY: classes and selectors of UserNotifications (macOS 11 and later), any thread; what is made here is
    // autoreleased or released, and the center copies the request.
    autoreleasepool(|_| unsafe {
        let (Some(content), Some(request), Some(info), Some(sound)) = (
            AnyClass::get(c"UNMutableNotificationContent"),
            AnyClass::get(c"UNNotificationRequest"),
            AnyClass::get(c"NSDictionary"),
            AnyClass::get(c"UNNotificationSound"),
        ) else {
            return false;
        };
        let content: *mut AnyObject = msg_send![content, new];
        let _: () = msg_send![content, setTitle: string(&notice.title)];
        let _: () = msg_send![content, setBody: string(&notice.body)];
        let info: *mut AnyObject = msg_send![info, dictionaryWithObject: string(&kept), forKey: string(KEPT)];
        let _: () = msg_send![content, setUserInfo: info];
        if notice.sound {
            let sound: *mut AnyObject = msg_send![sound, defaultSound];
            let _: () = msg_send![content, setSound: sound];
        }
        if let (Some(_), Some(label)) = (&notice.stop, stop_label) {
            stop_button(center, label);
            let _: () = msg_send![content, setCategoryIdentifier: string(STOPS)];
        }
        let none: *mut AnyObject = std::ptr::null_mut();
        let request: *mut AnyObject =
            msg_send![request, requestWithIdentifier: string(&id), content: content, trigger: none];
        let unheard: *mut Block<dyn Fn(*mut AnyObject)> = std::ptr::null_mut();
        let _: () = msg_send![center, addNotificationRequest: request, withCompletionHandler: unheard];
        let _: () = msg_send![content, release];
        true
    })
}

/// The Stop button, in the person's language: the center keeps one set of categories, and this app has one.
unsafe fn stop_button(center: *mut AnyObject, label: &str) {
    let (Some(action), Some(category), Some(array), Some(set)) = (
        AnyClass::get(c"UNNotificationAction"),
        AnyClass::get(c"UNNotificationCategory"),
        AnyClass::get(c"NSArray"),
        AnyClass::get(c"NSSet"),
    ) else {
        return;
    };
    let action: *mut AnyObject =
        msg_send![action, actionWithIdentifier: string(STOP), title: string(label), options: 0usize];
    let actions: *mut AnyObject = msg_send![array, arrayWithObject: action];
    let none: *mut AnyObject = msg_send![array, array];
    let category: *mut AnyObject = msg_send![
        category,
        categoryWithIdentifier: string(STOPS),
        actions: actions,
        intentIdentifiers: none,
        options: 0usize
    ];
    let all: *mut AnyObject = msg_send![set, setWithObject: category];
    let _: () = msg_send![center, setNotificationCategories: all];
}

/// Takes them out of Notification Center; the ones already gone are no failure.
pub fn remove(ids: &[String]) {
    let Some(center) = notification_center() else { return };
    // SAFETY: an autoreleased array of strings, which the center reads before it answers.
    autoreleasepool(|_| unsafe {
        let Some(array) = AnyClass::get(c"NSMutableArray") else { return };
        let list: *mut AnyObject = msg_send![array, array];
        for id in ids {
            let _: () = msg_send![list, addObject: string(id)];
        }
        let _: () = msg_send![center, removeDeliveredNotificationsWithIdentifiers: list];
    });
}

/// An autoreleased NSString. A NUL ends a C string, so none is kept.
unsafe fn string(text: &str) -> *mut AnyObject {
    let text = CString::new(text.replace('\0', "")).unwrap_or_default();
    let class = AnyClass::get(c"NSString").expect("Foundation's own class");
    msg_send![class, stringWithUTF8String: text.as_ptr()]
}

unsafe fn text(string: *mut AnyObject) -> String {
    if string.is_null() {
        return String::new();
    }
    let utf8: *const c_char = msg_send![string, UTF8String];
    if utf8.is_null() {
        return String::new();
    }
    CStr::from_ptr(utf8).to_string_lossy().into_owned()
}
