import { sql } from "./db";

/**
 * Espacement des relances commerciales (29 decembre 2026).
 *
 * Chaque relance a son propre marqueur « deja envoyee », mais aucune ne
 * regardait les autres : un client du numerique pouvait recevoir la demande
 * d'avis et l'offre de poster le meme matin. Apres un arret du cron, tout le
 * retard serait aussi parti d'un coup.
 *
 * Deux limites, relues dans les marqueurs existants (aucune migration) :
 *   - une relance commerciale par adresse tous les ESPACEMENT_JOURS ;
 *   - MAX_PAR_PASSAGE relances par passage, toutes campagnes confondues.
 *
 * Une relance ecartee n'est pas marquee : elle repasse le lendemain. Les
 * e-mails que le client attend (portrait, photos manquantes) n'y passent pas.
 */
export const ESPACEMENT_JOURS = 5;
export const MAX_PAR_PASSAGE = 5;

export interface Espacement {
  autorise(email: string): boolean;
  noter(email: string): void;
}

const cle = (email: string) => email.trim().toLowerCase();

export async function ouvrirEspacement(): Promise<Espacement> {
  const rows = await sql`
    SELECT DISTINCT lower(trim(email)) AS email
    FROM (
      SELECT customer_email AS email,
             GREATEST(review_request_sent_at, review_reminder_sent_at, reorder_email_sent_at,
                      abandoned_email_sent_at, print_upsell_sent_at) AS envoye_le
      FROM orders
      UNION ALL
      SELECT email, reminded_at FROM checkout_leads
      UNION ALL
      SELECT email, welcome_last_sent_at FROM newsletter_subscribers
    ) envois
    WHERE email IS NOT NULL
      AND envoye_le > NOW() - (${ESPACEMENT_JOURS} * INTERVAL '1 day')
  `;
  const recents = new Set((rows as unknown as { email: string }[]).map((r) => r.email));
  let restantes = MAX_PAR_PASSAGE;
  return {
    autorise: (email) => restantes > 0 && !recents.has(cle(email)),
    noter: (email) => {
      restantes--;
      recents.add(cle(email));
    },
  };
}

/** Si l'historique est illisible, aucune relance commerciale ne part. */
export const espacementFerme: Espacement = { autorise: () => false, noter: () => {} };
