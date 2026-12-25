import { expect, test } from "bun:test";
import { shownHere } from "../src/lib/push-payload";

test("only this server's notifications are asked about, each with every copy the phone shows", () => {
  const shown: { identifier: string; data: { notificationId?: string; server: string } }[] = [
    { identifier: "a", data: { notificationId: "n1", server: "here" } },
    { identifier: "b", data: { notificationId: "n1", server: "here" } },
    { identifier: "c", data: { notificationId: "n2", server: "other" } },
    { identifier: "d", data: { server: "here" } },
  ];
  const mine = shownHere(shown, (d) => d.server === "here");
  expect([...mine]).toEqual([["n1", ["a", "b"]]]);
});
