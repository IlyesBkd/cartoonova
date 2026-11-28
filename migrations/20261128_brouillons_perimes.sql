-- 28/11/2026 : 14 brouillons de réponse jamais approuvés ni envoyés, devenus périmés (clients déjà
-- répondus autrement, essais, Tiffany remboursée, Alessandra : 1er brouillon remplacé par celui envoyé,
-- relance à l'adresse de Kerly à ne plus envoyer). Demandé par Ilyes. Mêmes garde-fous que la purge
-- prévue par lib/supportPreparedRetention.ts : rien d'approuvé, d'envoyé ni de lié à un envoi.
-- Les pièces jointes préparées partent avec (ON DELETE CASCADE). Rejouable.
DO $$
BEGIN
  IF to_regclass('support_prepared_replies') IS NOT NULL THEN
    DELETE FROM support_prepared_replies
     WHERE id = ANY (ARRAY['6d65215f-6cdd-405f-bc9d-46e8cd46f2e5','fbfda561-389a-43da-8065-d950da76c682','9696a21a-9c54-45d6-b2ab-493e36e0013e',
                  'b8cfb21d-3adc-4820-9443-1dfcf7435076','bf2af111-affd-4f02-a0b1-fc03d1cbb16b','508b60ba-d8fc-4f58-bc7b-21600d4981a0',
                  '3d978273-7153-46c4-8a45-7e578158018d','1ae0f9df-dce9-4f46-89f4-e5aca4db88b2','559cddb5-fdb2-4a59-a918-5048d763eabf',
                  '107551bf-e368-485e-9edd-4cf336db68d2','a252049c-4fa6-4129-b1e2-4a8aaddb3961','6e8b5141-574f-4600-8bc8-3fa72e79f801',
                  '0e810032-752a-4098-80e3-32f0325e2614','cf5c069e-9623-4576-b8bf-5d83c89082bb']::uuid[])
       AND status = 'prepared' AND approved_at IS NULL AND provider_id IS NULL AND provider_sent_at IS NULL
       AND resolved_at IS NULL AND reply_id IS NULL AND prior_outbound_id IS NULL;
  END IF;
END $$;
