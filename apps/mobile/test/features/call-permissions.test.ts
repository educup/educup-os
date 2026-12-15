import { expect, test } from "bun:test";

const configure = require("../../plugins/with-call-permissions");

test("a custom distribution retains background calls", () => {
  const config = { android: { package: "org.example.chat" } };
  expect(configure(config)).toBe(config);
});

test("Play builds remove only background calls, preserving playback and recording", async () => {
  const config = configure({ android: { package: "io.educup.os" } });
  const manifest = {
    $: {},
    application: [{ $: { "android:name": ".MainApplication" } }],
    "uses-permission": ["FOREGROUND_SERVICE_MEDIA_PLAYBACK", "RECORD_AUDIO", "CAMERA"].map((name) => ({
      $: { "android:name": `android.permission.${name}` },
    })),
  };
  const result = await config.mods.android.manifest({ modResults: { manifest }, modRequest: {} });
  const xml = result.modResults.manifest;
  expect(
    xml["uses-permission"].slice(0, 3).map((node: { $: Record<string, string> }) => node.$["android:name"]),
  ).toEqual([
    "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    "android.permission.RECORD_AUDIO",
    "android.permission.CAMERA",
  ]);
  expect(xml["uses-permission"].slice(3)).toEqual(
    ["CAMERA", "MICROPHONE"].map((kind) => ({
      $: { "android:name": `android.permission.FOREGROUND_SERVICE_${kind}`, "tools:node": "remove" },
    })),
  );
  expect(xml.application[0].service).toEqual([
    { $: { "android:name": "chat.agentes.callservice.CallService", "tools:node": "remove" } },
  ]);
});
