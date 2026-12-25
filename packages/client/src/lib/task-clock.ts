// Alone, and not in task-manager.ts: a call's card says its length with it, and the first load brings the cards.

/** "6:12", "1:02:10": the clock of a task, like a process's time. */
export function taskClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
