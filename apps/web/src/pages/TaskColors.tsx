import type { IssueStatus } from "@agenteschat/client";
import { STAGE_COLOR, type TaskColors, taskColors } from "@agenteschat/client/lib/task-colors";
import { dotTone, Icon } from "@agenteschat/ui";
import { createContext, useContext } from "react";
import { STATUS_ICON } from "@/lib/issues";

/** The colors of the tasks' stages and labels, for every card, row and heading of the page. */
export const Colors = createContext<TaskColors>(taskColors([]));
export const useTaskColors = () => useContext(Colors);

/** A stage's or a column's icon in its color. */
export function StageIcon({ stage, color }: { stage: IssueStatus; color?: string }) {
  return <Icon name={STATUS_ICON[stage]} size={16} style={{ color: dotTone(color ?? STAGE_COLOR[stage]) }} />;
}
