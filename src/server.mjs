// A guarded tool registry. Design rules, all enforced here:
//   1. Read-first: read tools work by default; write tools need WRITES_ENABLED (kill switch, default OFF).
//   2. Tenant comes from the authenticated principal, never from tool arguments.
//   3. Every write is two-step (preview -> confirm) with a single-use token.
//   4. Every call, allowed or refused, lands in the audit log with who, what, outcome.
//   5. Unconfigured = refused. Missing secret, missing principal, unknown tool: fail closed.
import { createConfirmer, hashPayload } from './confirm.mjs';

export function createGuardedServer({ secret, store, audit, writesEnabled = false, tools }) {
  const confirmer = createConfirmer({ secret, store });
  const log = (entry) => audit.push({ at: new Date().toISOString(), ...entry });

  return {
    setWritesEnabled(v) { writesEnabled = Boolean(v); },

    async call(principal, name, args = {}) {
      const tool = tools[name];
      if (!principal?.tenantId || !principal?.subject) {
        log({ name, outcome: 'REFUSED_NO_PRINCIPAL' });
        return { ok: false, error: 'unauthenticated' };
      }
      const who = { tenantId: principal.tenantId, subject: principal.subject };
      if (!tool) { log({ ...who, name, outcome: 'REFUSED_UNKNOWN_TOOL' }); return { ok: false, error: 'unknown tool' }; }
      // Tenant is forced from the principal. Anything the client sent is ignored.
      const { tenantId: _ignored, ...clean } = args;
      const ctx = { tenantId: principal.tenantId };

      if (tool.kind === 'read') {
        const data = await tool.run(ctx, clean);
        log({ ...who, name, kind: 'read', outcome: 'OK' });
        return { ok: true, data };
      }

      if (!writesEnabled) { log({ ...who, name, kind: 'write', outcome: 'REFUSED_WRITES_DISABLED' }); return { ok: false, error: 'writes disabled' }; }

      // Resolve the REAL effect from server-side state, not from client echoes.
      const resolved = await tool.resolve(ctx, clean);
      const binding = {
        tool: name,
        targetId: resolved.targetId,
        payloadHash: hashPayload([principal.tenantId, ...resolved.hashParts]),
      };

      if (!clean.confirmToken) {
        const confirmToken = confirmer.mint(binding);
        log({ ...who, name, kind: 'write', outcome: 'PREVIEW', targetId: resolved.targetId });
        return { ok: true, preview: resolved.describe, confirmToken };
      }

      const v = await confirmer.verifyAndConsume(clean.confirmToken, binding);
      if (!v.ok) { log({ ...who, name, kind: 'write', outcome: `REFUSED_${v.reason}`, targetId: resolved.targetId }); return { ok: false, error: v.reason }; }
      const data = await tool.execute(ctx, resolved);
      log({ ...who, name, kind: 'write', outcome: 'EXECUTED', targetId: resolved.targetId });
      return { ok: true, data };
    },
  };
}
