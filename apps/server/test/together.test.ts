import { expect, test } from "bun:test";
import { together } from "../src/http/together";

test("asked together, read once; asked while a read is under way, read after it", async () => {
  const reads: [string, number[]][] = [];
  let hold: Promise<void> = Promise.resolve();
  const line = together<number, number>(3);
  const double = (who: string, question: number) =>
    line(who, question, async (questions) => {
      reads.push([who, questions]);
      await hold;
      return questions.map((q) => q * 2);
    });
  expect(await Promise.all([1, 2].map((q) => double("ana", q)))).toEqual([2, 4]);
  expect(reads).toEqual([["ana", [1, 2]]]);

  let release = () => {};
  hold = new Promise((done) => {
    release = done;
  });
  const first = double("ana", 3);
  await Bun.sleep(1);
  const later = [4, 5, 6, 7].map((q) => double("ana", q));
  // Someone else's never wait for hers.
  const his = double("rui", 8);
  await Bun.sleep(1);
  expect(reads.slice(1)).toEqual([
    ["ana", [3]],
    ["rui", [8]],
  ]);
  release();
  expect(await Promise.all([first, ...later, his])).toEqual([6, 8, 10, 12, 14, 16]);
  expect(reads.slice(3)).toEqual([
    ["ana", [4, 5, 6]],
    ["ana", [7]],
  ]);
});

test("a read that fails fails those it was for, and the next ones are read again", async () => {
  let fails = true;
  const line = together<number, number>();
  const one = (question: number) =>
    line("ana", question, async (questions) => {
      if (fails) throw new Error("no database");
      return questions;
    });
  const both = await Promise.allSettled([one(1), one(2)]);
  expect(both.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  fails = false;
  expect(await one(3)).toBe(3);
});
