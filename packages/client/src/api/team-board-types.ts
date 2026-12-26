import type { IssuePriority, IssueStatus } from "./types";

export interface TeamRepository {
  id: string;
  /** `owner/name`. */
  name: string;
  private: boolean;
}
export interface TeamBoardStatus {
  state: string;
  number: number;
  failures: number;
  lastSuccess: string | null;
  syncing: boolean;
  repositories: TeamRepository[];
  defaultRepository: string;
  audience: { roleIds: string[]; userIds: string[] };
  tasks: number;
}
/** A GitHub account that can have an issue, `userId` when it is known whose. */
export interface TeamAccount {
  id: string;
  login: string;
  name: string | null;
  userId: string | null;
}
export interface TeamBoardPlan {
  remoteProject: string;
  title: string;
  public: boolean;
  /** Open issues on it, in every repository. */
  open: number;
  repositories: TeamRepository[];
  /** `columnId` null: a new column of its name, in `stage`. */
  statuses: { id: string; name: string; columnId: string | null; stage: IssueStatus }[];
  priorities: { id: string; name: string; priority: IssuePriority }[];
  sprint: { id: string; name: string } | null;
  accounts: TeamAccount[];
}
export interface TeamBoardChoice {
  remoteProject: string;
  audience: { roleIds: string[]; userIds: string[] };
  repositories: string[];
  defaultRepository: string;
  statuses: Record<string, { columnId: string } | { stage: IssueStatus }>;
  priorities: Record<string, IssuePriority>;
  people: Record<string, string>;
}
export type TeamDescription = { taskId: string; number: number; revision: string; local: string; remote: string };
export type TeamBoardCommand =
  | { action: "descriptions" }
  | { action: "resolveDescription"; taskId: string; revision: string; description: string }
  | { action: "status" | "sync" | "pause" | "resume" | "disconnect" }
  | { action: "plan"; installation: string; number: number }
  /** With `people`, every match is replaced by these. */
  | { action: "people"; people?: Record<string, string> }
  | ({ action: "connect"; installation: string; number: number; confirm: true } & TeamBoardChoice);
export interface TeamBoardAnswer {
  descriptions?: TeamDescription[];
  status?: TeamBoardStatus | null;
  plan?: TeamBoardPlan;
  accounts?: TeamAccount[];
}
