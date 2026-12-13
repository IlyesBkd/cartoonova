import { NextRequest, NextResponse } from "next/server";
import {
  getOrderById,
  updateOrderFinalImage,
  programmerEnvoiImageFinale,
  programmerEnvoiImageFinaleSiLibre,
  annulerEnvoiImageFinale,
} from "@/lib/db";
import { refuserSiPasAdmin } from "@/lib/adminAuth";
import { envoyerImageFinale } from "@/lib/emailImageFinale";
import { dateEnvoiProgramme, reporterApresDateCadeau } from "@/lib/envoiProgramme";
import { estPhysique } from "@/lib/supportCommande";
import { optionsLivraisonCadeau, validerLivraisonCadeau, LivraisonCadeauInvalide } from "@/lib/livraisonCadeau";
import { downloadFinalImage, validateFinalImageUrl, FinalImageError } from "@/lib/finalImage";
import { hasValidApproval } from "@/lib/clientOrderPolicy";
import { assertDeliveryEligible, DeliveryPolicyError } from "@/lib/deliveryPolicy";
import { isVpsReference } from "@/lib/storageReference";
import { authorizeFinalStorageAttachment } from "@/lib/storageAuthorization";

/* L envoi tient le verrou de livraison pendant l appel a Resend. Le 27/11/2026
   un envoi a mis 18 s : l e-mail est parti mais la fonction a echoue (coupure probable) avant
   de noter final_image_sent_at. Meme marge que /api/orders/extras. */
export const maxDuration = 60;

/**
 * Depot de l'illustration finale, et son envoi.
 *
 * Trois gestes passent par ici, distingues par `action` :
 *   - depot   (`saveOnly`)   : enregistre l'image et pose le rendez-vous d'envoi
 *   - envoi   (defaut)       : envoie maintenant, sauf date cadeau future
 *   - report / annulation    : deplace ou retire le rendez-vous
 *
 * Le rendez-vous existe parce qu'un portrait livre dans l'heure se lit comme un
 * portrait genere dans l'heure. Le detail du calcul est dans lib/envoiProgramme.
 */

export async function POST(req: NextRequest) {
  const refus = await refuserSiPasAdmin(req);
  if (refus) return refus;

  try {
    const {
      orderId,
      customerEmail,
      finalImageUrl, secondImageUrl, previousFinalImageUrl, previousSecondImageUrl,
      saveOnly,
      action,
      scheduledAt,
      deliveryMode = "initial",
    } = await req.json();

    if (!orderId) {
      return NextResponse.json({ error: "Champs manquants." }, { status: 400 });
    }

    if (deliveryMode !== "initial" && deliveryMode !== "retouch") {
      return NextResponse.json({ error: "Mode de livraison invalide." }, { status: 400 });
    }
    if (deliveryMode === "retouch" && action) {
      return NextResponse.json({ error: "Une retouche ne se programme pas : déposez puis envoyez explicitement le portrait." }, { status: 400 });
    }

    // ── Annulation ───────────────────────────────────────────────────
    if (action === "cancel") {
      if (!await getOrderById(orderId)) return NextResponse.json({ error: "Commande introuvable." }, { status: 404 });
      await annulerEnvoiImageFinale(orderId);
      return NextResponse.json({ ok: true, scheduledAt: null });
    }

    // ── Report, ou programmation forcee ──────────────────────────────
    /* Forcee : c'est le bouton que l'admin utilise quand le depot n'a rien
       programme de lui-meme — un tirage physique pas encore valide, typiquement
       (voir plus bas) — ou pour deplacer une date deja posee. */
    if (action === "schedule") {
      const order = await getOrderById(orderId);
      if (!order) {
        return NextResponse.json({ error: "Commande introuvable." }, { status: 404 });
      }
      if (!order.final_image_url) {
        return NextResponse.json(
          { error: "Aucune image finale à envoyer." },
          { status: 400 }
        );
      }

      if (optionsLivraisonCadeau(order.options)?.extraDecor &&
          (order.final_image_url !== finalImageUrl || !order.second_image_url || secondImageUrl !== order.second_image_url)) {
        throw new FinalImageError("Vérifiez les deux portraits avant programmation.",409);
      }
      const demandee = scheduledAt ? new Date(scheduledAt) : null;
      validateFinalImageUrl(order.final_image_url);
      if (demandee && Number.isNaN(demandee.getTime())) {
        return NextResponse.json({ error: "Date invalide." }, { status: 400 });
      }

      /* Une date saisie a la main reste soumise a la date du cadeau : c'est une
         promesse faite au client qui paie, pas un defaut qu'on ecrase. */
      const options = optionsLivraisonCadeau(order.options);
      validerLivraisonCadeau(options);
      const quand = demandee
        ? reporterApresDateCadeau(demandee, options)
        : dateEnvoiProgramme(new Date(), options, order.created_at);

      assertDeliveryEligible(order, "schedule", quand);
      await programmerEnvoiImageFinale(orderId, quand, order);
      return NextResponse.json({ ok: true, scheduledAt: quand.toISOString() });
    }

    if (!finalImageUrl) {
      return NextResponse.json({ error: "Champs manquants." }, { status: 400 });
    }

    // Recipient, gift promise and language come exclusively from the saved order.
    let order = await getOrderById(orderId);
    if (!order) return NextResponse.json({ error: "Commande introuvable." }, { status: 404 });
    if (deliveryMode === "retouch" && !order.final_image_sent_at) {
      throw new FinalImageError("Une retouche exige un portrait déjà livré.", 409);
    }
    if (customerEmail !== undefined && customerEmail !== order.customer_email) {
      return NextResponse.json({ error: "Destinataire différent de la commande enregistrée." }, { status: 409 });
    }
    if (!saveOnly && finalImageUrl !== order.final_image_url) {
      return NextResponse.json({ error: "Image différente de la commande enregistrée. Déposez-la avant l'envoi." }, { status: 409 });
    }
    let options = optionsLivraisonCadeau(order.options);
    validerLivraisonCadeau(options);

    // ── Depot de l'image ─────────────────────────────────────────────
    // Refuse unsafe destinations and bytes BEFORE persistence or scheduling.
    if (isVpsReference(finalImageUrl) && !await authorizeFinalStorageAttachment(finalImageUrl, order.id)) {
      throw new FinalImageError("Ce portrait n'appartient pas à cette commande.", 403);
    }
    if (options?.extraDecor) {
      if (typeof secondImageUrl !== 'string' || !secondImageUrl || secondImageUrl === finalImageUrl) {
        throw new FinalImageError("Deux fichiers distincts sont nécessaires.",409);
      }
      if (saveOnly ? previousFinalImageUrl !== order.final_image_url || previousSecondImageUrl !== (order.second_image_url ?? null)
                   : secondImageUrl !== order.second_image_url) {
        throw new FinalImageError("Les portraits ont changé, rechargez la commande.",409);
      }
      validateFinalImageUrl(secondImageUrl);
      if (isVpsReference(secondImageUrl) && !await authorizeFinalStorageAttachment(secondImageUrl,order.id)) {
        throw new FinalImageError("Le second portrait n’appartient pas à cette commande.",403);
      }
      if (saveOnly) {
        if (!order.paid_at) throw new DeliveryPolicyError("Commande non payée.");
        const [a,b] = await Promise.all([downloadFinalImage(finalImageUrl),downloadFinalImage(secondImageUrl)]);
        if (Buffer.from(a.bytes).equals(b.bytes)) throw new FinalImageError("Fichiers identiques.",409);
        const {savePortraitPair}=await import('@/lib/portraitPair');
        if (!await savePortraitPair(order,finalImageUrl,secondImageUrl)) throw new FinalImageError("Dépôt refusé : vérifiez la version, l’envoi et le tirage.",409);
        const saved=await getOrderById(orderId);
        if (saved?.final_image_url!==finalImageUrl || saved?.second_image_url!==secondImageUrl || saved?.final_image_scheduled_at) {
          throw new FinalImageError("Vérifiez la fiche avant toute reprise.",409);
        }
        return NextResponse.json({ok:true,saved:true,scheduledAt:null});
      }
    } else if (secondImageUrl != null) {
      throw new FinalImageError("Aucun décor supplémentaire acheté.",409);
    } else {
      await downloadFinalImage(finalImageUrl);
    }
    if (saveOnly) {
      if (!order.paid_at) throw new DeliveryPolicyError("La commande doit être payée avant le dépôt final.");
      await updateOrderFinalImage(orderId, finalImageUrl);
      const saved = await getOrderById(orderId);
      if (!saved || saved.final_image_url !== finalImageUrl || saved.customer_email !== order.customer_email) {
        throw new FinalImageError("La commande a changé. Rechargez-la avant l'envoi.", 409);
      }
      order = saved;
      options = optionsLivraisonCadeau(saved.options);
      validerLivraisonCadeau(options);

      // A replacement after delivery is always silent, including old callers.
      // The existing DB helper preserves first delivery and resets approval.
      if (order.final_image_sent_at) {
        return NextResponse.json({ ok: true, saved: true, scheduledAt: null, raisonNonProgramme: "retouche" });
      }

      /* Un tirage physique que le client n'a pas encore valide ne se programme
         pas tout seul. L'e-mail dit « telechargez votre portrait » ; sur une
         toile, ce qu'on attend d'abord du client c'est son accord avant que
         l'impression parte. Le tableau de bord refusait deja l'envoi par
         inadvertance, il serait absurde qu'un depot d'image le declenche a
         retardement, sans personne devant l'ecran pour s'en apercevoir.
         L'admin garde le bouton « Programmer » pour le faire sciemment. */
      const attenteValidation =
        estPhysique(options) && !hasValidApproval(order);

      if (attenteValidation) {
        return NextResponse.json({
          ok: true,
          saved: true,
          scheduledAt: null,
          raisonNonProgramme: "validation_tirage",
        });
      }

      /* Express : le depot enregistre seulement le portrait. Aucun email ni
         rendez-vous automatique : l'admin choisit Envoyer ou Programmer. */
      if (options?.express) {
        return NextResponse.json({ ok: true, saved: true, scheduledAt: null });
      }

      assertDeliveryEligible(saved, "schedule", dateEnvoiProgramme(new Date(), options, saved.created_at));
      const quand = await programmerEnvoiImageFinaleSiLibre(
        orderId,
        dateEnvoiProgramme(new Date(), options, order?.created_at),
        order
      );

      if (!quand) throw new FinalImageError("La commande a changé ou a déjà été envoyée. Rechargez-la avant de programmer.", 409);

      return NextResponse.json({
        ok: true,
        saved: true,
        scheduledAt: quand.toISOString(),
      });
    }

    // ── Envoi immediat ───────────────────────────────────────────────
    // Sending is not an upload: never overwrite an image changed since the read.
    const result = await envoyerImageFinale({
      ...order,
      options,
      final_image_url: finalImageUrl,
    }, deliveryMode);

    if (result.deferredUntil) return NextResponse.json({ ok: true, scheduledAt: result.deferredUntil });

    return NextResponse.json({ ok: true, emailId: result.id });
  } catch (error: unknown) {
    const message = error instanceof FinalImageError || error instanceof LivraisonCadeauInvalide || error instanceof DeliveryPolicyError ? error.message : "Envoi du portrait impossible.";
    console.error("[SEND-FINAL-IMAGE] Échec de livraison.");
    return NextResponse.json({ error: message }, { status: error instanceof FinalImageError || error instanceof DeliveryPolicyError ? error.status : error instanceof LivraisonCadeauInvalide ? 400 : 500 });
  }
}
