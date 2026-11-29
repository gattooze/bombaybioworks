import { describe, it, expect } from 'vitest';
import { createRepo, memoryAdapter } from '../ontology/index.js';
import { decide, buildRaw, approvalCovers } from '../mailer/src/policy.js';
import { runOnce } from '../mailer/src/run.js';

const NOW = new Date('2026-11-29T06:00:00Z');
const PA = 'connect@pratikagarwal.com';
const MK = 'mukundkhetan@gmail.com';
const msg = (o = {}) => ({ id: 'm1', channel: 'email', from: 'founders@bombaybioworks.com', to: ['buyer@jsw.in'], cc: [], subject: 'COA', body: 'Hello', category: 'sample-followup', status: 'draft', created_at: '2026-11-29T05:00:00Z', created_by: PA, ...o });
const appr = (o = {}) => ({ id: 'a1', description: 'Sample follow-ups', channel: 'email', recipients: [], category: 'sample-followup', max_sends: 3, sends_used: 0, expires_at: '2026-12-31T00:00:00Z', revoked: false, ...o });

describe('send policy', () => {
  it('holds a draft with no standing approval', () => {
    expect(decide(msg(), [], { now: NOW })).toMatchObject({ send: false, reason: 'waiting for approval' });
  });
  it("sends when Pratik approved it", () => {
    expect(decide(msg({ status: 'approved', approved_by: PA }), [], { now: NOW }).send).toBe(true);
  });
  it('blocks another founder approving mail to an outsider', () => {
    expect(decide(msg({ status: 'approved', approved_by: MK }), [], { now: NOW }).send).toBe(false);
  });
  it('lets another founder approve internal-only mail', () => {
    expect(decide(msg({ status: 'approved', approved_by: MK, to: ['karan@mbplgroup.com', 'ops@bombaybioworks.com'] }), [], { now: NOW }).send).toBe(true);
  });
  it('blocks an approval by someone who is not a founder', () => {
    expect(decide(msg({ status: 'approved', approved_by: 'x@evil.com', to: ['ops@bombaybioworks.com'] }), [], { now: NOW }).send).toBe(false);
  });
  it('sends a draft covered by a standing approval', () => {
    expect(decide(msg(), [appr()], { now: NOW })).toMatchObject({ send: true, approvalId: 'a1' });
  });
  it('rejects expired, revoked, used-up, other-category and off-list approvals', () => {
    expect(approvalCovers(appr({ expires_at: '2026-11-01T00:00:00Z' }), msg(), NOW)).toBe('expired');
    expect(approvalCovers(appr({ revoked: true }), msg(), NOW)).toBe('revoked');
    expect(approvalCovers(appr({ sends_used: 3 }), msg(), NOW)).toBe('no sends left');
    expect(approvalCovers(appr({ category: 'intro' }), msg(), NOW)).toBe('different category');
    expect(approvalCovers(appr({ recipients: ['someone@else.com'] }), msg(), NOW)).toBe('recipient not on the approval');
    expect(approvalCovers(appr({ recipients: ['@jsw.in'] }), msg(), NOW)).toBe(null);
  });
  it('checks cc against the approval list too', () => {
    expect(approvalCovers(appr({ recipients: ['@jsw.in'] }), msg({ cc: ['spy@other.com'] }), NOW)).toBe('recipient not on the approval');
  });
  it('refuses a different sender, bad addresses and empty bodies', () => {
    expect(decide(msg({ status: 'approved', approved_by: PA, from: 'connect@pratikagarwal.com' }), [], { now: NOW }).send).toBe(false);
    expect(decide(msg({ status: 'approved', approved_by: PA, to: ['not an email'] }), [], { now: NOW }).send).toBe(false);
    expect(decide(msg({ status: 'approved', approved_by: PA, body: '  ' }), [], { now: NOW }).send).toBe(false);
  });
  it('strips newlines from headers so a subject cannot add recipients', () => {
    const raw = Buffer.from(buildRaw(msg({ subject: 'Hi\r\nBcc: x@evil.com' })), 'base64url').toString();
    expect(raw).not.toMatch(/\r\nBcc:/);
    expect(raw).toMatch(/Subject: Hi Bcc: x@evil.com/);
  });
});

describe('mailer run', () => {
  const setup = (outbox, approvals = [], people = []) => {
    const adapter = memoryAdapter({ outbox, approvals, people });
    const repo = createRepo({ adapter, actor: 'hivemind-mailer', now: () => NOW.toISOString() });
    const sent = [];
    const gmail = { async send(raw) { sent.push(raw); return { id: 'g' + sent.length, threadId: 't1' }; } };
    return { adapter, repo, gmail, sent };
  };

  it('sends approved mail once, logs it on the timeline, and leaves drafts alone', async () => {
    const person = { id: 'p1', name: 'Buyer', email: 'Buyer@JSW.in', org_ids: ['o1'], created_at: NOW.toISOString(), created_by: PA };
    const { adapter, repo, gmail, sent } = setup([msg({ id: 'm1', status: 'approved', approved_by: PA }), msg({ id: 'm2' })], [], [person]);
    const r = await runOnce({ repo, gmail, now: () => NOW, log: () => {} });
    expect(r.sent).toEqual(['m1']);
    expect(sent).toHaveLength(1);
    const m1 = await adapter.get('outbox', 'm1');
    expect(m1).toMatchObject({ status: 'sent', provider_ref: 'g1' });
    expect((await adapter.get('outbox', 'm2')).status).toBe('draft');
    const notes = await adapter.list('notes');
    expect(notes[0]).toMatchObject({ type: 'email', participant_ids: ['p1'], org_ids: ['o1'], provider_ref: 'g1' });
    // A second pass sends nothing more.
    await runOnce({ repo, gmail, now: () => NOW, log: () => {} });
    expect(sent).toHaveLength(1);
  });

  it('spends a standing approval and stops when it runs out', async () => {
    const { adapter, repo, gmail, sent } = setup([msg({ id: 'a' }), msg({ id: 'b', created_at: '2026-11-29T05:01:00Z' })], [appr({ max_sends: 1 })]);
    await runOnce({ repo, gmail, now: () => NOW, log: () => {} });
    expect(sent).toHaveLength(1);
    expect((await adapter.get('approvals', 'a1')).sends_used).toBe(1);
    expect((await adapter.get('outbox', 'a'))).toMatchObject({ status: 'sent', approval_id: 'a1', approved_by: 'standing-approval' });
    expect((await adapter.get('outbox', 'b')).status).toBe('draft');
  });

  it('marks a failed send failed and does not retry it', async () => {
    const { adapter, repo } = setup([msg({ status: 'approved', approved_by: PA })]);
    let calls = 0;
    const gmail = { async send() { calls++; throw new Error('boom'); } };
    await runOnce({ repo, gmail, now: () => NOW, log: () => {} });
    await runOnce({ repo, gmail, now: () => NOW, log: () => {} });
    expect(calls).toBe(1);
    expect((await adapter.get('outbox', 'm1'))).toMatchObject({ status: 'failed', error: 'boom' });
  });

  it('fails a message stuck in sending instead of sending it again', async () => {
    const { adapter, repo, gmail, sent } = setup([msg({ status: 'sending', approved_by: PA, updated_at: '2026-11-29T05:00:00Z' })]);
    await runOnce({ repo, gmail, now: () => NOW, log: () => {} });
    expect(sent).toHaveLength(0);
    expect((await adapter.get('outbox', 'm1')).status).toBe('failed');
  });

  it('respects the daily cap', async () => {
    const many = Array.from({ length: 5 }, (_, i) => msg({ id: 'x' + i, status: 'approved', approved_by: PA }));
    const { repo, gmail, sent } = setup(many);
    await runOnce({ repo, gmail, now: () => NOW, log: () => {}, cfg: { ...(await import('../mailer/src/policy.js')).DEFAULT_CONFIG, maxPerDay: 2 } });
    expect(sent).toHaveLength(2);
  });
});
