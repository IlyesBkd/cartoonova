import { createHash } from 'node:crypto';
import type { GetEmailResponseSuccess, ListEmailsResponseSuccess } from 'resend';
import { finalImageEmail } from './email-i18n';
import { SITE_URL } from './site';
import { optionsLivraisonCadeau, validerLivraisonCadeau } from './livraisonCadeau';
import { estNumerique } from './supportCommande';
import { validateFinalImageUrl } from './finalImage';

type Evidence = Record<string, { state: 'delivered' | 'review'; at: string; portrait: string }>;
type Result = { evidence: Evidence; complete: boolean };
export type EvidenceRow = {
  id: string; customer_email: string; options: unknown; paid_at: Date | string;
  final_image_url: string; second_image_url: string | null;
  email_id: string | null;
  effect: 'sent' | 'sending' | 'uncertain' | null; updated_at: Date | string | null;
  history: { portraitUrl?: string; secondPortraitUrl?: string; recipient?: string; sentAt?: string } | null;
};
type Target = { id: string; recipient: string; portrait: string; paid: number; emailId?: string };

function target(row: EvidenceRow): Target | null {
  try {
    const opts = optionsLivraisonCadeau(row.options);
    validerLivraisonCadeau(opts);
    if (!opts || !estNumerique(opts) || row.second_image_url != null ||
        (opts.extraDecor != null && opts.extraDecor !== false)) return null;
    const recipient = opts.gift?.recipientEmail?.trim() || row.customer_email.trim();
    const paid = new Date(row.paid_at).getTime();
    if (!recipient || !row.paid_at || !(paid <= Date.now())) return null;
    return { id: row.id, recipient, paid, portrait: validateFinalImageUrl(row.final_image_url) };
  } catch {
    return null;
  }
}

export async function deliveryEvidence(rows: EvidenceRow[]): Promise<Result> {
  const evidence: Evidence = {};
  const targets = new Map<string, Target>();
  for (const row of rows) {
    const current = target(row);
    if (!current) continue;
    const { id, portrait, recipient, paid } = current;
    if (!targets.has(id)) targets.set(id, current);
    const h = row.history;
    if (!row.effect || !h || h.portraitUrl !== portrait || h.secondPortraitUrl != null ||
        h.recipient !== recipient) continue;
    // Even a sent ledger row proves acceptance only, not delivery.
    const date = row.effect === 'sent' ? h.sentAt ?? row.updated_at : row.updated_at;
    const time = date && new Date(date).getTime();
    if (time && time > paid && time <= Date.now() && !evidence[id]) {
      if (row.effect === 'sent' && row.email_id) targets.set(id, { ...current, emailId: row.email_id });
      evidence[id] = { state: 'review', at: new Date(time).toISOString(), portrait };
    }
  }
  if (!targets.size) return { evidence, complete: true };
  const key = process.env.RESEND_API_KEY;
  if (!key) return { evidence, complete: false };
  // Coalesce dashboard refreshes. Never cache HTML, signed links or recipient lists.
  const snapshot = createHash('sha256').update(key).update(JSON.stringify([[...targets.values()], evidence])).digest('hex');
  if (cache?.snapshot === snapshot && cache.until > Date.now()) return cache.result;
  const result = lookup([...targets.values()], evidence, key);
  cache = { snapshot, until: Date.now() + 60_000, result };
  return result;
}

let cache: { snapshot: string; until: number; result: Promise<Result> } | undefined;
const subjects = new Set(Object.values(finalImageEmail).map(template => template.subject));
const delivered = new Set(['delivered', 'opened', 'clicked']);

function finalTemplate(html: string, target: Target) {
  if (!html.includes(`<strong>#${target.id.slice(0, 8)}</strong>`) || /[12]\/2 HD|Cartoonova 2\/2/.test(html)) return false;
  let bonus = false, download = false;
  for (const [, raw] of html.matchAll(/<a\s+href="([^"]+)"/gi)) {
    const href = raw.replaceAll('&amp;', '&');
    if (href.startsWith(`${SITE_URL}/bonus/`) && href.length > `${SITE_URL}/bonus/`.length) bonus = true;
    if (href === target.portrait && href.startsWith('https://')) download = true;
    if (href.startsWith(`${SITE_URL}/api/storage/email?`)) {
      const refs = new URL(href).searchParams.getAll('ref');
      if (refs.length !== 1 || refs[0] !== target.portrait) return false;
      download = true;
    }
  }
  return bonus && download;
}

/** Read exactly one provider record. Never infer delivery from a subject or a timestamp alone. */
export async function verifyFinalMessage(row: EvidenceRow, providerId: string, sent: string, key: string) {
  const expected = target(row);
  if (!expected || !key || !/^[a-zA-Z0-9_-]{1,128}$/.test(providerId)) return false;
  const response = await fetch(`https://api.resend.com/emails/${providerId}`, {
    method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
    headers: { Authorization: `Bearer ${key}` },
  });
  if (!response.ok) return false;
  const mail: GetEmailResponseSuccess = await response.json();
  const when = Date.parse(mail.created_at);
  return mail.id === providerId && delivered.has(mail.last_event) && subjects.has(mail.subject) &&
    Array.isArray(mail.to) && mail.to.length === 1 && mail.to[0] === expected.recipient &&
    when > expected.paid && when <= Date.now() && Math.abs(when - Date.parse(sent)) < 300_000 &&
    typeof mail.html === 'string' && finalTemplate(mail.html, expected);
}

async function lookup(targets: Target[], evidence: Evidence, key: string): Promise<Result> {
  const signal = AbortSignal.timeout(10_000);
  let nextRequest = 0;
  async function read<T>(path: string): Promise<T> {
    const wait = nextRequest - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
    signal.throwIfAborted();
    nextRequest = Date.now() + 510;
    const response = await fetch(`https://api.resend.com/emails${path}`, {
      method: 'GET', cache: 'no-store', redirect: 'error', signal,
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!response.ok) throw new Error('Resend unavailable');
    return response.json();
  }

  const partial = { evidence, complete: false };
  const pending = new Set(targets);
  let after = '', details = 0;
  try {
    // Newest first. Never fall back to an older success across a failed read.
    for (let page = 0; page < 5; page++) {
      const list = await read<ListEmailsResponseSuccess>(`?limit=100${after}`);
      if (!Array.isArray(list.data) || typeof list.has_more !== 'boolean' || list.data.length > 100) return partial;
      for (const item of list.data) {
        if (!item || typeof item.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(item.id) ||
            !Array.isArray(item.to) || typeof item.subject !== 'string') return partial;
        after = `&after=${item.id}`;
        if (item.to.length !== 1 || !subjects.has(item.subject)) continue;
        const time = Date.parse(item.created_at);
        if (!Number.isFinite(time) || time > Date.now()) return partial;
        const candidates = [...pending].filter(t => t.recipient === item.to[0] && time > t.paid);
        if (!candidates.length) continue;
        if (++details > 10) return partial;
        const mail = await read<GetEmailResponseSuccess>(`/${item.id}`);
        if (mail.id !== item.id || mail.subject !== item.subject || !Array.isArray(mail.to) ||
            mail.to.length !== 1 || mail.to[0] !== item.to[0] || Date.parse(mail.created_at) !== time ||
            typeof mail.html !== 'string' || !mail.last_event) return partial;
        const html = mail.html;
        const matches = candidates.filter(t => finalTemplate(html, t));
        if (matches.length > 1) return partial;
        for (const target of matches) {
          const { id, portrait } = target;
          if (!evidence[id] || target.emailId === mail.id || time >= Date.parse(evidence[id].at)) {
            evidence[id] = {
              portrait, at: new Date(time).toISOString(),
              state: delivered.has(mail.last_event) ? 'delivered' : 'review',
            };
          }
          pending.delete(target);
        }
        if (!pending.size) return { evidence, complete: true };
      }
      if (!list.has_more) return { evidence, complete: true };
      if (!list.data.length) return partial;
    }
  } catch {
    // Do not disclose provider errors, addresses or signed capabilities.
  }
  return partial;
}
