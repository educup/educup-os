import { createContext } from "react";
import type { ConnectCallMedia } from "./media";

/** The real media side of a call, its code asked for only as a call starts: the first page load carries none of it. */
export const connectWhenCalled: ConnectCallMedia = async (join, options) =>
  (await import("./media")).connectRoomMedia(join, options);

/** How calls reach the media server: the real one, or a test's and a story's stand-in (`AppServices.connectCall`). */
export const CallMediaContext = createContext<ConnectCallMedia>(connectWhenCalled);
