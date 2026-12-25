import { type ApiClient, type ArtifactDetail, newClientId, uploadUntilAnswered } from "@agenteschat/client";
import { withServerTries } from "@agenteschat/client/lib/errors";

type Place = Omit<NonNullable<Parameters<ApiClient["artifacts"]["upload"]>[2]>, "id">;

export interface UploadHeard {
  progress: (sent: number) => void;
  waiting: (waiting: boolean) => void;
  done: (saved: ArtifactDetail) => void;
  failed: (error: unknown) => void;
}

/**
 * A file on its way up (`uploadUntilAnswered`) that can be stopped and go again, and dropped. Every try is the same
 * file (its `id`), so one that landed and lost its answer to a stop is that file when it goes again, never a second.
 */
export function stoppableUpload(api: ApiClient, orgId: string, file: File, place: Place, heard: UploadHeard) {
  const id = newClientId();
  let going = new AbortController();
  /** The share of this try that went. */
  let sent = 0;
  /** An earlier try went whole and nobody heard its answer: the file may be there. */
  let maybeThere = false;
  let dropped = false;
  let over = false;
  const takeOut = (saved = id) => void api.artifacts.remove(orgId, saved).catch(() => {});
  const tryOver = () => {
    maybeThere ||= sent >= 1;
    sent = 0;
  };
  const start = () => {
    const mine = new AbortController();
    going = mine;
    // A failure of the server's own (a 5xx, its busy limit) goes again by itself before it counts as one.
    uploadUntilAnswered((how) => withServerTries(() => api.artifacts.upload(orgId, file, { id, ...place }, how)), {
      signal: mine.signal,
      onProgress: (share) => {
        sent = share;
        if (!dropped) heard.progress(share);
      },
      onWaiting: (waiting) => {
        tryOver();
        if (!dropped) return heard.waiting(waiting);
        // Nobody wants it any more: it doesn't go again.
        mine.abort();
        takeOut();
      },
    }).then(
      (saved) => {
        if (over) return;
        over = true;
        if (dropped) takeOut(saved.id);
        else heard.done(saved);
      },
      (error) => {
        if (mine.signal.aborted) return;
        over = true;
        if (!dropped) heard.failed(error);
      },
    );
  };
  start();
  return {
    /** Stops it for now: `resume` sends it again from its start. */
    stop() {
      if (over || dropped) return;
      tryOver();
      going.abort();
    },
    resume() {
      if (over || dropped || !going.signal.aborted) return;
      heard.waiting(false);
      start();
    },
    /**
     * For good, and out of the Drive if it gets there. One that went whole is let end first: the server saves it
     * whatever this side does, and only then can it be taken out. One already saved stays.
     */
    drop() {
      if (over || dropped) return;
      dropped = true;
      if (sent >= 1 && !going.signal.aborted) return;
      going.abort();
      if (maybeThere) takeOut();
    },
  };
}
