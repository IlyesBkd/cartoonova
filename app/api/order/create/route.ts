import { diagnosticJournal } from "@/lib/confidentialiteMesure";
import { NextRequest, NextResponse } from "next/server";
import { matchesCheckoutConfig, readCheckoutQuote } from "@/lib/checkoutQuote";
import { checkoutProofFromRequest, verifyCheckoutProof } from "@/lib/checkoutProof";
import { OPTIONS_PAYANTES } from "@/lib/pricing";
import { decrireSupport } from "@/lib/supportCommande";
import { validerOrigine } from "@/lib/origineVisite";
import Stripe from "stripe";
import { runtimeSchemaBootstrapEnabled, sql } from "@/lib/db";
import { consumePromoCode } from "@/lib/promoCodes";
import { parsePhotoUrls, photosInvalides } from "@/lib/orderPhotos";
import { validateCheckoutPhotoOwnership } from "@/lib/photoOwnership";
import { mesureServeur } from "@/lib/analyticsServeur";
import { MESURES } from "@/lib/evenementsMesure";
import { toEUR } from "@/lib/currency";
import { emailValide } from "@/lib/email";
import { LANGS } from "@/lib/email-i18n";
import { signalerPanne } from "@/lib/alerteServeur";
import { codePostalValide } from "@/lib/codePostal";
import { estOccasion } from "@/lib/occasions";
import { validerLivraisonCadeau } from "@/lib/livraisonCadeau";
import { isSyntheticHeaders, SYNTHETIC_PENDING, syntheticStripe } from "@/lib/syntheticOrder";

const stripeLive = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: "2026-02-25.clover",
});

let orderPromoSchemaReady: Promise<void> | null = null;

async function ensureOrderPromoSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (orderPromoSchemaReady) return orderPromoSchemaReady;
  orderPromoSchemaReady = (async () => {
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS promo_code TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_amount NUMERIC`;
    /* `origine` est aussi declaree dans `lib/db.ts`, pour les lecteurs. Il faut
       qu'elle le soit ICI aussi : c'est la seule fonction de schema appelee
       avant l'insertion, et sans elle la toute premiere commande echouerait sur
       une colonne inconnue — la creation etant portee par un autre schema, qui
       n'est jamais appele sur ce chemin. Les deux sont idempotentes. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS origine JSONB`;
    /* Langue du site au paiement (voir `langueCommande`). Declaree ici pour
       la meme raison qu'`origine`. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS langue TEXT`;
  })().catch((e) => {
    orderPromoSchemaReady = null;
    throw e;
  });
  return orderPromoSchemaReady;
}

export async function POST(req: NextRequest) {
  // Controle quotidien de bout en bout : paiement en mode test, statut a part.
  const synthetic = isSyntheticHeaders(req.headers);
  try {
    const stripe = synthetic ? syntheticStripe() : stripeLive;
    const {
      paymentIntentId,
      email,
      firstName,
      lastName,
      address,
      addressLine2,
      city,
      postalCode,
      country,
      countryCode,
      occasion,
      phone,
      format,
      people,
      animals,
      background,
      printKey,
      extraDecorKey,
      description,
      photoUrls,
      style,
      detectedCountry,
      gift,
      origine,
      checkoutId,
      checkoutSessionId,
    } = await req.json();

    if (!paymentIntentId || !email) {
      return NextResponse.json({ error: "Données manquantes." }, { status: 400 });
    }
    // Sans adresse valide, la commande ne peut ni etre confirmee ni livree.
    if (!emailValide(email)) {
      return NextResponse.json({ error: "Adresse e-mail invalide." }, { status: 400 });
    }
    if (gift != null) {
      if (typeof gift !== "object" || Array.isArray(gift)) {
        return NextResponse.json({ error: "Options cadeau invalides." }, { status: 400 });
      }
      try {
        validerLivraisonCadeau({ gift });
      } catch {
        return NextResponse.json({ error: "Adresse, date ou message cadeau invalide." }, { status: 400 });
      }
    }

    /* Meme controle que la caisse, ici aussi pour le paiement express dont
       l'adresse vient du portefeuille. Seulement pour un tirage, et seulement
       si le client a transmis le code pays (les anciennes versions de la page
       ne l'envoyaient pas). La commande est creee AVANT la confirmation du
       paiement : un refus ici n'est jamais debite. */
    if (
      printKey !== "digital" &&
      typeof countryCode === "string" &&
      postalCode &&
      !codePostalValide(countryCode, String(postalCode))
    ) {
      return NextResponse.json({ error: "Code postal invalide pour ce pays." }, { status: 400 });
    }

    /* Les photos sont nettoyees, plus exigees : la commande peut naitre sans,
       et le client les depose apres paiement par un lien signe. Ce qui reste
       verrouille, c'est leur forme et leur appartenance à la session de dépôt. */
    const photos = parsePhotoUrls(photoUrls);

    /* Le cookie d'origine est modifiable par le visiteur : on ne recopie que
       des champs connus et tronques. Une origine invalide devient null — on
       perd l'attribution de cette commande, on ne pollue pas la colonne. */
    const origineValidee = validerOrigine(origine);
    if (photosInvalides(photos)) {
      return NextResponse.json({ error: photos.error }, { status: 400 });
    }
    const ownershipError = await validateCheckoutPhotoOwnership(req, photos);
    if (ownershipError) return NextResponse.json(ownershipError, { status: 403 });

    // Authorize before ALL order reads, including the idempotent retry path.
    const proof = typeof paymentIntentId === "string" ? checkoutProofFromRequest(req, paymentIntentId) : null;
    if (!proof) return NextResponse.json({ error: "Accès au paiement non autorisé." }, { status: 403 });
    const paymentIntent = await stripe.paymentIntents.retrieve(paymentIntentId);
    if (!verifyCheckoutProof(paymentIntent, proof, "portrait_order")) {
      return NextResponse.json({ error: "Accès au paiement non autorisé." }, { status: 403 });
    }
    if (synthetic && (paymentIntent.livemode || paymentIntent.metadata?.synthetic !== "1")) {
      return NextResponse.json({ error: "Paiement synthetique invalide." }, { status: 403 });
    }

    await ensureOrderPromoSchema();

    // Migration: existing orders (including paid/legacy ones) are read-only on retry.
    // Never reconstruct an old PI's missing quote from untrusted browser data.
    const existingOrder = await sql`
      SELECT id, customer_email FROM orders WHERE payment_intent_id = ${paymentIntentId}
    `;
    if (existingOrder[0]) {
      if (existingOrder[0].customer_email !== email) {
        return NextResponse.json({ error: "Ce paiement est déjà associé à une autre commande." }, { status: 409 });
      }
      return NextResponse.json({ orderId: existingOrder[0].id });
    }

    const quote = readCheckoutQuote(paymentIntent);
    if (!quote) {
      return NextResponse.json({
        error: "Devis de paiement absent ou invalide. Rouvrez la caisse avant de payer ; si vous avez déjà payé, contactez le support sans repayer.",
      }, { status: 409 });
    }
    if (!matchesCheckoutConfig(quote, { format, people, animals, printKey })) {
      return NextResponse.json({ error: "La configuration ne correspond pas au devis de ce paiement. Rouvrez la caisse." }, { status: 409 });
    }
    const config = quote.config;
    const total = quote.amount / 100;
    const currency = quote.currency;
    const promoCode = quote.promoCode;
    const discount = quote.discount;
    const shippingAmount = quote.shipping;
    const optionsPayees = new Set(OPTIONS_PAYANTES.filter(key => config[key]));
    /* Langue : lue sur le PaymentIntent, ou `/api/checkout` l'a validee. */
    const langueMeta = paymentIntent.metadata?.lang || "";
    const langue = (LANGS as readonly string[]).includes(langueMeta) ? langueMeta : null;

    const customerName = [firstName, lastName].filter(Boolean).join(" ") || null;

    /* Options cadeau. Champs libres saisis par le client : on borne la
       longueur et on ne garde une date que si elle a la forme AAAA-MM-JJ,
       pour ne pas stocker n'importe quoi dans le JSON de la commande. */
    const texte = (v: unknown, max: number): string | null => {
      if (typeof v !== "string") return null;
      const propre = v.trim().slice(0, max);
      return propre || null;
    };
    const cadeau =
      gift && typeof gift === "object"
        ? {
            message: texte(gift.message, 300),
            recipientEmail: texte(gift.recipientEmail, 254),
            deliverAfter: /^\d{4}-\d{2}-\d{2}$/.test(String(gift.deliverAfter ?? ""))
              ? String(gift.deliverAfter)
              : null,
          }
        : null;
    const estCadeau = Boolean(
      cadeau && (cadeau.message || cadeau.recipientEmail || cadeau.deliverAfter)
    );

    const checkoutIdMesure = typeof checkoutId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(checkoutId)
      ? checkoutId
      : undefined;
    const sessionMesure = checkoutIdMesure && typeof checkoutSessionId === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(checkoutSessionId)
      ? checkoutSessionId
      : undefined;
    const options = JSON.stringify({
      checkoutId: checkoutIdMesure,
      checkoutSessionId: sessionMesure,
      format: config.format,
      people: config.people,
      animals: config.animals,
      background,
      // Canonical server label too: a forged translation must not mislead fulfillment.
      printOption: decrireSupport(config).libelle,
      printKey: config.printKey,
      banner: optionsPayees.has("banner"),
      extraDecor: optionsPayees.has("extraDecor"),
      extraDecorKey:
        optionsPayees.has("extraDecor") && typeof extraDecorKey === "string" ? extraDecorKey.slice(0, 80) : null,
      express: optionsPayees.has("express"),
      /* Options numeriques de saison : les PDF sont envoyes depuis l'admin
         une fois le portrait final pret (`/api/orders/extras`). */
      carteVoeux: optionsPayees.has("carteVoeux"),
      calendrier: optionsPayees.has("calendrier"),
      shippingAmount: shippingAmount > 0 ? shippingAmount : undefined,
      gift: estCadeau ? cadeau : null,
      // Cle d'une liste fermee (lib/occasions.ts), ou rien.
      occasion: estOccasion(occasion) ? occasion : null,
      style: style || null,
      description,
      phone: phone || null,
      postalCode: postalCode || null,
      city: city || null,
      country: country || null,
      addressLine2: addressLine2 || null,
    });

    // Liste nettoyee par parsePhotoUrls : doublons retires, plafond applique.
    const photoUrlsJson = JSON.stringify(photos);

    const rows = await sql`
      INSERT INTO orders (
        payment_intent_id, customer_email, customer_name, customer_address,
        total_price, currency, options, photo_urls, status, detected_country,
        promo_code, discount_amount, origine, langue
      ) VALUES (
        ${paymentIntentId},
        ${email},
        ${customerName},
        ${address || null},
        ${total},
        ${currency},
        ${options}::text::jsonb,
        ${photoUrlsJson}::text::jsonb,
        ${synthetic ? SYNTHETIC_PENDING : "PENDING"},
        ${detectedCountry || null},
        ${promoCode || null},
        ${discount || null},
        ${origineValidee ? JSON.stringify(origineValidee) : null}::text::jsonb,
        ${langue}
      )
      ON CONFLICT (payment_intent_id) DO NOTHING
      RETURNING id
    `;

    /* Une carte refusee laisse sa commande en attente. Un nouvel essai (ou
       deux clics concurrents) doit reutiliser cette commande sans la modifier
       ni rejouer les effets de creation. La contrainte unique arbitre les
       concurrents ; la lecture separee voit le gagnant apres son commit. */
    if (rows.length === 0) {
      const existing = await sql`
        SELECT id FROM orders
        WHERE payment_intent_id = ${paymentIntentId} AND customer_email = ${email}
      `;
      if (!existing[0]) {
        return NextResponse.json(
          { error: "Ce paiement est déjà associé à une autre commande." },
          { status: 409 }
        );
      }
      return NextResponse.json({ orderId: existing[0].id });
    }

    const orderId = rows[0].id;
    console.log(`✅ Commande ${orderId} créée en PENDING | PI: ${paymentIntentId}`);

    /* Commande synthetique : rien a consommer ni a mesurer. */
    if (synthetic) return NextResponse.json({ orderId });

    if (promoCode) {
      await consumePromoCode(promoCode).catch((error) =>
        console.error("[order/create] increment du code promo impossible:", diagnosticJournal(error))
      );
    }

    /* La commande existe, le paiement n'est pas encore confirme.
       C'est le denominateur qui manquait : sans lui, un `payment_error` ne
       peut etre rapporte a rien, et l'ecart entre commandes creees et
       commandes payees — les paniers morts entre le formulaire de carte et la
       banque — reste invisible. Le rapprochement se fait sur
       `payment_intent_id`, present ici comme sur l'achat confirme. */
    await mesureServeur(MESURES.commandeCreee, {
      identifiant: email,
      proprietes: {
        order_id: orderId,
        transaction_id: paymentIntentId,
        value: total,
        currency,
        revenue_eur: toEUR(total, currency),
        style: style || null,
        format,
        people,
        animals,
        print_option: decrireSupport(config).libelle,
        options: [...optionsPayees].join(",") || null,
        is_gift: estCadeau,
        occasion: estOccasion(occasion) ? occasion : null,
        promo_code: promoCode || null,
        detected_country: detectedCountry || null,
        file_count: photos.length,
        checkout_id: checkoutIdMesure,
        $session_id: sessionMesure,
        locale: langue,
      },
    });

    return NextResponse.json({ orderId });
  } catch (error) {
    if (synthetic) {
      return NextResponse.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
    }
    await signalerPanne("creation de la commande", error);
    return NextResponse.json({ error: "Erreur création commande." }, { status: 500 });
  }
}
