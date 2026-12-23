import { matchQuery, type Query, QueryCache, type QueryFilters } from "@tanstack/react-query";

/** How many of a key's first parts the index knows: `["org", id, "channel", id, "messages"]`. */
const DEPTH = 5;

/** The words a key starts with, the most the index knows of them. Only words: they match by being equal. */
function wordsOf(key: readonly unknown[]): string[] {
  const words: string[] = [];
  for (const part of key) {
    if (words.length === DEPTH || typeof part !== "string") break;
    words.push(part);
  }
  return words;
}

/** Its length first, so no two lists of words read the same. */
const nameOf = (words: readonly string[]) => words.map((w) => `${w.length}:${w}`).join();

/**
 * A QueryCache that finds queries by how their key starts without looking at the others. TanStack's compares a filter
 * with every query it holds, and a live event asks several times (what to change, what to mark, what is being read), so
 * its cost grew with every conversation kept. Everything that takes a `queryKey` gains it (`invalidateQueries`,
 * `setQueriesData`, `isFetching`…) and finds the same queries, in the same order. A filter with only a `predicate`
 * still looks at them all.
 */
export class IndexedQueryCache extends QueryCache {
  /** The queries whose key starts with these words, in the order they came. Made on first use: `super()` adds none. */
  readonly #starts = new Map<string, Set<Query>>();

  override add(query: Query): void {
    // Before it is told: whoever hears of it may look for it.
    if (!this.get(query.queryHash))
      this.#each(query, (name) => {
        const set = this.#starts.get(name);
        if (set) set.add(query);
        else this.#starts.set(name, new Set([query]));
      });
    super.add(query);
  }

  override remove(query: Query): void {
    if (this.get(query.queryHash) === query)
      this.#each(query, (name) => {
        const set = this.#starts.get(name);
        set?.delete(query);
        if (set?.size === 0) this.#starts.delete(name);
      });
    super.remove(query);
  }

  override findAll(filters: QueryFilters = {}): Query[] {
    const near = this.#near(filters.queryKey);
    return near ? near.filter((q) => matchQuery(filters, q)) : super.findAll(filters);
  }

  override find<TQueryFnData = unknown, TError = Error, TData = TQueryFnData>(
    filters: QueryFilters & { queryKey: readonly unknown[] },
  ): Query<TQueryFnData, TError, TData> | undefined {
    const wanted = { exact: true, ...filters };
    const found = (this.#near(filters.queryKey) ?? this.getAll()).find((q) => matchQuery(wanted, q));
    return found as unknown as Query<TQueryFnData, TError, TData> | undefined;
  }

  /** Every query this key could match; undefined when its start says nothing. */
  #near(key: readonly unknown[] | undefined): Query[] | undefined {
    const words = key ? wordsOf(key) : [];
    return words.length > 0 ? [...(this.#starts.get(nameOf(words)) ?? [])] : undefined;
  }

  #each(query: Query, tell: (name: string) => void) {
    const words = wordsOf(query.queryKey);
    for (let n = 1; n <= words.length; n++) tell(nameOf(words.slice(0, n)));
  }
}
