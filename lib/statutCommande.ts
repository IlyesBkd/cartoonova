import { estPhysique } from "./supportCommande";
import { attendDesPhotos } from "./orderPhotos";
import type { DbOrder, SupportMessage, SupportReply } from "./db";
import { hasSentPreview, hasValidApproval, type PreviewEvidence } from "./clientOrderPolicy";

/* Statut de suivi d'une commande, tel que le tableau de bord l'affiche.

   Il se changeait a la main avec quatre boutons, et n'etait donc jamais a
   jour : une commande livree depuis deux semaines restait « PAID ». Or tout
   ce qu'il resume est deja en base — l'apercu envoye, la reponse du client,
   le fichier parti, le colis remis. Le statut se deduit donc de ces faits, au
   meme titre que l'etape de la page de suivi (lib/etapesSuivi.ts).

   L'admin peut encore le forcer (`statut_force`), pour ce que la base ne voit
   pas : une commande reglee par telephone, un remboursement.

   Pur et sans acces base, pour etre appele cote navigateur. */

export const STATUTS_COMMANDE = {
  non_payee: { label: "Non payée", color: "bg-gray-100 text-gray-600 border-gray-300" },
  a_traiter: { label: "À traiter", color: "bg-red-100 text-red-800 border-red-300" },
  photos: { label: "Photos manquantes", color: "bg-orange-100 text-orange-800 border-orange-300" },
  retouche: { label: "Retouche à faire", color: "bg-red-100 text-red-800 border-red-300" },
  attente_client: { label: "Attente du client", color: "bg-sky-100 text-sky-800 border-sky-300" },
  a_verifier: { label: "Portrait à vérifier", color: "bg-amber-100 text-amber-800 border-amber-300" },
  verification_envoi: { label: "Envoi à vérifier", color: "bg-orange-100 text-orange-800 border-orange-300" },
  new: { label: "À dessiner", color: "bg-blue-100 text-blue-800 border-blue-300" },
  a_envoyer: { label: "À envoyer", color: "bg-yellow-100 text-yellow-800 border-yellow-300" },
  envoi_programme: { label: "Envoi programmé", color: "bg-yellow-100 text-yellow-800 border-yellow-300" },
  commandee: { label: "Commandée chez l’imprimeur", color: "bg-violet-100 text-violet-800 border-violet-300" },
  suivi: { label: "Suivi à vérifier", color: "bg-amber-100 text-amber-800 border-amber-300" },
  a_imprimer: { label: "À imprimer", color: "bg-yellow-100 text-yellow-800 border-yellow-300" },
  completed: { label: "Terminée", color: "bg-green-100 text-green-800 border-green-300" },
  /* Posee a la main ou par le webhook Stripe sur un remboursement total. */
  rembourse: { label: "Remboursée", color: "bg-stone-100 text-stone-700 border-stone-400" },
  shipped: { label: "Expédiée", color: "bg-purple-100 text-purple-800 border-purple-300" },
} as const;

export type StatutCommande = keyof typeof STATUTS_COMMANDE;

export function estStatutCommande(valeur: unknown): valeur is StatutCommande {
  return typeof valeur === "string" && Object.prototype.hasOwnProperty.call(STATUTS_COMMANDE, valeur);
}

export type PreuveLivraison = {state: "delivered" | "review"; at: string; portrait: string};

type CommandeStatut = Pick<
  DbOrder,
  | "status"
  | "paid_at"
  | "options"
  | "photo_urls"
  | "poster_confirmation_sent_at"
  | "poster_confirmation_status"
  | "poster_confirmation_responded_at"
  | "final_image_sent_at"
  | "final_image_scheduled_at"
  | "expedie_le"
> & Partial<Pick<DbOrder, "id" | "fournisseur_ref" | "suivi_url" | "shipping_details" | "cout_note" | "expedition_email_envoye_le" | "second_image_url">> & PreviewEvidence & { statut_force?: string | null; retouches?: DbOrder['retouches'] };

/* Les anciennes lignes ont `photo_urls` en JSON double-encode : la colonne
   revient alors sous forme de chaine, que `attendDesPhotos` lirait comme
   « aucune photo ». */
function listePhotos(brut: unknown): unknown {
  if (typeof brut !== "string") return brut;
  try {
    return JSON.parse(brut);
  } catch {
    return brut;
  }
}

/** Une pièce jointe seule peut être une facture. Ne jamais citer un ancien mail. */
export function apercuSupport(order: DbOrder, replies: SupportReply[]): string | undefined {
  let latest: string | undefined;
  for (const reply of replies) {
    if (reply.order_id !== order.id || !reply.provider_id?.trim() || !reply.attachments?.length ||
        !order.customer_email || reply.to_email?.trim().toLowerCase() !== order.customer_email.trim().toLowerCase() ||
        !(Date.parse(reply.sent_at) >= Date.parse(order.paid_at ?? "")) || Date.parse(reply.sent_at) > Date.now()) continue;
    const body = (reply.body_text || "").split(/^\s*(?:>|On .+ wrote:|Le .+ a écrit\s*:)/im)[0];
    const refs = body.match(/#[a-f0-9]{8}\b/gi) ?? [];
    if (refs.some(ref => ref.slice(1).toLowerCase() !== order.id.slice(0,8).toLowerCase())) continue;
    if (!/(?:attached (?:is|you.ll find)|here(?: is|.s)|please find|voici|ci-joint|vous trouverez)[^.!?\n]{0,70}\b(?:preview|aperçu|maquette)\b/iu.test(body)) continue;
    if (!latest || Date.parse(reply.sent_at) > Date.parse(latest)) latest = reply.sent_at;
  }
  return latest;
}

/** Les remerciements restent dans le fil ; aucun message n’est marqué lu. */
export function savEnAttente(message: SupportMessage, customerName?: string | null): boolean {
  if (message.category === "spam" || message.category === "notification" || message.read_at || message.replies?.length) return false;
  const lines = (message.body_text ?? "").split(/\r?\n/).map(line=>line.trim())
    .filter(line=>line && !/^(?:>|On .+ wrote:|Le .+ a écrit\s*:)/i.test(line));
  const key = (s: string) => s.toLowerCase().replace(/[^\p{L}]/gu, "");
  const signature = lines.at(-1) || "";
  if (lines.length > 1 && /^[\p{L} '-]+$/u.test(signature) && key(signature) &&
      [customerName, message.from_email?.split("@")[0]].some(name=>name && key(name) === key(signature))) lines.pop();
  const text = lines.join(" ").toLowerCase().replace(/[:;]-?\)|[!. ,♥❤😊🙏👍😍]+/gu," ").trim();
  return !/^(?:(?:i )?love it |j’adore |j'adore |perfect |parfait )?(?:thank you(?: so much)?|thanks(?: a lot)?|merci(?: beaucoup)?|gracias|danke|grazie)$/.test(text);
}

export function imprimeur(order: Pick<DbOrder,"cout_note">) {
  if (/\bluma\s*prints?\b/i.test(order.cout_note ?? "")) return "Lumaprints";
  if (/\boptimal\s*print\b/i.test(order.cout_note ?? "")) return "Optimalprint";
  return "Imprimeur";
}

/** Le SAV est un indicateur indépendant, jamais un statut de fabrication. */
export function statutCommande(
  order: CommandeStatut,
  contexte: {messageNonLuLe?: string | null; apercuSav?: string; livraison?: PreuveLivraison; historiqueIncomplet?: boolean} = {}
): StatutCommande {
  if (estStatutCommande(order.statut_force)) return order.statut_force;

  /* `paid_at` fait foi. Les commandes saisies a la main sans paiement Stripe
     n'en ont pas, mais ont quitte PENDING : on les tient pour payees. */
  if (!order.paid_at && order.status === "PENDING") return "non_payee";

  const sentAt = hasSentPreview(order) ? order.poster_confirmation_sent_at : null;
  const lastDelivery = Math.max(0,...[order.final_image_sent_at,sentAt,order.expedie_le]
    .map(date=>Date.parse(date ?? '') || 0));
  if (order.retouches?.some(r=>r.supportChannel && !r.supportDelivered && Date.parse(r.demandeeLe)>lastDelivery)) return 'retouche';

  /* Commandes closes a la main avant que le statut ne se calcule : certaines
     ont ete expediees avant que `expedie_le` n'existe, et se retrouveraient
     « A imprimer ». Ces valeurs ne sont plus jamais ecrites, la regle ne
     concerne donc que l'historique. */
  if (order.status === "shipped") return "shipped";
  if (order.status === "completed") return "completed";

  /* La retouche est faite quand quelque chose est reparti depuis la demande.
     Un nouvel apercu remet deja le statut a zero ; le fichier final ou le colis
     envoyes directement, eux, ne touchent pas a ce champ. */
  if (order.poster_confirmation_status === "changes_requested") {
    const demandee = Date.parse(order.poster_confirmation_responded_at ?? "") || 0;
    const repartiDepuis = [order.final_image_sent_at, order.expedie_le].some(
      (d) => d && Date.parse(d) > demandee
    );
    if (!repartiDepuis) return "retouche";
  }

  const valide = hasValidApproval(order);

  const options = typeof order.options === "string" ? listePhotos(order.options) as DbOrder["options"] : order.options;
  const physique = estPhysique(options);
  if (physique) {
    if (order.expedie_le) return "shipped";
    if (order.suivi_url?.trim() || order.shipping_details?.tracking?.length || order.expedition_email_envoye_le) return "suivi";
    if (order.fournisseur_ref?.trim()) return "commandee";
  }
  // Un aperçu SAV ne vaut jamais accord d’impression ni livraison finale.
  if (contexte.apercuSav && !order.final_image_url && !order.final_image_sent_at && !order.final_image_scheduled_at) return "attente_client";
  if (attendDesPhotos(listePhotos(order.photo_urls)) && !order.final_image_url && !order.final_image_sent_at) return "photos";
  if (physique) {
    if (valide) return "a_imprimer";
    if (sentAt && !order.poster_confirmation_status) return "attente_client";
    return order.final_image_url ? "a_verifier" : "new";
  }

  // Le fichier parti clot la commande, meme si le client n'a jamais clique.
  if (order.final_image_sent_at) return "completed";
  const preuve = contexte.livraison;
  if (preuve && order.final_image_url) {
    if (preuve.state !== "delivered" || preuve.portrait !== order.final_image_url ||
        !(Date.parse(preuve.at) >= Date.parse(order.paid_at ?? "")) || Date.parse(preuve.at) > Date.now() ||
        order.second_image_url || order.final_image_scheduled_at) return "verification_envoi";
    return "completed";
  }
  if (order.final_image_scheduled_at) return "envoi_programme";
  if (order.final_image_url && contexte.historiqueIncomplet && !options?.extraDecor && order.second_image_url == null) return "verification_envoi";
  if (valide) return "a_envoyer";
  if (contexte.apercuSav) return "attente_client";
  if (sentAt && !order.poster_confirmation_status) return "attente_client";
  return order.final_image_url ? "a_verifier" : "new";
}
