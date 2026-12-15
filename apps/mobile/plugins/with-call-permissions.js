const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

// The hosted edition has no call backend. Leave media playback, attachments and voice messages alone.
// Other distributions can keep the call service for their own voice backend.
function configureCallPermissions(config) {
  if (config.android?.package !== "io.educup.os") return config;
  return withAndroidManifest(config, (mod) => {
    const manifest = mod.modResults.manifest;
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    manifest.$["xmlns:tools"] = "http://schemas.android.com/tools";
    for (const type of ["CAMERA", "MICROPHONE"]) {
      removeNode(manifest, "uses-permission", `android.permission.FOREGROUND_SERVICE_${type}`);
    }
    removeNode(application, "service", "chat.agentes.callservice.CallService");
    return mod;
  });
}

function removeNode(parent, key, name) {
  const nodes = parent[key] ?? [];
  parent[key] = nodes.filter((node) => node.$["android:name"] !== name);
  parent[key].push({ $: { "android:name": name, "tools:node": "remove" } });
}

module.exports = configureCallPermissions;
