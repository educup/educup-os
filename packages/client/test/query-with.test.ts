import { describe, expect, test } from "bun:test";
import { queryWith } from "../src";

/** A query's result as the library hands it over: what is read of it is what its reader watches. */
function watchedResult<T extends object>(result: T) {
  const read: string[] = [];
  const proxy = new Proxy(result, {
    get: (target, key) => {
      read.push(String(key));
      return Reflect.get(target, key);
    },
  });
  return { proxy, read };
}

describe("a query's result with a hook's own fields", () => {
  test("reads none of the query's until its reader does, and only those", () => {
    const { proxy, read } = watchedResult({ data: [1], isFetching: true, dataUpdatedAt: 5 });
    const list = queryWith(proxy, { artifacts: ["a"] });
    expect(read).toEqual([]);
    expect(list.artifacts).toEqual(["a"]);
    expect(read).toEqual([]);
    expect(list.isFetching).toBe(true);
    expect(read).toEqual(["isFetching"]);
  });

  test("its own field stands over the query's, worked out when asked if it is a getter", () => {
    const { proxy, read } = watchedResult({ data: [1], isError: false });
    let asked = 0;
    const list = queryWith(proxy, {
      data: [1, 2],
      get loadingMore() {
        asked++;
        return false;
      },
    });
    expect(list.data).toEqual([1, 2]);
    expect(asked).toBe(0);
    expect(list.loadingMore).toBe(false);
    expect(asked).toBe(1);
    expect(read).toEqual([]);
    expect("loadingMore" in list && "isError" in list).toBe(true);
  });
});
