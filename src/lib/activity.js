// Activity / audit log (admin actions, auth events, payment decisions).

export async function logActivity(ctx, { action, entity = '', entityId = '', detail = '' }) {
  try {
    const actor = ctx.user || null;
    const ip =
      ctx.req?.headers?.get?.('cf-connecting-ip') ||
      ctx.req?.headers?.get?.('x-forwarded-for')?.split(',')[0]?.trim() ||
      '';
    await ctx.db.run(
      `INSERT INTO activity_log (actor_id, actor_email, action, entity, entity_id, detail, ip)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        actor?.id ?? null,
        actor?.email || 'anonymous',
        String(action || '').slice(0, 80),
        String(entity || '').slice(0, 60),
        String(entityId || '').slice(0, 60),
        String(detail || '').slice(0, 1000),
        String(ip).slice(0, 60)
      ]
    );
  } catch {
    /* logging must never break the request */
  }
}

export async function listActivity(ctx, { limit = 100, offset = 0, action = '' } = {}) {
  if (action) {
    return ctx.db.all(
      `SELECT * FROM activity_log WHERE action = ? ORDER BY id DESC LIMIT ? OFFSET ?`,
      [action.slice(0, 80), limit, offset]
    );
  }
  return ctx.db.all(`SELECT * FROM activity_log ORDER BY id DESC LIMIT ? OFFSET ?`, [limit, offset]);
}
