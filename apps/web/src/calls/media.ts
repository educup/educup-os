import type { CallJoin } from "@agenteschat/client";
import type { Caption, FaceEvent } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { createContext } from "react";

/**
 * The media side of a call on this device (ADR 0297): one room on the media server, joined with the address and
 * token core handed out. The real one (`media-room.ts`) is loaded only when a call starts, so the first page load
 * carries none of it; tests and stories pass their own through `CallProvider`'s `connect`.
 */

export type CallMediaStatus = "reconnecting" | "connected" | "lost" | "gone" | "ended";

export interface CallMediaHandlers {
  /** Everyone in the room now (me first), after any change. */
  members(list: CallMember[]): void;
  face(identity: string, event: FaceEvent): void;
  caption(caption: Caption): void;
  /**
   * The media connection dropped and the library is bringing it back (`reconnecting`), or did (`connected`). Past its
   * own retries the room is `lost` (worth our own rejoin) or `gone` (deleted or closed: the call may have ended, or the
   * media server lost it). `ended`: I was removed, or the same person joined elsewhere.
   */
  status(status: CallMediaStatus): void;
  /** I am speaking (for idle auto-end). */
  speaking(): void;
}

export interface CallMedia {
  setMic(on: boolean): Promise<void>;
  setCamera(on: boolean): Promise<void>;
  setScreen(on: boolean): Promise<void>;
  /** Keeps a participant's camera or screen in a `<video>`, whenever it comes, goes or changes; returns the end of it. */
  attachVideo(identity: string, source: "camera" | "screen", el: HTMLVideoElement): () => void;
  /** The smoothed level (0..1) of a participant's voice, read by the faces' loop; never React state. */
  level(identity: string): { current: number };
  disconnect(): void;
}

export interface ConnectCallMedia {
  (join: CallJoin, options: { on: CallMediaHandlers }): Promise<CallMedia>;
  /** What a call will need whatever the server answers, asked for while it is asked (the room's code). */
  prepare?(): void;
}

/**
 * Voices' levels as refs that hold for the tab's life: a face is drawn before there is a room to read, and keeps the ref
 * it was given. Each reads the room there is now, nothing without one.
 */
export function voiceLevels(room: () => CallMedia | null): CallMedia["level"] {
  const refs = new Map<string, { current: number }>();
  return (identity) => {
    let ref = refs.get(identity);
    if (!ref) {
      ref = {
        get current() {
          return room()?.level(identity).current ?? 0;
        },
      };
      refs.set(identity, ref);
    }
    return ref;
  };
}

/** Why media can't start: each has its own way out on screen. */
export class CallMediaError extends Error {
  constructor(readonly problem: "mic_blocked" | "no_webrtc" | "connect") {
    super(problem);
  }
}

/** A browser without WebRTC (the Linux desktop app's web view): calls open in a real browser instead. */
export const webrtcMissing = () => typeof window !== "undefined" && typeof window.RTCPeerConnection !== "function";

/** A browser that can share its screen (not a phone's). */
export const screenShareSupported = () =>
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

export const isMicBlocked = (error: unknown) =>
  error instanceof Error && (error.name === "NotAllowedError" || error.name === "SecurityError");

const roomCode = () => import("./media-room");

export const connectRoomMedia: ConnectCallMedia = async (join, options) => {
  if (webrtcMissing()) throw new CallMediaError("no_webrtc");
  const { connectRoom } = await roomCode();
  return connectRoom(join, options);
};
connectRoomMedia.prepare = () => {
  // A failed download is told by `connectRoomMedia`, which asks again.
  if (!webrtcMissing()) void roomCode().catch(() => {});
};

/** How calls reach the media server: the real room, or a test's and a story's stand-in (`AppServices.connectCall`). */
export const CallMediaContext = createContext<ConnectCallMedia>(connectRoomMedia);
