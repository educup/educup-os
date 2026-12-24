import type { CallJoin } from "@agenteschat/client";
import { parseCallIdentity } from "@agenteschat/client/lib/call-card";
import {
  CAPTIONS_TOPIC,
  FACE_TOPIC,
  packetJson,
  parseCaption,
  parseFaceEvent,
  rmsOfBytes,
} from "@agenteschat/client/lib/call-faces";
import type { CallAgentActivity, CallMember } from "@agenteschat/client/lib/call-store";
import { followLevel } from "@agenteschat/ui/agent/engine";
import {
  DisconnectReason,
  type LocalTrack,
  type Participant,
  type RemoteParticipant,
  type RemoteTrack,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import { type CallMedia, CallMediaError, type CallMediaHandlers, type CallMediaStatus, isMicBlocked } from "./media";

/** How often voices' levels are measured (ms). */
const LEVEL_EVERY_MS = 20;
const ACTIVITIES = new Set<string>(["listening", "addressed", "thinking", "speaking"]);

function memberOf(p: Participant): CallMember | null {
  const who = parseCallIdentity(p.identity);
  if (!who) return null;
  const agent = who.kind === "agent";
  const state = p.attributes.state ?? "";
  return {
    identity: p.identity,
    kind: who.kind,
    id: who.id,
    speaking: p.isSpeaking,
    micOn: p.isMicrophoneEnabled,
    cameraOn: p.isCameraEnabled,
    screenOn: p.isScreenShareEnabled,
    activity: agent ? (ACTIVITIES.has(state) ? (state as CallAgentActivity) : "listening") : null,
    voice: agent ? (p.attributes.voice === "capped" ? "capped" : "on") : null,
  };
}

/** A `<video>` on screen, whose picture it asks for, and the track it shows now (none: not here, or not yet). */
interface VideoView {
  identity: string;
  source: "camera" | "screen";
  el: HTMLVideoElement;
  track: Track | undefined;
}

/** Why the room let go of me, for what comes next: final, the room gone, or a connection worth rejoining. */
function closedBy(reason: DisconnectReason | undefined): CallMediaStatus {
  if (reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.DUPLICATE_IDENTITY) return "ended";
  if (reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.ROOM_CLOSED) return "gone";
  return "lost";
}

/** Joins the call's room on the media server: everyone's audio plays, my mic publishes, faces and captions arrive. */
export async function connectRoom(join: CallJoin, options: { on: CallMediaHandlers }): Promise<CallMedia> {
  const { on } = options;
  const room = new Room({ adaptiveStream: true, dynacast: true });
  const audio = new Map<string, HTMLMediaElement>();
  const meters = new Map<
    string,
    { analyser: AnalyserNode; bytes: Uint8Array<ArrayBuffer>; ref: { current: number } }
  >();
  const levels = new Map<string, { current: number }>();
  const views = new Set<VideoView>();
  let ctx: AudioContext | null = null;
  let leaving = false;

  const levelRef = (identity: string) => {
    let ref = levels.get(identity);
    if (!ref) {
      ref = { current: 0 };
      levels.set(identity, ref);
    }
    return ref;
  };
  /** Puts a view on the track its person has now, letting go of the one it had. */
  const show = (view: VideoView, track: Track | undefined) => {
    if (view.track === track) return;
    view.track?.detach(view.el);
    view.track = track;
    track?.attach(view.el);
  };
  /**
   * Every view asks again: a person's camera or screen is known before its track arrives, and the track goes, comes back
   * and is replaced by another while the tile stays where it is.
   */
  const showAll = () => {
    for (const view of views) {
      const p =
        view.identity === room.localParticipant.identity
          ? room.localParticipant
          : room.remoteParticipants.get(view.identity);
      const source = view.source === "camera" ? Track.Source.Camera : Track.Source.ScreenShare;
      show(view, p?.getTrackPublication(source)?.track);
    }
  };
  /** Who is here and what each shows, after anything that may have changed either. */
  const changed = () => {
    publish();
    showAll();
  };
  const publish = () => {
    const list = [room.localParticipant, ...room.remoteParticipants.values()].flatMap((p) => memberOf(p) ?? []);
    on.members(list);
  };
  // Only while there is a voice to measure: a call of people alone has none, and nothing to wake the page for.
  let ticker: ReturnType<typeof setInterval> | undefined;
  const measure = () => {
    for (const m of meters.values()) {
      m.analyser.getByteTimeDomainData(m.bytes);
      m.ref.current = followLevel(m.ref.current, rmsOfBytes(m.bytes), LEVEL_EVERY_MS);
    }
  };
  const tick = () => {
    if (meters.size) ticker ??= setInterval(measure, LEVEL_EVERY_MS);
    else {
      clearInterval(ticker);
      ticker = undefined;
    }
  };
  const meter = (track: RemoteTrack, p: RemoteParticipant) => {
    if (!p.identity.startsWith("a:")) return;
    try {
      ctx ??= new AudioContext();
      const source = ctx.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      meters.set(track.sid ?? p.identity, {
        analyser,
        bytes: new Uint8Array(new ArrayBuffer(analyser.fftSize)),
        ref: levelRef(p.identity),
      });
      tick();
    } catch {
      // No level meter in this browser: the face still shows Speaking from the agent's state.
    }
  };
  room
    .on(RoomEvent.ParticipantConnected, changed)
    .on(RoomEvent.ParticipantDisconnected, changed)
    .on(RoomEvent.ParticipantAttributesChanged, publish)
    .on(RoomEvent.TrackMuted, changed)
    .on(RoomEvent.TrackUnmuted, changed)
    // A share that stops: only by this one is it off the person's list (`TrackUnsubscribed` comes while it is still on it).
    .on(RoomEvent.TrackUnpublished, changed)
    .on(RoomEvent.LocalTrackPublished, changed)
    .on(RoomEvent.LocalTrackUnpublished, changed)
    .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      if (speakers.some((s) => s.identity === room.localParticipant.identity)) on.speaking();
      publish();
    })
    .on(RoomEvent.TrackSubscribed, (track, _pub, p) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach();
        el.hidden = true;
        document.body.append(el);
        audio.set(track.sid ?? p.identity, el);
        meter(track, p);
      }
      changed();
    })
    .on(RoomEvent.TrackUnsubscribed, (track, _pub, p) => {
      const key = track.sid ?? p.identity;
      // A tile's `<video>` stays on the page, for what the person shows next.
      for (const view of views) if (view.track === track) show(view, undefined);
      // The room detached the track already: which element was its sound's is known only here.
      track.detach();
      audio.get(key)?.remove();
      audio.delete(key);
      meters.delete(key);
      tick();
      publish();
    })
    .on(RoomEvent.DataReceived, (payload, p, _kind, topic) => {
      // Faces and captions come from the agents' side only: a person's packets can't put words in anyone's mouth.
      if (!p || parseCallIdentity(p.identity)?.kind !== "agent") return;
      const data = packetJson(payload);
      if (topic === FACE_TOPIC) {
        const event = parseFaceEvent(data);
        if (event) on.face(p.identity, event);
      } else if (topic === CAPTIONS_TOPIC) {
        const caption = parseCaption(data);
        if (caption) on.caption(caption);
      }
    })
    .on(RoomEvent.Reconnecting, () => on.status("reconnecting"))
    .on(RoomEvent.Reconnected, () => {
      on.status("connected");
      changed();
    })
    .on(RoomEvent.Disconnected, (reason) => {
      if (!leaving) on.status(closedBy(reason));
    });

  const cleanup = () => {
    for (const el of audio.values()) el.remove();
    audio.clear();
    meters.clear();
    tick();
    void ctx?.close().catch(() => {});
  };

  // The microphone is the slowest to open: asked for while the room connects, it is ready to be heard as soon as there is
  // someone to hear it. It joins after, never with the room, which would keep everyone's voices waiting for it.
  let device: Promise<LocalTrack[]> | null = room.localParticipant.createTracks({ audio: true });
  device.catch(() => {});
  /** What was opened and isn't the room's yet: the room lets go of its own. */
  const letDeviceGo = () => {
    device?.then((tracks) => tracks.forEach((track) => void track.stop())).catch(() => {});
    device = null;
  };
  let wanted = true;
  let turn: Promise<unknown> = Promise.resolve();
  const setMicrophone = async (on: boolean) => {
    if (!device) return void (await room.localParticipant.setMicrophoneEnabled(on));
    let tracks: LocalTrack[] = [];
    try {
      tracks = await device;
      if (leaving) return;
      device = null;
      for (const track of tracks) {
        // Muted while it opened: nobody hears a word of it.
        if (!wanted) await track.mute();
        await room.localParticipant.publishTrack(track);
      }
    } catch (error) {
      for (const track of tracks) track.stop();
      // One that didn't open is asked for again next time.
      device = null;
      throw error;
    }
  };
  try {
    await room.connect(join.url, join.token);
  } catch {
    cleanup();
    letDeviceGo();
    throw new CallMediaError("connect");
  }
  // Voices play as they come: who is here shows meanwhile.
  void room.startAudio().catch(() => {});
  publish();

  const media: CallMedia = {
    async setMic(next) {
      wanted = next;
      // One at a time: what is pressed while the device opens waits for it.
      const mine = turn.catch(() => {}).then(() => setMicrophone(next));
      turn = mine;
      try {
        await mine;
      } catch (error) {
        throw isMicBlocked(error) ? new CallMediaError("mic_blocked") : error;
      } finally {
        publish();
      }
    },
    async setCamera(next) {
      await room.localParticipant.setCameraEnabled(next).finally(publish);
    },
    async setScreen(next) {
      await room.localParticipant.setScreenShareEnabled(next, { audio: false }).finally(publish);
    },
    attachVideo(identity, source, el) {
      const view: VideoView = { identity, source, el, track: undefined };
      views.add(view);
      showAll();
      return () => {
        views.delete(view);
        show(view, undefined);
      };
    },
    level: levelRef,
    disconnect() {
      leaving = true;
      cleanup();
      letDeviceGo();
      void room.disconnect();
    },
  };
  return media;
}
