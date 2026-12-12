import type postgres from 'postgres';
import { isVpsReference, storageEmailUrl } from './storage';
import { validRetoucheNote } from './retouchePolicy';

export type Conversion = {messageId:number; orderId:string; note:string; automatic:boolean};
const norm = (s:string) => s.trim().toLowerCase();

// Only called from IMAP with an extracted reply or from an authenticated admin action.
// The caller cannot choose a recipient, portrait, transport, order status or attachment.
export async function recordSupportRetouch(db: postgres.Sql, input: Conversion) {
  const {messageId,orderId,note,automatic} = input;
  if (!Number.isSafeInteger(messageId) || messageId<1 || messageId>2147483647 ||
      typeof note !== 'string' || !note.trim() || !validRetoucheNote(note) ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(orderId)) return null;
  return db.begin(async tx => {
    await tx`SET LOCAL lock_timeout = '3s'`;
    await tx`SELECT pg_advisory_xact_lock(hashtextextended('support-send:global',0))`;
    const [o] = await tx`SELECT * FROM orders WHERE id=${orderId}::uuid FOR UPDATE`;
    const [m] = await tx`SELECT * FROM support_messages WHERE id=${messageId} FOR UPDATE`;
    if (!o || !m || !o.paid_at || o.status !== 'PAID' || !o.final_image_url || o.statut_force ||
        o.final_image_scheduled_at || o.fournisseur_ref || o.expedie_le || o.suivi_url ||
        o.poster_confirmation_status || o.poster_confirmation_responded_at || o.options?.gift ||
        !m.body_text || m.category !== 'customer' || !o.customer_email || !m.from_email ||
        norm(m.from_email)!==norm(o.customer_email) || (m.order_id && m.order_id!==orderId)) return null;
    const channel = m.message_id.startsWith('chat-')?'chat':m.message_id.startsWith('contact-')?'contact':'email';
    const digital = o.options?.printKey==='digital';
    if (!o.options?.printKey || (digital ? o.poster_confirmation_sent_at :
        o.final_image_sent_at || !o.poster_confirmation_message_id || o.poster_confirmation_email!==o.customer_email ||
        o.poster_confirmation_image_url!==o.final_image_url)) return null;
    let sent = digital ? o.final_image_sent_at : o.poster_confirmation_sent_at;
    if (!sent || !(m.received_at>sent && m.created_at>sent) || m.received_at>Date.now()+300000 ||
        (o.photos_updated_at && o.photos_updated_at>sent)) return null;
    if (automatic) {
      // An address (or MIME thread id) alone never authorises a conversion.
      if (channel!=='email' || m.order_id!==orderId || !isVpsReference(o.final_image_url) ||
          !o.final_image_url.startsWith(`vps://private/final/${orderId}/`) ||
          !m.body_text.trimStart().startsWith(note) || Date.now()-Number(m.received_at)>86400000) return null;
      const url=storageEmailUrl(o.final_image_url);
      const quotes=String(m.body_text).split(/\r?\n/).filter(line=>/^\s*>/.test(line)).join('\n');
      if (!quotes.includes(url) || quotes.split(url).join('').includes('/api/storage/email?')) return null;
    }
    if (digital) {
      const effects=await tx`SELECT status, artifacts->'deliveryHistory' AS history FROM order_delivery_effects
        WHERE order_id=${orderId}::uuid AND kind='final_image' AND status IN ('sending','uncertain','sent','preparing')
        ORDER BY (artifacts#>>'{deliveryHistory,sentAt}')::timestamptz DESC NULLS LAST`;
      const latest=effects[0]?.history;
      if (effects.some(e=>e.status!=='sent') || !latest?.sentAt || latest.portraitUrl!==o.final_image_url ||
          !latest.recipient || norm(latest.recipient)!==norm(m.from_email) || !(Date.parse(latest.sentAt)<Number(m.received_at))) return null;
      sent = new Date(Math.max(Number(sent),Date.parse(latest.sentAt)));
      if (m.created_at<=sent) return null;
    }
    const email=norm(m.from_email);
    const [block]=await tx`SELECT 1 WHERE EXISTS (SELECT 1 FROM retouches WHERE support_message_id=${messageId}
        OR (order_id=${orderId}::uuid AND demandee_le>=${sent}))
      OR EXISTS (SELECT 1 FROM support_messages WHERE lower(btrim(from_email))=${email} AND id<>${messageId}
        AND (created_at>=${m.created_at} OR received_at>=${m.received_at}))
      OR EXISTS (SELECT 1 FROM support_replies WHERE support_message_id=${messageId} OR (lower(btrim(to_email))=${email} AND sent_at>=${m.received_at}))
      OR EXISTS (SELECT 1 FROM support_prepared_replies WHERE lower(btrim(to_email))=${email} AND status<>'sent')`;
    if (block) return null;
    const [saved]=await tx`INSERT INTO retouches(order_id,note,photos,support_message_id,support_channel)
      VALUES (${orderId}::uuid,${note.trim()},'[]'::jsonb,${messageId},${channel}) ON CONFLICT DO NOTHING RETURNING id`;
    return saved ? Number(saved.id) : null;
  });
}
