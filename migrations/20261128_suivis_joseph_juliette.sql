-- 28/11/2026 : les suivis de Joseph (e9680471) et de Juliette (0115668c) étaient croisés.
-- Mails Optimalprint : la commande 38156798 (toile 8×12 in, livrée à Westfield, États-Unis, 16,99 USD)
-- est celle de Joseph, expédiée le 11/09 avec le suivi USPS 9234690417972100879541. La commande
-- 38378917 (poster encadré 30×45, livrée à Édimbourg, 26,49 GBP) est celle de Juliette, expédiée le
-- 05/10 avec le suivi Evri H03GBA0020464880. La fiche de Joseph portait celle de Juliette, et la
-- réf de Juliette (38374422) ne figure dans aucun mail. Rejouable, gardé pour une base neuve.
DO $$
DECLARE
  cols text[] := ARRAY(SELECT column_name::text FROM information_schema.columns
                        WHERE table_schema = current_schema() AND table_name = 'orders');
BEGIN
  IF cols @> ARRAY['fournisseur_ref','suivi_transporteur','suivi_url','expedie_le','cout','cout_note'] THEN
    EXECUTE $q$
      UPDATE orders SET fournisseur_ref = '38156798', suivi_transporteur = 'USPS',
             suivi_url = 'https://tools.usps.com/go/TrackConfirmAction?tLabels=9234690417972100879541',
             expedie_le = COALESCE(expedie_le, '2026-09-11T05:10:00+00:00'),
             cout = 15.73,
             cout_note = '[impression+port confirmé] Optimalprint 38156798 : 16,99 USD, livraison offerte'
       WHERE id = 'e9680471-4754-497b-b022-d9cbcc4c73a6'::uuid AND fournisseur_ref = '38378917' $q$;
    EXECUTE $q$
      UPDATE orders SET fournisseur_ref = '38378917', suivi_transporteur = 'Evri',
             suivi_url = 'https://www.evri.com/track/parcel/H03GBA0020464880/details',
             expedie_le = COALESCE(expedie_le, '2026-10-05T11:00:00+00:00')
       WHERE id = '0115668c-ab58-4e7a-8b34-6a25f854ba0e'::uuid AND fournisseur_ref = '38374422' $q$;
  END IF;
END $$;
