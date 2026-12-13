import type { DbOrder } from "./db";

/** Authorization follows persisted business milestones, not editable admin labels.
 * paid_at is the payment receipt. The preview invitation ends the reference-photo
 * phase; delivery/dispatch end preview editing. See tests/ten-cards-client-report.md.
 */
export type ClientOrderState = Pick<DbOrder,
  "paid_at" | "poster_confirmation_sent_at" | "final_image_sent_at" | "expedie_le"
> & Partial<Pick<DbOrder, "poster_confirmation_token" | "final_image_url" |
  "poster_confirmation_image_url" | "poster_confirmation_email" | "customer_email" | "poster_confirmation_message_id" |
  "poster_confirmation_status" | "poster_confirmation_responded_at">>;

export type PreviewEvidence = {
  paid_at?: unknown; customer_email?: string | null; final_image_url?: string | null;
  poster_confirmation_status?: string | null; poster_confirmation_token?: string | null;
  poster_confirmation_message_id?: string | null; poster_confirmation_email?: string | null;
  poster_confirmation_image_url?: string | null; poster_confirmation_sent_at?: string | Date | null;
  poster_confirmation_responded_at?: string | Date | null;
};

/** A timestamp alone also exists on legacy failed attempts. */
export function hasSentPreview(order: PreviewEvidence): boolean {
  return Boolean(order.paid_at && order.poster_confirmation_sent_at &&
    Number.isFinite(new Date(order.poster_confirmation_sent_at).getTime()) && order.poster_confirmation_message_id?.trim() &&
    order.poster_confirmation_token && !order.poster_confirmation_token.startsWith("pending:") &&
    order.final_image_url && order.poster_confirmation_image_url === order.final_image_url &&
    order.customer_email && order.poster_confirmation_email === order.customer_email);
}

export function hasValidApproval(order: PreviewEvidence): boolean {
  return Boolean(order.poster_confirmation_status === "confirmed" && hasSentPreview(order) &&
    order.poster_confirmation_sent_at && order.poster_confirmation_responded_at &&
    new Date(order.poster_confirmation_responded_at) >= new Date(order.poster_confirmation_sent_at));
}

export function canRespondToPreview(order: ClientOrderState | null | undefined): boolean {
  return Boolean(order && (order.poster_confirmation_status === "confirmed" ? hasValidApproval(order) : hasSentPreview(order)) &&
    !order.final_image_sent_at && !order.expedie_le);
}

/** Existing lifecycle uses GREATEST(final_image_sent_at, expedie_le) for reviews.
 * There is no carrier-delivered milestone: dispatch is the physical proxy. */
export function canReviewOrder(order: ClientOrderState | null | undefined): boolean {
  return Boolean(order?.paid_at && (order.final_image_sent_at || order.expedie_le));
}

export function canDepositPhotos(order: ClientOrderState | null | undefined): boolean {
  return Boolean(order?.paid_at && !order.poster_confirmation_sent_at &&
    !order.final_image_sent_at && !order.expedie_le);
}
