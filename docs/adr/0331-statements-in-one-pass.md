# 0331. A statement's text is written in one pass

- Status: Accepted
- Date: 2026-12-23
- Code: `packages/db/src/sql-writer.ts` (`writeFast`), on every handle `client.ts` makes and the tests' (`packages/db/test/pglite.ts`); test `packages/db/test/sql-writer.test.ts`

## Context

With the plans of repeated reads kept (ADR 0329), writing the statements was 43% of the server's CPU. Drizzle writes one by walking a tree of pieces, a few thousand of them for the lists the apps read. At each piece it copies its settings, joins the text and the values into new ones, and asks up to a dozen times what the piece is, walking its classes each time.

Prepared statements with placeholders would write each once. But most of these reads are made of shared fragments and change with who asks and what for, so each would need its own variants, by hand, in every place that reads.

## Decision

The writer of each database handle is ours: the same walk in the same order, into one text and one list of values, what a class is to Drizzle asked once per class, a column's name kept. Nothing changes where queries are made, and the text is the same to the letter, so the kept plans, which go by it, stay as they are.

## Consequences

- A statement is written 8 to 13 times faster, whatever it is.
- It relies on Drizzle's internals. The version is pinned. The test compares both writers on every kind of piece, and fails if a new version writes another text.
- An index's definition (drizzle-kit) goes through Drizzle's own writer.
