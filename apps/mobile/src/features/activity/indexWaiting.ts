/** One pass for the request and the number of pending decisions on its card. */
export function indexWaiting<T extends { id: string; messageId?: string | null }>(requests: readonly T[]) {
  const byId = new Map<string, T>();
  const counts = new Map<string, number>();
  for (const request of requests) {
    byId.set(request.id, request);
    const id = request.messageId;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return { byId, counts };
}
