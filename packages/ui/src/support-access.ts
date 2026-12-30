/** The client can hide unavailable controls. The engine independently applies
 * these decisions to the current installation on both review and execution. */
export const operatorRights = [
  "tagContacts",
  "tagCases",
  "setPriority",
  "changeDetails",
  "changeContact",
  "startConversation",
  "startEmail",
  "participants",
  "copies",
  "createTicket",
  "convertTicket",
  "linkTicket",
  "editTicket",
  "ticketReply",
  "ticketNote",
  "changeTicketType",
  "publishView",
  "escalateCase",
  "olderHistory",
] as const;
// These operations can affect other conversations or the entire Intercom account.
// Require a separate, explicit choice even when assigning the supervisor profile.
export const managedRights = [
  "redactMessages",
  "mergeContacts",
  "blockContacts",
  "createContacts",
  "archiveContacts",
  "deleteContacts",
  "deleteCompanies",
  "writeProfileNotes",
  "deleteProfileNotes",
  "manageCompanies",
  "manageTicketTypes",
] as const;
export const defaultSupervisorRights = [
  "bulkEdit",
  "mergeCases",
  "downloadCases",
  "teamReports",
  "manageMacros",
] as const;
export const supervisorRights = [...defaultSupervisorRights, ...managedRights] as const;
export const deskRights = [...operatorRights, ...supervisorRights] as const;
export type DeskRight = (typeof deskRights)[number];
export type SupportProfile = { deskRole?: "operator" | "supervisor"; rights?: readonly DeskRight[] };

const additions = new Set<DeskRight>([
  ...managedRights,
  "tagContacts",
  "mergeCases",
  "downloadCases",
  "manageMacros",
  "participants",
  "copies",
  "setPriority",
  "changeTicketType",
  "olderHistory",
]);
const supervised = new Set<DeskRight>(supervisorRights);

export function hasRight(policy: SupportProfile | undefined, right: DeskRight) {
  if (!policy) return false;
  // An existing installation can keep its previous behavior. New capabilities
  // always require explicit enrollment. A role alone never enables a write.
  if (!policy.deskRole) return !additions.has(right);
  if (supervised.has(right) && policy.deskRole !== "supervisor") return false;
  return !!policy.rights?.includes(right);
}

export function mayOperate(policy: SupportProfile | undefined, action: string, ticket: boolean) {
  switch (action) {
    case "redact":
      return !ticket && hasRight(policy, "redactMessages");
    case "contactMerge":
      return hasRight(policy, "mergeContacts");
    case "contactCreate":
      return hasRight(policy, "createContacts");
    case "contactArchive":
    case "contactRestore":
      return hasRight(policy, "archiveContacts");
    case "contactDelete":
      return hasRight(policy, "deleteContacts");
    case "companyDelete":
      return hasRight(policy, "deleteCompanies");
    case "profileNoteDelete":
      return hasRight(policy, "deleteProfileNotes");
    case "contactNote":
    case "companyNote":
      return hasRight(policy, "writeProfileNotes");
    case "contactBlock":
      return hasRight(policy, "blockContacts");
    case "companyCreate":
    case "companyEdit":
    case "companyLink":
      return hasRight(policy, "manageCompanies");
    case "typeCreate":
    case "typeEdit":
    case "fieldCreate":
    case "fieldEdit":
      return hasRight(policy, "manageTicketTypes");
    case "contactTag":
      return hasRight(policy, "tagContacts");
    case "tag":
      return hasRight(policy, "tagCases");
    case "priority":
      return hasRight(policy, "setPriority");
    case "attributes":
      return hasRight(policy, "changeDetails");
    case "contact":
      return hasRight(policy, "changeContact");
    case "outbound":
      return hasRight(policy, "startConversation");
    case "participant":
      return hasRight(policy, "participants");
    case "merge":
      return hasRight(policy, "mergeCases");
    case "create":
      return hasRight(policy, "createTicket");
    case "convert":
      return hasRight(policy, "convertTicket");
    case "link":
      return hasRight(policy, "linkTicket");
    case "ticket":
      return hasRight(policy, "editTicket");
    case "changeType":
      return hasRight(policy, "changeTicketType");
    case "reply":
      return !ticket || hasRight(policy, "ticketReply");
    case "note":
      return !ticket || hasRight(policy, "ticketNote");
    case "assign":
    case "snooze":
    case "open":
    case "close":
      return !ticket;
    default:
      return false;
  }
}
