// One pass of the outbox. Called every minute by Cloud Scheduler, and by tests with a
// memory adapter and a fake Gmail.
//
// Order matters for "never send twice": a message is marked 'sending' before the Gmail
// call. If the process dies after that, the message stays 'sending' and is marked failed
// on a later pass; it is never retried by itself. A person re-approves it if needed.
import { decide, buildRaw, recipientsOf, DEFAULT_CONFIG } from './policy.js';

const STUCK_MS = 10 * 60 * 1000;

export async function runOnce({ repo, gmail, now = () => new Date(), cfg = DEFAULT_CONFIG, log = console.log }) {
  const [outbox, approvals, people] = await Promise.all([repo.list('outbox'), repo.list('approval'), repo.list('person')]);
  const t = now();
  const day = t.toISOString().slice(0, 10);
  let sentToday = outbox.filter(m => m.status === 'sent' && (m.sent_at || '').slice(0, 10) === day).length;
  const result = { sent: [], skipped: [], failed: [] };

  // Messages stuck in 'sending' from a crashed pass: fail them, never resend blindly.
  for (const m of outbox.filter(x => x.status === 'sending' && t - new Date(x.updated_at || x.created_at) > STUCK_MS)) {
    await repo.update('outbox', m.id, { status: 'failed', error: 'Interrupted while sending. Check founders@ Sent before re-approving.' }, { summary: 'Marked failed after an interrupted send' });
    result.failed.push(m.id);
  }

  const queue = outbox.filter(m => m.channel === 'email' && (m.status === 'approved' || m.status === 'draft'))
    .sort((a, b) => (a.created_at || '').localeCompare(b.created_at || ''));
  const liveApprovals = approvals.filter(a => !a.archived);
  const byEmail = new Map(people.filter(p => p.email && !p.archived).map(p => [p.email.trim().toLowerCase(), p]));

  for (const m of queue) {
    if (result.sent.length >= cfg.maxPerRun) break;
    const d = decide(m, liveApprovals, { now: t, cfg });
    if (!d.send) { if (m.status === 'approved') result.skipped.push({ id: m.id, reason: d.reason }); continue; }
    if (sentToday >= cfg.maxPerDay) { result.skipped.push({ id: m.id, reason: 'daily cap reached' }); break; }

    // A standing approval uses up one send before the message goes, so a crash cannot overspend it.
    // Re-read it and keep the in-memory list current, so one pass cannot overspend it.
    if (d.approvalId) {
      const a = await repo.get('approval', d.approvalId);
      const fresh = decide(m, [a], { now: t, cfg });
      if (!fresh.send) { result.skipped.push({ id: m.id, reason: fresh.reason }); continue; }
      const upd = await repo.update('approval', a.id, { sends_used: (a.sends_used || 0) + 1 }, { summary: `Used for "${m.subject}"` });
      const i = liveApprovals.findIndex(x => x.id === a.id);
      if (i >= 0) liveApprovals[i] = upd;
    }
    await repo.update('outbox', m.id, {
      status: 'sending',
      ...(d.approvalId ? { approval_id: d.approvalId, approved_by: 'standing-approval' } : {}),
    }, { verb: d.approvalId ? 'approved' : 'updated', summary: d.reason });

    try {
      const res = await gmail.send(buildRaw(m, { from: cfg.from }));
      const sentAt = now().toISOString();
      await repo.update('outbox', m.id, { status: 'sent', sent_at: sentAt, provider_ref: res.id, error: '' }, { verb: 'sent', summary: `Sent to ${recipientsOf(m).join(', ')}` });
      // Log it on the timeline of everyone it went to.
      const ppl = recipientsOf(m).map(r => byEmail.get(r)).filter(Boolean);
      await repo.create('interaction', {
        title: m.subject || '(no subject)', type: 'email', datetime: sentAt,
        participant_ids: ppl.map(p => p.id),
        org_ids: [...new Set(ppl.flatMap(p => p.org_ids || []))],
        external_participants: recipientsOf(m).filter(r => !byEmail.has(r)),
        body: m.body, summary: `Email from ${cfg.from}`,
        provider_ref: res.id, thread_ref: res.threadId,
        links: [{ type: 'outbox', id: m.id }],
        source: { channel: 'email', ref: res.id, by: 'hivemind-mailer' },
      });
      sentToday++;
      result.sent.push(m.id);
      log(JSON.stringify({ sent: m.id, gmail: res.id }));
    } catch (e) {
      await repo.update('outbox', m.id, { status: 'failed', error: String(e.message).slice(0, 500) }, { summary: 'Send failed' });
      result.failed.push(m.id);
      log(JSON.stringify({ failed: m.id, error: e.message }));
    }
  }
  return result;
}
