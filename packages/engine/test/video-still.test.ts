import { describe, expect, test } from "bun:test";
import { createMemoryBlobStore } from "@agenteschat/adapters";
import { videoSize } from "../src/image-size";
import { cleanLength, cleanStill, storedHeader, videoCodec } from "../src/video-still";

const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const box = (type: string, ...parts: number[][]) => {
  const body = parts.flat();
  return [...u32(body.length + 8), ...ascii(type), ...body];
};
const zeros = (n: number) => new Array<number>(n).fill(0);

/** An MP4 header with a sound track first, then a picture of `entry`, its codec's own box in it. */
function header(entry: string, codecBox: number[]) {
  const track = (kind: string, stsd: number[]) =>
    box(
      "trak",
      box("tkhd", zeros(40), u32(1 << 16), zeros(12), u32(1 << 16), zeros(16), u32(1280 << 16), u32(720 << 16)),
      box(
        "mdia",
        box("hdlr", zeros(8), ascii(kind), zeros(12)),
        box("minf", box("stbl", box("stsd", zeros(4), u32(1), stsd))),
      ),
    );
  return box(
    "moov",
    box("mvhd", zeros(100)),
    track("soun", box("mp4a", zeros(28))),
    track("vide", box(entry, zeros(78), codecBox)),
  );
}
const file = (moov: number[], first = false) => {
  const ftyp = box("ftyp", ascii("isom"), zeros(8));
  const mdat = box("mdat", zeros(5000));
  return new Uint8Array(first ? [...ftyp, ...moov, ...mdat] : [...ftyp, ...mdat, ...moov]);
};

describe("a video's codec, as browsers name it", () => {
  const codecs: [string, string, number[], string][] = [
    ["H.264", "avc1", box("avcC", [1, 0x64, 0x00, 0x1f, 0xff]), "avc1.64001f"],
    ["HEVC", "hvc1", box("hvcC", [1, 0x01, 0x60, 0, 0, 0, 0xb0, 0, 0, 0, 0, 0, 120, 0]), "hvc1.1.6.L120.B0"],
    [
      "HEVC of ten bits",
      "hvc1",
      box("hvcC", [1, 0x22, 0x20, 0, 0, 0, 0x90, 0, 0, 0, 0, 0, 153, 0]),
      "hvc1.2.4.H153.90",
    ],
    ["AV1", "av01", box("av1C", [0x81, 0x08, 0x0c, 0]), "av01.0.08M.08"],
    ["AV1 of ten bits", "av01", box("av1C", [0x81, 0x0d, 0x40, 0]), "av01.0.13M.10"],
    ["VP9", "vp09", box("vpcC", [1, 0, 0, 0, 0, 31, 0x82, 2]), "vp09.00.31.08"],
    ["ProRes, which no browser plays", "apcn", [], "apcn"],
  ];
  for (const [name, entry, codecBox, expected] of codecs)
    test(name, () => {
      expect(videoCodec(file(header(entry, codecBox)))).toBe(expected);
      expect(videoCodec(new Uint8Array(header(entry, codecBox)))).toBe(expected);
    });
  test("nothing to read: no video, a broken header, a sound alone", () => {
    expect(videoCodec(new TextEncoder().encode("not a video, only words"))).toBeNull();
    expect(videoCodec(file(header("avc1", [])).subarray(0, 5100))).toBeNull();
    const cut = new Uint8Array(header("avc1", box("avcC", [1])));
    expect(videoCodec(cut)).toBe("avc1.000000");
  });
  test("its size is still read past the sound track", () => {
    const moov = header("avc1", box("avcC", [1, 100, 0, 31]));
    expect(videoSize(file(moov))).toEqual({ width: 1280, height: 720 });
  });
});

test("a stored video's header is read by its parts, wherever it stands, and nothing else of the video", async () => {
  const moov = header("avc1", box("avcC", [1, 0x64, 0, 0x1f]));
  for (const first of [true, false]) {
    const bytes = file(moov, first);
    let read = 0;
    const store = {
      ...createMemoryBlobStore(),
      get: async () => {
        throw new Error("the whole video was read");
      },
      stream: async (_key: string, range?: { start: number; end: number }) => {
        const part = bytes.slice(range?.start, (range?.end ?? bytes.length) + 1);
        read += part.length;
        return new Response(part).body;
      },
    };
    const found = await storedHeader(store, "v", bytes.length);
    expect(videoCodec(found as Uint8Array)).toBe("avc1.64001f");
    expect(read).toBeLessThan(moov.length + 64);
  }
  const words = new TextEncoder().encode("only words, and enough of them");
  const store = createMemoryBlobStore();
  await store.put("w", words, { contentType: "video/mp4" });
  expect(
    await storedHeader({ ...store, stream: async () => new Response(words.slice(0, 16)).body }, "w", 30),
  ).toBeNull();
});

const picture = async (width: number, height: number, format: "png" | "jpeg" = "png") => {
  const seed = await new Bun.Image(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  ).resize(width, height, { fit: "fill" });
  return Buffer.from(await (format === "png" ? seed.png() : seed.jpeg()).bytes()).toString("base64");
};

describe("what is kept of a still", () => {
  const video = { width: 1920, height: 1080 };
  test("drawn again as a small WebP", async () => {
    const kept = await cleanStill(await picture(1920, 1080, "jpeg"), video);
    expect(await new Bun.Image(kept).metadata()).toMatchObject({ width: 960, height: 540, format: "webp" });
    // A video whose size nobody knows takes any shape.
    expect(await cleanStill(await picture(90, 160), { width: null, height: null })).toBeTruthy();
  });
  test("another picture, no picture, one too large: refused", async () => {
    const refused = async (base64: string) =>
      expect(
        await cleanStill(base64, video).then(
          () => "kept",
          (e: { code?: string }) => e.code,
        ),
      ).toBe("artifact.still_invalid");
    await refused(await picture(300, 300));
    await refused(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64"));
    await refused("");
    await refused("not base64!");
    await refused("A".repeat(700_001));
    // A small file that says it is huge.
    const huge = Buffer.from(await picture(16, 9), "base64");
    huge.writeUInt32BE(32_000, 16);
    huge.writeUInt32BE(18_000, 20);
    await refused(huge.toString("base64"));
  });
  test("a length is whole milliseconds, 0 when the video doesn't say", () => {
    expect(cleanLength(6999.9)).toBe(6999);
    expect(cleanLength(0)).toBe(0);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, 25 * 3600_000])
      expect(() => cleanLength(bad)).toThrow();
  });
});
