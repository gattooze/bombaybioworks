// Who may send what. Pure functions, no I/O, so every rule is unit-tested.
//
// A message in `outbox` leaves only if one of these holds:
//   1. A person approved it (status 'approved'), and that person is allowed to approve for
//      these recipients: Pratik for anyone, any founder when every recipient is internal.
//   2. It is a draft covered by a standing approval in `approvals`: same channel and category,
//      not revoked, not expired, sends left, and every recipient on the approval's list
//      (an empty list means any recipient in that category). Only Pratik can create approvals
//      (Firestore rules), so this is still his permission.

export const DEFAULT_CONFIG = {
  from: 'founders@bombaybioworks.com',
  // Can approve a message to anyone.
  approvers: ['connect@pratikagarwal.com'],
  // Can approve a message whose recipients are all internal.
  internalApprovers: ['connect@pratikagarwal.com', 'mukundkhetan@gmail.com', 'karan@mbplgroup.com'],
  internalDomains: ['bombaybioworks.com'],
  internalAddresses: ['connect@pratikagarwal.com', 'mukundkhetan@gmail.com', 'karan@mbplgroup.com'],
  maxPerRun: 10,
  maxPerDay: 50,
};

const norm = (s) => String(s || '').trim().toLowerCase();
const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i;
export const recipientsOf = (m) => [...(m.to || []), ...(m.cc || [])].map(norm);

export function isInternal(addr, cfg = DEFAULT_CONFIG) {
  const a = norm(addr);
  return cfg.internalAddresses.map(norm).includes(a) || cfg.internalDomains.some(d => a.endsWith('@' + norm(d)));
}

/** An approval entry matches an exact address, or a whole domain when written as "@domain.com". */
function onList(addr, list) {
  const a = norm(addr);
  return list.map(norm).some(e => (e.startsWith('@') ? a.endsWith(e) : a === e));
}

export function approvalCovers(approval, msg, now) {
  if (!approval || approval.revoked || approval.archived) return 'revoked';
  if (approval.channel !== msg.channel) return 'wrong channel';
  if (new Date(approval.expires_at).getTime() <= now.getTime()) return 'expired';
  if ((approval.sends_used || 0) >= approval.max_sends) return 'no sends left';
  if (norm(approval.category) !== norm(msg.category)) return 'different category';
  const list = approval.recipients || [];
  if (list.length && !recipientsOf(msg).every(r => onList(r, list))) return 'recipient not on the approval';
  return null;
}

/**
 * Decide one message.
 * @returns {{ send: boolean, reason: string, approvalId?: string, approvedBy?: string }}
 */
export function decide(msg, approvals, { now = new Date(), cfg = DEFAULT_CONFIG } = {}) {
  if (msg.channel !== 'email') return { send: false, reason: 'not an email' };
  if (norm(msg.from) !== norm(cfg.from)) return { send: false, reason: `only ${cfg.from} can send` };
  const rcpts = recipientsOf(msg);
  if (!rcpts.length) return { send: false, reason: 'no recipients' };
  const bad = rcpts.find(r => !EMAIL.test(r));
  if (bad) return { send: false, reason: `invalid address ${bad}` };
  if (!String(msg.body || '').trim()) return { send: false, reason: 'empty body' };

  if (msg.status === 'approved') {
    const by = norm(msg.approved_by);
    if (cfg.approvers.map(norm).includes(by)) return { send: true, reason: 'approved', approvedBy: by };
    if (cfg.internalApprovers.map(norm).includes(by) && rcpts.every(r => isInternal(r, cfg))) {
      return { send: true, reason: 'approved, internal only', approvedBy: by };
    }
    return { send: false, reason: `${msg.approved_by || 'someone'} cannot approve mail to outside recipients` };
  }

  if (msg.status === 'draft') {
    const pool = msg.approval_id ? approvals.filter(a => a.id === msg.approval_id) : approvals;
    for (const a of pool) {
      if (!approvalCovers(a, msg, now)) return { send: true, reason: `standing approval: ${a.description}`, approvalId: a.id };
    }
    return { send: false, reason: 'waiting for approval' };
  }
  return { send: false, reason: `status ${msg.status}` };
}

// ── RFC 2822 message for the Gmail API ──────────────────────────────────────
const encWord = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);
const clean = (s) => String(s || '').replace(/[\r\n]+/g, ' ').trim(); // no header injection

export function buildRaw(msg, { fromName = 'Bombay Bioworks', from = DEFAULT_CONFIG.from } = {}) {
  const lines = [
    `From: ${encWord(fromName)} <${from}>`,
    `To: ${(msg.to || []).map(clean).join(', ')}`,
    ...(msg.cc?.length ? [`Cc: ${msg.cc.map(clean).join(', ')}`] : []),
    `Subject: ${encWord(clean(msg.subject))}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    `X-Hivemind-Outbox: ${clean(msg.id)}`,
    '',
    Buffer.from(String(msg.body), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
  ];
  return Buffer.from(lines.join('\r\n'), 'utf8').toString('base64url');
}
