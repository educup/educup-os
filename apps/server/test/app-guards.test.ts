import { afterEach, beforeEach, expect, test } from "bun:test";
import { createTestServer, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer();
});
afterEach(() => t.close());

const ID = "8b7d858c-606f-4091-b287-17d7d8b9dc17";
const ORIGIN = "http://localhost:3000";

/** Every route of the app's API, its parameters filled in: the ones that answer, not the handlers before them. */
function appRoutes() {
  const seen = new Set<string>();
  for (const { method, path } of t.app.routes) {
    if (!path.startsWith("/api/app/") || path.includes("*") || method === "ALL") continue;
    seen.add(`${method} ${path.replace(/:[a-zA-Z]+(\{[^}]*\})?\??/g, ID)}`);
  }
  return [...seen].map((r) => r.split(" ") as [string, string]);
}

test("every change through the app's API is refused from another origin, whichever router answers it", async () => {
  const changes = appRoutes().filter(([method]) => method !== "GET");
  expect(changes.length).toBeGreaterThan(400);
  const passed: string[] = [];
  for (const [method, path] of changes) {
    const res = await t.app.request(path, {
      method,
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: "{}",
    });
    const { error } = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
    if (res.status !== 403 || error?.code !== "bad_origin") passed.push(`${method} ${path}: ${res.status}`);
  }
  expect(passed).toEqual([]);
});

test("everything of a workspace asks who is there first, whichever router answers it", async () => {
  const routes = appRoutes().filter(([, path]) => path.startsWith("/api/app/organizations/"));
  expect(routes.length).toBeGreaterThan(600);
  const open: string[] = [];
  for (const [method, path] of routes) {
    const res = await t.app.request(path, {
      method,
      headers: { origin: ORIGIN, "content-type": "application/json" },
      ...(method === "GET" ? {} : { body: "{}" }),
    });
    if (res.status !== 401) open.push(`${method} ${path}: ${res.status}`);
  }
  expect(open).toEqual([]);
});

test("a read runs each guard once, not once per router", () => {
  const router = (t.app as unknown as { router: { match: (method: string, path: string) => [unknown[]] } }).router;
  const handlers = (path: string) => router.match("GET", `/api/app${path}`)[0].length;
  expect(handlers(`/organizations/${ID}/channels`)).toBeLessThan(25);
  expect(handlers("/me")).toBeLessThan(20);
});
