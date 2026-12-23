import { newClientId } from "@agenteschat/client";

const uploadIds = new Map<string, string>();

/**
 * The id a picked file goes up under in one place, the same at each try until what it was for is sent (`uploaded`):
 * "Try again" after one file of several failed, or after an answer that got lost, never leaves a second copy in the
 * Drive.
 */
export function uploadIdOf(place: string, file: { uri: string }): string {
  const key = `${place} ${file.uri}`;
  const id = uploadIds.get(key) ?? newClientId();
  uploadIds.set(key, id);
  return id;
}

/** They went with their message: picked again later, each is a new file. */
export function uploaded(place: string, files: readonly { uri: string }[]) {
  for (const { uri } of files) uploadIds.delete(`${place} ${uri}`);
}
