import type { Writer, Written } from "@agenteschat/client/lib/support-writing";
import { Button } from "@agenteschat/ui";
import { type Mark, textRuns } from "@agenteschat/ui/support-writing";
import { Alert, Bar, useLabels } from "./common";
export function StyledText({ text, marks }: { text: string; marks?: Mark[] }) {
  if (!marks?.length) return <div className="sd-copy">{text}</div>;
  return (
    <div className="sd-copy">
      {textRuns(text, marks).map((v) => (
        <span key={v.at} data-emphasis={v.style}>
          {v.value}
        </span>
      ))}
    </div>
  );
}
export function FormatToggle({ w, disabled }: { w: Writer; disabled?: boolean }) {
  const { l } = useLabels();
  return (
    <Button
      type="button"
      size="sm"
      variant={w.open ? "well" : "ghost"}
      icon="textTool"
      iconOnly
      aria-label={l("formatBar")}
      aria-expanded={w.open}
      title={l("formatBar")}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => w.toggle(!w.open)}
    />
  );
}
export function Formatting({ w, value }: { w: Writer; value: Written }) {
  const { l } = useLabels();
  if (!w.open) return null;
  return (
    <section className="sd-format" aria-label={l("formatBar")}>
      <Bar>
        {w.controls.map(([k, name, symbol]) => (
          <Button
            type="button"
            key={k}
            variant="ghost"
            size="sm"
            aria-label={l(name)}
            title={l(name)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => w.apply(k)}
          >
            <span data-emphasis={k}>{symbol}</span>
          </Button>
        ))}
      </Bar>
      {w.issue ? <Alert value={l(w.issue)} /> : <small>{l(w.rich ? "formatHint" : "formatPlain")}</small>}
      {!!value.marks.length && (
        <div className="sd-format-preview">
          <small>{l("preview")}</small>
          <StyledText {...value} />
        </div>
      )}
    </section>
  );
}
