//! Which of this computer's video decoders the site's videos may use, on Linux: every one but those of Intel's own
//! media driver (iHD). WebKitGTK plays a video through GStreamer, whose `va` plugin decodes on the graphics card, and
//! copies the last frame each time a video is sought or goes away (`MediaPlayerPrivateGStreamer::flushCurrentBuffer`).
//! With Intel's driver that copy now and then ends the web process, and the whole window loads again: a channel with
//! videos in it, left a few dozen times. Decoded by the processor instead, none ever did.
//!
//! Seen with WebKitGTK 2.52.6, GStreamer 1.28.2, intel-media-driver 26.1.2 and libva 2.23.0, on Ubuntu 26.04 with an
//! Intel Arc graphics card (8086:7d51, i915). When this comes off: docs/adr/0066-one-desktop-app.md, §6.
//!
//! It costs the processor's time and, past 1080p at 30 frames a second, some of the frames. So it is for that driver
//! alone: another card's decoders stay, and so does an older Intel card's own driver (i965). The person's own
//! `GST_PLUGIN_FEATURE_RANK` always wins.
#![cfg_attr(not(target_os = "linux"), allow(dead_code))]

#[cfg(target_os = "linux")]
const RANK_VAR: &str = "GST_PLUGIN_FEATURE_RANK";
/// Set beside `RANK_VAR` when the app set it: a reopened app inherits both, and its own value is not the person's.
#[cfg(target_os = "linux")]
const APP_SET_VAR: &str = "AGENTES_DESKTOP_DECODERS_BY_APP";

/// What the `va` plugin decodes, as its elements are named: `va<this>`.
const DECODERS: [&str; 10] =
    ["av1dec", "h264dec", "h265dec", "h266dec", "jpegdec", "mpeg2dec", "vp8dec", "vp9dec", "vp8alphadecodebin", "vp9alphadecodebin"];

/// A graphics card's render node, as the kernel shows it (`/sys/class/drm/renderD128`).
struct Node {
    name: String,
    /// Its kernel driver: "i915", "amdgpu".
    kernel: String,
    /// Its PCI device id.
    device: u32,
}

/// What of libva's settings decides the driver of each card.
#[derive(Default)]
struct Libva<'a> {
    /// `LIBVA_DRIVER_NAME`: that driver for every card, whoever made it.
    chosen: Option<&'a str>,
    /// `GST_VA_ALL_DRIVERS`: GStreamer takes the drivers it doesn't know too (NVIDIA's).
    all_drivers: bool,
}

/// An Intel card its media driver doesn't open, from before Broadwell (2014) or a Cherry Trail: libva goes on to the
/// older i965. A list that is closed: Intel makes no more of these.
fn before_ihd(device: u32) -> bool {
    // 0x0a84 is a Broxton, numbered among the Haswells.
    (device < 0x1600 && device != 0x0a84) || (0x2000..0x3000).contains(&device)
}

/// The driver libva opens for a card, among those installed (libva's `va_drm_utils.c`), or none.
fn driver_of<'a>(node: &Node, libva: &Libva<'a>, installed: &dyn Fn(&str) -> bool) -> Option<&'a str> {
    let intel: &[&str] = if before_ihd(node.device) { &["i965"] } else { &["iHD", "i965"] };
    let known: &[&str] = match node.kernel.as_str() {
        "i915" => intel,
        "xe" => &["iHD"],
        "amdgpu" => &["radeonsi"],
        "radeon" => &["r600", "radeonsi"],
        "nouveau" => &["nouveau"],
        "virtio-pci" | "virtio_gpu" => &["virtio_gpu"],
        "nvidia" if libva.all_drivers => &["nvidia"],
        _ => &[],
    };
    known.iter().copied().find(|name| libva.chosen.is_none_or(|chosen| chosen == *name) && installed(name))
}

/// The value of `RANK_VAR` that leaves Intel's decoders out, or none when no card would use them. GStreamer opens the
/// render nodes by name, and names the first one that has a driver plainly (`vah264dec`), each other after its node
/// (`varenderD129h264dec`): on a computer with two cards, only the Intel one's names are here.
fn without_ihd(mut nodes: Vec<Node>, libva: &Libva, installed: &dyn Fn(&str) -> bool) -> Option<String> {
    nodes.sort_by(|a, b| a.name.cmp(&b.name));
    let ranks: Vec<String> = nodes
        .iter()
        .filter_map(|node| driver_of(node, libva, installed).map(|driver| (node, driver)))
        .enumerate()
        .filter(|(_, (_, driver))| *driver == "iHD")
        .flat_map(|(i, (node, _))| {
            let card = if i == 0 { "" } else { node.name.as_str() };
            DECODERS.iter().map(move |decoder| format!("va{card}{decoder}:NONE"))
        })
        .collect();
    (!ranks.is_empty()).then(|| ranks.join(","))
}

/// Before any thread starts, and before the first web view: GStreamer reads the ranks once, in each web process.
#[cfg(target_os = "linux")]
pub fn choose() {
    let by_app = std::env::var_os(APP_SET_VAR).is_some();
    if std::env::var_os(RANK_VAR).is_some() && !by_app {
        return;
    }
    let chosen = std::env::var("LIBVA_DRIVER_NAME").ok().filter(|name| !name.is_empty());
    let libva = Libva { chosen: chosen.as_deref(), all_drivers: std::env::var_os("GST_VA_ALL_DRIVERS").is_some() };
    let folders = driver_folders(std::env::var("LIBVA_DRIVERS_PATH").ok().as_deref());
    let installed = |name: &str| folders.iter().any(|dir| std::path::Path::new(dir).join(format!("{name}_drv_video.so")).exists());
    match without_ihd(nodes(), &libva, &installed) {
        Some(ranks) => {
            std::env::set_var(RANK_VAR, ranks);
            std::env::set_var(APP_SET_VAR, "1");
        }
        // Reopened after the card or its driver changed: its own value goes.
        None if by_app => {
            std::env::remove_var(RANK_VAR);
            std::env::remove_var(APP_SET_VAR);
        }
        None => {}
    }
}

#[cfg(not(target_os = "linux"))]
pub fn choose() {}

/// Where libva looks for its drivers: its own setting, or where Debian and Ubuntu, Fedora, Arch and NixOS put them.
fn driver_folders(own: Option<&str>) -> Vec<String> {
    match own.filter(|path| !path.is_empty()) {
        Some(path) => path.split(':').map(str::to_owned).collect(),
        None => [
            &format!("/usr/lib/{}-linux-gnu/dri", std::env::consts::ARCH),
            "/usr/lib64/dri",
            "/usr/lib64/dri-nonfree",
            "/usr/lib64/dri-freeworld",
            "/usr/lib/dri",
            "/usr/local/lib/dri",
            "/run/opengl-driver/lib/dri",
        ]
        .map(str::to_owned)
        .to_vec(),
    }
}

#[cfg(target_os = "linux")]
fn nodes() -> Vec<Node> {
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else { return Vec::new() };
    entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.strip_prefix("renderD")?;
            let device = e.path().join("device");
            let kernel = std::fs::read_link(device.join("driver")).ok()?.file_name()?.to_string_lossy().into_owned();
            let id = std::fs::read_to_string(device.join("device")).unwrap_or_default();
            Some(Node { name, kernel, device: u32::from_str_radix(id.trim().trim_start_matches("0x"), 16).unwrap_or(0) })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARC: u32 = 0x7d51;
    const HASWELL: u32 = 0x0412;

    fn node(name: &str, kernel: &str, device: u32) -> Node {
        Node { name: name.into(), kernel: kernel.into(), device }
    }
    /// The cards whose decoders are left out ("" for the plainly named ones), with every driver installed but `missing`.
    fn out(nodes: Vec<Node>, libva: &Libva, missing: &[&str]) -> Vec<String> {
        let ranks = without_ihd(nodes, libva, &|name| !missing.contains(&name)).unwrap_or_default();
        ranks
            .split(',')
            .filter_map(|rank| rank.strip_suffix("h264dec:NONE")?.strip_prefix("va").map(str::to_owned))
            .collect()
    }

    #[test]
    fn intels_media_driver_decodes_no_video() {
        let ranks = without_ihd(vec![node("renderD128", "i915", ARC)], &Libva::default(), &|_| true).unwrap();
        assert_eq!(ranks.split(',').count(), DECODERS.len());
        assert!(ranks.starts_with("vaav1dec:NONE,vah264dec:NONE,vah265dec:NONE,"));
        assert_eq!(out(vec![node("renderD128", "xe", 0xe20b)], &Libva::default(), &[]), [""]);
    }

    #[test]
    fn no_other_card_is_touched() {
        let libva = Libva::default();
        for kernel in ["amdgpu", "radeon", "nouveau", "nvidia", "virtio-pci", "vc4"] {
            assert_eq!(without_ihd(vec![node("renderD128", kernel, 0x1681)], &libva, &|_| true), None, "{kernel}");
        }
        assert_eq!(without_ihd(vec![], &libva, &|_| true), None);
    }

    #[test]
    fn of_two_cards_only_the_intel_one_by_its_own_name() {
        let libva = Libva::default();
        let two = |first: (&str, u32), second: (&str, u32)| {
            // As the folder lists them, in no order.
            vec![node("renderD129", second.0, second.1), node("renderD128", first.0, first.1)]
        };
        // The Intel one first: the other's are named after its node, and stay.
        assert_eq!(out(two(("i915", ARC), ("amdgpu", 0x7480)), &libva, &[]), [""]);
        // The Intel one second.
        assert_eq!(out(two(("amdgpu", 0x7480), ("i915", ARC)), &libva, &[]), ["renderD129"]);
        // Second, beside a card with no driver GStreamer takes: it is the first one there is.
        assert_eq!(out(two(("nvidia", 0x2684), ("i915", ARC)), &libva, &[]), [""]);
        assert_eq!(out(two(("amdgpu", 0x7480), ("i915", ARC)), &libva, &["radeonsi"]), [""]);
        let all = Libva { all_drivers: true, ..Libva::default() };
        assert_eq!(out(two(("nvidia", 0x2684), ("i915", ARC)), &all, &[]), ["renderD129"]);
        // Two Intel ones.
        assert_eq!(out(two(("i915", ARC), ("i915", 0x56a0)), &libva, &[]), ["", "renderD129"]);
    }

    #[test]
    fn the_driver_that_opens_the_card_decides_not_its_maker() {
        let libva = Libva::default();
        // An old card opens with i965, whatever is installed.
        for old in [HASWELL, 0x0102, 0x0f31, 0x22b0, 0x2a42] {
            assert_eq!(out(vec![node("renderD128", "i915", old)], &libva, &[]), Vec::<String>::new(), "{old:x}");
        }
        for new in [0x0a84, 0x1606, 0x1912, 0x3e92, 0x46a6, 0x9a49, ARC] {
            assert_eq!(out(vec![node("renderD128", "i915", new)], &libva, &[]), [""], "{new:x}");
        }
        // Not installed: i965 opens it, or nothing does.
        assert_eq!(out(vec![node("renderD128", "i915", ARC)], &libva, &["iHD"]), Vec::<String>::new());
        // The person's own choice of driver.
        let chosen = |name| Libva { chosen: Some(name), ..Libva::default() };
        assert_eq!(out(vec![node("renderD128", "i915", ARC)], &chosen("i965"), &[]), Vec::<String>::new());
        assert_eq!(out(vec![node("renderD128", "i915", ARC)], &chosen("none"), &[]), Vec::<String>::new());
        assert_eq!(out(vec![node("renderD128", "i915", ARC)], &chosen("iHD"), &[]), [""]);
        // Chosen for all, it opens the Intel card alone, now the first there is.
        let two = vec![node("renderD128", "amdgpu", 0x7480), node("renderD129", "i915", ARC)];
        assert_eq!(out(two, &chosen("iHD"), &[]), [""]);
    }

    #[test]
    fn where_the_drivers_are() {
        assert_eq!(driver_folders(Some("/opt/a:/opt/b")), ["/opt/a", "/opt/b"]);
        assert!(driver_folders(None).contains(&"/usr/lib64/dri".to_owned()));
        assert_eq!(driver_folders(Some("")), driver_folders(None));
    }
}
