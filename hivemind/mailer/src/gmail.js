// Gmail send as founders@ through domain-wide delegation, with no key file.
// The Cloud Run service account signs a JWT through the IAM Credentials API (it holds
// Service Account Token Creator on itself), Google swaps it for an access token for
// founders@ limited to gmail.send, and the message goes out through the Gmail API.
// A Workspace admin must authorise this service account's client ID for that one scope.

const SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const META = 'http://metadata.google.internal/computeMetadata/v1';

async function metadata(path) {
  const r = await fetch(`${META}/${path}`, { headers: { 'Metadata-Flavor': 'Google' } });
  if (!r.ok) throw new Error(`metadata ${path}: ${r.status}`);
  return r.text();
}

export function makeGmail({ subject, serviceAccount, fetchImpl = fetch } = {}) {
  let cached = { token: '', exp: 0 };

  async function accessToken() {
    if (cached.token && Date.now() < cached.exp - 60_000) return cached.token;
    const sa = serviceAccount || (await metadata('instance/service-accounts/default/email'));
    const own = JSON.parse(await metadata('instance/service-accounts/default/token')).access_token;
    const now = Math.floor(Date.now() / 1000);
    const claims = { iss: sa, sub: subject, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 };
    const signed = await fetchImpl(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${encodeURIComponent(sa)}:signJwt`, {
      method: 'POST', headers: { authorization: `Bearer ${own}`, 'content-type': 'application/json' },
      body: JSON.stringify({ payload: JSON.stringify(claims) }),
    });
    if (!signed.ok) throw new Error(`signJwt ${signed.status}: ${(await signed.text()).slice(0, 300)}`);
    const { signedJwt } = await signed.json();
    const tok = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signedJwt }),
    });
    const body = await tok.json();
    if (!tok.ok) throw new Error(`token ${tok.status}: ${body.error || ''} ${body.error_description || ''}. Is domain-wide delegation set up for this client ID with ${SCOPE}?`);
    cached = { token: body.access_token, exp: Date.now() + body.expires_in * 1000 };
    return cached.token;
  }

  return {
    async send(raw) {
      const r = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
        method: 'POST', headers: { authorization: `Bearer ${await accessToken()}`, 'content-type': 'application/json' },
        body: JSON.stringify({ raw }),
      });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(`gmail send ${r.status}: ${body.error?.message || ''}`);
      return { id: body.id, threadId: body.threadId };
    },
  };
}
