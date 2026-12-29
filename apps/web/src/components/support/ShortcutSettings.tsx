import type { Queue } from "@agenteschat/client/lib/support-desk";
import { Button, Select } from "@agenteschat/ui";
import { useState } from "react";
import { Alert, Modal, Stack, useAction, useLabels } from "./common";
import { allShortcuts, binding } from "./shortcuts";

const letters = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ#?");

export function ShortcutSettings({ q, edit, close }: { q: Queue; edit: boolean; close: () => void }) {
  const { l } = useLabels();
  const [draft, setDraft] = useState(q.layout.shortcuts ?? {});
  const { run, busy, error } = useAction();
  const used = new Set(allShortcuts.map((entry) => binding(entry, draft)));
  return (
    <Modal
      small
      title={l(edit ? "changeShortcuts" : "help")}
      close={close}
      actions={
        edit && (
          <>
            <Button disabled={busy} onClick={() => setDraft({})}>
              {l("reset")}
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() =>
                void run(async () => {
                  await q.changeLayout({ shortcuts: draft });
                  close();
                })
              }
            >
              {l("save")}
            </Button>
          </>
        )
      }
    >
      <Stack>
        {edit && <small>{l("shortcutHint")}</small>}
        <Alert value={error} />
        {allShortcuts.map((entry) => {
          const [name, original] = entry;
          const current = binding(entry, draft);
          const ids = [original, ...letters.filter((letter) => original !== letter)];
          return (
            <div className="sd-shortcut" key={name}>
              <span>{l(name)}</span>
              {edit ? (
                <Select
                  size="sm"
                  aria-label={l(name)}
                  value={current || "off"}
                  options={[
                    ...ids
                      .filter((key) => key === current || !used.has(key))
                      .map((key) => ({ value: key, label: key })),
                    { value: "off", label: l("disabled") },
                  ]}
                  onValueChange={(key) => {
                    const next = { ...draft };
                    if (key === original) delete next[name];
                    else next[name] = key === "off" ? "" : key;
                    setDraft(next);
                  }}
                />
              ) : current ? (
                <kbd>{current}</kbd>
              ) : (
                <small>{l("disabled")}</small>
              )}
            </div>
          );
        })}
      </Stack>
    </Modal>
  );
}
