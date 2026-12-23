import type { PDFDocumentLoadingTask, PDFWorker } from "pdfjs-dist";

/*
 * pdf.js, loaded only when a PDF is drawn (the viewer's pages, a chat tile's first page), never in the app's first load.
 */

export type PdfLib = typeof import("pdfjs-dist");
type OpenOptions = Exclude<Parameters<PdfLib["getDocument"]>[0], string | URL | ArrayBuffer | undefined>;
let loading: Promise<PdfLib> | null = null;

/** pdf.js and its worker, once. Swappable: tests draw no PDF. */
export const pdfJs = {
  load(): Promise<PdfLib> {
    loading ??= Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]).then(
      ([lib, worker]) => {
        lib.GlobalWorkerOptions.workerSrc = (worker as { default: string }).default;
        return lib;
      },
    );
    // A chunk that failed to load (offline) is asked for again next time.
    loading.catch(() => {
      loading = null;
    });
    return loading;
  },
};

/** How long the worker stays with no document open: the next cover or page to open finds it up. */
const IDLE_MS = 30_000;
let worker: PDFWorker | null = null;
let reading = 0;
let idle: ReturnType<typeof setTimeout> | undefined;

/**
 * Opens a PDF in the one worker every cover and the viewer share. Left to itself pdf.js starts a worker for each
 * document, and each reads the whole of its script (1 MB) again before it answers. The worker goes once nothing has
 * been open for a while. Whoever opens a document ends it (`destroy`).
 */
export function openPdf(lib: PdfLib, options: OpenOptions): PDFDocumentLoadingTask {
  clearTimeout(idle);
  if (!worker || worker.destroyed) worker = new lib.PDFWorker();
  const task = lib.getDocument({ ...options, worker });
  reading += 1;
  const destroy = task.destroy.bind(task);
  let open = true;
  task.destroy = () => {
    if (open) {
      open = false;
      reading -= 1;
      if (reading === 0)
        idle = setTimeout(() => {
          worker?.destroy();
          worker = null;
        }, IDLE_MS);
    }
    return destroy();
  };
  return task;
}
