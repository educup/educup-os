import { and, type Executor, eq, or, schema, sql } from "@agenteschat/db";
import { ForbiddenError } from "./errors";

/** Keep the membership (including roles and settings) intact for reinstatement. */
export const unsuspendedMember = sql<boolean>`not exists (
  select 1 from moderation_suspensions ms
  where ms.org_id = ${schema.organizationMembers.orgId} and ms.user_id = ${schema.organizationMembers.userId}
)`;

/** An existing DM remains readable. Check both directions on every write, even for administrators. */
export async function requireUnblockedPair(db: Executor, orgId: string, a: string, b: string) {
  const blocks = schema.moderationBlocks;
  const [row] = await db
    .select({ id: blocks.blockerId })
    .from(blocks)
    .where(
      and(
        eq(blocks.orgId, orgId),
        or(
          and(eq(blocks.blockerId, a), eq(blocks.blockedId, b)),
          and(eq(blocks.blockerId, b), eq(blocks.blockedId, a)),
        ),
      ),
    )
    .limit(1);
  if (row) throw new ForbiddenError("Direct contact is unavailable");
}
