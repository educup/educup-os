/**
 * Test fake — the media server's room (`livekit-client`), as `calls/media-room.ts` uses it: people, their tracks, and
 * the room's events in the order the real one fires them (2.26): who is in it and what they share is known before
 * `connect` ends, with no event; their tracks arrive after; a track that goes says `TrackUnsubscribed` while it is
 * still on its person's list, and `TrackUnpublished` once it is off. A test plays the room through `rooms.at(-1)`.
 */
type Handler = (...args: unknown[]) => void;
type Kind = "audio" | "video";

let sids = 0;
export class FakeTrack {
  readonly sid = `TR_${++sids}`;
  readonly attachedElements: HTMLMediaElement[] = [];
  readonly mediaStreamTrack = {} as MediaStreamTrack;
  stopped = false;
  constructor(readonly kind: Kind = "video") {}
  stop() {
    this.stopped = true;
  }
  attach(el: HTMLMediaElement = document.createElement(this.kind)) {
    if (!this.attachedElements.includes(el)) this.attachedElements.push(el);
    el.dataset.track = this.sid;
    return el;
  }
  detach(el?: HTMLMediaElement) {
    const gone = el ? this.attachedElements.filter((e) => e === el) : [...this.attachedElements];
    for (const e of gone) {
      this.attachedElements.splice(this.attachedElements.indexOf(e), 1);
      delete e.dataset.track;
    }
    return el ?? gone;
  }
}

interface Publication {
  track: FakeTrack | undefined;
  isMuted: boolean;
}

export class FakeParticipant {
  readonly publications = new Map<string, Publication>();
  attributes: Record<string, string> = {};
  isSpeaking = false;
  constructor(readonly identity: string) {}
  getTrackPublication(source: string) {
    return this.publications.get(source);
  }
  private on(source: string) {
    return !(this.publications.get(source)?.isMuted ?? true);
  }
  get isMicrophoneEnabled() {
    return this.on("microphone");
  }
  get isCameraEnabled() {
    return this.on("camera");
  }
  get isScreenShareEnabled() {
    return this.on("screen_share");
  }
}

class FakeLocalParticipant extends FakeParticipant {
  constructor(
    identity: string,
    private readonly room: FakeRoom,
  ) {
    super(identity);
  }
  private async set(source: string, on: boolean, kind: Kind = "video") {
    if (on) {
      this.publications.set(source, { track: new FakeTrack(kind), isMuted: false });
      this.room.emit("localTrackPublished");
    } else if (this.publications.delete(source)) this.room.emit("localTrackUnpublished");
  }
  private opening: Promise<void> | null = null;
  /** As the real one: opened once (`roomPlan.mic`), off waits for it to open, and a room left meanwhile lets it go. */
  setMicrophoneEnabled = async (on: boolean) => {
    this.room.asked.push(on ? "mic on" : "mic off");
    if (this.opening) await this.opening;
    const pub = this.publications.get("microphone");
    if (pub) {
      pub.isMuted = !on;
      this.room.emit(on ? "trackUnmuted" : "trackMuted");
    } else if (on) {
      this.opening = this.open();
      await this.opening.finally(() => {
        this.opening = null;
      });
    }
  };
  private async open() {
    await roomPlan.mic?.();
    const track = new FakeTrack("audio");
    this.room.opened.push(track);
    if (this.room.asked.includes("disconnect")) {
      track.stop();
      throw new Error("the room is gone");
    }
    this.publications.set("microphone", { track, isMuted: false });
    this.room.emit("localTrackPublished");
  }
  setCameraEnabled = (on: boolean) => this.set("camera", on);
  setScreenShareEnabled = (on: boolean) => this.set("screen_share", on);
}

/** What a test sets before joining: who is in the room, what holds `connect` back or fails it, how the mic opens. */
export const roomPlan: {
  people: FakeParticipant[];
  me: string;
  ready: Promise<unknown>;
  mic?: (() => Promise<unknown>) | undefined;
} = { people: [], me: "u:u-walter", ready: Promise.resolve() };
export const rooms: FakeRoom[] = [];

export class FakeRoom {
  readonly remoteParticipants = new Map<string, FakeParticipant>();
  readonly localParticipant = new FakeLocalParticipant(roomPlan.me, this);
  readonly handlers = new Map<string, Set<Handler>>();
  /** What the page asked of the room, in order. */
  readonly asked: string[] = [];
  /** The microphone's tracks its device gave. */
  readonly opened: FakeTrack[] = [];
  constructor() {
    rooms.push(this);
  }
  on(event: string, handler: Handler) {
    const list = this.handlers.get(event) ?? new Set();
    this.handlers.set(event, list.add(handler));
    return this;
  }
  off(event: string, handler: Handler) {
    this.handlers.get(event)?.delete(handler);
    return this;
  }
  emit(event: string, ...args: unknown[]) {
    for (const handler of [...(this.handlers.get(event) ?? [])]) handler(...args);
  }
  async connect() {
    this.asked.push("connect");
    for (const p of roomPlan.people) this.remoteParticipants.set(p.identity, p);
    await roomPlan.ready;
  }
  async startAudio() {}
  async disconnect() {
    this.asked.push("disconnect");
  }

  /** The track of something its person has on arrives here. */
  arrives(p: FakeParticipant, source: string) {
    const pub = p.publications.get(source);
    if (!pub) throw new Error(`${p.identity} has no ${source}`);
    pub.track = new FakeTrack(source === "microphone" ? "audio" : "video");
    this.emit("trackSubscribed", pub.track, pub, p);
    return pub.track;
  }
  /** A person turns something on: known first, its track after. */
  turnsOn(p: FakeParticipant, source: string) {
    has(p, source);
    this.emit("trackPublished", p.publications.get(source), p);
    return this.arrives(p, source);
  }
  /** A person stops something for good (a share, a camera of a phone that left). */
  stops(p: FakeParticipant, source: string) {
    const pub = p.publications.get(source);
    if (!pub) return;
    if (pub.track) {
      const { track } = pub;
      track.detach();
      this.emit("trackUnsubscribed", track, pub, p);
      pub.track = undefined;
    }
    p.publications.delete(source);
    this.emit("trackUnpublished", pub, p);
  }
  /** A camera turned off and on again keeps its track, muted meanwhile. */
  mutes(p: FakeParticipant, source: string, isMuted: boolean) {
    const pub = p.publications.get(source);
    if (!pub) return;
    pub.isMuted = isMuted;
    this.emit(isMuted ? "trackMuted" : "trackUnmuted", pub, p);
  }
}

/** Has something on, its track not here yet: how the room knows it as I join. */
export function has(p: FakeParticipant, ...sources: string[]) {
  for (const source of sources) p.publications.set(source, { track: undefined, isMuted: false });
  return p;
}

/** The events by the names `RoomEvent` gives them ("TrackSubscribed" is "trackSubscribed"). */
const RoomEvent = new Proxy({} as Record<string, string>, {
  get: (_, name) => (typeof name === "string" ? name.charAt(0).toLowerCase() + name.slice(1) : undefined),
});

export const fakeLiveKit = () => ({
  Room: FakeRoom,
  RoomEvent,
  Track: { Kind: { Audio: "audio", Video: "video" }, Source: { Camera: "camera", ScreenShare: "screen_share" } },
});
