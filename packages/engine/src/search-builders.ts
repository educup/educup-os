import type { SearchDocument, SearchKind } from "@agenteschat/adapters";
import type { Database, Executor } from "@agenteschat/db";

// Search and the features it indexes depend on each other. Initialize the registries independently of both.
/** Builds the search document of one source, or null when it should not be in the index. */
export type IndexDocument = SearchDocument & { modelAgentId?: string | null; threadRootId?: string | null };
export type DocumentBuilder = (db: Executor, orgId: string, sourceId: string) => Promise<IndexDocument | null>;

export const builders = new Map<SearchKind, DocumentBuilder>();
/** Registers how a kind of source becomes a search document (messages, context items, issues, files). */
export function registerDocumentBuilder(kind: SearchKind, builder: DocumentBuilder) {
  builders.set(kind, builder);
}

/** Lists the source ids of other kinds for reindexing (registered by their modules). */
export const extraSources = new Map<SearchKind, (db: Database, orgId: string) => Promise<string[]>>();
export function registerReindexSource(kind: SearchKind, list: (db: Database, orgId: string) => Promise<string[]>) {
  extraSources.set(kind, list);
}
