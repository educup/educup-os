import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import postgres from "postgres";

/**
 * What one turn asks of a connection goes in one write, however long its values: postgres.js alone writes at once from
 * 1 KB, which a page's list of ids passes (`patches/postgres@3.4.9.patch`). Fails when an update leaves the patch out.
 */

const message = (type: string, body: Buffer) => {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
};

const ready = message("Z", Buffer.from("I"));

/** A server that lets anyone in, answers the first statement, and none after it. */
class Socket extends EventEmitter {
  readyState = "open";
  writes: string[] = [];
  write(data: Buffer) {
    this.writes.push(data.toString("latin1"));
    const answers = [
      [message("R", Buffer.alloc(4)), ready],
      [message("C", Buffer.from("SELECT 0\0")), ready],
    ];
    const answer = answers[this.writes.length - 1];
    if (answer) queueMicrotask(() => this.emit("data", Buffer.concat(answer)));
    return true;
  }
  end() {}
  destroy() {}
  setKeepAlive() {}
  removeAllListeners(...args: [string?]) {
    return super.removeAllListeners(...args);
  }
}

test("three long statements sent in one turn are one write", async () => {
  const socket = new Socket();
  const sql = postgres({ max: 1, fetch_types: false, socket: () => socket } as never);
  await sql.unsafe("select 0");
  const long = (n: number) => `select ${n}, '${"x".repeat(3000)}'`;
  for (const n of [1, 2, 3]) void sql.unsafe(long(n)).catch(() => {});
  await Bun.sleep(5);
  const sent = socket.writes.slice(2);
  expect(sent).toHaveLength(1);
  for (const n of [1, 2, 3]) expect(sent[0]).toContain(`select ${n}, 'xxx`);
});
