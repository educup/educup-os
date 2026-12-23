import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import postgres from "postgres";
import { sendsPlainValues } from "../src/client";

/**
 * What `patches/postgres@3.4.9.patch` changes in postgres.js; each test fails when an update leaves it out. What one
 * turn asks of a connection goes in one write, however long its values (alone it writes at once from 1 KB, which a
 * page's list of ids passes), and a statement whose values are plain is sent whole, without asking for their types.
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
  override removeAllListeners(...args: [string?]) {
    return super.removeAllListeners(...args);
  }
}

/** The statements after the opening one are on their way, however busy the machine is, and what follows them had its turn. */
async function sent(socket: Socket) {
  for (let i = 0; i < 400 && socket.writes.length < 3; i++) await Bun.sleep(5);
  expect(socket.writes.length).toBeGreaterThan(2);
  await Bun.sleep(5);
}

test("three long statements sent in one turn are one write", async () => {
  const socket = new Socket();
  const sql = postgres({ max: 1, fetch_types: false, socket: () => socket } as never);
  await sql.unsafe("select 0");
  const long = (n: number) => `select ${n}, '${"x".repeat(3000)}'`;
  for (const n of [1, 2, 3]) void sql.unsafe(long(n)).catch(() => {});
  await sent(socket);
  const writes = socket.writes.slice(2);
  expect(writes).toHaveLength(1);
  for (const n of [1, 2, 3]) expect(writes[0]).toContain(`select ${n}, 'xxx`);
});

const EXECUTE = "E\0\0\0\x09";

/** What a statement not seen before sends before any answer. */
async function firstSent(own: boolean, values: unknown[]) {
  const socket = new Socket();
  const made = postgres({ max: 1, fetch_types: false, socket: () => socket } as never);
  const sql = own ? sendsPlainValues(made) : made;
  await sql.unsafe("select 0");
  void sql.unsafe("select $1, $2", values as never[], { prepare: false }).catch(() => {});
  void sql.unsafe("select $1::int8", [7], { prepare: false }).catch(() => {});
  await sent(socket);
  return socket.writes.slice(2).join("");
}

test("a statement with plain values goes whole in one trip, on our client alone", async () => {
  expect(await firstSent(true, ["text", null])).toContain(EXECUTE);
  expect(await firstSent(true, [12.5, true])).toContain(EXECUTE);
  // A date and an array are written by their type: it is asked for first.
  expect(await firstSent(true, ["text", new Date(0)])).not.toContain(EXECUTE);
  expect(await firstSent(true, ["text", ["a", "b"]])).not.toContain(EXECUTE);
  expect(await firstSent(false, ["text", null])).not.toContain(EXECUTE);
});

test("the next statement waits for one not seen before, as it did", async () => {
  expect(await firstSent(true, ["text", null])).not.toContain("int8");
});
