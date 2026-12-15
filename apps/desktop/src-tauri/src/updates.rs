//! Only EducUp release builds carry a verification key. No server or user preference can replace it.
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::AppHandle;
use tauri_plugin_updater::Update;

pub const KEY: Option<&str> = option_env!("EDUCUP_UPDATER_PUBLIC_KEY");
pub const FEED: &str = "https://github.com/educup/educup-os/releases/latest/download/latest.json";

pub fn enabled(id: &str) -> bool {
    id == crate::servers::EDUCUP_IDENTIFIER && KEY.is_some_and(|key| !key.trim().is_empty())
}

pub fn deb() -> bool {
    matches!(bundle_type(), Some(BundleType::Deb))
}

fn asset(version: &str, os: &str, deb: bool) -> Option<String> {
    let name = match os {
        "macos" => format!("macos-universal-{version}.app.tar.gz"),
        "windows" => format!("windows-x64-{version}-setup.exe"),
        "linux" if deb => format!("linux-amd64-{version}.deb"),
        "linux" => format!("linux-amd64-{version}.AppImage"),
        _ => return None,
    };
    Some(format!(
        "https://github.com/educup/educup-os/releases/download/educup-v{version}/EducUp-OS-{name}"
    ))
}

pub fn validate(update: &Update) -> tauri_plugin_updater::Result<()> {
    if asset(&update.version, std::env::consts::OS, deb()).as_deref()
        != Some(update.download_url.as_str())
        || update.signature.is_empty()
    {
        return Err(tauri_plugin_updater::Error::InvalidUpdaterFormat);
    }
    Ok(())
}

pub fn builder(app: &AppHandle) -> Result<tauri_plugin_updater::UpdaterBuilder, String> {
    use tauri_plugin_updater::UpdaterExt;
    if !enabled(&app.config().identifier) {
        return Err("Automatic updates unavailable".into());
    }
    app.updater_builder()
        .endpoints(vec![FEED.parse().unwrap()])
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Result<Option<String>, String> {
    let updater = builder(&app)?
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let Some(update) = updater.check().await.map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    validate(&update).map_err(|e| e.to_string())?;
    Ok(Some(update.version))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn release_targets() {
        assert!(!enabled("chat.agentes.desktop"));
        for (os, deb, suffix) in [
            ("macos", false, "macos-universal-1.2.3.app.tar.gz"),
            ("linux", true, "linux-amd64-1.2.3.deb"),
            ("linux", false, "linux-amd64-1.2.3.AppImage"),
            ("windows", false, "windows-x64-1.2.3-setup.exe"),
        ] {
            assert_eq!(asset("1.2.3", os, deb).unwrap(), format!("https://github.com/educup/educup-os/releases/download/educup-v1.2.3/EducUp-OS-{suffix}"));
        }
    }
}
