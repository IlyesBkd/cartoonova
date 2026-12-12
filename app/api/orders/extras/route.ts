import { emailLayout, emailParagraph, emailButton, emailNotice } from "@/lib/emailTemplate";
import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { getOrderById, type OrderOptions } from "@/lib/db";
import { refuserSiPasAdmin } from "@/lib/adminAuth";
import { optionsCommande, langueCommande } from "@/lib/email-i18n";
import { EXPEDITEUR, SUPPORT_EMAIL } from "@/lib/expediteur";
import { genererCarteVoeux } from "@/lib/extras/carteVoeux";
import { genererCalendrier } from "@/lib/extras/calendrier";
import { envoyerEmail } from "@/lib/envoiEmail";
import { downloadFinalImage, FinalImageError } from "@/lib/finalImage";
import { executeDelivery, deliveryContentHash, OrderDeliveryError } from "@/lib/orderDelivery";
import { storageEmailUrl, uploadVpsServerObject } from "@/lib/storage";

/**
 * Carte de voeux et calendrier (options F-6/F-7) : genere les PDF a partir du
 * portrait final, les depose sur le stockage et les envoie au client.
 *
 * Declenche a la main depuis l'admin (bouton « Envoyer carte / calendrier »),
 * jamais automatiquement : le portrait doit d'abord etre valide et livre.
 * Un rejeu conserve les fichiers. Un contenu réellement retouché crée une version.
 */

export const runtime = "nodejs";
export const maxDuration = 60;

/** `options` revient parfois en texte de la base selon le chemin de lecture. */
function lireOptions(brut: unknown): Partial<OrderOptions> {
  if (typeof brut === "string") {
    try {
      return JSON.parse(brut) as Partial<OrderOptions>;
    } catch {
      return {};
    }
  }
  return (brut as Partial<OrderOptions>) ?? {};
}

async function storeExtra(pdf: Uint8Array, orderId: string, filename: string): Promise<string> {
  if (process.env.CARTOONOVA_STORAGE_PROVIDER === "vps") {
    return uploadVpsServerObject(pdf, `extras/${orderId}`, "application/pdf");
  }
  const blob = await put(`extras/${orderId.slice(0, 8)}/${filename}`, Buffer.from(pdf), {
    access: "public", contentType: "application/pdf", addRandomSuffix: true,
  });
  return blob.url;
}

export async function POST(req: NextRequest) {
  const refus = await refuserSiPasAdmin(req);
  if (refus) return refus;

  try {
    const { orderId } = (await req.json()) as { orderId?: unknown };
    if (typeof orderId !== "string" || !orderId) {
      return NextResponse.json({ error: "orderId manquant." }, { status: 400 });
    }

    const order = await getOrderById(orderId);
    if (!order) return NextResponse.json({ error: "Commande introuvable." }, { status: 404 });
    if (!order.final_image_url) {
      return NextResponse.json({ error: "Pas encore de portrait final sur cette commande." }, { status: 400 });
    }

    const options = lireOptions(order.options);
    if (!options.carteVoeux && !options.calendrier) {
      return NextResponse.json({ error: "Cette commande n'a ni carte de voeux ni calendrier." }, { status: 400 });
    }

    const lang = langueCommande(order);
    const oc = optionsCommande[lang];
    const ref = order.id.slice(0, 8);

    /* L'image est telechargee une seule fois pour les deux documents. */
    const { bytes: image } = await downloadFinalImage(order.final_image_url);

    const second = options.extraDecor && order.second_image_url ? (await downloadFinalImage(order.second_image_url)).bytes : undefined;
    const delivery = await executeDelivery(order, "extras", deliveryContentHash(image,second), order.customer_email, async context => {
    const fichiers = (context.artifacts.fichiers ?? []) as { cle: "carteVoeux" | "calendrier"; libelle: string; url: string }[];

    if (options.carteVoeux && !fichiers.some(f => f.cle === "carteVoeux")) {
      const pdf = await genererCarteVoeux(image, lang);
      await context.checkpoint({ ...context.artifacts, fichiers, uploadPending: "carteVoeux" });
      const url = await storeExtra(pdf, order.id, "carte-voeux-cartoonova.pdf");
      fichiers.push({ cle: "carteVoeux", libelle: oc.extrasCarte, url });
      await context.checkpoint({ ...context.artifacts, fichiers, uploadPending: null });
    }

    if (options.calendrier && !fichiers.some(f => f.cle === "calendrier")) {
      const pdf = await genererCalendrier(image, lang);
      await context.checkpoint({ ...context.artifacts, fichiers, uploadPending: "calendrier" });
      const url = await storeExtra(pdf, order.id, "calendrier-cartoonova.pdf");
      fichiers.push({ cle: "calendrier", libelle: oc.extrasCalendrier, url });
      await context.checkpoint({ ...context.artifacts, fichiers, uploadPending: null });
    }

    const boutons = fichiers
      .map((f) => emailButton(f.libelle, storageEmailUrl(f.url)))
      .join("");

    await context.send(idempotencyKey => envoyerEmail({
      from: EXPEDITEUR,
      to: [order.customer_email],
      replyTo: SUPPORT_EMAIL,
      subject: oc.extrasSujet,
      html: emailLayout({
        lang,
        title: oc.extrasTitre,
        bodyHtml: emailParagraph(oc.extrasIntro)
          + boutons
          + emailNotice(oc.extrasConseil)
          + emailParagraph(`#${ref}`),
      }),
    }, { idempotencyKey }));
    });

    return NextResponse.json({ ok: true, fichiers: delivery.artifacts.fichiers, emailId: delivery.emailId, duplicate: delivery.duplicate });
  } catch (erreur) {
    const message = erreur instanceof FinalImageError || erreur instanceof OrderDeliveryError ? erreur.message : "Génération des extras impossible.";
    console.error("[EXTRAS] Échec de génération.");
    return NextResponse.json({ error: message }, { status: erreur instanceof FinalImageError || erreur instanceof OrderDeliveryError ? erreur.status : 500 });
  }
}
