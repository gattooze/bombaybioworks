// Cloud Run entry point. POST /run does one pass of the outbox.
// Cloud Run checks the caller's identity (only the scheduler's service account holds
// run.invoker), so this service needs no secret of its own.
import http from 'node:http';
import admin from 'firebase-admin';
import { createRepo, firestoreAdminAdapter } from '../../ontology/index.js';
import { makeGmail } from './gmail.js';
import { runOnce } from './run.js';
import { DEFAULT_CONFIG } from './policy.js';

const PORT = Number(process.env.PORT || 8080);
admin.initializeApp({ projectId: process.env.GOOGLE_CLOUD_PROJECT || 'bombay-bioworks' });
const repo = createRepo({
  adapter: firestoreAdminAdapter(admin.firestore()),
  actor: 'hivemind-mailer',
  source: { channel: 'email', by: 'hivemind-mailer' },
});
const gmail = makeGmail({ subject: DEFAULT_CONFIG.from });
let running = false;

http.createServer(async (req, res) => {
  if (req.url === '/health') { res.writeHead(200).end('ok'); return; }
  if (req.method !== 'POST' || req.url !== '/run') { res.writeHead(404).end(); return; }
  if (running) { res.writeHead(409).end('already running'); return; }
  running = true;
  try {
    const out = await runOnce({ repo, gmail });
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  } catch (e) {
    console.error(e);
    res.writeHead(500).end(String(e.message));
  } finally { running = false; }
}).listen(PORT, () => console.log(`hivemind-mailer on ${PORT}`));
