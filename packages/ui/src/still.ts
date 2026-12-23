/**
 * Drawings that stand still, as pictures. A browser gives a canvas it draws on a layer of its own, and one more to
 * whatever is painted after it: a conversation full of faces was a hundred layers to put together for each frame. So a
 * still drawing is drawn once for every place that shows the same one (`key`), kept as a picture, and painted as the
 * background of each place's canvas, whose own pixels go: empty, it is part of the page again. It draws on its canvas
 * only while it moves (`moves`) and until its picture is ready.
 */

/** Pictures kept, oldest first; one on screen is never dropped. */
const KEPT = 256;
/** How long drawings stand still before they become pictures: the page opening comes first. */
export const SETTLE_MS = 300;
/** How long pictures are made in one go (ms): a page still opening gets its turn between them. */
const SLICE_MS = 8;
/**
 * Drawn in the computer's memory, not on the graphics card: a still drawing is read or let go of right after, and
 * giving the card's buffers back, one for each face on the page, held it. One that moves later costs the same.
 */
const IN_MEMORY: CanvasRenderingContext2DSettings = { willReadFrequently: true };

type Draw = (canvas: HTMLCanvasElement) => void;
/** What a canvas shows standing still, and whether by its picture yet; null while it moves. */
type Still = { key: string; draw: Draw; pictured: boolean } | null;

const places = new Map<HTMLCanvasElement, Still>();
/** The image is held so the browser keeps it decoded: a place that takes it shows it in the same frame. */
const pictures = new Map<string, { url: string; image: HTMLImageElement }>();
/** Drawn once for the places that show the same, until its picture is ready. */
const drawings = new Map<string, HTMLCanvasElement>();
let settling = false;

let able: boolean | undefined;
/** Whether this browser draws and keeps pictures (asked once). */
const canPicture = () => {
  if (able === undefined) {
    try {
      const canvas = document.createElement("canvas");
      able = Boolean(canvas.getContext("2d")) && Boolean(new Image().decode);
    } catch {
      able = false;
    }
  }
  return able;
};

/** The canvas is drawn on from now on, frame by frame. */
export function moves(canvas: HTMLCanvasElement) {
  if (!canPicture()) return;
  if (places.get(canvas)?.pictured) canvas.style.backgroundImage = "";
  places.set(canvas, null);
}

/** Shows a drawing that stands still: `draw` sizes the canvas and draws it, always the same for one `key`. */
export function still(canvas: HTMLCanvasElement, key: string, draw: Draw) {
  if (!canPicture()) return draw(canvas);
  const now = places.get(canvas);
  if (now?.pictured && now.key === key) return;
  if (pictures.has(key)) return show(canvas, key, draw);
  moves(canvas);
  places.set(canvas, { key, draw, pictured: false });
  let drawing = drawings.get(key);
  if (!drawing) {
    drawing = document.createElement("canvas");
    drawing.getContext("2d", IN_MEMORY);
    draw(drawing);
    drawings.set(key, drawing);
  }
  canvas.width = drawing.width;
  canvas.height = drawing.height;
  if (drawing.width && drawing.height) canvas.getContext("2d", IN_MEMORY)?.drawImage(drawing, 0, 0);
  settleSoon();
}

/** The canvas left the page. */
export function gone(canvas: HTMLCanvasElement) {
  places.delete(canvas);
}

function show(canvas: HTMLCanvasElement, key: string, draw: Draw) {
  const picture = pictures.get(key);
  if (!picture) return;
  // Last in, last to go.
  pictures.delete(key);
  pictures.set(key, picture);
  canvas.style.backgroundImage = `url("${picture.url}")`;
  // One pixel, not none: still a square to whatever is laid out by its shape.
  canvas.width = canvas.height = 1;
  places.set(canvas, { key, draw, pictured: true });
}

function settleSoon() {
  if (settling) return;
  settling = true;
  setTimeout(settle, SETTLE_MS);
}

/** What still stands still becomes a picture, all of them shown at once. */
async function settle() {
  const wanted = new Set([...places.values()].flatMap((s) => (s && !s.pictured ? [s.key] : [])));
  const taken = [...drawings].filter(([key]) => wanted.has(key) && !pictures.has(key));
  // One drawn from here on waits for the next round.
  drawings.clear();
  settling = false;
  const ready: Promise<void>[] = [];
  let since = performance.now();
  for (const [key, drawing] of taken) {
    if (!drawing.width || !drawing.height) continue;
    if (performance.now() - since > SLICE_MS) {
      await new Promise((ok) => setTimeout(ok));
      since = performance.now();
    }
    // The picture itself as its address, a kilobyte or two: a blob's is registered with the browser's own process, and
    // the page waits for its answer each time.
    const url = drawing.toDataURL();
    const image = new Image();
    image.src = url;
    ready.push(
      image.decode().then(
        () => void pictures.set(key, { url, image }),
        () => {},
      ),
    );
  }
  await Promise.all(ready);
  for (const [canvas, s] of places) if (s && !s.pictured && pictures.has(s.key)) show(canvas, s.key, s.draw);
  trim();
}

function trim() {
  if (pictures.size <= KEPT) return;
  const shown = new Set([...places.values()].map((s) => s?.key));
  for (const key of pictures.keys()) {
    if (pictures.size <= KEPT) break;
    if (!shown.has(key)) pictures.delete(key);
  }
}
