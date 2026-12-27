import type { PGlite } from "@electric-sql/pglite";

type Send = PGlite["execProtocolRawStream"];

/**
 * The pg_dump WebAssembly port writes through libpq in 8 KiB pieces. Its LOCK TABLE
 * query grows with the schema. PGlite needs the entire PostgreSQL Query message
 * (Q, four-byte big-endian length including itself, zero-terminated SQL) at once.
 * Forward startup, non-query messages and complete packets without changing them.
 * pg_dump reads the response synchronously, so do not await before calling send.
 */
export function dumpStream(send: Send): Send {
  let partial: Uint8Array | undefined;
  let used = 0;
  return (input, options) => {
    if (!partial && input[0] !== 0x51) return send(input, options);
    if (!partial && input.length >= 5) {
      const size = new DataView(input.buffer, input.byteOffset, 5).getUint32(1) + 1;
      if (size <= input.length) return send(input, options);
      partial = new Uint8Array(size);
    }
    if (!partial) partial = new Uint8Array(5);
    let offset = 0;
    if (partial.length === 5) {
      const n = Math.min(5 - used, input.length);
      partial.set(input.subarray(0, n), used);
      used += n;
      if (used < 5) return Promise.resolve();
      const size = new DataView(partial.buffer).getUint32(1) + 1;
      if (size < 6) throw new Error("Invalid pg_dump query size");
      const frame = new Uint8Array(size);
      frame.set(partial);
      partial = frame;
      offset = n;
    }
    const remaining = partial.length - used;
    partial.set(input.subarray(offset, offset + remaining), used);
    if (input.length - offset < remaining) {
      used += input.length - offset;
      return Promise.resolve();
    }
    const frame = partial;
    partial = undefined;
    used = 0;
    if (offset + remaining === input.length) return send(frame, options);
    // libpq can coalesce the following message into the final write.
    const packet = new Uint8Array(frame.length + input.length - offset - remaining);
    packet.set(frame);
    packet.set(input.subarray(offset + remaining), frame.length);
    return send(packet, options);
  };
}
