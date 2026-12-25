import { expect, test } from "bun:test";
import { session } from "./native";
import { show, until } from "./render";

const { PersonAvatar } = await import("../src/agent/PersonAvatar");
const { OrgAvatar } = await import("../src/features/shared/OrgAvatar");
const { usePersonPhoto } = await import("../src/features/shared/photo");
const { readCookie } = await import("../src/lib/auth");
const { serverUrl } = await import("../src/lib/server");

const OTHER = "https://team.example.com";
const LOGO = "/api/app/logos/o1/a.png";

/** What each picture on screen loads, and how. */
const pictures = () =>
  [...document.querySelectorAll<HTMLElement>("[data-picture]")].map((el) => JSON.parse(el.dataset.picture ?? ""));
const loading = () => pictures().map(({ source }) => [source.uri, source.headers?.Cookie]);

/** The cookie of `server` read from the phone's storage: `answer` ends the read. */
function slowCookie(server: string) {
  let answer = (_: string) => {};
  session.cookies[server] = new Promise<string>((resolve) => {
    answer = resolve;
  });
  void readCookie(server);
  return answer;
}

const Person = ({ url }: { url: string }) => <PersonAvatar name="Ana" size={30} photo={usePersonPhoto(url)} />;

test("a picture of ours waits for its server's own session and goes with that one, never another server's", async () => {
  const [here, there] = [slowCookie(serverUrl()), slowCookie(OTHER)];
  await show(
    <>
      <Person url="/api/app/avatars/u1/a.png" />
      <OrgAvatar logo={LOGO} />
      <OrgAvatar logo={LOGO} server={OTHER} />
    </>,
  );
  expect(loading()).toEqual([]);
  there("session=there");
  await until(() => expect(loading()).toEqual([[`${OTHER}${LOGO}`, "session=there"]]));
  here("session=here");
  await until(() =>
    expect(loading()).toEqual([
      [`${serverUrl()}/api/app/avatars/u1/a.png`, "session=here"],
      [`${serverUrl()}${LOGO}`, "session=here"],
      [`${OTHER}${LOGO}`, "session=there"],
    ]),
  );
});

test("a picture from elsewhere is not asked for: its address would tell that server who is looking (FORK.md)", async () => {
  await show(
    <>
      <Person url="https://photos.example.org/a.png" />
      <OrgAvatar logo="https://photos.example.org/logo.png" />
    </>,
  );
  expect(pictures()).toEqual([]);
});

test("a face seen in every list is kept on the phone, never fades in, and a row used again never shows the last one's", async () => {
  await show(
    <>
      <Person url="/api/app/avatars/u1/a.png" />
      <OrgAvatar logo={LOGO} />
    </>,
  );
  const kept = (path: string) => ({
    source: expect.objectContaining({ uri: `${serverUrl()}${path}` }),
    cachePolicy: "memory-disk",
    recyclingKey: `${serverUrl()}${path}`,
    transition: 0,
  });
  await until(() => expect(pictures()).toEqual([kept("/api/app/avatars/u1/a.png"), kept(LOGO)]));
});
