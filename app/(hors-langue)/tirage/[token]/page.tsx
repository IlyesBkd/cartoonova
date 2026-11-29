import type { Metadata } from "next";
import { getOrderById } from "@/lib/db";
import { parseOrderTrackingToken } from "@/lib/emailToken";
import { langueCommande } from "@/lib/email-i18n";
import { storageDisplayUrl } from "@/lib/storageDisplay";
import { formatMontant } from "@/lib/bonCadeau";
import { COUNTRIES } from "@/lib/countries";
import { TEXTES_TIRAGE, commandeTirable, devisTirage } from "@/lib/tirage";
import TirageClient from "./TirageClient";

/**
 * Commander le poster d'un portrait deja livre en numerique.
 *
 * On y arrive par le bouton du mail de livraison. Le jeton est celui de la
 * page de suivi (identifiant + signature HMAC, `lib/emailToken.ts`).
 */

export const metadata: Metadata = { robots: { index: false, follow: false } };

/* Pays refuses par Stripe comme destination (voir CheckoutModal). */
const PAYS_HORS_STRIPE = new Set(["CU", "VI", "MP", "AS"]);

export default async function TiragePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const orderId = parseOrderTrackingToken(token);
  const order = orderId ? await getOrderById(orderId) : null;
  const lang = order ? langueCommande(order) : "fr";
  const t = TEXTES_TIRAGE[lang];

  if (!commandeTirable(order)) {
    return (
      <main className="suivi">
        <div className="suivi__carte suivi__carte--vide">
          <p>{t.ferme}</p>
        </div>
      </main>
    );
  }

  const devis = await devisTirage(order);
  const f = (n: number) => formatMontant(n, devis.devise, lang);

  return (
    <div className="min-h-screen bg-gradient-to-br from-yellow-400 to-yellow-300 flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <div className="bg-white rounded-2xl p-6 space-y-4">
          <div className="text-center">
            <h1 className="text-xl font-black text-black uppercase">{t.titre}</h1>
            <p className="text-sm text-black/70 mt-2">{t.intro}</p>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={storageDisplayUrl(order.final_image_url!, { token })}
            alt=""
            className="w-full rounded-lg border border-gray-200"
          />
          <p className="text-center text-sm font-bold text-black">{t.ligne(f(devis.poster), f(devis.port))}</p>
          <TirageClient
            token={token}
            lang={lang}
            montantCentimes={Math.round(devis.total * 100)}
            devise={devis.devise}
            pays={COUNTRIES.map((c) => c.code).filter((c) => !PAYS_HORS_STRIPE.has(c))}
            textes={{ adresse: t.adresse, payer: t.payer(f(devis.total)), envoi: t.envoi, erreur: t.erreur }}
          />
        </div>
      </div>
    </div>
  );
}
