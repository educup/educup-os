import { expect, test } from "bun:test";
import { canModerate, reportTarget, reviewActions } from "../../src/features/moderation/logic";

test("the moderation queue belongs to administrators, including on direct navigation", () => {
  expect(canModerate(null)).toBe(false);
  expect(canModerate({ role: "member", permissions: ["manage_members", "view_audit"] })).toBe(false);
  expect(canModerate({ role: "member", permissions: ["administrator"] })).toBe(true);
  expect(canModerate({ role: "owner" })).toBe(true);
});
test("only a persisted, visible message by someone else is reportable and only people are blockable", () => {
  const message = { id: "one", author: { type: "person", id: "other" } };
  expect(reportTarget(message, "me")).toEqual({ messageId: "one", personId: "other" });
  expect(reportTarget(message, "other")).toBeNull();
  expect(reportTarget(message, null)).toBeNull();
  expect(reportTarget({ ...message, local: "failed" }, "me")).toBeNull();
  expect(reportTarget({ ...message, deletedAt: "now" }, "me")).toBeNull();
  expect(reportTarget({ ...message, author: { type: "agent", id: "agent" } }, "me")).toEqual({
    messageId: "one",
    personId: null,
  });
});
test("message and account remedies require the corresponding target and exclude self-suspension", () => {
  expect(reviewActions({ canDelete: true, canSuspend: true, userId: "me", messageId: "one" }, "me")).toEqual({
    remove: true,
    suspend: false,
  });
  expect(reviewActions({ canDelete: true, canSuspend: true, userId: "other", messageId: null }, "me")).toEqual({
    remove: false,
    suspend: true,
  });
  expect(reviewActions({ canDelete: true, canSuspend: true, userId: null, messageId: "two" }, "me")).toEqual({
    remove: true,
    suspend: false,
  });
});

test("protected accounts and private messages never expose a forbidden remedy", () => {
  expect(reviewActions({ userId: "other", messageId: "one", canDelete: false, canSuspend: false }, "me")).toEqual({
    remove: false,
    suspend: false,
  });
});
