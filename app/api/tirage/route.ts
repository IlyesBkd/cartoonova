import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";
import { getOrderById, sql } from "@/lib/db";
import { parseOrderTrackingToken } from "@/lib/emailToken";
import { newCheckoutProof, setCheckoutProofCookie } from "@/lib/checkoutProof";
import { commandeTirable, devisTirage } from "@/lib/tirage";
import { decrireSupport } from "@/lib/supportCommande";
import { codePostalValide } from "@/lib/codePostal";
import { COUNTRIES } from "@/lib/countries";
import { langueCommande } from "@/lib/email-i18n";
import { signalerPanne } from "@/lib/alerteServeur";

/* Prepare le paiement d'un poster 30x40 pour un portrait deja livre.

   Le PaymentIntent porte le type « portrait_order » et une preuve de caisse,
   comme une commande normale : la page de succes et le webhook le finalisent
   sans branche a part. La commande est creee ici, en attente, AVANT le
   paiement — exactement comme `/api/order/create` le fait pour la caisse. */

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
  apiVersion: "2026-02-25.clover",
});

const court = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    const orderId = typeof body?.token === "string" ? parseOrderTrackingToken(body.token) : null;
    const origine = orderId ? await getOrderById(orderId) : null;
    if (!commandeTirable(origine)) {
      return NextResponse.json({ error: "Commande indisponible." }, { status: 404 });
    }

    const a = body?.adresse && typeof body.adresse === "object" ? body.adresse : {};
    const nom = court(a.name, 120);
    const ligne1 = court(a.line1, 200);
    const ligne2 = court(a.line2, 200);
    const ville = court(a.city, 100);
    const codePostal = court(a.postal_code, 20);
    const pays = court(a.country, 2).toUpperCase();
    const telephone = court(a.phone, 40);
    if (!nom || !ligne1 || !ville || !COUNTRIES.some((c) => c.code === pays)) {
      return NextResponse.json({ error: "Adresse incomplète." }, { status: 400 });
    }
    if (!codePostalValide(pays, codePostal)) {
      return NextResponse.json({ error: "Code postal invalide pour ce pays." }, { status: 400 });
    }

    const devis = await devisTirage(origine);
    const lang = langueCommande(origine);
    const ref = origine.id.slice(0, 8);
    const optionsOrigine = (origine.options ?? {}) as unknown as Record<string, unknown>;
    const options = {
      ...optionsOrigine,
      printKey: "posterSimple",
      printOption: decrireSupport({ ...optionsOrigine, printKey: "posterSimple" } as Parameters<typeof decrireSupport>[0]).libelle,
      /* Rien de ce qui a deja ete livre ou paye sur la commande d'origine. */
      express: false,
      carteVoeux: false,
      calendrier: false,
      gift: null,
      shippingAmount: devis.port > 0 ? devis.port : undefined,
      tirageDe: origine.id,
      description: `Poster 30×40 du portrait #${ref} (déjà validé : imprimer tel quel)`,
      phone: telephone || null,
      postalCode: codePostal || null,
      city: ville,
      country: pays,
      addressLine2: ligne2 || null,
    };

    const proof = newCheckoutProof();
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(devis.total * 100),
      currency: devis.devise.toLowerCase(),
      description: `Poster 30x40 du portrait Cartoonova #${ref}`,
      receipt_email: origine.customer_email,
      automatic_payment_methods: { enabled: true },
      /* Meme exclusion que la caisse : Amazon Pay n'est pas configure. */
      excluded_payment_method_types: ["amazon_pay"],
      shipping: {
        name: nom,
        phone: telephone || undefined,
        address: { line1: ligne1, line2: ligne2 || undefined, city: ville, postal_code: codePostal || undefined, country: pays },
      },
      metadata: {
        type: "portrait_order",
        checkout_proof_hash: proof.hash,
        checkout_proof_expires_at: proof.expiresAt,
        tirage_de: origine.id,
        style: typeof optionsOrigine.style === "string" ? optionsOrigine.style.slice(0, 40) : "",
        promo_code: "",
        subtotal: devis.poster.toFixed(2),
        discount: "0.00",
        shipping: devis.port.toFixed(2),
        options: "",
        lang,
      },
    });

    /* Le portrait est deja valide par le client : on reprend l'image livree et
       on la marque confirmee pour l'impression. Les photos suivent, pour que
       la commande ne reclame rien au client. */
    await sql`
      INSERT INTO orders (
        payment_intent_id, customer_email, customer_name, customer_address,
        total_price, currency, options, photo_urls, status, detected_country, langue,
        final_image_url, poster_confirmation_status, poster_confirmation_image_url,
        poster_confirmation_responded_at
      ) VALUES (
        ${paymentIntent.id},
        ${origine.customer_email},
        ${nom},
        ${ligne1},
        ${devis.total},
        ${devis.devise},
        ${JSON.stringify(options)}::text::jsonb,
        ${JSON.stringify(origine.photo_urls ?? [])}::text::jsonb,
        ${"PENDING"},
        ${origine.detected_country ?? null},
        ${lang},
        ${origine.final_image_url},
        ${"confirmed"},
        ${origine.final_image_url},
        NOW()
      )
      ON CONFLICT (payment_intent_id) DO NOTHING
    `;

    return setCheckoutProofCookie(
      NextResponse.json({ clientSecret: paymentIntent.client_secret }),
      paymentIntent.id,
      proof.token
    );
  } catch (erreur) {
    await signalerPanne("creation du paiement (poster d'un portrait livre)", erreur);
    return NextResponse.json({ error: "Erreur Stripe." }, { status: 500 });
  }
}
