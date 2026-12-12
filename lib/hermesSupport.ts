import { createHmac } from 'node:crypto';
import { after } from 'next/server';

type Channel = 'chat' | 'contact' | 'email';
const endpoint = 'https://files.cartoonova.com/p/cartoonova/webhooks/support';

// Never put customer text, e-mail addresses or order details on the wire.
export async function notifySupport(id: number, channel: Channel, sender: string, category: string | null,
  env: Record<string, string | undefined> = process.env, send = fetch): Promise<boolean> {
  const secret = env.HERMES_SUPPORT_SECRET;
  if (env.VERCEL_ENV !== 'production' || env.HERMES_SUPPORT_URL !== endpoint || !secret || secret.length < 32 ||
      !Number.isSafeInteger(id) || id < 1 || !['chat','contact','email'].includes(channel) ||
      (category !== null && category !== 'customer')) return false;
  const sign = (s: string) => createHmac('sha256', secret).update(s).digest('hex');
  const group = sign(channel === 'chat' ? `chat:${sender.trim().toLowerCase()}` : `${channel}:${id}`).slice(0,32);
  const body = JSON.stringify({type:'support.received', message_id:id, channel, group});
  for (const delay of [0, 400, 1200]) {
    if (delay) await new Promise(resolve => setTimeout(resolve, delay));
    const t = String(Math.floor(Date.now()/1000));
    try {
      const r = await send(endpoint, {method:'POST', redirect:'error',cache:'no-store',body,
        headers:{'Content-Type':'application/json','X-Webhook-Timestamp':t,'X-Webhook-Signature-V2':sign(`${t}.${body}`)},
        signal:AbortSignal.timeout(5000)});
      if (r.ok) return ['accepted','duplicate'].includes((await r.json())?.status);
      if (r.status < 500 && r.status !== 429) return false;
    } catch { /* Bounded retries; durable receiver deduplicates on message ID. */ }
  }
  return false;
}

export function scheduleSupport(id: number, channel: Channel, sender: string, category: string | null) {
  if (category !== null && category !== 'customer') return;
  after(async () => {
    if (!await notifySupport(id, channel, sender, category)) console.warn('support_hook_unconfirmed');
  });
}
