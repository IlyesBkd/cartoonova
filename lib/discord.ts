import { randomUUID } from "node:crypto";
import { diagnosticErreur, texteMesure } from "@/lib/confidentialiteMesure";

import { texteCommandeTelegram, type EvenementCommande } from "./notificationCommandeTelegram";

export interface ChampDiscord {
  name: string;
  value: string;
  inline?: boolean;
}

export interface MessageDiscord {
  titre: string;
  /** Entier decimal, pas hexadecimal — c'est ce qu'attend l'API Discord. */
  couleur: number;
  champs: ChampDiscord[];
  piedDePage?: string;
}

/** Jaune Cartoonova, pour les evenements normaux. */
export const COULEUR_SOLEIL = 16776960;
/** Rouge, pour ce qui demande une action immediate. */
export const COULEUR_ALERTE = 15158332;
/** Orange, pour ce qui merite un oeil sans etre urgent. */
export const COULEUR_ATTENTION = 16750848;

// Les alertes génériques ne reprennent jamais les champs ou titres libres de Discord.
const sujetsTelegram = { commandes: 28206, reglages: 28210, general: 28204 } as const;
const titresCommandes = new Set([
  ...["", "⚡ EXPRESS 24H — "].flatMap(prefix => [
    prefix + "🎉 NOUVELLE COMMANDE REÇUE !", prefix + "🎉 NOUVELLE COMMANDE — ❓ LE CLIENT POSE UNE QUESTION",
  ]),
  "📸 PHOTOS REÇUES — la commande peut partir en dessin", "📋 À FAIRE SUR LES COMMANDES",
  "⏳ COMMANDE BLOQUÉE — photos jamais envoyées", "🚨 PAIEMENT SANS COMMANDE",
  "↩️ Remboursement partiel", "↩️ Remboursement", "⚠️ CONTESTATION BANCAIRE — À TRAITER",
  "📭 E-mail refusé : le client ne l'a pas reçu", "🚫 E-mail signalé comme spam", "⏳ E-mail retardé",
  "🎁 BON CADEAU VENDU", "🎁 BON OFFERT",
  "✅ Client a confirmé son portrait !", "✏️ Client demande une modification",
  "🔄 Client a modifié sa réponse : portrait confirmé", "🔄 Client a modifié sa réponse : modification demandée",
  "⭐ Avis a traiter", "⭐ Avis en attente de moderation",
]);

const titresReglages = new Set(["⚠️ Vigie Cartoonova", "✅ Vigie Cartoonova — hebdo", "Veille des taches — tout tourne"]);

function classerTelegram(titre: string) {
  if (titresCommandes.has(titre)) return { libelle: titre, sujet: sujetsTelegram.commandes };
  if (titresReglages.has(titre)) return { libelle: titre, sujet: sujetsTelegram.reglages };
  if (titre.startsWith("⚠️ Panne : ")) return { libelle: "⚠️ Panne serveur", sujet: sujetsTelegram.reglages };
  if (/^⏰ \d+ RETOUCHE\(S\) SANS RÉPONSE DEPUIS PLUS DE \d+ H$/.test(titre))
    return { libelle: "⏰ Retouches sans réponse", sujet: sujetsTelegram.commandes };
  if (/^Veille des taches — \d+ tache\(s\) en defaut$/.test(titre))
    return { libelle: "Veille des tâches : anomalie", sujet: sujetsTelegram.reglages };
  return { libelle: "Notification Cartoonova", sujet: sujetsTelegram.general };
}

export type PhotoPrivee = (token: string, chat: string, sujet: number) => Promise<void>;

async function notifierTelegram(titre: string, reference?: string, commande?: EvenementCommande, photo?: PhotoPrivee): Promise<void> {
  const token = process.env.CARTOONOVA_NOTIFY_TELEGRAM_TOKEN;
  const chat = process.env.CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID;
  if (!token || chat !== "5303154438") return;
  try {
    if (photo) {
      await photo(token, chat, sujetsTelegram.commandes);
      return; // No second text alert, including after an uncertain photo delivery.
    }
    const { libelle, sujet } = classerTelegram(titre);
    const ref = reference?.match(/^#?([a-f0-9]{8})$/i)?.[1];
    const text = ref && commande ? await texteCommandeTelegram(commande, ref) : ref ? `${libelle} · #${ref}` : libelle;
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(2000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, message_thread_id: commande ? sujetsTelegram.commandes : sujet, ...(commande ? { link_preview_options: { is_disabled: true } } : {}) }),
    });
    if (!response.ok) console.warn("[telegram] notification refusée", response.status);
  } catch {
    // L'erreur réseau peut contenir l'URL avec le jeton du bot.
    console.warn(photo ? "[telegram] fiche impression non confirmée" : "[telegram] notification impossible");
  }
}

interface EmbedDiscord {
  title: string;
  color: number;
  description?: string;
  fields?: ChampDiscord[];
  footer?: { text: string };
}

/** Les trois routes historiques fournissent leur embed Discord déjà formaté. */
type Notification = (MessageDiscord | { embed: EmbedDiscord; reference?: string }) & { eventKey?:string; committedTelegramKey?:string; retouchHandledByRelay?:boolean; commandeTelegram?: EvenementCommande; photoPrivee?: PhotoPrivee };

async function deliverTelegram(message:Notification,titre:string,ref?:string) {
  if (message.retouchHandledByRelay) return;
  if(process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX!=="1") return notifierTelegram(titre,ref,message.commandeTelegram,message.photoPrivee);
  const {enqueue,drainOne}=await import("./siteTelegramSender");
  if(message.committedTelegramKey){await drainOne(message.committedTelegramKey);return;}
  // Order events are inserted by the winning business transaction, never regenerate one here.
  if(message.commandeTelegram || message.photoPrivee) throw Error("missing committed event key");
  const {libelle,sujet}=classerTelegram(titre), reference=ref?.match(/^#?([a-f0-9]{8})$/i)?.[1];
  const key=message.eventKey ?? `operation:${randomUUID()}`;
  await enqueue(key,{method:"sendMessage",topic:sujet,text:reference?`${libelle} · #${reference}`:libelle});
  await drainOne(key).catch(()=>console.error("[site-telegram] first drain failed; durable row retained"));
}

export async function alerteDiscord(message: Notification): Promise<void> {
  let admissionFailed=false;
  try {
    const embed = "embed" in message ? message.embed : {
      title: texteMesure(message.titre),
      color: message.couleur,
      fields: message.champs
        .filter(champ => !/email|e-mail|photo|token|jeton|secret|adresse/i.test(champ.name))
        .map(champ => ({ ...champ, name: texteMesure(champ.name), value: texteMesure(champ.value) })),
      footer: { text: texteMesure(message.piedDePage ?? "Cartoonova") },
    };
    const ref = "embed" in message ? message.reference : message.champs.find(c =>
      ["📦 Numéro", "📦 Commande", "Commande"].includes(c.name))?.value;
    const titre = "embed" in message ? message.embed.title : message.titre;
    const [telegram, discord] = await Promise.allSettled([deliverTelegram(message,titre,ref), envoyerDiscord(embed)]);
    if(telegram.status==="rejected") {
      admissionFailed=!message.committedTelegramKey;
      console.error(admissionFailed ? "[site-telegram] producer admission failed" : "[site-telegram] committed row needs drain");
    }
    if (discord.status === "rejected") throw discord.reason;
  } catch (erreur) {
    console.error("[discord] notification impossible:", diagnosticErreur(erreur));
  }
  if(admissionFailed) throw Error("Site Telegram intent not persisted");
}

async function envoyerDiscord(embed: EmbedDiscord): Promise<void> {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ embeds: [{ ...embed, timestamp: new Date().toISOString() }] }),
  });
}
