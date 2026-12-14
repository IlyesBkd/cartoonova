import { refuserSiPasAdmin } from '@/lib/adminAuth';
import { withFreshDatabaseClient } from '@/lib/db';
import { deliveryEvidence, type EvidenceRow } from '@/lib/adminDeliveryEvidence';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const refusal = await refuserSiPasAdmin(req);
  if (refusal) {
    refusal.headers.set('Cache-Control', 'no-store');
    return refusal;
  }
  const headers = { 'Cache-Control': 'private, no-store' };
  try {
    // One snapshot, no schema bootstrap and no DB connection held during Resend reads.
    const rows = await withFreshDatabaseClient(async db => db<EvidenceRow[]>`
      SELECT o.id, o.customer_email, o.options, o.paid_at, o.final_image_url,
             o.second_image_url, e.status AS effect, e.updated_at, e.email_id,
             e.artifacts->'deliveryHistory' AS history
        FROM orders o LEFT JOIN order_delivery_effects e
          ON e.order_id = o.id AND e.kind = 'final_image' AND e.status <> 'preparing'
       WHERE o.paid_at IS NOT NULL AND o.final_image_url IS NOT NULL
         AND o.final_image_sent_at IS NULL
       ORDER BY o.id, e.updated_at DESC`);
    return Response.json(await deliveryEvidence(rows), { headers });
  } catch {
    return Response.json({ evidence: {}, complete: false }, { headers, status: 503 });
  }
}
