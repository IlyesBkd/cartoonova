import { createHmac } from 'node:crypto';

// Only call after the transaction commits. Never forward customer text or URLs.
export async function notifyRetouch(orderId: string, retouchId?: number,
  env: Record<string, string | undefined> = process.env, send = fetch): Promise<boolean> {
  const { HERMES_RETOUCH_URL: endpoint, HERMES_RETOUCH_SECRET: secret } = env;
  if (env.VERCEL_ENV !== 'production' || !endpoint || !secret || secret.length < 32 ||
      !retouchId || !Number.isSafeInteger(retouchId) || retouchId < 1 ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(orderId)) return false;
  if (!URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/p/cartoonova/webhooks/retouches') return false;
  const body = JSON.stringify({type:'retouch.requested', order_id: orderId, retouch_id: retouchId});
  for (const delay of [0, 350, 1100]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const timestamp = String(Math.floor(Date.now()/1000));
    const signature = createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
    try {
      const res = await send(url, {method:'POST', redirect:'error', cache:'no-store',
        signal:AbortSignal.timeout(4000), body, headers:{'Content-Type':'application/json',
          'X-Webhook-Timestamp':timestamp, 'X-Webhook-Signature-V2':signature}});
      if (res.ok) {
        const data = await res.json();
        return data?.status === 'accepted' || data?.status === 'duplicate';
      }
      if (res.status < 500 && res.status !== 429) return false;
    } catch { /* No raw transport errors in logs. Receiver deduplicates by history ID. */ }
  }
  return false;
}
