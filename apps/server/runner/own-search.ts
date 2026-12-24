/**
 * Whether an agent's turn may search the web through its AI's own provider (Claude Code's WebSearch, Codex's live
 * search). Off on this fork until its owner decides (DIVERGENCE.md): words searched go out only to the search service
 * the server sets (`web_search`), and Codex keeps its own default.
 */
export const OWN_WEB_SEARCH: boolean = false;

/**
 * Claude Code's own web search (ADR 0109, amended 2026-12-15): the provider's search, run on its side, is the agent's
 * first way to search; ours stays for when it fails. Allowed without our prompt tool (`--allowedTools`): it only
 * reads, and its calls count as outside content (`HARNESS_OUTSIDE` in outside.ts, ADR 0117). Its WebFetch stays off
 * (`WEB_BUILTIN_TOOLS`): our `web_fetch` opens only public addresses.
 */
export const NATIVE_SEARCH_TOOLS: readonly string[] = OWN_WEB_SEARCH ? ["WebSearch"] : [];
