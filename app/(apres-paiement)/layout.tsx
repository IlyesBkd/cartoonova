import { headers } from "next/headers";
import DocumentHorsLangue, { metadataHorsLangue } from "@/components/DocumentHorsLangue";
import { langueCommande } from "@/lib/email-i18n";
import { ENTETE_PAGE_APRES_PAIEMENT } from "@/lib/pageApresPaiement";
import { lireCommandeSignee } from "./commande";
import { lireSucces } from "./success/contexte";
import "../globals.css";

export const metadata = metadataHorsLangue;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const entetes = await headers();
  const params = new URLSearchParams(entetes.get(ENTETE_PAGE_APRES_PAIEMENT) ?? "");
  const page = params.get("page");
  let langue = "fr";

  if (page === "success") {
    ({ langue } = await lireSucces(params.get("payment_intent") ?? undefined, params.get("lang") ?? undefined));
  } else {
    const token = params.get("token");
    const order = token ? await lireCommandeSignee(token) : null;
    if (order && (page === "depot" || (page === "suivi" && order.paid_at))) langue = langueCommande(order);
  }

  return <DocumentHorsLangue langue={langue}>{children}</DocumentHorsLangue>;
}
