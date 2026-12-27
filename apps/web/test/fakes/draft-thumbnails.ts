/** A PNG header with dimensions and a browser that can scale it, without decoding test bytes. */
export function pngHeader(width: number, height: number, name = "foto.png") {
  const header = new Uint8Array(24);
  header.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(header.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return new File([header], name, { type: "image/png" });
}

export function fakeThumbnails(dimensions: number[][] = []) {
  const bitmap = globalThis.createImageBitmap;
  const getContext = HTMLCanvasElement.prototype.getContext;
  const toBlob = HTMLCanvasElement.prototype.toBlob;
  globalThis.createImageBitmap = (async () => ({ width: 2048, height: 1024, close() {} })) as never;
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: Parameters<typeof getContext>) {
    return this.isConnected ? getContext.apply(this, args) : { drawImage() {} };
  } as typeof getContext;
  HTMLCanvasElement.prototype.toBlob = function (callback) {
    dimensions.push([this.width, this.height]);
    callback(new Blob(["small preview"], { type: "image/webp" }));
  };
  return () => {
    globalThis.createImageBitmap = bitmap;
    HTMLCanvasElement.prototype.getContext = getContext;
    HTMLCanvasElement.prototype.toBlob = toBlob;
  };
}
