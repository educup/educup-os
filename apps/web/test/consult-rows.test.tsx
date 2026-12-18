import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { memo } from "react";
import {
  type ConsultGroups,
  ConsultGroupsProvider,
  OpenConsultationProvider,
  useConsultationPressed,
  useEarlierTalks,
  useHandedWorks,
  useReplyConsults,
} from "@/components/ConsultGroup";

test("opening a consultation leaves 500 unrelated rows alone and new work reaches its owner", () => {
  let draws = 0;
  const Row = memo(function Row({ id }: { id: string }) {
    const works = useHandedWorks(id);
    useReplyConsults(id, [], true);
    useEarlierTalks(id);
    draws++;
    return works.length ? <span>{id}</span> : null;
  });
  const Dialog = () => <span>{useConsultationPressed([{ id: "q1" }]) ? "q1" : ""}</span>;
  const value = {
    byRun: new Map(),
    listed: new Set(),
    live: new Set(),
    works: new Map(),
    earlier: new Map(),
    elsewhere: new Set(),
  } as unknown as ConsultGroups;
  const rows = Array.from({ length: 500 }, (_, i) => String(i)).map((id) => <Row key={id} id={id} />);
  const tree = (v: ConsultGroups, open: string | null = null) => (
    <OpenConsultationProvider value={open}>
      <ConsultGroupsProvider value={v}>
        {rows}
        <Dialog />
      </ConsultGroupsProvider>
    </OpenConsultationProvider>
  );
  const root = render(tree(value));
  draws = 0;
  root.rerender(tree(value, "q1"));
  expect(root.container.textContent).toBe("q1");
  expect(draws).toBe(0);
  const works = new Map(value.works);
  works.set("45", [{ id: "work" }] as unknown as NonNullable<ReturnType<typeof works.get>>);
  root.rerender(tree({ ...value, works }, "q1"));
  expect(draws).toBe(1);
  expect(root.container.textContent).toBe("45q1");
  cleanup();
});
