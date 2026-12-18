import { Spans } from "../chat/MessageSpans";
import { inboxInline } from "./inbox-reply";

export function InboxText({ children }: { children: string }) {
  return /[*_`[]/.test(children) ? <Spans inline={inboxInline(children)} /> : children;
}
