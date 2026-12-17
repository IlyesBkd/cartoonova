import { withFreshDatabaseClient } from '@/lib/db';
import { verifyFinalMessage, type EvidenceRow } from './adminDeliveryEvidence';
import { deliveryVersion } from './orderDelivery';
import type postgres from 'postgres';

type Candidate = EvidenceRow & {
  version: string; provider: string; accepted: string; fingerprint: string;
  content_hash: string; langue: string | null; detected_country: string | null;
};

function matchesVersion(row: Candidate) {
  return deliveryVersion(row.content_hash, row.customer_email, row) === row.version;
}

// One exact, immutable acceptance. A pending event is normal; multiple attempts are not.
function candidates(db: postgres.Sql | postgres.TransactionSql, only: string | null) {
  return db<Candidate[]>`
    SELECT o.id, o.options, o.customer_email, o.paid_at, o.final_image_url, o.second_image_url,
      o.langue, o.detected_country, e.artifacts#>>'{deliveryHistory,contentHash}' AS content_hash,
      e.version, e.status AS effect, e.email_id, e.updated_at, e.artifacts->'deliveryHistory' AS history,
      h.provider_id AS provider, h.sent_at::text AS accepted, md5(o::text || e::text) AS fingerprint
    FROM order_delivery_effects e JOIN orders o ON o.id=e.order_id
    JOIN customer_history_events h ON h.details->>'idempotencyKey' = concat('delivery/',e.order_id,'/final_image/',e.version)
    WHERE (${only}::uuid IS NULL OR o.id=${only}::uuid) AND e.kind='final_image'
      AND e.status IN ('sending','uncertain','sent') AND e.updated_at < now()-interval '10 minutes'
      AND e.artifacts#>>'{deliveryHistory,mode}'='initial' AND NOT (e.artifacts ? 'uploadPending')
      AND e.artifacts#>>'{deliveryHistory,portraitUrl}'=o.final_image_url
      AND e.artifacts#>>'{deliveryHistory,secondPortraitUrl}' IS NULL
      AND e.artifacts#>>'{deliveryHistory,recipient}'=o.customer_email
      AND e.artifacts#>>'{deliveryHistory,contentHash}' ~ '^[a-f0-9]{64}$'
      AND o.status='PAID' AND o.statut_force IS NULL AND o.final_image_sent_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM retouches r WHERE r.order_id=o.id)
      AND (o.final_image_scheduled_at IS NULL OR o.final_image_scheduled_at<=h.sent_at)
      AND o.second_image_url IS NULL AND o.options::jsonb->>'printKey'='digital'
      AND o.options::jsonb->'gift'->>'recipientEmail' IS NULL
      AND o.final_image_url LIKE 'vps://private/final/%' AND o.fournisseur_ref IS NULL
      AND h.kind='email' AND h.status='sent' AND h.sent_at BETWEEN o.paid_at AND now()
      AND h.provider_id IS NOT NULL AND h.customer_email=lower(trim(o.customer_email))
      AND (e.email_id IS NULL OR e.email_id=h.provider_id) AND h.attempt_id IS NOT NULL
      AND (e.status<>'sent' OR e.email_id=h.provider_id)
      AND (SELECT count(*) FROM order_delivery_effects other WHERE other.order_id=o.id AND other.kind='final_image')=1
      AND NOT EXISTS (SELECT 1 FROM customer_history_events x WHERE x.kind='email'
        AND x.details->>'idempotencyKey'=h.details->>'idempotencyKey'
        AND (x.attempt_id IS DISTINCT FROM h.attempt_id OR x.status='failed'
             OR (x.status='sent' AND x.id<>h.id)))
    ORDER BY md5(e.version || floor(extract(epoch FROM now())/600)::text) LIMIT 4`;
}

async function confirm(row: Candidate) {
  return withFreshDatabaseClient(db => db.begin(async tx => {
    await tx`SET LOCAL lock_timeout='1s'`;
    const [lock] = await tx`SELECT pg_try_advisory_xact_lock(hashtextextended(${`delivery:${row.id}:final_image`},0)) AS ok`;
    if (!lock.ok) return false;
    await tx`SELECT id FROM orders WHERE id=${row.id}::uuid FOR UPDATE`;
    await tx`SELECT version FROM order_delivery_effects WHERE order_id=${row.id}::uuid AND kind='final_image' FOR UPDATE`;
    const [current] = await candidates(tx,row.id);
    if (!current || !matchesVersion(current) || current.fingerprint !== row.fingerprint || current.provider !== row.provider || current.accepted !== row.accepted) return false;
    if (row.effect !== 'sent') {
      const changed = await tx`UPDATE order_delivery_effects SET status='sent',email_id=${row.provider},updated_at=now(),
        artifacts=jsonb_set(artifacts,'{deliveryHistory,sentAt}',to_jsonb(${row.accepted}::text::timestamptz)) ||
          jsonb_build_object('reconciliation',coalesce(artifacts->'reconciliation','[]'::jsonb) ||
            jsonb_build_object('outcome','sent','emailId',${row.provider}::text,'at',now(),'reason','Resend: exact delivery verified'))
        WHERE order_id=${row.id}::uuid AND kind='final_image' AND version=${row.version} AND status IN ('sending','uncertain')`;
      if (changed.count !== 1) throw new Error('Delivery changed');
    }
    const saved = await tx`UPDATE orders SET final_image_sent_at=${row.accepted}::text::timestamptz, final_image_scheduled_at=NULL
      WHERE id=${row.id}::uuid AND final_image_sent_at IS NULL`;
    if (saved.count !== 1) throw new Error('Order changed');
    return true;
  }));
}

export async function recoverFinal(key = process.env.RESEND_API_KEY) {
  if (!key) throw new Error('Provider unavailable');
  const rows = await withFreshDatabaseClient(db => candidates(db,null));
  let repaired=0;
  for (const [index,row] of rows.entries()) {
    if (!matchesVersion(row)) continue;
    if (index) await new Promise(resolve => setTimeout(resolve, 550));
    if (await verifyFinalMessage(row,row.provider,row.accepted,key) && await confirm(row)) repaired++;
  }
  return { repaired, pending: rows.length-repaired };
}
