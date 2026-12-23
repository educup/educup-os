"""
A window with nothing but WebKitGTK's web view, the library the desktop app draws with on Linux, driven by
scripts/ui-bench-webkit.ts: one JSON order per line on stdin ({"id": 1, "do": "run", ...}), its answer per line on
stdout ({"id": 1, "value": ...} or {"id": 1, "error": "..."}). Ends with stdin.
"""

import json
import os
import sys

import gi

gi.require_version("Gdk", "3.0")
gi.require_version("Gtk", "3.0")
gi.require_version("WebKit2", "4.1")
from gi.repository import Gdk, GLib, Gtk, WebKit2  # noqa: E402

WIDTH, HEIGHT = 1440, 900
view = WebKit2.WebView.new_with_context(WebKit2.WebContext.new_ephemeral())
settings = view.get_settings()
settings.set_enable_developer_extras(False)
if os.environ.get("BENCH_GPU", "1") == "1":
    settings.set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.ALWAYS)
window = Gtk.Window(decorated=False, resizable=False)
view.set_size_request(WIDTH, HEIGHT)
window.add(view)
window.show_all()
view.grab_focus()


def answer(order, **what):
    sys.stdout.write(json.dumps({"id": order["id"], **what}) + "\n")
    sys.stdout.flush()


def event(kind, **fields):
    e = Gdk.Event.new(kind)
    e.any.window = view.get_window()
    e.any.send_event = False
    e.set_device(Gdk.Display.get_default().get_default_seat().get_pointer())
    part = {
        Gdk.EventType.MOTION_NOTIFY: e.motion,
        Gdk.EventType.BUTTON_PRESS: e.button,
        Gdk.EventType.BUTTON_RELEASE: e.button,
        Gdk.EventType.SCROLL: e.scroll,
        Gdk.EventType.KEY_PRESS: e.key,
        Gdk.EventType.KEY_RELEASE: e.key,
    }[kind]
    part.time = int(GLib.get_monotonic_time() / 1000)
    for name, value in fields.items():
        setattr(part, name, value)
    Gtk.main_do_event(e)


def key(name, control):
    keyval = Gdk.keyval_from_name(name)
    state = Gdk.ModifierType.CONTROL_MASK if control else Gdk.ModifierType(0)
    found, keys = Gdk.Keymap.get_for_display(Gdk.Display.get_default()).get_entries_for_keyval(keyval)
    code = keys[0].keycode if found and keys else 0
    for kind in (Gdk.EventType.KEY_PRESS, Gdk.EventType.KEY_RELEASE):
        e = Gdk.Event.new(kind)
        e.any.window = view.get_window()
        e.set_device(Gdk.Display.get_default().get_default_seat().get_keyboard())
        e.key.time = int(GLib.get_monotonic_time() / 1000)
        e.key.keyval, e.key.hardware_keycode, e.key.state = keyval, code, state
        Gtk.main_do_event(e)


def do(order):
    what = order["do"]
    if what == "run":
        def ran(_view, result):
            try:
                value = view.call_async_javascript_function_finish(result)
                text = value.to_json(0) if value and not value.is_undefined() else None
                answer(order, value=json.loads(text) if text else None)
            except GLib.Error as error:
                answer(order, error=error.message)

        view.call_async_javascript_function(order["body"], -1, None, None, None, None, ran)
        return
    if what == "goto":
        view.load_uri(order["url"])
    elif what == "start":
        view.get_user_content_manager().add_script(
            WebKit2.UserScript.new(
                order["source"],
                WebKit2.UserContentInjectedFrames.TOP_FRAME,
                WebKit2.UserScriptInjectionTime.START,
                None,
                None,
            )
        )
    elif what == "forget":
        data = view.get_context().get_website_data_manager()
        kinds = WebKit2.WebsiteDataTypes.ALL & ~WebKit2.WebsiteDataTypes.COOKIES
        data.clear(kinds, 0, None, lambda _d, r: answer(order, value=data.clear_finish(r)))
        return
    elif what == "move":
        event(Gdk.EventType.MOTION_NOTIFY, x=order["x"], y=order["y"])
    elif what == "press":
        for kind in (Gdk.EventType.BUTTON_PRESS, Gdk.EventType.BUTTON_RELEASE):
            event(kind, x=order["x"], y=order["y"], button=1)
    elif what == "wheel":
        event(
            Gdk.EventType.SCROLL,
            x=order["x"],
            y=order["y"],
            direction=Gdk.ScrollDirection.SMOOTH,
            # What one unit scrolls in WebKitGTK, in pixels.
            delta_y=order["dy"] / 93.0,
        )
    elif what == "key":
        key(order["key"], order.get("control", False))
    elif what == "text":
        view.execute_editing_command_with_argument("InsertText", order["text"])
    elif what == "shot":
        def drawn(_view, result):
            view.get_snapshot_finish(result).write_to_png(order["file"])
            answer(order)

        view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, drawn)
        return
    answer(order)


def read(channel, _condition):
    line = channel.readline()
    if not line:
        Gtk.main_quit()
        return False
    order = json.loads(line)
    try:
        do(order)
    except Exception as error:  # noqa: BLE001
        answer(order, error=str(error))
    return True


GLib.io_add_watch(sys.stdin, GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP, read)
Gtk.main()
