import { expect, test } from "bun:test";
import { dumpStream } from "../src/dump-stream";

function query(bytes: number) {
  const data = new Uint8Array(bytes).fill(97);
  data[0] = 0x51;
  new DataView(data.buffer).setUint32(1, bytes - 1);
  data[bytes - 1] = 0;
  return data;
}
test("pg_dump can lock every table after the query exceeds libpq's write buffer", () => {
  const observed: Uint8Array[] = [];
  const out = dumpStream((bytes, opts) => {
    observed.push(bytes);
    opts.onRawData(new Uint8Array([1]));
    return Promise.resolve();
  });
  let responses = 0;
  const options = {
    onRawData: () => {
      responses++;
    },
  };
  for (const size of [8191, 8192, 8193, 8236, 20000]) {
    const expected = query(size);
    const before = responses;
    for (let offset = 0; offset < size; offset += 8192) {
      const bytes = expected.slice(offset, offset + 8192);
      out(bytes, options);
      if (offset + bytes.length < size) {
        expect(responses).toBe(before);
        bytes.fill(0);
      }
    }
    expect(responses).toBe(before + 1);
    expect(observed.at(-1)).toEqual(expected);
  }
});
test("startup, split headers and a following message keep their exact bytes and callbacks", () => {
  const seen: Uint8Array[] = [];
  const out = dumpStream((bytes) => {
    seen.push(bytes);
    return Promise.resolve();
  });
  const options = { onRawData: () => {} };
  const init = new Uint8Array([0, 0, 0, 8, 0, 3, 0, 0]);
  out(init, options);
  expect(seen[0]).toBe(init);
  const sql = query(20);
  const last = new Uint8Array([88, 0, 0, 0, 4]);
  const together = new Uint8Array([...sql, ...last]);
  for (let i = 0; i < 5; i++) out(sql.subarray(i, i + 1), options);
  expect(seen).toHaveLength(1);
  out(together.subarray(5), options);
  expect(seen[1]).toEqual(together);
  out(last, options);
  expect(seen[2]).toBe(last);
});
