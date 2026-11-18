// Two-step confirmation for tools that change the world.
//   call #1 (preview): resolve the effect, return a description + confirmToken. Writes nothing.
//   call #2 (confirm): echo the token. It runs only if the token is genuine, unexpired,
//                      bound to the same tool/target/payload, and NOT used before.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const TTL_SECONDS = 120;

const tag = (p) => {
  if (p === null) return ['n', ''];
  if (p === undefined) return ['u', ''];
  if (typeof p === 'number') return ['i', String(p)];
  if (typeof p === 'boolean') return ['b', String(p)];
  return ['s', String(p)];
};

/** Length-prefixed, type-tagged hash. A value that contains a delimiter cannot forge a boundary. */
export function hashPayload(parts) {
  const h = createHash('sha256');
  for (const p of parts) {
    const [t, v] = tag(p);
    const buf = Buffer.from(v, 'utf8');
    h.update(`${t}:${buf.length}:`);
    h.update(buf);
  }
  return h.digest('hex');
}

export function createConfirmer({ secret, store, now = () => Date.now() }) {
  if (!secret || secret.length < 16) throw new Error('confirm secret required (fail closed)');
  const key = createHash('sha256').update(`confirm-v1:${secret}`).digest();
  const sign = (body) => createHmac('sha256', key).update(body).digest('base64url');

  return {
    mint({ tool, targetId, payloadHash }) {
      const exp = Math.floor(now() / 1000) + TTL_SECONDS;
      const n = randomBytes(16).toString('base64url'); // per-mint nonce = single-use claim key
      const body = Buffer.from(JSON.stringify({ t: tool, i: targetId, h: payloadHash, exp, n })).toString('base64url');
      return `${body}.${sign(body)}`;
    },

    /** Returns { ok: true } or { ok: false, reason }. Consumes the token on success. */
    async verifyAndConsume(token, { tool, targetId, payloadHash }) {
      if (!token) return { ok: false, reason: 'MISSING' };
      const [body, sig] = String(token).split('.');
      if (!body || !sig) return { ok: false, reason: 'MALFORMED' };
      const a = Buffer.from(sig), b = Buffer.from(sign(body));
      if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'BAD_SIGNATURE' };
      let claims;
      try { claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); }
      catch { return { ok: false, reason: 'MALFORMED' }; }
      if (claims.exp < Math.floor(now() / 1000)) return { ok: false, reason: 'EXPIRED' };
      if (claims.t !== tool || claims.i !== targetId || claims.h !== payloadHash) return { ok: false, reason: 'MISMATCH' };
      // One atomic claim. Never "SELECT then UPDATE": two concurrent replays would both pass the SELECT.
      const won = await store.claim(claims.n, { tool, targetId });
      return won ? { ok: true } : { ok: false, reason: 'CONSUMED' };
    },
  };
}

/** In-memory claim store. Production: INSERT ... ON CONFLICT (jti) DO NOTHING RETURNING jti (see sql/). */
export function memoryClaimStore() {
  const seen = new Set();
  return { async claim(jti) { if (seen.has(jti)) return false; seen.add(jti); return true; } };
}
