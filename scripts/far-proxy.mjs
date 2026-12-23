/**
 * The HTTP/2 proxy at the far end of far-network.sh, for Node: TLS with HTTP/2 for requests and HTTP/1.1 for sockets, as
 * a proxy in front of a server does. It runs inside the namespace, which reaches the machine only through that cable, so
 * the server's own side goes through a Unix socket that `--near` listens on outside.
 *
 *   node scripts/far-proxy.mjs near <socket> <port of the server>
 *   node scripts/far-proxy.mjs far <socket> <address> <port> <key> <certificate>
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import net from "node:net";

const [role, socket, ...rest] = process.argv.slice(2);
const quiet = (stream) => stream.on("error", () => {});

if (role === "near") {
  if (existsSync(socket)) rmSync(socket);
  net
    .createServer((near) => {
      const server = net.connect(Number(rest[0]), "127.0.0.1");
      quiet(near).pipe(quiet(server)).pipe(near);
      near.on("close", () => server.destroy());
      server.on("close", () => near.destroy());
    })
    .listen(socket);
} else {
  const [address, port, key, cert] = rest;
  const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
  const hop = /^(?::.*|connection|keep-alive|transfer-encoding|upgrade|proxy-connection|http2-settings)$/;
  const plain = (headers) => Object.fromEntries(Object.entries(headers).filter(([name]) => !hop.test(name)));
  const server = http2.createSecureServer({ allowHTTP1: true, key: readFileSync(key), cert: readFileSync(cert) });
  server.on("request", (req, res) => {
    const headers = plain(req.headers);
    // HTTP/2 sends each cookie on its own line.
    if (Array.isArray(headers.cookie)) headers.cookie = headers.cookie.join("; ");
    const forward = http.request({
      socketPath: socket,
      agent,
      method: req.method,
      path: req.url,
      headers: { ...headers, host: req.headers[":authority"] ?? req.headers.host, "x-forwarded-proto": "https" },
    });
    forward.on("response", (answer) => {
      res.writeHead(answer.statusCode, plain(answer.headers));
      answer.pipe(res);
      answer.on("error", () => res.destroy?.());
    });
    forward.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    // The person gave up: so does the server's side.
    res.on("close", () => forward.destroy());
    quiet(req).pipe(forward);
    quiet(res);
  });
  server.on("upgrade", (req, near, head) => {
    const far = net.connect(socket, () => {
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      far.write(`${lines.join("\r\n")}\r\n\r\n`);
      far.write(head);
      quiet(near).pipe(far).pipe(near);
    });
    quiet(far).on("close", () => near.destroy());
    quiet(near).on("close", () => far.destroy());
  });
  server.on("sessionError", () => {});
  server.on("tlsClientError", () => {});
  server.listen(Number(port), address, () => console.log("listening"));
}
