import { expect, test } from "bun:test";
import { composerLayout, recordingHintInset } from "../src/ui/composer-layout";

test("soft wraps move the controls below the text without changing the measured width", () => {
  for (const [inset, button] of [
    [8, 34],
    [6, 40],
  ] as const) {
    const inline = composerLayout("message", false, true, inset, button, 8, false);
    expect(inline).toEqual({ stacked: false, left: inset + button + 8, right: inset + button + 8 });
    expect(composerLayout("message", true, true, inset, button, 8, false)).toEqual({ ...inline, stacked: true });
  }
});

test("a hard break expands immediately and clearing restores the compact field", () => {
  expect(composerLayout("one\n", false, false, 8, 34, 8, false)).toEqual({ stacked: true, left: 16, right: 50 });
  for (const empty of ["", " \n"]) expect(composerLayout(empty, true, true, 8, 34, 8, false).stacked).toBe(false);
});

test("the emojis' button takes its room at the end of the measured line", () => {
  expect(composerLayout("message", false, true, 8, 34, 8, true)).toEqual({ stacked: false, left: 50, right: 92 });
  expect(composerLayout("message", false, true, 6, 40, 8, true)).toEqual({ stacked: false, left: 54, right: 102 });
});

test("only a held recording on glass can put the hints in the file tray, clear of the waveform", () => {
  const held = { glass: true, holding: true, hasFiles: true };
  expect(recordingHintInset(50, held)).toEqual({ bottom: 50 });
  expect(recordingHintInset(50, { ...held, hasFiles: false })).toBeNull();
  expect(recordingHintInset(50, { ...held, holding: false })).toBeNull();
  expect(recordingHintInset(50, { ...held, glass: false })).toBeNull();
  expect(recordingHintInset(52, { ...held, glass: false })).toBeNull();
});
