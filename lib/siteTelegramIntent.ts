import { randomUUID } from "node:crypto";
import type { ISql } from "postgres";
import { needsPrint, printVersion } from "./ficheImpression";
import { texteCommandeTelegram, type EvenementCommande } from "./notificationCommandeTelegram";
import type { Intent } from "./siteTelegramSender";

export async function insertIntent(tx: ISql, key: string, payload: Intent) {
  await tx`INSERT INTO site_telegram_outbox(event_key,payload)
    VALUES (${key},${JSON.stringify(payload)}::text::jsonb) ON CONFLICT(event_key) DO NOTHING`;
}

/** Build a small immutable payload; no address, capability URL, raw brief or customer email. */
export async function recordOrderIntent(tx: ISql, event: EvenementCommande) {
  const order = event.commande, id = order.id, ref = id.slice(0, 8), topic = 28206;
  const key = event.type === 'paiement' ? `paid:${id}` : event.type === 'photos'
    ? `photos:${id}:${randomUUID()}` : `response:${id}:${printVersion(order)}`;
  let payload: Intent;
  try {
    if (event.type === 'reponse' && event.maintenant === 'confirmed' && needsPrint(order)) {
      payload = { method: 'sendPhoto', topic, orderId: id, version: printVersion(order) };
    } else {
      // Do not contact a translator while holding a business row lock (or before the factual first send).
      const text = await texteCommandeTelegram(event, ref, async () => null);
      payload = { method: 'sendMessage', topic,
        text: text.replace('Traduction indisponible — consulter la demande dans l’admin.', 'Consulter la demande dans l’admin.'),
        ...(event.type === 'reponse' && order.poster_confirmation_note?.trim() ? {
          detail: { orderId: id, version: printVersion(order), avant: event.avant, maintenant: event.maintenant },
        } : {}),
      };
    }
  } catch {
    // Malformed historical display data must not prevent a business mutation. For a potential print
    // card, keep the guarded photo intent rather than leaking its data or substituting a second text.
    if (event.type === 'reponse' && event.maintenant === 'confirmed') {
      payload = { method: 'sendPhoto', topic, orderId: id, version: printVersion(order) };
    } else {
      const label = event.type === 'paiement' ? '🎉 Nouvelle commande' : event.type === 'photos' ? '📸 Photos reçues' : '✏️ Retouche';
      payload = { method: 'sendMessage', topic, text: `${label} · #${ref}` };
    }
  }
  await insertIntent(tx, key, payload);
  return key;
}
