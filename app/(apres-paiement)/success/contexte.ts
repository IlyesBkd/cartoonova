import { cache } from "react";
import Stripe from "stripe";
import { cookies, headers } from "next/headers";
import { checkoutProofFromRequest, verifyCheckoutProof } from "@/lib/checkoutProof";
import { getOrderByPaymentId } from "@/lib/db";
import { finaliserCommande } from "@/lib/finaliserCommande";
import { getLangFromCountry, langueCommande, langueDemandee, type Lang } from "@/lib/email-i18n";
import { finaliserBonCadeau, type BonCadeau } from "@/lib/bonCadeau";
import { isSyntheticHeaders, isSyntheticStatus, marquerSynthetiquePayee, syntheticStripe } from "@/lib/syntheticOrder";

/* L'e-mail de confirmation, la notification Discord et la mesure de l'achat
   ont demenage dans `lib/finaliserCommande.ts` : le webhook Stripe fait
   exactement le meme travail, et deux copies d'une sequence de notifications
   divergent toujours. Cette page en reste un appelant parmi deux. */

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: "2026-02-25.clover",
});

/* Statuts Stripe qui disent « ce paiement n'a pas abouti ». `processing` n'en
   fait PAS partie : PayPal et Revolut Pay y passent avant de confirmer, et
   cette page le traitait comme un echec — le client qui venait de payer lisait
   « Paiement non finalise ». */
const STATUTS_ECHEC = new Set(["requires_payment_method", "requires_action", "requires_confirmation", "canceled"]);

type Issue =
  | { etat: "attente" }
  | { etat: "echec" }
  | { etat: "introuvable" }
  | { etat: "erreur" }
  | { etat: "succes"; order: NonNullable<Awaited<ReturnType<typeof getOrderByPaymentId>>> }
  | { etat: "bon"; bon: BonCadeau };

/** Ce que Stripe et la base disent de ce paiement. Aucun rendu ici : le
    rendu se fait hors du try/catch (regle react-hooks/error-boundaries). */
async function issueDuPaiement(paymentIntentId: string, proof: string, synthetic: boolean): Promise<Issue> {
  try {
    const client = synthetic ? syntheticStripe() : stripe;
    const paymentIntent = await client.paymentIntents.retrieve(paymentIntentId);
    if (!verifyCheckoutProof(paymentIntent, proof)) return { etat: "erreur" };

    /* Pas de finalisation en attente : elle partira du webhook Stripe a la
       confirmation. La page se relance d'elle-meme en attendant. */
    if (paymentIntent.status === "processing") return { etat: "attente" };
    if (STATUTS_ECHEC.has(paymentIntent.status)) return { etat: "echec" };
    if (paymentIntent.status !== "succeeded") {
      console.error("[SUCCESS PAGE] Statut Stripe inattendu:", paymentIntent.status, paymentIntentId);
      return { etat: "erreur" };
    }

    /* Un bon cadeau n'a pas de commande : on le cree (ou on retrouve celui
       que le webhook a deja cree) et on l'affiche. */
    if (paymentIntent.metadata?.type === "bon_cadeau") {
      return { etat: "bon", bon: await finaliserBonCadeau(paymentIntent) };
    }

    const order = await getOrderByPaymentId(paymentIntentId);
    if (!order) {
      console.error("[SUCCESS PAGE] ❌ Commande non trouvée pour PI:", paymentIntentId);
      return { etat: "introuvable" };
    }

    /* Finaliser — sauf si le webhook Stripe est deja passe.
       Aucune verification prealable du statut ici : elle serait fausse. Le
       webhook arrive a l'instant meme de la redirection, donc lire le statut
       puis decider laisserait passer les deux chemins. C'est la requete SQL
       atomique de `marquerPayee` qui tranche, a l'interieur de
       `finaliserCommande`.

       Le resultat de la finalisation n'est PAS transmis au navigateur, et
       c'est deliberé. Il l'etait avant, sous le nom `isNewConversion`, et il
       commandait la conversion Google Ads. Avec le webhook, c'est lui qui gagne
       le plus souvent la course — la page aurait recu `false` a presque chaque
       commande et n'aurait plus jamais declenche la conversion, sans erreur
       nulle part. La conversion doit partir des que le navigateur affiche une
       commande payee ; sa protection contre le double comptage lui est propre
       (sessionStorage indexe par PaymentIntent, plus la deduplication de
       Google sur `transaction_id`). */
    /* Controle quotidien : paiement de test sur commande synthetique
       uniquement, puis statut a part — ni PAID, ni e-mail, ni notification. */
    if (synthetic || isSyntheticStatus(order.status)) {
      if (!synthetic || !isSyntheticStatus(order.status) || paymentIntent.livemode) return { etat: "erreur" };
      await marquerSynthetiquePayee(order.id);
      return { etat: "succes", order };
    }

    await finaliserCommande(order, "page_succes");
    return { etat: "succes", order };
  } catch (error) {
    console.error("[SUCCESS PAGE] 💥 Erreur:", error);
    return { etat: "erreur" };
  }
}

// Un seul résultat par requête, partagé par la page et son document HTML.
export const lireSucces = cache(async (paymentIntentId?: string, langueUrl?: string) => {
  const jar = await cookies();
  const pays = jar.get("cartoonova_country")?.value;
  const visite = langueDemandee(langueUrl, jar.get("NEXT_LOCALE")?.value) ??
    (pays ? getLangFromCountry(pays) : null);

  let issue: Issue | { etat: "manquant" } | { etat: "sans-preuve" } = { etat: "manquant" };
  if (paymentIntentId) {
    const entetes = await headers();
    const proof = checkoutProofFromRequest({ headers: entetes }, paymentIntentId);
    issue = proof && /^[a-f0-9]{64}$/.test(proof)
      ? await issueDuPaiement(paymentIntentId, proof, isSyntheticHeaders(entetes))
      : { etat: "sans-preuve" };
  }

  const langue: Lang = visite ?? (
    issue.etat === "succes" ? langueCommande(issue.order) :
    issue.etat === "bon" ? issue.bon.lang : "en"
  );
  return { issue, langue };
});
