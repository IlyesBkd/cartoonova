import { ficheImpression } from "@/lib/ficheImpression";
import { alerteDiscord, type PhotoPrivee } from "@/lib/discord";
import { emailLayout, emailParagraph, emailButton, emailNotice } from "@/lib/emailTemplate";
import { ClientActionError } from "@/lib/clientActionError";
import { MAX_RETOUCHE_NOTE, validRetoucheNote } from "@/lib/retouchePolicy";
import { canRespondToPreview } from "@/lib/clientOrderPolicy";
import { diagnosticJournal } from "@/lib/confidentialiteMesure";
import { notifyRetouch } from "@/lib/hermesRetouch";
import { after, NextRequest, NextResponse } from "next/server";
import { validatePhotoOwnership } from "@/lib/photoOwnership";
import { parsePhotoUrls, photosInvalides } from "@/lib/orderPhotos";
import { libelleSupportCourt } from "@/lib/supportCommande";
import { nombreRetouches } from "@/lib/retouches";
import { getOrderByConfirmationToken, recordPosterConfirmationResponse, setOrderLastOutboundMessageId, type DbOrder } from "@/lib/db";
import { langueCommande } from "@/lib/email-i18n";
import { accuseRetoucheEmail } from "@/lib/i18n/serveur";
import { EXPEDITEUR, SUPPORT_EMAIL } from "@/lib/expediteur";
import { envoyerEmail } from "@/lib/envoiEmail";
import { signalerPanne } from "@/lib/alerteServeur";
import { storageEmailUrl } from "@/lib/storage";

/**
 * Accuse de reception d'une demande de retouche.
 *
 * Un client s'est plaint de n'avoir « aucune reponse » : sa demande etait
 * enregistree et l'equipe alertee, mais lui ne recevait rien. Cet e-mail lui
 * dit que c'est arrive et quand il aura des nouvelles.
 *
 * Ne leve jamais : la demande est deja enregistree, et un echec de Resend ne
 * doit pas faire croire au client qu'elle est perdue (il la renverrait).
 */
async function envoyerAccuseRetouche(order: DbOrder, note: string | null): Promise<void> {
  try {
    if (!order.customer_email) return;
    const lang = langueCommande(order);
    const t = accuseRetoucheEmail[lang];
    const ref = order.id.slice(0, 8);

    /* La demande recopiee : le client voit ce qui a ete compris, et peut
       repondre a cet e-mail pour la completer sans tout reecrire. */
    const blocNote = note?.trim()
      ? emailParagraph(t.yourRequest) + emailParagraph(note)
      : "";

    const result = await envoyerEmail({
      from: EXPEDITEUR,
      to: [order.customer_email],
      replyTo: SUPPORT_EMAIL,
      subject: t.subject(ref),
      html: emailLayout({
        lang,
        title: t.title,
        bodyHtml: emailParagraph(t.greeting(order.customer_name || null))
          + emailParagraph(t.body)
          + emailNotice(t.delay)
          + blocNote
          + (order.poster_confirmation_photos ?? []).map((url, i) => emailButton(`Photo ${i + 1}`, storageEmailUrl(url))).join("")
          + emailParagraph(t.reply),
        footerHtml: emailParagraph(t.thanks) + emailParagraph(t.team),
      }),
    });

    if (result.error) {
      console.error("[CONFIRM-POSTER] Accusé de retouche refusé par Resend:", diagnosticJournal(result.error));
      return;
    }
    /* Meme raison que pour l'image finale : la reponse du client a cet e-mail
       doit se rattacher a sa commande dans la boite support. */
    if (result.data?.id) {
      await setOrderLastOutboundMessageId(order.id, result.data.id);
    }
  } catch (error) {
    console.error("[CONFIRM-POSTER] Accusé de retouche impossible:", diagnosticJournal(error));
  }
}

async function sendDiscordNotification(order: {
  id: string;
  customer_email: string;
  status: "confirmed" | "changes_requested";
  note?: string | null;
  photos?: string[] | null;
  rang?: number;
  support?: string;
  modified?: boolean;
  telegramKey?:string;
  photoPrivee?: PhotoPrivee;
  commandeTelegram?: import("@/lib/notificationCommandeTelegram").EvenementCommande;
}) {
  try {
    const isConfirmed = order.status === "confirmed";
    const fields: { name: string; value: string; inline: boolean }[] = [
      { name: "📦 Numéro", value: order.id.slice(0, 8), inline: true },
    ];
    // Discord is an operational signal, not a second customer-content store.
    // Read the note/photos in the authenticated admin instead.
    if (order.support && ["Poster", "Toile", "Cadre"].includes(order.support)) {
      fields.push({ name: "Support", value: order.support, inline: true });
    }
    if (!isConfirmed) {
      fields.push({ name: "Photos jointes", value: String(order.photos?.length ?? 0), inline: true });
      if (typeof order.rang === "number" && Number.isInteger(order.rang)) {
        fields.push({ name: "Demande", value: String(order.rang), inline: true });
      }
    }

    await alerteDiscord({
      reference: order.id.slice(0, 8),
      commandeTelegram: order.commandeTelegram,
      committedTelegramKey:order.telegramKey,
      retouchHandledByRelay: !isConfirmed,
      photoPrivee: order.photoPrivee,
      embed: {
        title: isConfirmed
          ? order.modified
            ? "🔄 Client a modifié sa réponse : portrait confirmé"
            : "✅ Client a confirmé son portrait !"
          : order.modified
            ? "🔄 Client a modifié sa réponse : modification demandée"
            : "✏️ Client demande une modification",
        color: isConfirmed ? 5763719 : 15844367,
        fields,
        footer: { text: "Cartoonova • Validation avant impression" },
      },
    });
  } catch (error) {
    console.error("[CONFIRM-POSTER] Erreur notification Discord:", diagnosticJournal(error));
  }
}

export async function POST(req: NextRequest) {
  try {
    const { token, action, note, photos, previousRespondedAt }: {
      token: string;
      action: "confirm" | "changes";
      note?: string;
      photos?: unknown;
      previousRespondedAt?: string | null;
    } = await req.json();

    if (!token || (action !== "confirm" && action !== "changes")) {
      return NextResponse.json({ error: "Requête invalide." }, { status: 400 });
    }
    if (
      previousRespondedAt != null &&
      (typeof previousRespondedAt !== "string" || Number.isNaN(Date.parse(previousRespondedAt)))
    ) {
      return NextResponse.json({ error: "Date de réponse invalide." }, { status: 400 });
    }

    if (!validRetoucheNote(note)) return NextResponse.json({ error: `La demande doit être un texte de ${MAX_RETOUCHE_NOTE} caractères maximum.` }, { status: 400 });
    const status = action === "confirm" ? "confirmed" : "changes_requested";

    const orderBefore = await getOrderByConfirmationToken(token);
    if (!orderBefore) {
      return NextResponse.json({ error: "Lien invalide ou expiré." }, { status: 404 });
    }
    if (!canRespondToPreview(orderBefore)) return NextResponse.json({ error: "Cette commande ne peut plus recevoir de réponse à cet aperçu." }, { status: 409 });
    // Only this authenticated order's persisted attachments can be retained.
    const jointes = action === "changes" ? parsePhotoUrls(photos, orderBefore.poster_confirmation_photos) : [];
    if (photosInvalides(jointes)) {
      return NextResponse.json({ error: jointes.error }, { status: 400 });
    }
    if (jointes.length) {
      const ownershipError = await validatePhotoOwnership(jointes, orderBefore, "poster");
      if (ownershipError) {
        return NextResponse.json({ error: ownershipError.error }, { status: 403 });
      }
    }
    const result = await recordPosterConfirmationResponse(
      token,
      status,
      action === "changes" ? note : null,
      jointes,
      previousRespondedAt
    );

    if (!result.order) {
      return NextResponse.json({ error: "Lien invalide ou expiré." }, { status: 404 });
    }

    if (!result.changed) {
      if (result.conflict) {
        return NextResponse.json(
          {
            error: "response_conflict",
            status: result.order.poster_confirmation_status,
            respondedAt: result.order.poster_confirmation_responded_at,
          },
          { status: 409 }
        );
      }
      return NextResponse.json({
        ok: true,
        changed: false,
        status: result.order.poster_confirmation_status,
        respondedAt: result.order.poster_confirmation_responded_at,
      });
    }

    const order = result.order;

    /* L'historique, en plus des colonnes. Une retouche est une conversation :
       « We are almost there. One other edit. » suppose une demande precedente,
       que l'ecrasement faisait disparaitre. */
    let rang = 0;
    if (action === "changes") {
      if (result.retouchId && process.env.VERCEL_ENV === 'production' && process.env.HERMES_RETOUCH_URL) {
        after(async () => {
          if (!await notifyRetouch(order.id, result.retouchId)) console.warn('hermes_retouch_unconfirmed');
        });
      }
      rang = await nombreRetouches(order.id);
      await envoyerAccuseRetouche(order, order.poster_confirmation_note);
    }

    await sendDiscordNotification({
      id: order.id,
      customer_email: order.customer_email,
      status,
      note: order.poster_confirmation_note,
      photos: jointes,
      rang,
      support: libelleSupportCourt(
        typeof order.options === "string" ? JSON.parse(order.options) : order.options
      ),
      modified: Boolean(previousRespondedAt),
      telegramKey: result.telegramKey,
      photoPrivee: action === "confirm" ? ficheImpression(order, () => getOrderByConfirmationToken(token)) : undefined,
      commandeTelegram: {
        type: "reponse", commande: order, maintenant: status,
        // The database accepted this version under its row lock. Only label its
        // previous state if our pre-read is demonstrably the same version.
        avant: !previousRespondedAt ? null : orderBefore.poster_confirmation_responded_at &&
          new Date(orderBefore.poster_confirmation_responded_at).getTime() === Date.parse(previousRespondedAt)
          ? orderBefore.poster_confirmation_status ?? "inconnue" : "inconnue",
      },
    });

    return NextResponse.json({
      ok: true,
      changed: true,
      status,
      respondedAt: order.poster_confirmation_responded_at,
    });
  } catch (error: unknown) {
    if (error instanceof ClientActionError) return NextResponse.json({ error: error.message }, { status: error.status });
    const message = error instanceof Error ? error.message : "Unknown error";
    await signalerPanne("validation ou retouche de l'aperçu", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
