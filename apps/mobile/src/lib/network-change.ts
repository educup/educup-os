import { NETWORK_CHANGED_PONG_MS } from "@agenteschat/client";
import * as Network from "expo-network";

/**
 * Checks `connection` as the phone joins a network or moves to another one (Wi-Fi to cellular, out of a lift), as the
 * web does when its browser says it is back online. No socket tells: one left on the old network stays open and silent,
 * and one that kept failing waits up to half a minute for its next try, with my messages waiting behind it. Returns the
 * stop.
 */
export function checkOnNetworkChange(connection: { checkAlive(within?: number): void }): () => void {
  let was: string | null = null;
  const sub = Network.addNetworkStateListener((state) => {
    const now = state.isConnected === false ? null : String(state.type ?? "");
    // The same network said again (its signal, its internet back or gone) moves no socket.
    if (now !== null && now !== was) connection.checkAlive(NETWORK_CHANGED_PONG_MS);
    was = now;
  });
  return () => sub.remove();
}
