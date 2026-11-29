import { useState, useMemo, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useApp } from '../../context/AppContext.jsx';
import { fmtDateTime, nowISO } from '../../lib/utils.js';
import { Field, Btn, Modal, Empty, inputCls } from '../../components/ui.jsx';
import { decide, approvalCovers, DEFAULT_CONFIG } from '../../../mailer/src/policy.js';
import { CrmNav, Eyebrow, Num, FilterChip, live, listStyle, rowStyle } from '../crm/shared.jsx';

const ADMIN = 'connect@pratikagarwal.com';
const splitAddr = (s) => String(s || '').split(/[,;\s]+/).map(x => x.trim()).filter(Boolean);
const TABS = [
  ['draft', 'Waiting'],
  ['out', 'Sending'],
  ['sent', 'Sent'],
  ['failed', 'Failed or cancelled'],
];
const inTab = (m, tab) => ({
  draft: m.status === 'draft',
  out: m.status === 'approved' || m.status === 'sending',
  sent: m.status === 'sent',
  failed: m.status === 'failed' || m.status === 'cancelled',
}[tab]);

function Compose({ draft, presetTo, onClose }) {
  const { data, saveObj } = useApp();
  const [f, setF] = useState(() => draft
    ? { ...draft, to: draft.to.join(', '), cc: (draft.cc || []).join(', ') }
    : { to: presetTo || '', cc: '', subject: '', body: '', category: '' });
  const [err, setErr] = useState('');
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));
  const categories = [...new Set(live(data.approvals).map(a => a.category).filter(Boolean))];

  const submit = async (e) => {
    e.preventDefault(); setErr('');
    const to = splitAddr(f.to), cc = splitAddr(f.cc);
    if (!to.length) return setErr('Add at least one recipient.');
    if (!f.body.trim()) return setErr('Write the message.');
    const rec = { ...f, to, cc, channel: 'email', from: DEFAULT_CONFIG.from, status: 'draft' };
    const check = decide({ ...rec, status: 'approved', approved_by: ADMIN, id: 'x' }, []);
    if (!check.send && check.reason.startsWith('invalid')) return setErr(`Check the address: ${check.reason.replace('invalid address ', '')}`);
    try { await saveObj('outbox', rec); onClose(); } catch (e2) { setErr(e2.message); }
  };

  return (
    <form onSubmit={submit} className="space-y-3">
      <p className="text-xs" style={{ color: 'var(--tx2)' }}>Sends from <span className="type-mono">{DEFAULT_CONFIG.from}</span>, only after approval.</p>
      <Field label="To" hint="Separate addresses with commas"><input className={inputCls} value={f.to} onChange={e => set('to', e.target.value)} autoFocus={!presetTo} /></Field>
      <Field label="Cc"><input className={inputCls} value={f.cc} onChange={e => set('cc', e.target.value)} /></Field>
      <Field label="Subject"><input className={inputCls} value={f.subject} onChange={e => set('subject', e.target.value)} autoFocus={!!presetTo} /></Field>
      <Field label="Message"><textarea rows={9} className={inputCls} value={f.body} onChange={e => set('body', e.target.value)} /></Field>
      <Field label="Category" hint="Match a standing approval's category to send without a tap">
        <input className={inputCls} list="hm-cats" value={f.category} onChange={e => set('category', e.target.value)} placeholder="e.g. sample-followup" />
        <datalist id="hm-cats">{categories.map(c => <option key={c} value={c} />)}</datalist>
      </Field>
      {err && <p className="text-sm" style={{ color: '#b91c1c' }}>{err}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        <Btn type="submit">Save draft</Btn>
      </div>
    </form>
  );
}

function ApprovalForm({ onClose }) {
  const { saveObj } = useApp();
  const in30 = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const [f, setF] = useState({ description: '', category: '', recipients: '', max_sends: 10, expires: in30 });
  const [err, setErr] = useState('');
  const set = (k, v) => setF(s => ({ ...s, [k]: v }));
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    if (!f.description.trim() || !f.category.trim()) return setErr('Describe it and give it a category.');
    const max = Math.floor(Number(f.max_sends));
    if (!(max > 0)) return setErr('Allow at least one send.');
    try {
      await saveObj('approval', {
        description: f.description, channel: 'email', category: f.category.trim(),
        recipients: splitAddr(f.recipients), max_sends: max, sends_used: 0,
        expires_at: new Date(f.expires + 'T23:59:59+05:30').toISOString(), revoked: false,
      });
      onClose();
    } catch (e2) { setErr(e2.message); }
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      <Field label="What it covers"><input className={inputCls} value={f.description} onChange={e => set('description', e.target.value)} placeholder="e.g. Feedback reminders for samples sent in November" autoFocus /></Field>
      <Field label="Category" hint="Drafts with this exact category can go without a tap"><input className={inputCls} value={f.category} onChange={e => set('category', e.target.value)} placeholder="sample-followup" /></Field>
      <Field label="Allowed recipients" hint="Addresses or whole domains like @jsw.in. Leave empty to allow anyone."><input className={inputCls} value={f.recipients} onChange={e => set('recipients', e.target.value)} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Send cap"><input type="number" min="1" className={inputCls} value={f.max_sends} onChange={e => set('max_sends', e.target.value)} /></Field>
        <Field label="Expires"><input type="date" className={inputCls} value={f.expires} onChange={e => set('expires', e.target.value)} /></Field>
      </div>
      {err && <p className="text-sm" style={{ color: '#b91c1c' }}>{err}</p>}
      <div className="flex justify-end gap-2 pt-1">
        <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
        <Btn type="submit">Grant approval</Btn>
      </div>
    </form>
  );
}

function MessageRow({ m, me, approvals, onEdit }) {
  const { updateObj } = useApp();
  const rcpts = [...m.to, ...(m.cc || [])];
  const asMe = decide({ ...m, status: 'approved', approved_by: me }, []);
  const covered = m.status === 'draft' && approvals.find(a => !approvalCovers(a, m, new Date()));
  const approve = () => {
    if (!confirm(`Send "${m.subject || '(no subject)'}" to ${rcpts.join(', ')} from ${DEFAULT_CONFIG.from}?`)) return;
    updateObj('outbox', m.id, { status: 'approved', approved_by: me }, 'Approved for sending', 'approved');
  };
  return (
    <div className="px-4 py-3" style={rowStyle}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <button onClick={m.status === 'draft' ? onEdit : undefined} className="text-left min-w-0 flex-1">
          <div className="type-h4 truncate" style={{ color: 'var(--tx)' }}>{m.subject || '(no subject)'}</div>
          <div className="type-body-sm truncate" style={{ color: 'var(--tx2)' }}>To {rcpts.join(', ')}</div>
          <div className="text-xs mt-1 line-clamp-2 whitespace-pre-wrap" style={{ color: 'var(--tx3)' }}>{m.body}</div>
        </button>
        <div className="flex flex-col items-end gap-1.5 shrink-0">
          <span className="type-mono text-xs" style={{ color: 'var(--tx3)' }}>{fmtDateTime(m.sent_at || m.updated_at || m.created_at)}</span>
          {m.status === 'draft' && (
            <div className="flex gap-2">
              <Btn size="sm" variant="ghost" onClick={() => updateObj('outbox', m.id, { status: 'cancelled' }, 'Cancelled')}>Cancel</Btn>
              {asMe.send
                ? <Btn size="sm" onClick={approve}>Approve and send</Btn>
                : <span className="text-xs px-2 py-1" style={{ color: 'var(--tx2)' }}>{covered ? 'Goes under a standing approval' : "Needs Pratik's approval"}</span>}
            </div>
          )}
          {m.status === 'approved' && <span className="text-xs" style={{ color: 'var(--tx2)' }}>Approved by {m.approved_by}, sends within a minute</span>}
          {m.status === 'failed' && <span className="text-xs max-w-xs text-right" style={{ color: '#b91c1c' }}>{m.error}</span>}
        </div>
      </div>
    </div>
  );
}

export default function OutboxView() {
  const { data, user, updateObj } = useApp();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('draft');
  const [composing, setComposing] = useState(null);
  const [granting, setGranting] = useState(false);
  const me = (user?.email || '').toLowerCase();
  const isAdmin = me === ADMIN;

  useEffect(() => {
    const pid = params.get('to');
    if (!pid) return;
    const p = data.people.find(x => x.id === pid);
    if (p) { setComposing({ presetTo: p.email || '' }); setParams({}, { replace: true }); }
  }, [params, data.people]);

  const msgs = live(data.outbox).filter(m => m.channel === 'email');
  const approvals = live(data.approvals);
  const active = approvals.filter(a => !a.revoked && new Date(a.expires_at) > new Date() && (a.sends_used || 0) < a.max_sends);
  const rows = msgs.filter(m => inTab(m, tab)).sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at));
  const count = useMemo(() => Object.fromEntries(TABS.map(([id]) => [id, msgs.filter(m => inTab(m, id)).length])), [msgs]);

  return (
    <div className="max-w-4xl mx-auto px-4 py-6">
      <CrmNav />
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <h1 className="text-xl font-bold" style={{ color: 'var(--tx)', letterSpacing: '-0.04em' }}>Outbox</h1>
          <p className="text-sm" style={{ color: 'var(--tx2)' }}>Email from {DEFAULT_CONFIG.from}. Nothing leaves without approval.</p>
        </div>
        <Btn onClick={() => setComposing({})}>＋ New email</Btn>
      </div>

      <div className="flex flex-wrap gap-2 mb-4">
        {TABS.map(([id, l]) => <FilterChip key={id} on={tab === id} onClick={() => setTab(id)}>{l} <Num>{count[id]}</Num></FilterChip>)}
      </div>
      {rows.length === 0 ? <Empty icon="✉️" label="Nothing here" /> : (
        <div className="overflow-hidden mb-8" style={listStyle}>
          {rows.map(m => <MessageRow key={m.id} m={m} me={me} approvals={active} onEdit={() => setComposing({ draft: m })} />)}
        </div>
      )}

      <section>
        <div className="flex items-center justify-between mb-2">
          <Eyebrow>Standing approvals · <Num>{active.length}</Num> active</Eyebrow>
          {isAdmin && <Btn size="sm" variant="ghost" onClick={() => setGranting(true)}>＋ Grant</Btn>}
        </div>
        {approvals.length === 0 ? <p className="text-sm" style={{ color: 'var(--tx3)' }}>None yet. {isAdmin ? 'Grant one to let a category of drafts go without a tap.' : 'Only Pratik can grant them.'}</p> : (
          <div className="overflow-hidden" style={listStyle}>
            {approvals.sort((a, b) => b.created_at.localeCompare(a.created_at)).map(a => {
              const on = active.includes(a);
              return (
                <div key={a.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5" style={rowStyle}>
                  <div className="flex-1 min-w-0">
                    <div className="type-h4 truncate" style={{ color: on ? 'var(--tx)' : 'var(--tx3)' }}>{a.description}</div>
                    <div className="type-body-sm truncate" style={{ color: 'var(--tx2)' }}>
                      <span className="type-mono">{a.category}</span> · {a.recipients?.length ? a.recipients.join(', ') : 'any recipient'} · until {a.expires_at.slice(0, 10)}
                    </div>
                  </div>
                  <span className="type-mono text-xs" style={{ color: 'var(--tx2)' }}>{a.sends_used || 0}/{a.max_sends}</span>
                  {a.revoked ? <span className="text-xs" style={{ color: 'var(--tx3)' }}>Revoked</span>
                    : on && isAdmin ? <Btn size="sm" variant="ghost" onClick={() => confirm('Revoke this standing approval?') && updateObj('approval', a.id, { revoked: true }, 'Revoked')}>Revoke</Btn>
                    : !on ? <span className="text-xs" style={{ color: 'var(--tx3)' }}>Ended</span> : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {composing && (
        <Modal wide open onClose={() => setComposing(null)} title={composing.draft ? 'Edit draft' : 'New email'}>
          <Compose draft={composing.draft} presetTo={composing.presetTo} onClose={() => setComposing(null)} />
        </Modal>
      )}
      {granting && (
        <Modal open onClose={() => setGranting(false)} title="Grant a standing approval">
          <ApprovalForm onClose={() => setGranting(false)} />
        </Modal>
      )}
    </div>
  );
}
