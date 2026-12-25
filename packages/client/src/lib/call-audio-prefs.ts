/**
 * How much of the room's noise the microphone takes out. `standard`: the browser's and the system's own suppression
 * (WebRTC's, and the system's voice isolation where it has one), on every device. `strong`: a speech model (RNNoise) on
 * top, on a computer, for loud rooms. `off`: none, for music.
 */
export type NoiseSuppression = "standard" | "strong" | "off";
export const NOISE_SUPPRESSIONS: readonly NoiseSuppression[] = ["standard", "strong", "off"];

/**
 * What this device joins calls with and hears them through, kept between calls: the microphone on or off, deafened
 * (every voice in the call silenced here, the microphone off with it), the input and output devices (null: the
 * system's) and the noise suppression. The person changes them in and out of a call; the next call starts as they left
 * them.
 */
export interface CallAudio {
  /** The microphone the person wants, deafened or not: deafening turns it off without changing this. */
  mic: boolean;
  deafened: boolean;
  input: string | null;
  output: string | null;
  noise: NoiseSuppression;
}

export const CALL_AUDIO_KEY = "agentes.call.audio";

export const CALL_AUDIO_DEFAULT: CallAudio = {
  mic: true,
  deafened: false,
  input: null,
  output: null,
  noise: "standard",
};

const idOf = (v: unknown) => (typeof v === "string" && v ? v : null);

/** A kept choice, the defaults for anything missing or unreadable. */
export function callAudioOf(raw: string | null | undefined): CallAudio {
  try {
    const v = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    if (!v || typeof v !== "object") return CALL_AUDIO_DEFAULT;
    return {
      mic: v.mic !== false,
      deafened: v.deafened === true,
      input: idOf(v.input),
      output: idOf(v.output),
      noise: NOISE_SUPPRESSIONS.includes(v.noise as NoiseSuppression) ? (v.noise as NoiseSuppression) : "standard",
    };
  } catch {
    return CALL_AUDIO_DEFAULT;
  }
}
