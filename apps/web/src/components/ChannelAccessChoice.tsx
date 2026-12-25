import { type OrgRole, useRoles } from "@agenteschat/client";
import { accessValid, type ChannelAccess, type ChannelAccessMode } from "@agenteschat/client/lib/channel-access";
import { CHANNEL_NAME, toChannelName } from "@agenteschat/client/lib/channel-refs";
import { rolePicksInSight } from "@agenteschat/client/lib/personal-view";
import { isEveryone, sortRoles } from "@agenteschat/client/lib/roles";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Field,
  RoleMark,
  ScrollArea,
  Select,
  Token,
  TokenList,
} from "@agenteschat/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "./org-context";
import { RoleChecklist } from "./roles/RoleChecklist";

const ACCESS_MODES: ChannelAccessMode[] = ["public", "roles", "private"];

/** A team's three words for who sees a channel, the same as a cargo's "Quem vê #canal" says them. */
const TEAM_ACCESS = {
  public: "rolesPage.everyoneName",
  roles: "rolesPage.who.some",
  private: "rolesPage.sees.private",
} as const;

/**
 * "Quem pode entrar": Todos, Só alguns cargos or Só quem for adicionado (ADR 0125), the words a cargo's Canais uses.
 * The second shows the roles picked, each removable, and "Escolher cargos", which ticks them in a dialog of their own
 * (it opens by itself while none is picked). Creating a channel and its details share it. A personal workspace says
 * the open and closed ones plainly ("Everyone here can join", "Only who I add") and offers the cargos only when a
 * role is worth it or it is the channel's (ADR 0158); what each one does is the same.
 */
export function ChannelAccessChoice({
  value,
  onChange,
  idPrefix,
  showError,
}: {
  value: ChannelAccess;
  onChange: (next: ChannelAccess) => void;
  idPrefix: string;
  /** Say that a role is missing (after a try to save). */
  showError?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const roles = useRoles(org.id);
  const candidates = sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r)));
  const [choosing, setChoosing] = useState(false);
  const pickedRoles = candidates.filter((r) => value.roleIds.includes(r.id));
  const modes = ACCESS_MODES.filter(
    (mode) => mode !== "roles" || value.mode === "roles" || rolePicksInSight(org, roles.data?.roles ?? []),
  );
  const personal = isPersonal(org);
  const label = (mode: ChannelAccessMode) =>
    !personal
      ? TEAM_ACCESS[mode]
      : mode === "roles"
        ? ("newChannel.roles" as const)
        : modeKey(org, `newChannel.${mode}` as const);
  const desc = (mode: ChannelAccessMode) =>
    mode === "roles"
      ? ("newChannel.rolesDesc" as const)
      : !personal && mode === "private"
        ? ("rolesPage.sees.privateDesc" as const)
        : modeKey(org, `newChannel.${mode}Desc` as const);
  return (
    <div className="channel-access">
      {/* A dropdown, as "Setor" above it: three cards side by side broke their words in a narrow dialog. */}
      <Field
        label={t("newChannel.visibility")}
        id={`${idPrefix}-vis`}
        hint={{
          name: t("common.about", { label: t("newChannel.visibility") }),
          // The roles' rule is said here once: who holds one joins, who loses it leaves.
          text:
            value.mode === "roles"
              ? t("common.joinSentences", { a: t(desc("roles")), b: t("newChannel.rolesLeave") })
              : t(desc(value.mode)),
        }}
        labelAside={
          value.mode === "roles" && (
            <button type="button" className="ac-link ac-link--muted" onClick={() => setChoosing(true)}>
              {pickedRoles.length > 0 ? t("newChannel.rolesChange") : t("newChannel.rolesChoose")}
            </button>
          )
        }
      >
        <Select
          value={value.mode}
          onValueChange={(mode) => {
            onChange({ ...value, mode });
            if (mode === "roles" && value.roleIds.length === 0) setChoosing(true);
          }}
          options={modes.map((mode) => ({
            value: mode,
            label: t(label(mode)),
            description: t(desc(mode)),
          }))}
        />
      </Field>
      {value.mode === "roles" && pickedRoles.length > 0 && (
        <TokenList label={t("newChannel.rolesPick")}>
          {pickedRoles.map((r) => (
            <li key={r.id}>
              <Token
                leading={<RoleMark color={r.color} icon={r.icon} size={18} />}
                removeLabel={t("common.removeName", { name: r.name })}
                onRemove={() => onChange({ ...value, roleIds: value.roleIds.filter((id) => id !== r.id) })}
              >
                {r.name}
              </Token>
            </li>
          ))}
        </TokenList>
      )}
      {value.mode === "roles" && showError && !accessValid(value) && (
        <span className="small ac-field__error">{t("newChannel.rolesNeeded")}</span>
      )}
      {choosing && (
        <ChannelRolesDialog
          roles={candidates}
          loaded={roles.isSuccess}
          initial={value.roleIds}
          idPrefix={idPrefix}
          onPick={(roleIds) => onChange({ ...value, mode: "roles", roleIds })}
          onClose={() => setChoosing(false)}
        />
      )}
    </div>
  );
}

/** The roles a channel opens to, ticked in a dialog of their own: "Pronto" puts them on the field. */
function ChannelRolesDialog({
  roles,
  loaded,
  initial,
  idPrefix,
  onPick,
  onClose,
}: {
  roles: readonly OrgRole[];
  loaded: boolean;
  initial: readonly string[];
  idPrefix: string;
  onPick: (roleIds: string[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<ReadonlySet<string>>(() => new Set(initial));
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("newChannel.rolesPick")}
      closeLabel={t("common.close")}
      size="sm"
    >
      <DialogBody>
        <ScrollArea className="people-picker__results" role="region" aria-label={t("newChannel.rolesPick")}>
          {roles.length === 0 && loaded ? (
            <p className="small muted">{t("newChannel.rolesNone")}</p>
          ) : (
            <RoleChecklist
              roles={roles}
              picked={draft}
              idPrefix={`${idPrefix}-pick`}
              onToggle={(id, on) =>
                setDraft((d) => {
                  const next = new Set(d);
                  if (on) next.add(id);
                  else next.delete(id);
                  return next;
                })
              }
            />
          )}
        </ScrollArea>
      </DialogBody>
      <DialogFooter>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button
          variant="primary"
          onClick={() => {
            onPick([...draft]);
            onClose();
          }}
        >
          {t("newChannel.rolesDone")}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

/**
 * What people type → a personal workspace's group conversation name (ADR 0159): as written, its runs of spaces folded
 * to one, at most 80. A trailing space stays while typing; `trim` when it is sent.
 */
export const toGroupName = (value: string) => value.replace(/\s+/g, " ").replace(/^ /, "").slice(0, 80);

/**
 * A name field's value as it is typed. Text an input method is still composing stays as it is: changing it would break
 * the word being written (Japanese is typed through Latin letters).
 */
export const typedName = (value: string, event: Event | null, personal: boolean) => {
  if (event && (event as InputEvent).isComposing) return value;
  return personal ? toGroupName(value) : toChannelName(value);
};

/** Same rule as the backend (`personalChannelName`): something written, never `dm-`. */
const groupNameOk = (name: string) => {
  const clean = name.trim().replace(/^#+\s*/, "");
  return clean.length > 0 && clean.length <= 80 && !clean.toLowerCase().startsWith("dm-");
};

/**
 * Why a channel can't take `name`: a team's must be lower-case letters, digits, - or _ (`CHANNEL_NAME`); a personal
 * workspace's group conversation (`personal`) any name on one line. Taken in any case, as the backend checks
 * (`requireChannelNameFree`).
 */
export function channelNameError(name: string, taken: Set<string>, personal = false): "invalid" | "taken" | null {
  if (!(personal ? groupNameOk(name) : CHANNEL_NAME.test(name))) return "invalid";
  const wanted = name.trim().toLowerCase();
  if ([...taken].some((n) => n.toLowerCase() === wanted)) return "taken";
  return null;
}
