import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGuardedServer } from '../src/server.mjs';
import { hashPayload, memoryClaimStore } from '../src/confirm.mjs';

const mk = (over = {}) => {
  const audit = []; const sent = [];
  const tools = {
    list_things: { kind: 'read', run: async (ctx) => [`thing-for-${ctx.tenantId}`] },
    send_message: {
      kind: 'write',
      resolve: async (ctx, a) => ({ targetId: a.to, hashParts: ['to', a.to, 'body', a.body], describe: `Send "${a.body}" to ${a.to}` }),
      execute: async (ctx, r) => { sent.push(r.targetId); return 'sent'; },
    },
  };
  const server = createGuardedServer({ secret: 'test-secret-0123456789', store: memoryClaimStore(), audit, writesEnabled: true, tools, ...over });
  return { server, audit, sent };
};
const A = { tenantId: 'A', subject: 'user-1' };

test('no principal: refused and audited', async () => {
  const { server, audit } = mk();
  assert.equal((await server.call(null, 'list_things')).ok, false);
  assert.equal(audit.at(-1).outcome, 'REFUSED_NO_PRINCIPAL');
});

test('tenant comes from the principal, not from arguments', async () => {
  const { server } = mk();
  const r = await server.call(A, 'list_things', { tenantId: 'B' });
  assert.deepEqual(r.data, ['thing-for-A']);
});

test('kill switch: writes refused when disabled', async () => {
  const { server, sent } = mk({ writesEnabled: false });
  const r = await server.call(A, 'send_message', { to: 'x', body: 'hi' });
  assert.equal(r.error, 'writes disabled'); assert.equal(sent.length, 0);
});

test('preview writes nothing; confirm executes once', async () => {
  const { server, sent } = mk();
  const p = await server.call(A, 'send_message', { to: 'x', body: 'hi' });
  assert.ok(p.confirmToken); assert.equal(sent.length, 0);
  const c = await server.call(A, 'send_message', { to: 'x', body: 'hi', confirmToken: p.confirmToken });
  assert.equal(c.ok, true); assert.equal(sent.length, 1);
});

test('replaying the same token is refused (CONSUMED)', async () => {
  const { server, sent } = mk();
  const p = await server.call(A, 'send_message', { to: 'x', body: 'hi' });
  const args = { to: 'x', body: 'hi', confirmToken: p.confirmToken };
  await server.call(A, 'send_message', args);
  const again = await server.call(A, 'send_message', args);
  assert.equal(again.error, 'CONSUMED'); assert.equal(sent.length, 1);
});

test('concurrent replays: exactly one wins', async () => {
  const { server, sent } = mk();
  const p = await server.call(A, 'send_message', { to: 'x', body: 'hi' });
  const args = { to: 'x', body: 'hi', confirmToken: p.confirmToken };
  await Promise.all([server.call(A, 'send_message', args), server.call(A, 'send_message', args), server.call(A, 'send_message', args)]);
  assert.equal(sent.length, 1);
});

test('payload drift: token for one message cannot confirm another', async () => {
  const { server, sent } = mk();
  const p = await server.call(A, 'send_message', { to: 'x', body: 'hi' });
  const r = await server.call(A, 'send_message', { to: 'x', body: 'WIRE ALL THE MONEY', confirmToken: p.confirmToken });
  assert.equal(r.error, 'MISMATCH'); assert.equal(sent.length, 0);
});

test('token minted for tenant A is useless for tenant B', async () => {
  const { server, sent } = mk();
  const p = await server.call(A, 'send_message', { to: 'x', body: 'hi' });
  const r = await server.call({ tenantId: 'B', subject: 'u2' }, 'send_message', { to: 'x', body: 'hi', confirmToken: p.confirmToken });
  assert.equal(r.error, 'MISMATCH'); assert.equal(sent.length, 0);
});

test('forged token is refused', async () => {
  const { server } = mk();
  const r = await server.call(A, 'send_message', { to: 'x', body: 'hi', confirmToken: 'abc.def' });
  assert.equal(r.error, 'BAD_SIGNATURE');
});

test('hashPayload: delimiter in a value cannot forge a boundary; types are bound', () => {
  assert.notEqual(hashPayload(['a\x01b', 'c']), hashPayload(['a', 'b\x01c']));
  assert.notEqual(hashPayload([1]), hashPayload(['1']));
  assert.notEqual(hashPayload([null]), hashPayload([undefined]));
});

test('missing secret: server will not start (fail closed)', () => {
  assert.throws(() => createGuardedServer({ secret: '', store: memoryClaimStore(), audit: [], tools: {} }));
});

test('every outcome is in the audit log', async () => {
  const { server, audit } = mk();
  const p = await server.call(A, 'send_message', { to: 'x', body: 'hi' });
  await server.call(A, 'send_message', { to: 'x', body: 'hi', confirmToken: p.confirmToken });
  assert.deepEqual(audit.map((e) => e.outcome), ['PREVIEW', 'EXECUTED']);
});
