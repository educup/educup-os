import { afterEach, expect, test } from "bun:test";
import type { PdfLib } from "@/lib/pdf";
import { endAtFirstPage, firstPageParts, PDF_PART } from "@/lib/pdf-parts";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
const text = (part: Uint8Array) => Buffer.from(part).toString("latin1");

test("a page tree ends at its first page, every byte where it was", () => {
  const tree = "<< /Type /Pages /Count 60 /Kids [3 0 R 6 0 R] >> \x80\xff << /Count 8>>";
  expect(text(endAtFirstPage(bytes(tree)))).toBe(
    "<< /Type /Pages /Count 1  /Kids [3 0 R 6 0 R] >> \x80\xff << /Count 1>>",
  );
  // A count kept in another object, an outline's closed one, an empty one: as they are.
  for (const as of ["/Count 12 0 R", "/Count -5 ", "/Count 0 ", "/Counts 40 "])
    expect(text(endAtFirstPage(bytes(as)))).toBe(as);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

/** pdf.js's own class, as far as it is used here. */
class Transport {
  got: [number, number][] = [];
  constructor(
    readonly length: number,
    readonly initialData: Uint8Array | null,
  ) {}
  onDataRange(begin: number, part: Uint8Array) {
    this.got.push([begin, part.length]);
  }
}
const lib = { PDFDataRangeTransport: Transport } as unknown as PdfLib;

test("its start and its end are asked for at once, each part once, and nothing after it is let go", async () => {
  const size = PDF_PART * 5 + 10;
  const asked: string[] = [];
  let answers = 206;
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = (async (_src: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get("range") ?? "";
    asked.push(range);
    signal = init?.signal;
    const [, from = 0, to = 0] = (/(\d+)-(\d+)/.exec(range) ?? []).map(Number);
    return new Response(answers === 206 ? new Uint8Array(to - from + 1) : null, { status: answers });
  }) as typeof fetch;
  const failures: unknown[] = [];
  const parts = firstPageParts(lib, "/files/a.pdf", size, (e) => failures.push(e));
  expect(asked).toEqual([`bytes=0-${PDF_PART - 1}`, `bytes=${PDF_PART * 5}-${size - 1}`]);
  parts.requestDataRange(PDF_PART * 5, size);
  parts.requestDataRange(0, PDF_PART);
  parts.requestDataRange(PDF_PART * 2, PDF_PART * 4);
  await Bun.sleep(5);
  expect(asked).toHaveLength(3);
  expect((parts as unknown as Transport).got.sort((a, b) => a[0] - b[0])).toEqual([
    [0, PDF_PART],
    [PDF_PART * 2, PDF_PART * 2],
    [PDF_PART * 5, 10],
  ]);
  answers = 404;
  parts.requestDataRange(PDF_PART, PDF_PART * 2);
  await Bun.sleep(5);
  expect(failures).toHaveLength(1);
  parts.abort();
  expect(signal?.aborted).toBe(true);
});
