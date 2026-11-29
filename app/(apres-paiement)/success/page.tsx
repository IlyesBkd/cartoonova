import SuccessClient from "@/app/(apres-paiement)/success/SuccessClient";
import EtatPaiement from "./EtatPaiement";
import AttentePaiement from "@/app/(apres-paiement)/success/AttentePaiement";
import { orderTrackingToken } from "@/lib/emailToken";
import { attendDesPhotos } from "@/lib/orderPhotos";
import { pseudonymeMesure } from "@/lib/analyticsServeur";
import { bonCadeauTextes, successPage } from "@/lib/email-i18n";
import { formatMontant, lienImpression } from "@/lib/bonCadeau";
import { lireSucces } from "./contexte";

export default async function SuccessPage(props: {
  searchParams: Promise<{ payment_intent?: string | string[]; lang?: string | string[] }>;
}) {
  const { payment_intent, lang } = await props.searchParams;
  const paymentIntentId = typeof payment_intent === "string" ? payment_intent : undefined;
  const { issue, langue } = await lireSucces(paymentIntentId, typeof lang === "string" ? lang : undefined);
  const t = successPage[langue];
  const boutique = { href: `/${langue}`, libelle: t.retry };

  switch (issue.etat) {
    case "manquant":
      return <EtatPaiement titre={t.missingTitle} texte={t.missingBody} action={boutique} />;
    case "sans-preuve":
      return <EtatPaiement titre={t.errorTitle} texte={t.errorBody} action={boutique} />;
    case "succes":
      return (
        <SuccessClient
          order={issue.order}
          /* Meme pseudonyme que l'achat mesure par le serveur : relie la
             navigation qui a precede a la commande dans PostHog. */
          analyticsId={pseudonymeMesure(issue.order.customer_email) ?? undefined}
          lang={langue}
          trackingUrl={`/suivi/${orderTrackingToken(issue.order.id)}`}
          /* Commande payee sans photo : le depot devient la premiere action.
             Le jeton est signe ici, cote serveur, comme celui du suivi. */
          depotUrl={
            attendDesPhotos(issue.order.photo_urls)
              ? `/depot/${orderTrackingToken(issue.order.id)}`
              : undefined
          }
        />
      );
    case "bon": {
      const tb = bonCadeauTextes[langue];
      return (
        <EtatPaiement
          titre={tb.succesTitre}
          texte={tb.succesTexte}
          action={{ href: lienImpression(issue.bon.code), libelle: tb.imprimer }}
        >
          <div className="bon-code">
            <small>{tb.code} · {formatMontant(issue.bon.montant, issue.bon.devise, langue)}</small>
            <b>{issue.bon.code}</b>
          </div>
        </EtatPaiement>
      );
    }
    case "attente":
      return (
        <EtatPaiement titre={t.processingTitle} texte={t.processingBody}>
          <AttentePaiement lent={t.processingSlow} />
        </EtatPaiement>
      );
    case "echec":
      return <EtatPaiement titre={t.failedTitle} texte={t.failedBody} action={boutique} />;
    case "introuvable":
      return (
        <EtatPaiement
          titre={t.notFoundTitle}
          texte={t.notFoundBody}
          reference={paymentIntentId}
          libelleReference={t.reference}
        />
      );
    case "erreur":
      return (
        <EtatPaiement
          titre={t.errorTitle}
          texte={t.errorBody}
          reference={paymentIntentId}
          libelleReference={t.reference}
        />
      );
  }
}
