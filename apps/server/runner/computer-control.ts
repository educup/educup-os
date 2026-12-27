import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { EventEmitter } from "node:events";
import { rmSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters/machine-protocol";
import {
  CONTROL_MAX_LINE,
  CONTROL_PROTOCOL_VERSION,
  type ControlEvent,
  type ControlOut,
  type ControlStatus,
  parseControlIn,
} from "@agenteschat/adapters/runner-control";
import { assertPrivate, atomicPrivate, stateText } from "./computer-state";
import { pauseOf, readStoredConfig } from "./config";
import { ControlServer } from "./control";
import type { RunnerDaemon } from "./daemon";
import { RUNNER_VERSION } from "./errors";
import { readLock, stillHeld } from "./lock";

// Never exposed to a browser. Only a client that reads this home's private file can answer the one-use challenge.
// Prove the endpoint first too: another local process could reuse the old port after a crash.
const VERSION = 1;
const endpoint = (home: string) => join(home, "computer-control.json");
const random = () => randomBytes(32).toString("hex");
const valid = (s: string) => /^[a-f0-9]{64}$/.test(s);
const proof = (secret: string, who: "server" | "client", a: string, b: string) =>
  createHmac("sha256", secret).update([VERSION, who, a, b].join("/")).digest("hex");
const same = (a: string, b: string) => valid(a) && valid(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const send = (socket: Socket, value: unknown) => {
  if (socket.destroyed) return;
  if (socket.writableLength > 4 * CONTROL_MAX_LINE) {
    socket.destroy();
    return;
  }
  socket.write(JSON.stringify(value) + "\n");
};

function lines(socket: Socket, accept: (line: string) => void, authenticated: () => boolean, inbound: boolean) {
  let pending = "";
  socket.setEncoding("utf8");
  socket.on("data", (part) => {
    pending += part;
    for (;;) {
      const at = pending.indexOf("\n");
      if (at < 0) break;
      if (at > (authenticated() ? CONTROL_MAX_LINE * (inbound ? 1 : 16) : 512)) {
        socket.destroy();
        return;
      }
      const line = pending.slice(0, at);
      pending = pending.slice(at + 1);
      try {
        accept(line);
      } catch {
        socket.destroy();
        return;
      }
      if (socket.destroyed) return;
    }
    if (pending.length > (authenticated() ? CONTROL_MAX_LINE * (inbound ? 1 : 16) : 512)) socket.destroy();
  });
}

export class ComputerControl {
  private readonly clients = new Set<Socket>();
  private readonly connected = new Set<Socket>();
  private readonly secret = random();
  private readonly server = createServer((socket) => this.connect(socket));
  private stopping = false;
  private daemon?: RunnerDaemon;
  constructor(private readonly home: string) {}
  event = (event: ControlEvent) => {
    for (const socket of this.connected) send(socket, { type: "event", event });
  };

  async listen(daemon: RunnerDaemon) {
    assertPrivate(this.home, true);
    this.daemon = daemon;
    this.server.maxConnections = 32;
    await new Promise<void>((resolve, reject) => {
      (this.server as unknown as EventEmitter).once("error", reject);
      this.server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, resolve);
    });
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Cannot open local control.");
    atomicPrivate(
      endpoint(this.home),
      JSON.stringify({ version: VERSION, pid: process.pid, port: address.port, secret: this.secret }),
    );
  }

  private connect(socket: Socket) {
    const daemon = this.daemon;
    if (!daemon || this.stopping) {
      socket.destroy();
      return;
    }
    this.clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      this.clients.delete(socket);
      this.connected.delete(socket);
    });
    let a = "";
    const b = random();
    const timer = setTimeout(() => {
      if (!this.connected.has(socket)) socket.destroy();
    }, 3000);
    timer.unref();
    socket.once("close", () => clearTimeout(timer));
    const server = new ControlServer(
      daemon,
      (out) => send(socket, out),
      () => socket.end(),
    );
    let inflight = 0;
    lines(
      socket,
      (line) => {
        if (!a) {
          if (!valid(line)) throw new Error();
          a = line;
          socket.write(b + " " + proof(this.secret, "server", a, b) + "\n");
          return;
        }
        if (!this.connected.has(socket)) {
          if (!same(line, proof(this.secret, "client", a, b))) throw new Error();
          clearTimeout(timer);
          this.connected.add(socket);
          send(socket, {
            type: "hello",
            control: CONTROL_PROTOCOL_VERSION,
            version: RUNNER_VERSION,
            protocol: MACHINE_PROTOCOL_VERSION,
            home: this.home,
          });
          return;
        }
        const request = parseControlIn(line);
        if (!request || this.stopping || inflight >= 64) throw new Error();
        // The app's ordinary "shutdown" detaches that client. Only an explicit local CLI action stops the service.
        if (String(request.type) === "service.stop") {
          if (!daemon.canTransfer()) {
            send(socket, {
              type: "reply",
              id: request.id,
              ok: false,
              error: { code: "busy", message: "This computer is busy. Let the current work finish before stopping." },
            });
            return;
          }
          this.stopping = true;
          send(socket, { type: "reply", id: request.id, ok: true, data: { stopping: true } });
          void daemon.shutdown();
          return;
        }
        if (request.type === "unpair") {
          send(socket, {
            type: "reply",
            id: request.id,
            ok: false,
            error: {
              code: "bad_request",
              message: "This pairing belongs to the computer service. Use educup-os logout.",
            },
          });
          return;
        }
        if (request.type === "pair.start") {
          send(socket, {
            type: "reply",
            id: request.id,
            ok: false,
            error: { code: "bad_request", message: "Select a new home to pair another workspace." },
          });
          return;
        }
        inflight++;
        void server.handle(request).finally(() => {
          inflight--;
        });
      },
      () => this.connected.has(socket),
      true,
    );
  }

  close() {
    this.stopping = true;
    this.server.close();
    for (const client of this.clients) client.end();
    try {
      if (JSON.parse(stateText(endpoint(this.home)) ?? "null")?.secret === this.secret)
        rmSync(endpoint(this.home), { force: true });
    } catch {
      /* A stale record never authenticates on a new connection. */
    }
  }
}

export function connectComputer(home: string, receive: (out: ControlOut) => void, disconnected: () => void) {
  assertPrivate(home, true);
  const state = JSON.parse(stateText(endpoint(home)) ?? "null");
  const holder = readLock(home);
  if (!state || !holder || state.pid !== holder.pid || !stillHeld(holder)) throw new Error("The service is stopped.");
  if (
    state.version !== VERSION ||
    !Number.isInteger(state.port) ||
    state.port < 1 ||
    state.port > 65535 ||
    typeof state.secret !== "string" ||
    !valid(state.secret)
  )
    throw new Error("Incompatible computer control. Update the CLI and desktop.");
  const socket = createConnection({ host: "127.0.0.1", port: state.port });
  const a = random();
  let authenticated = false;
  let ready = false;
  const timer = setTimeout(() => socket.destroy(), 4500);
  timer.unref();
  socket.on("error", () => socket.destroy());
  socket.once("connect", () => socket.write(a + "\n"));
  socket.once("close", () => {
    clearTimeout(timer);
    disconnected();
  });
  lines(
    socket,
    (line) => {
      if (!authenticated) {
        const [b, tag] = line.split(" ");
        if (!b || !valid(b) || !tag || !same(tag, proof(state.secret, "server", a, b))) throw new Error();
        socket.write(proof(state.secret, "client", a, b) + "\n");
        authenticated = true;
        return;
      }
      const out = JSON.parse(line) as ControlOut;
      if (!ready) {
        if (out.type !== "hello" || out.control !== CONTROL_PROTOCOL_VERSION || out.home !== home) throw new Error();
        ready = true;
        clearTimeout(timer);
      }
      receive(out);
    },
    () => authenticated,
    false,
  );
  return {
    send: (data: unknown) => {
      if (ready) send(socket, data);
    },
    close: () => socket.destroy(),
  };
}

export function askComputer<T>(home: string, request: { type: string; [name: string]: unknown }): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = random();
    const control = connectComputer(
      home,
      (out) => {
        if (out.type === "hello") control.send({ ...request, id });
        if (out.type !== "reply" || out.id !== id) return;
        clearTimeout(timer);
        if (out.ok) resolve(out.data as T);
        else reject(new Error(out.error.message));
        control.close();
      },
      () => {
        clearTimeout(timer);
        reject(new Error("The computer is offline or has an incompatible service."));
      },
    );
    const timer = setTimeout(() => {
      control.close();
      reject(new Error("The computer did not answer."));
    }, 8000);
  });
}

/** A stopped service is still a paired computer. The adapter never dials the machine server itself, even during
 * a signed update, and never queues writes across an ownership change. */
function disconnectedStatus(home: string): ControlStatus {
  const c = readStoredConfig(home);
  const paired = !!c?.token;
  return {
    paired,
    connection: paired ? "offline" : "unpaired",
    version: RUNNER_VERSION,
    protocol: MACHINE_PROTOCOL_VERSION,
    paused: pauseOf(c),
    executors: {},
    agents: [],
    ...(c?.server ? { server: c.server } : {}),
    ...(paired && c?.orgId ? { org: { id: c.orgId, name: c.orgName ?? "" } } : {}),
    ...(paired && c?.machineId ? { machine: { id: c.machineId, name: c.name ?? "" } } : {}),
  };
}

export async function attachComputer(
  home: string,
  input: NodeJS.ReadableStream,
  output: { write: (line: string) => unknown },
  retryMs = 3000,
): Promise<number> {
  return new Promise((resolve) => {
    const rl = createInterface({ input, crlfDelay: Number.POSITIVE_INFINITY });
    const inflight = new Map<string, string>();
    let ready = false;
    let stopped = false;
    let seq = 0;
    let control: ReturnType<typeof connectComputer> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const write = (out: ControlOut) => output.write(JSON.stringify(out) + "\n");
    const failure = (id: string) =>
      write({
        type: "reply",
        id,
        ok: false,
        error: {
          code: "bad_request",
          message: "The computer service is offline or incompatible. Check educup-os doctor.",
        },
      });
    const numbered = (status: ControlStatus) => ({ ...status, seq: ++seq });
    const statusEvent = (status: ControlStatus) =>
      write({ type: "event", event: { kind: "status", status: numbered(status) } });
    const offline = () => {
      control = undefined;
      if (stopped) return;
      if (ready) {
        ready = false;
        for (const id of inflight.keys()) failure(id);
        inflight.clear();
        statusEvent(disconnectedStatus(home));
      }
      retry = setTimeout(connect, retryMs);
    };
    const statusId = "service-" + random().slice(0, 16);
    const connect = () => {
      if (stopped) return;
      try {
        control = connectComputer(
          home,
          (out) => {
            if (stopped) return;
            if (out.type === "hello") {
              ready = true;
              control?.send({ type: "status", id: statusId });
              return;
            }
            if (out.type === "event" && out.event.kind === "status") {
              statusEvent(out.event.status);
              return;
            }
            if (out.type === "reply") {
              if (out.id === statusId) {
                if (out.ok) statusEvent(out.data as ControlStatus);
                return;
              }
              const action = inflight.get(out.id);
              inflight.delete(out.id);
              if (action === "status" && out.ok) {
                write({ ...out, data: numbered(out.data as ControlStatus) });
                return;
              }
            }
            write(out);
          },
          offline,
        );
      } catch {
        offline();
      }
    };
    const events = rl as unknown as EventEmitter;
    events.on("line", (line: string) => {
      const request = parseControlIn(line);
      if (!request || stopped) return;
      const { id, type } = request;
      if (type === "shutdown") {
        write({ type: "reply", id, ok: true, data: { stopping: true } });
        rl.close();
        return;
      }
      if (!ready || !control) {
        if (type === "status") write({ type: "reply", id, ok: true, data: numbered(disconnectedStatus(home)) });
        else if (type === "jobs") write({ type: "reply", id, ok: true, data: { jobs: [] } });
        else failure(id);
        return;
      }
      if (inflight.size >= 60 || inflight.has(id) || id === statusId || String(type) === "service.stop") {
        failure(id);
        return;
      }
      inflight.set(id, type);
      control.send(request);
    });
    events.once("close", () => {
      stopped = true;
      clearTimeout(retry);
      control?.close();
      resolve(0);
    });
    write({
      type: "hello",
      control: CONTROL_PROTOCOL_VERSION,
      version: RUNNER_VERSION,
      protocol: MACHINE_PROTOCOL_VERSION,
      home,
    });
    connect();
  });
}
