import { TELEGRAM_ACTIF } from "./telegram";
import { createHash } from "node:crypto";
import sharp from "sharp";
import type { DbOrder } from "./db";
import type { PhotoPrivee } from "./discord";
import { downloadFinalImage } from "./finalImage";
import { canRespondToPreview } from "./clientOrderPolicy";
import { decrireSupport } from "./supportCommande";
import { statutCommande } from "./statutCommande";

function details(order: DbOrder) {
  if (!canRespondToPreview(order) || order.poster_confirmation_status !== "confirmed" ||
      !order.poster_confirmation_responded_at || order.fournisseur_ref || order.shipping_details ||
      order.suivi_url || order.expedition_email_envoye_le || ["completed", "shipped"].includes(order.status) ||
      statutCommande(order) !== "a_imprimer") return;
  const options = typeof order.options === "string" ? JSON.parse(order.options) : order.options;
  const support = decrireSupport(options);
  if (!support.taille || !support.detail || !support.cle || support.cle === "digital") return;
  return { options, support, taille: support.taille.replace("×", " × ").replace(/\s+/g, " "),
    finition: support.detail[0].toUpperCase() + support.detail.slice(1) };
}

function champ(value: unknown, absent = "") {
  const text = typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
  return (text || absent).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function ficheImpression(order: DbOrder, relire: () => Promise<DbOrder | null>): PhotoPrivee | undefined {
  if (!TELEGRAM_ACTIF || !details(order)) return;
  return async (token, chat, sujet) => {
    // Pin the expected bot independently of its API token. Never infer it from getMe.
    const bot = process.env.CARTOONOVA_NOTIFY_TELEGRAM_BOT_ID;
    if (!bot || !/^[1-9]\d*$/.test(bot)) throw new Error("Identité Telegram non configurée");
    async function api(method: string, body: FormData | URLSearchParams) {
      const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
        method: "POST", body, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(method === "sendPhoto" ? 10000 : 2000),
      });
      if (!response.ok) throw new Error("Telegram indisponible");
      const message = await response.json();
      if (message.ok !== true || !message.result) throw new Error("Réponse Telegram invalide");
      return message.result;
    }
    const me = await api("getMe", new URLSearchParams());
    if (!me.is_bot || String(me.id) !== bot) throw new Error("Bot Telegram incorrect");
    const target = await api("getChat", new URLSearchParams({chat_id:chat}));
    if (target.type !== "private" || String(target.id) !== chat) throw new Error("Destination Telegram incorrecte");
    const form = await preparePrint(order, relire, chat, sujet);
    if (!form) return;
    const receipt = await api("sendPhoto", form);
    if (receipt.chat?.type !== "private" || String(receipt.chat.id) !== chat || receipt.message_thread_id !== sujet ||
        !receipt.message_id || !receipt.photo?.length) throw new Error("Reçu Telegram invalide");
  };
}
// Persist only the version fingerprint, never the capability URL, token or address.
export function printVersion(order:DbOrder) {
  return createHash("sha256").update(JSON.stringify([order.id, order.poster_confirmation_token,
    order.poster_confirmation_sent_at, order.poster_confirmation_responded_at, order.poster_confirmation_image_url,
    order.poster_confirmation_status, order.poster_confirmation_note, order.poster_confirmation_photos])).digest("hex");
}
export function needsPrint(order:DbOrder) { return !!details(order); }
export async function preparePrint(order:DbOrder,relire:()=>Promise<DbOrder|null>,chat:string,sujet:number) {
    if (!details(order)) return;
    let { bytes, contentType } = await downloadFinalImage(order.poster_confirmation_image_url);
    const decoder = sharp(bytes).timeout({ seconds: 5 });
    const { width, height } = await decoder.metadata();
    if (Math.max(width, height) > 20 * Math.min(width, height)) throw new Error("Proportions incompatibles");
    // Preserve the original when compatible. For larger portraits and WebP,
    // produce a photo from the exact same artwork, never crop or send a link.
    if (width + height > 10000 || bytes.byteLength > 10_000_000 || contentType === "image/webp") {
      bytes = await decoder.autoOrient().resize(2560, 2560, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "white" }).jpeg({ quality: 90 }).toBuffer();
      contentType = "image/jpeg";
    }
    // Fetching and validating the art takes time. Recheck the committed invitation,
    // response and fulfilment state; use the latest shipping address, never billing/IP.
    const fresh = await relire();
    if (!fresh || printVersion(fresh) !== printVersion(order)) return;
    const item = details(fresh);
    if (!item) return;
    const {options, support, taille, finition} = item;
    const code = typeof options.country === "string" ? options.country.trim() : "";
    const country = /^[a-z]{2}$/i.test(code) ? new Intl.DisplayNames(["fr"], {type:"region"}).of(code.toUpperCase()) : code;
    const caption = ["<b>🖨️ Prêt à imprimer</b>", `${taille} · ${support.libelle} · ${finition}`, "",
      `📦 <b>${champ(fresh.customer_name, "Destinataire manquant")}</b>`, champ(fresh.customer_address, "Adresse manquante"),
      ...(champ(options.addressLine2) ? [champ(options.addressLine2)] : []),
      `${champ(options.postalCode, "Code postal manquant")} ${champ(options.city, "Ville manquante")}, ${champ(country, "Pays manquant")}`,
      `📞 ${champ(options.phone, "Téléphone manquant")}`].join("\n");
    const form = new FormData();
    form.set("chat_id", chat); form.set("message_thread_id", String(sujet)); form.set("protect_content", "false");
    form.set("caption", caption); form.set("parse_mode", "HTML");
    form.set("photo", new Blob([new Uint8Array(bytes)], {type:contentType}), `portrait.${contentType.split("/")[1]}`);
    return form;
}
