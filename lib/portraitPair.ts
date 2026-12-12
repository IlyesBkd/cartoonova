import { withFreshDatabaseClient, type DbOrder } from './db';

/** Compare-and-swap the whole pair. The companion never becomes a print source. */
export async function savePortraitPair(order: DbOrder, first: string, second: string) {
  return withFreshDatabaseClient(async db => {
    const [saved] = await db`UPDATE orders SET
      final_image_url=${first}, second_image_url=${second}, final_image_scheduled_at=NULL,
      poster_confirmation_token=CASE WHEN final_image_url=${first} THEN poster_confirmation_token END,
      poster_confirmation_sent_at=CASE WHEN final_image_url=${first} THEN poster_confirmation_sent_at END,
      poster_confirmation_status=CASE WHEN final_image_url=${first} THEN poster_confirmation_status END,
      poster_confirmation_responded_at=CASE WHEN final_image_url=${first} THEN poster_confirmation_responded_at END,
      poster_confirmation_image_url=CASE WHEN final_image_url=${first} THEN poster_confirmation_image_url END,
      poster_confirmation_email=CASE WHEN final_image_url=${first} THEN poster_confirmation_email END,
      poster_confirmation_message_id=CASE WHEN final_image_url=${first} THEN poster_confirmation_message_id END
      WHERE id=${order.id}::uuid AND paid_at IS NOT NULL AND customer_email=${order.customer_email}
      AND options IS NOT DISTINCT FROM ${JSON.stringify(order.options)}::text::jsonb
      AND final_image_url IS NOT DISTINCT FROM ${order.final_image_url}
      AND second_image_url IS NOT DISTINCT FROM ${order.second_image_url ?? null}
      AND (final_image_url IS DISTINCT FROM ${first} OR second_image_url IS DISTINCT FROM ${second})
      AND (final_image_url=${first} OR (fournisseur_ref IS NULL AND expedie_le IS NULL))
      AND NOT EXISTS(SELECT 1 FROM order_delivery_effects e WHERE e.order_id=orders.id AND e.kind='final_image' AND e.status IN ('sending','uncertain'))
      RETURNING id`;
    return Boolean(saved);
  });
}
