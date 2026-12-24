import {
  ApiError,
  applyCallEvent,
  type CallRinging,
  callKeys,
  callRingEndedOf,
  callRingingOf,
  useApi,
  useCallsAvailable,
} from "@agenteschat/client";
import { applyFaceEvent, FACE_IDLE } from "@agenteschat/client/lib/call-faces";
import {
  CALL_ACTIVITY_EVERY_MS,
  type CallIdleState,
  callIdleActivity,
  callIdleNextCheck,
  callIdlePeople,
  callIdleStage,
  callIdleStart,
} from "@agenteschat/client/lib/call-idle";
import {
  callSoundsBetween,
  RING_BACK_FIRST_MS,
  RING_EVERY_MS,
  RING_GIVE_UP_MS,
  ringsBack,
} from "@agenteschat/client/lib/call-sounds";
import {
  CALL_IDLE_SNAPSHOT,
  type CallProblem,
  type CallSnapshot,
  type CallStore,
  createCallStore,
  keepMembers,
  peopleIn,
  useCallSnapshot,
  withCaption,
} from "@agenteschat/client/lib/call-store";
import { playSound } from "@agenteschat/client/lib/sounds";
import { stopVoicePlayback } from "@agenteschat/ui";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useOrg } from "@/components/org-context";
import { holdReload } from "@/lib/app-version";
import { useStorePart, useValueStore, type ValueStore } from "@/lib/value-store";
import { useWhileShown } from "@/lib/visit";
import { useRealtimeConnection } from "@/realtime/context";
import { type CallMedia, CallMediaContext, CallMediaError, voiceLevels } from "./media";
import "./calls.css";

export interface CallsValue {
  store: CallStore;
  /** Calls show in this workspace (the server says so; rechecked every minute). */
  available: boolean;
  /** Starts the conversation's call, or joins the one going on there. */
  start(channelId: string): Promise<void>;
  leave(reason?: "left" | "idle"): void;
  toggleMic(): void;
  toggleCamera(): void;
  toggleScreen(): void;
  toggleCaptions(): void;
  setExpanded(expanded: boolean): void;
  /** "Stay" on Still here?, or any tap in the call: it isn't idle. */
  stay(): void;
  retryMic(): void;
  clearEnded(): void;
  /** A call ringing me now, if any. */
  ringing: CallRinging | null;
  decline(): void;
  answer(): Promise<void>;
  /** Keeps a participant's camera or screen in a `<video>`, from when there is a room; the same function for good. */
  attachVideo(identity: string, source: "camera" | "screen", el: HTMLVideoElement): () => void;
  level(identity: string): { current: number };
  /** Conversations on screen now that show their call (the small window shows only away from them). */
  shown: string[];
  /** A conversation's call is on screen until the returned cleanup. */
  markShown(channelId: string): () => void;
}

const NO_CALLS: ValueStore<CallsValue | null> = { get: () => null, subscribe: () => () => {} };
/**
 * As a store, never the value itself: it is new at each ring and at each conversation that comes on screen or leaves
 * it, and a context draws its readers in the conversations kept off screen too. A store they hear again once shown.
 */
const CallsContext = createContext(NO_CALLS);

/** The calls of this tab, or null outside a workspace (and in tests that mount a page alone). */
export const useCalls = () => useWhileShown(useContext(CallsContext), (calls) => calls);

const IDLE_STORE = createCallStore();

/** A slice of this tab's call (the idle snapshot outside a workspace). */
export function useCallState<T>(select: (s: CallSnapshot) => T): T {
  const store = useStorePart(useContext(CallsContext), (calls) => calls?.store ?? IDLE_STORE);
  return useCallSnapshot(store, select);
}

/** Whether this tab is in a call: the voice-note recorder steps aside meanwhile (one owner of the mic). */
export const useInCall = () => useCallState((s) => s.callId !== null);

const problemOf = (error: unknown): CallProblem =>
  error instanceof CallMediaError
    ? error.problem
    : error instanceof ApiError && error.code === "call.unavailable"
      ? "unavailable"
      : error instanceof ApiError && error.code === "call.service_down"
        ? "service"
        : "connect";

/** A `<video>` on screen: how to ask the room for its picture, and to let go of what the room gave. */
interface VideoView {
  ask(room: CallMedia): () => void;
  letGo: (() => void) | null;
}

const tabId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : String(Math.random());

/**
 * One call at a time for the whole tab (ADR 0297): the room, my mic, camera and screen, the roster, faces, captions,
 * idle auto-end, and calls ringing me. Screens read `store` and call the actions; the media code loads only when a
 * call starts (`connect`, which tests and stories replace).
 */
export function CallProvider({ orgId, children }: { orgId: string; children: ReactNode }) {
  const connect = useContext(CallMediaContext);
  const api = useApi();
  const qc = useQueryClient();
  const connection = useRealtimeConnection();
  const available = useCallsAvailable(orgId);
  const store = useMemo(() => createCallStore(), []);
  const media = useRef<CallMedia | null>(null);
  // The tiles are on screen before the room is in our hands (it says who is in it as it connects), and may outlive it:
  // each one's picture is asked for whenever there is a room to ask.
  const views = useRef(new Set<VideoView>());
  const setRoom = useCallback((room: CallMedia | null) => {
    for (const view of views.current) {
      view.letGo?.();
      view.letGo = null;
    }
    if (media.current !== room) media.current?.disconnect();
    media.current = room;
    if (room) for (const view of views.current) view.letGo = view.ask(room);
  }, []);
  const attachVideo = useCallback<CallsValue["attachVideo"]>((identity, source, el) => {
    const view: VideoView = { ask: (room) => room.attachVideo(identity, source, el), letGo: null };
    views.current.add(view);
    if (media.current) view.letGo = view.ask(media.current);
    return () => {
      views.current.delete(view);
      view.letGo?.();
    };
  }, []);
  const level = useMemo(() => voiceLevels(() => media.current), []);
  const idle = useRef<CallIdleState>(callIdleStart(Date.now()));
  const lastPosted = useRef(0);
  const clientId = useMemo(tabId, []);
  const me = `u:${useOrg().me.user.id}`;
  const [ringing, setRinging] = useState<CallRinging | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  const markShown = useCallback((channelId: string) => {
    setShown((list) => [...list, channelId]);
    return () =>
      setShown((list) => {
        const i = list.indexOf(channelId);
        return i < 0 ? list : [...list.slice(0, i), ...list.slice(i + 1)];
      });
  }, []);

  const postActivity = useCallback(
    (force = false) => {
      const { callId, orgId: callOrg } = store.get();
      const now = Date.now();
      if (!callId || (!force && now - lastPosted.current < CALL_ACTIVITY_EVERY_MS)) return;
      lastPosted.current = now;
      void api.calls.activity(callOrg ?? orgId, callId).catch(() => {});
    },
    [api, orgId, store],
  );

  const finish = useCallback(
    (ended: CallSnapshot["ended"]) => {
      setRoom(null);
      const { channelId } = store.get();
      store.set({ ...CALL_IDLE_SNAPSHOT, channelId: ended ? channelId : null, ended });
      void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
    },
    [orgId, qc, setRoom, store],
  );

  const leave = useCallback(
    (reason: "left" | "idle" = "left") => {
      // The call's own workspace: the person may have switched to another one since it started.
      const { callId, orgId: callOrg } = store.get();
      if (callId) void api.calls.leave(callOrg ?? orgId, callId).catch(() => {});
      finish(reason);
    },
    [api, finish, orgId, store],
  );

  const start = useCallback(
    async (channelId: string) => {
      const now = store.get();
      if (now.callId && now.channelId === channelId) {
        store.set({ expanded: true });
        return;
      }
      if (now.callId) leave();
      stopVoicePlayback();
      store.set({ ...CALL_IDLE_SNAPSHOT, orgId, channelId, status: "connecting" });
      connect.prepare?.();
      try {
        const { call, join } = await api.calls.start(orgId, channelId, clientId);
        if (store.get().channelId !== channelId) {
          // Left (or moved to another call) while this one was starting.
          void api.calls.leave(orgId, call.id).catch(() => {});
          return;
        }
        store.set({ callId: call.id, kind: call.kind, startedAt: call.startedAt });
        idle.current = callIdleStart(Date.now());
        const handle = await connect(join, {
          on: {
            members: (list) => store.set((s) => ({ members: keepMembers(s.members, list) })),
            face: (identity, event) =>
              store.set((s) => ({
                faces: { ...s.faces, [identity]: applyFaceEvent(s.faces[identity] ?? FACE_IDLE, event, Date.now()) },
              })),
            caption: (caption) => store.set((s) => ({ captions: withCaption(s.captions, caption) })),
            status: (status) => {
              if (status === "ended") finish("ended");
              else store.set({ status });
            },
            speaking: () => {
              idle.current = callIdleActivity(idle.current, Date.now());
              if (store.get().idle !== "active") store.set({ idle: "active" });
              postActivity();
            },
          },
        });
        if (store.get().channelId !== channelId) {
          handle.disconnect();
          return;
        }
        setRoom(handle);
        store.set({ status: "connected" });
        void qc.invalidateQueries({ queryKey: callKeys.live(orgId) });
        await handle.setMic(true).catch((error) => {
          // Left while the device was opening: the call it didn't open for is over, with nothing to say.
          if (media.current === handle) store.set({ micOn: false, problem: problemOf(error) });
        });
      } catch (error) {
        setRoom(null);
        // Started on the server but never connected here: leave it, or it rings and holds a seat for nobody.
        const started = store.get().callId;
        if (started && store.get().channelId === channelId) void api.calls.leave(orgId, started).catch(() => {});
        store.set({ status: "idle", callId: null, problem: problemOf(error) });
      }
    },
    [api, clientId, connect, finish, leave, orgId, postActivity, qc, setRoom, store],
  );

  // Holds the tab on its version while in a call: an update's reload would drop it.
  const callId = useCallSnapshot(store, (s) => s.callId);
  useEffect(() => (callId ? holdReload() : undefined), [callId]);
  // Signing out or leaving the workspace's pages ends the call here: never a microphone left on with no screen.
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(
    () => () => {
      const now = store.get();
      if (now.callId || now.status === "connecting") leaveRef.current();
    },
    [store],
  );

  // Idle auto-end: alone and quiet, "Still here?" at 4 minutes, leaving at 5.
  const stage = useCallSnapshot(store, (s) => s.idle);
  const people = useCallSnapshot(store, peopleIn);
  useEffect(() => {
    if (!callId) return;
    idle.current = callIdlePeople(idle.current, people, Date.now());
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const now = Date.now();
      const next = callIdleStage(idle.current, now);
      if (next !== store.get().idle) store.set({ idle: next });
      if (next === "leave") return leave("idle");
      const wait = callIdleNextCheck(idle.current, now);
      timer = setTimeout(check, wait === null ? 15_000 : Math.max(250, Math.min(wait, 15_000)));
    };
    check();
    return () => clearTimeout(timer);
  }, [callId, leave, store, people]);
  useEffect(() => {
    if (stage === "prompt") playSound("attention");
  }, [stage]);

  // The call's sounds: in, out, and who came or went. In a DM I called, the caller's ring until someone comes.
  const [ringingBack, setRingingBack] = useState(false);
  useEffect(() => {
    let prev = store.get();
    let met = false;
    return store.subscribe(() => {
      const next = store.get();
      if (next.callId !== prev.callId) met = false;
      if (next.members.some((m) => m.identity !== me)) met = true;
      setRingingBack(!met && ringsBack(next.kind, next, me));
      for (const sound of callSoundsBetween(prev, next, me)) playSound(sound);
      prev = next;
    });
  }, [me, store]);
  useEffect(() => {
    if (!ringingBack) return;
    const ring = () => playSound("ringBack");
    // After the call's start, never over it.
    const first = setTimeout(ring, RING_BACK_FIRST_MS);
    const timer = setInterval(ring, RING_EVERY_MS);
    const giveUp = setTimeout(() => clearInterval(timer), RING_GIVE_UP_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [ringingBack]);

  const stay = useCallback(() => {
    idle.current = callIdleActivity(idle.current, Date.now());
    store.set({ idle: "active" });
    postActivity(true);
  }, [postActivity, store]);

  // Calls ringing me, and the workspace's id-free `calls.changed` for the sidebar's rosters.
  useEffect(() => {
    if (!connection) return;
    return connection.onUserEvent((event) => {
      applyCallEvent(qc, orgId, event);
      const ring = callRingingOf(event);
      if (ring && ring.callId !== store.get().callId) setRinging(ring);
      const ended = callRingEndedOf(event);
      if (ended) setRinging((r) => (r?.callId === ended ? null : r));
    });
  }, [connection, orgId, qc, store]);
  useEffect(() => {
    if (!ringing) return;
    playSound("ring");
    const timer = setInterval(() => playSound("ring"), RING_EVERY_MS);
    const giveUp = setTimeout(() => setRinging(null), RING_GIVE_UP_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(giveUp);
    };
  }, [ringing]);

  const toggle = useCallback(
    (key: "micOn" | "cameraOn" | "screenOn", run: (m: CallMedia, on: boolean) => Promise<void>) => {
      const m = media.current;
      if (!m) return;
      const next = !store.get()[key];
      store.set({ [key]: next });
      run(m, next).catch((error) => {
        const problem = problemOf(error);
        store.set({ [key]: false, problem: key === "micOn" && problem === "mic_blocked" ? problem : null });
      });
    },
    [store],
  );

  const value = useMemo<CallsValue>(
    () => ({
      store,
      available,
      start,
      leave,
      toggleMic: () => {
        if (media.current) playSound(store.get().micOn ? "mute" : "unmute");
        toggle("micOn", (m, on) => m.setMic(on));
      },
      toggleCamera: () => toggle("cameraOn", (m, on) => m.setCamera(on)),
      toggleScreen: () => toggle("screenOn", (m, on) => m.setScreen(on)),
      toggleCaptions: () => store.set((s) => ({ captionsOn: !s.captionsOn })),
      setExpanded: (expanded) => store.set({ expanded }),
      stay,
      retryMic: () => {
        store.set({ problem: null });
        const m = media.current;
        if (!m) return;
        m.setMic(true)
          .then(() => store.set({ micOn: true }))
          .catch((error) => store.set({ micOn: false, problem: problemOf(error) }));
      },
      clearEnded: () => store.set({ ended: null, problem: null, ...(store.get().callId ? {} : { channelId: null }) }),
      ringing,
      decline: () => {
        if (!ringing) return;
        void api.calls.decline(orgId, ringing.callId).catch(() => {});
        setRinging(null);
      },
      answer: async () => {
        if (!ringing) return;
        setRinging(null);
        await start(ringing.channelId);
      },
      attachVideo,
      level,
      shown,
      markShown,
    }),
    [api, attachVideo, available, leave, level, markShown, orgId, ringing, shown, start, stay, store, toggle],
  );

  const calls = useValueStore<CallsValue | null>(value);
  return <CallsContext.Provider value={calls}>{children}</CallsContext.Provider>;
}
