import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { agents } from "./agents";
import { projectIntegrations } from "./project-integrations";
import { organizations } from "./tenancy";

const orgId = () =>
  uuid()
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });
const saved = () => ({
  /** Who saved it last: kept as it was if they leave. */
  updatedBy: text().notNull(),
  updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

/**
 * Whether an agent may change tasks shared from GitHub at all (ADR 0325). No row: it may not. A trigger on `agents`
 * (`agent_archived_ends_delegation`) turns it off when the agent is archived, so bringing it back grants nothing.
 */
export const agentTaskDelegations = pgTable(
  "agent_task_delegations",
  {
    orgId: orgId(),
    agentId: uuid().notNull(),
    enabled: boolean().notNull().default(false),
    /** New each time it is turned on or off: what projects granted under an earlier one no longer counts. */
    revision: uuid().notNull().defaultRandom(),
    ...saved(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.agentId] }),
    foreignKey({ columns: [t.orgId, t.agentId], foreignColumns: [agents.orgId, agents.id] }).onDelete("cascade"),
  ],
);

/**
 * What an agent may do on one `github-team` connection: in which repositories and which changes. Both lists empty:
 * revoked. It goes with its connection, so connecting the project again starts with nobody.
 */
export const teamBoardAgentPolicies = pgTable(
  "team_board_agent_policies",
  {
    orgId: orgId(),
    provider: text().$type<"github-team">().notNull().default("github-team"),
    connectionId: text().notNull(),
    projectId: uuid().notNull(),
    agentId: uuid().notNull(),
    /** GitHub's ids of private repositories of the connection. */
    repositoryIds: text().array().notNull(),
    actions: text().array().$type<("create" | "edit" | "assign" | "status" | "sprint" | "close")[]>().notNull(),
    /** The `agent_task_delegations.revision` it was granted under: it counts only while that one stands. */
    delegationRevision: uuid(),
    /** New on every save. */
    revision: uuid().notNull().defaultRandom(),
    ...saved(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.projectId, t.agentId] }),
    foreignKey({
      name: "team_board_agent_policies_agent_fk",
      columns: [t.orgId, t.agentId],
      foreignColumns: [agents.orgId, agents.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "team_board_agent_policies_connection_fk",
      columns: [t.orgId, t.provider, t.connectionId, t.projectId],
      foreignColumns: [
        projectIntegrations.orgId,
        projectIntegrations.provider,
        projectIntegrations.connectionId,
        projectIntegrations.projectId,
      ],
    }).onDelete("cascade"),
    index("team_board_agent_policies_agent_idx").on(t.orgId, t.agentId),
    check("team_board_agent_policies_provider", sql`${t.provider} = 'github-team'`),
    check(
      "team_board_agent_policies_actions",
      sql`${t.actions} <@ array['create', 'edit', 'assign', 'status', 'sprint', 'close']::text[]`,
    ),
    // A grant names both and the control it was given under; a revocation names neither list.
    check(
      "team_board_agent_policies_whole",
      sql`(cardinality(${t.repositoryIds}) = 0) = (cardinality(${t.actions}) = 0)
        and (cardinality(${t.actions}) = 0 or ${t.delegationRevision} is not null)`,
    ),
  ],
);
