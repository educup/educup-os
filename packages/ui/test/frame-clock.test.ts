import { expect, test } from "bun:test";
import { drawAt, dropDraw } from "../src/frame-clock";
import { setupDom } from "../testing/dom";
import { canvasPage } from "../testing/frames";

setupDom();

function clocked(run: (page: ReturnType<typeof canvasPage>) => void) {
  const page = canvasPage({ width: 10, height: 10 });
  try {
    run(page);
  } finally {
    page.close();
  }
}

test("the page sleeps until a drawing is due, and one frame draws all that are", () =>
  clocked((page) => {
    const drawn: string[] = [];
    const a = () => drawn.push(`a${Math.round(page.now() / 100)}`);
    const b = () => drawn.push(`b${Math.round(page.now() / 100)}`);
    drawAt(a, 300);
    drawAt(b, 302);
    page.frames(270);
    expect([page.woke(), drawn]).toEqual([0, []]);
    page.frames(200);
    expect([page.woke(), drawn]).toEqual([1, ["a3", "b3"]]);
    expect(page.pending()).toBe(0);
  }));

test("one due sooner wakes the page sooner; the other keeps its time", () =>
  clocked((page) => {
    const drawn: string[] = [];
    const late = () => drawn.push("late");
    const soon = () => drawn.push("soon");
    drawAt(late, 1000);
    drawAt(soon, 100);
    page.frames(150);
    expect(drawn).toEqual(["soon"]);
    page.frames(1000);
    expect(drawn).toEqual(["soon", "late"]);
    expect(page.woke()).toBe(2);
  }));

test("what is dropped never draws, from another's frame too, and the clock stops with nothing due", () =>
  clocked((page) => {
    const drawn: string[] = [];
    const b = () => drawn.push("b");
    drawAt(() => {
      drawn.push("a");
      dropDraw(b);
    }, 100);
    drawAt(b, 100);
    page.frames(500);
    expect(drawn).toEqual(["a"]);
    drawAt(b, page.now() + 200);
    expect(page.pending()).toBe(1);
    dropDraw(b);
    expect(page.pending()).toBe(0);
  }));

test("a loop of 40 ms draws on the screen's frames, with none asked for in between", () =>
  clocked((page) => {
    let drawn = 0;
    const loop = (now: number) => {
      drawn++;
      drawAt(loop, now + 40);
    };
    drawAt(loop, 0);
    page.frames(1000);
    expect(drawn).toBeGreaterThanOrEqual(19);
    expect(page.woke()).toBe(drawn);
    dropDraw(loop);
  }));
