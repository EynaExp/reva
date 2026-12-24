// Reservations are synchronous: concurrent HTTP starts consume capacity before
// any Docker work yields. A live session and its reservation count only once.
export function createSandboxQuota(sessions, maxForUser) {
  const pending = new Map();
  function usage(ownerId) {
    const ids = new Set([...sessions.values()]
      .filter((s) => s.ownerId === ownerId && (s.mcp || s.stopping))
      .map((s) => s.id));
    for (const [id, owner] of pending) if (owner === ownerId) ids.add(id);
    return { online: ids.size, max: maxForUser(ownerId) };
  }
  function reserve(ownerId, id) {
    if (pending.has(id) || sessions.get(id)?.stopping) throw Object.assign(new Error('A sandbox operation is already in progress.'), { status: 409 });
    const { online, max } = usage(ownerId);
    const existing = sessions.get(id);
    if (!existing?.mcp && !existing?.stopping && max > 0 && online >= max) {
      throw Object.assign(new Error(`Online sandbox limit reached (${online}/${max}). Stop another sandbox or ask an admin to raise your limit.`), { status: 409, code: 'SANDBOX_LIMIT_REACHED' });
    }
    pending.set(id, ownerId);
    return () => pending.delete(id);
  }
  return { usage, reserve, isPending: (id) => pending.has(id) };
}
