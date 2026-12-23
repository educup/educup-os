import type { PdfLib } from "./pdf";

/** How much of a file is asked for at a time: pdf.js's own measure (`rangeChunkSize`). */
export const PDF_PART = 64 * 1024;

/**
 * A page tree's page counts read as one page, in place and at the same length. Before it gives any page, pdf.js looks
 * for the document's last one, and in a file whose pages stand in one long list (Word's) that reads every page before
 * it, one request after another. A cover shows the first page alone, so the document it is given ends there. A count
 * packed away in a compressed object isn't seen: that file is read as before.
 */
export function endAtFirstPage(part: Uint8Array): Uint8Array {
  const text = new TextDecoder("latin1").decode(part);
  // Never one that names another object ("/Count 12 0 R"), nor an outline's negative or empty one.
  for (const found of text.matchAll(/\/Count\s+(?!\d+\s+\d+\s+R)([1-9]\d*)/g)) {
    const digits = found[1] ?? "";
    const at = found.index + found[0].length - digits.length;
    part.fill(0x20, at, at + digits.length);
    part[at] = 0x31;
  }
  return part;
}

/**
 * The parts of a PDF of `size` bytes at `src` that its first page needs, for pdf.js (`getDocument`'s `range`): its
 * start and its end, which every PDF is read from, are asked for together and at once. `onFailed`: a part that can't
 * be had, which pdf.js would wait for.
 */
export function firstPageParts(lib: PdfLib, src: string, size: number, onFailed: (error: unknown) => void) {
  const gone = new AbortController();
  const read = async (begin: number, end: number) => {
    const res = await fetch(src, { headers: { Range: `bytes=${begin}-${end - 1}` }, signal: gone.signal });
    if (!res.ok) throw new Error(`The file answered ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    return endAtFirstPage(res.status === 206 ? bytes : bytes.slice(begin, end));
  };
  const last = Math.floor((size - 1) / PDF_PART) * PDF_PART;
  const ahead = new Map([0, last].map((begin) => [begin, read(begin, Math.min(begin + PDF_PART, size))]));
  for (const part of ahead.values()) part.catch(() => {});
  class Parts extends lib.PDFDataRangeTransport {
    override requestDataRange(begin: number, end: number) {
      const here = end - begin <= PDF_PART ? ahead.get(begin) : undefined;
      ahead.delete(begin);
      (here ?? read(begin, end)).then(
        (part) => this.onDataRange(begin, part),
        (error) => !gone.signal.aborted && onFailed(error),
      );
    }
    override abort() {
      gone.abort();
    }
  }
  return new Parts(size, null);
}
