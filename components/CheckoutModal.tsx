"use client";
import { storageDisplayUrl } from "@/lib/storageDisplay";

import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import { lireOrigine } from "@/lib/origineVisite";
import { localGiftGuide } from "@/lib/giftGuideLocal";
import {
  loadStripe,
  type StripeElementLocale,
  type StripeElementsOptions,
  type StripeExpressCheckoutElementConfirmEvent,
} from "@stripe/stripe-js";
import { Elements, PaymentElement, ExpressCheckoutElement, useStripe, useElements } from "@stripe/react-stripe-js";
import { useCurrency } from "@/components/CurrencyProvider";
import { useLocale, useTranslations } from "next-intl";
import { contexteCaisse, mesure, filmerCaisse } from "@/lib/analytics";
import { MESURES } from "@/lib/evenementsMesure";
import { enCentimes, mesurerPixelChatgpt } from "@/lib/pixelChatgpt";
import { COUNTRIES, getCallingCode } from "@/lib/countries";
import type { PrintKey } from "@/lib/pricing";
import Icone from "@/components/tj/Icone";
import { useRetourFerme } from "@/lib/useRetourFerme";
import { emailValide, suggestionEmail } from "@/lib/email";
import { codePostalValide } from "@/lib/codePostal";
import { OCCASIONS, type Occasion } from "@/lib/occasions";
import { useSuggestionsAdresse, type AdresseSuggeree } from "@/lib/useSuggestionsAdresse";

const stripePromise = loadStripe(process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY!);

/* ─── Shared input style ──────────────────────────────────────────── */
const inputClass =
  "champ-ligne";
const labelClass = "champ-etiquette";

/* ─── Types ───────────────────────────────────────────────────────── */
interface OrderConfig {
  checkoutId?: string;
  /** Visuel du produit, montre dans le recapitulatif tant qu'aucune photo n'est envoyee. */
  imageProduit?: string;
  format: "portrait" | "fullbody";
  people: number;
  animals: number;
  background: string;
  printOption: string;
  /** Cle stable du support choisi — sert au calcul du prix cote serveur. */
  printKey: PrintKey;
  /** Options payantes : refacturees cote serveur, comme le reste. */
  banner: boolean;
  extraDecor: boolean;
  /** Cle du second decor, pour l'illustrateur (null sans l'option). */
  extraDecorKey: string | null;
  express: boolean;
  /** Options numeriques de saison (carte de voeux, calendrier 2027). Facultatives : absentes = non choisies. */
  carteVoeux?: boolean;
  calendrier?: boolean;
  /** Livraison comprise dans `total` (impressions seulement), pour la montrer a part. */
  shipping: number;
  total: number;
  description: string;
  photoUrls: string[];
  style: string;
}

/** Pays de `COUNTRIES` que l'ExpressCheckoutElement de Stripe refuse comme
    destination (verifie le 2 octobre 2026 contre la liste renvoyee par Stripe) :
    Cuba, sous sanctions, et trois territoires americains qu'il ne connait que
    sous « US ». */
const PAYS_HORS_STRIPE = new Set(["CU", "VI", "MP", "AS"]);

/** Message lisible d'une erreur attrapee, quelle que soit sa forme. */
function messageErreur(err: unknown): string {
  return err instanceof Error && err.message ? err.message : "Une erreur technique est survenue.";
}

function mesurerErreurCaisse(config: OrderConfig, step: "prepare" | "validate" | "create_order" | "confirm", code: string, method?: string, status?: number) {
  mesure(MESURES.erreurCaisse, {
    checkout_id: config.checkoutId,
    style: config.style,
    step,
    method,
    code: /^[a-z0-9_]{1,80}$/.test(code) ? code : "unknown",
    http_status: status,
  });
}

/** Langue de la page en cours. La page de succes vit hors de [locale] :
    sans ce parametre, elle ne savait pas dans quelle langue repondre. */
const langueCourante = () => document.documentElement.lang || "fr";

/** Ce que le serveur a besoin de connaitre pour recalculer le prix lui-meme. */
const pricingPayload = (orderConfig: OrderConfig) => ({
  format: orderConfig.format,
  people: orderConfig.people,
  animals: orderConfig.animals,
  printKey: orderConfig.printKey,
  banner: orderConfig.banner,
  extraDecor: orderConfig.extraDecor,
  express: orderConfig.express,
  carteVoeux: orderConfig.carteVoeux === true,
  calendrier: orderConfig.calendrier === true,
});

/** Options cadeau saisies a l'etape 1. */
interface OptionsCadeau {
  message: string | null;
  recipientEmail: string | null;
  deliverAfter: string | null;
}

/** Coordonnees envoyees avec la commande en attente. */
interface FormDataCaisse {
  email: string;
  firstName?: string;
  lastName?: string;
  address?: string;
  addressLine2?: string;
  city?: string;
  postalCode?: string;
  country?: string;
  /** Code ISO du pays : le libelle traduit ne permet pas de controler le code postal. */
  countryCode?: string;
  phone?: string;
  gift?: OptionsCadeau | null;
  /** Pour quelle occasion, si le client l'a dit. */
  occasion?: Occasion | null;
}

/** Identifiant du PaymentIntent tire de son secret (pi_xxx_secret_yyy). */
function idPaymentIntent(clientSecret: string): string {
  const match = clientSecret.match(/^(pi_[^_]+)/);
  return match ? match[1] : "";
}

/* Enregistre la commande en PENDING avant la confirmation Stripe.
   Sortie de PaymentForm : le paiement express de l'etape 1 doit l'appeler
   lui aussi, avec les coordonnees que le portefeuille lui donne au lieu de
   celles du formulaire. Une seule copie de ce corps de requete, sinon les
   deux chemins finissent par envoyer des commandes differentes. */
async function insererCommandeEnAttente(
  clientSecret: string,
  formData: FormDataCaisse,
  orderConfig: OrderConfig
): Promise<void> {
  const paymentIntentId = idPaymentIntent(clientSecret);
  if (!paymentIntentId) {
    /* Rien de plus dans la console : le navigateur du client n'a pas a y
       voir son secret de paiement ni son adresse (journaux retires le
       2 octobre 2026, ils exposaient e-mail et clientSecret). */
    console.error("[CHECKOUT] identifiant de paiement introuvable");
    throw new Error("PaymentIntent ID manquant.");
  }
  const detectedCountry = document.cookie.match(/(?:^| )cartoonova_country=([^;]+)/)?.[1] || null;

  const res = await fetch("/api/order/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      paymentIntentId,
      ...contexteCaisse(orderConfig.checkoutId),
      origine: lireOrigine(),
      email: formData.email,
      firstName: formData.firstName,
      lastName: formData.lastName,
      address: formData.address,
      addressLine2: formData.addressLine2,
      city: formData.city,
      postalCode: formData.postalCode,
      country: formData.country,
      countryCode: formData.countryCode,
      occasion: formData.occasion ?? null,
      phone: formData.phone,
      format: orderConfig.format,
      people: orderConfig.people,
      animals: orderConfig.animals,
      background: orderConfig.background,
      printOption: orderConfig.printOption,
      /* La cle du support, en plus de son libelle traduit : c'est elle qui
         permettra de savoir si la commande part a l'impression, sans
         dependre de la langue du client. */
      printKey: orderConfig.printKey,
      extraDecorKey: orderConfig.extraDecorKey,
      // Montant et devise ne sont pas transmis : le serveur les lit sur le
      // PaymentIntent Stripe, seule source fiable de ce qui a ete paye.
      description: orderConfig.description,
      photoUrls: orderConfig.photoUrls,
      style: orderConfig.style,
      detectedCountry,
      gift: formData.gift ?? null,
    }),
  });

  if (!res.ok) {
    console.error("[CHECKOUT] enregistrement de la commande refuse :", res.status);
    throw new Error("Erreur lors de l'enregistrement de la commande.");
  }

}

/* Habillage de l'iframe Stripe. Il portait encore le theme neo-brutaliste du
   site precedent : bordures noires de 2px, ombre portee dure « 4px 4px 0
   noir », jaune #facc15 (celui de Tailwind, pas le notre) et une police
   Poppins que le site ne charge plus depuis le passage a ToonJaune — le cadre
   de paiement s'affichait donc dans une autre typographie, une autre couleur
   et un autre style que la modale qui l'entoure. Recale sur les jetons :
   #E9BA3B, encre #2A2552, rayon 14. Sorti du rendu : les deux <Elements>
   (express de l'etape 1, formulaire de l'etape 2) doivent avoir le meme. */
const apparenceStripe: StripeElementsOptions["appearance"] = {
  theme: "flat",
  variables: {
    colorBackground: "#FFFFFF",
    colorPrimary: "#E9BA3B",
    colorText: "#2A2552",
    colorTextSecondary: "#5A5578",
    colorDanger: "#C8202F",
    borderRadius: "14px",
    spacingUnit: "4px",
    /* Rebond est servi depuis /public : une iframe d'un autre domaine ne
       peut pas la charger sans en-tetes CORS. Pile systeme plutot qu'une
       police fantome. */
    fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    fontWeightNormal: "500",
  },
  rules: {
    ".Input": {
      border: "1.5px solid rgba(42, 37, 82, .18)",
      boxShadow: "none",
      padding: "12px 14px",
    },
    ".Input:focus": {
      border: "1.5px solid transparent",
      outline: "2px solid #E9BA3B",
      boxShadow: "none",
    },
    ".Label": {
      fontWeight: "700",
      fontSize: "12.5px",
      textTransform: "uppercase",
      letterSpacing: ".05em",
      color: "#5A5578",
    },
    ".AccordionItem": {
      border: "1.5px solid rgba(42, 37, 82, .18)",
      borderRadius: "14px",
      marginBottom: "10px",
      boxShadow: "none",
    },
    ".AccordionItem--selected": {
      backgroundColor: "#FFF9ED",
      border: "2px solid #E9BA3B",
    },
    ".Tab": {
      border: "1.5px solid rgba(42, 37, 82, .18)",
      borderRadius: "14px",
      boxShadow: "none",
    },
    ".Tab--selected": {
      backgroundColor: "#FFF9ED",
      border: "2px solid #E9BA3B",
      color: "#2A2552",
    },
  },
};

/* ─── Paiement express a l'etape 1 ─────────────────────────────────────
   Apple Pay / Google Pay n'apparaissaient qu'a l'etape 2, APRES la saisie de
   l'e-mail — et pour un poster, des treize champs d'adresse. Or le premier
   segment du site est l'iPhone sous Safari : le portefeuille connait deja
   l'e-mail, le nom, l'adresse et le telephone. On le propose donc en tete de
   l'etape 1 et on lit ces coordonnees dans l'evenement de confirmation. */
function ExpressEtape1({
  clientSecret,
  orderConfig,
  estPhysique,
  emailSaisi,
  cadeau,
  occasion,
  nomPays,
}: {
  clientSecret: string;
  orderConfig: OrderConfig;
  estPhysique: boolean;
  occasion: Occasion | null;
  /** E-mail deja tape, en secours si le portefeuille n'en donne pas. */
  emailSaisi: string;
  cadeau: OptionsCadeau | null;
  /** Libelle traduit d'un code pays, comme le formulaire l'envoie. */
  nomPays: (code: string) => string;
}) {
  const t = useTranslations("checkout");
  const stripe = useStripe();
  const elements = useElements();
  const [disponible, setDisponible] = useState(false);
  const [error, setError] = useState("");

  const confirmer = async (event: StripeExpressCheckoutElementConfirmEvent) => {
    if (!stripe || !elements) {
      event.paymentFailed({ reason: "fail" });
      return;
    }
    setError("");
    mesure(MESURES.paiementLance, {
      checkout_id: orderConfig.checkoutId,
      method: "express_etape1",
      wallet: event.expressPaymentType,
      value: orderConfig.total,
      style: orderConfig.style,
    });

    const email = (event.billingDetails?.email || emailSaisi).trim();
    if (!emailValide(email)) {
      // Ne devrait pas arriver avec `emailRequired` : sans e-mail, la commande
      // ne pourrait ni etre confirmee ni livree.
      event.paymentFailed({ reason: "fail" });
      mesurerErreurCaisse(orderConfig, "validate", "invalid_email", "express_etape1");
      setError(t("errorValidEmail"));
      return;
    }

    /* Le nom et l'adresse viennent de la livraison pour un poster ; sinon de
       la facturation, qui suffit a nommer le client d'un fichier numerique. */
    const livraison = event.shippingAddress;
    const nomComplet = (livraison?.name || event.billingDetails?.name || "").trim();
    const [prenom, ...resteNom] = nomComplet.split(/\s+/);
    const adresse = estPhysique ? livraison?.address : undefined;

    const formData: FormDataCaisse = {
      email,
      firstName: prenom || undefined,
      lastName: resteNom.join(" ") || undefined,
      address: adresse?.line1,
      addressLine2: adresse?.line2 ?? undefined,
      city: adresse?.city,
      postalCode: adresse?.postal_code,
      country: adresse?.country ? nomPays(adresse.country) : undefined,
      countryCode: adresse?.country || undefined,
      phone: event.billingDetails?.phone || undefined,
      gift: cadeau,
      occasion,
    };

    let etape: "create_order" | "confirm" = "create_order";
    try {
      // Avant la confirmation : la redirection fait perdre le contexte JS.
      await insererCommandeEnAttente(clientSecret, formData, orderConfig);

      etape = "confirm";
      const { error: stripeError } = await stripe.confirmPayment({
        elements,
        clientSecret,
        confirmParams: { return_url: `${window.location.origin}/success?lang=${langueCourante()}` },
      });

      // Arriver ici veut dire que la redirection n'a pas eu lieu.
      if (stripeError) {
        mesurerErreurCaisse(orderConfig, "confirm", stripeError.code ?? stripeError.type, "express_etape1");
        setError(stripeError.message || t("errorTechnical"));
      } else {
        window.location.href = `/success?payment_intent=${idPaymentIntent(clientSecret)}&lang=${langueCourante()}`;
      }
    } catch (err) {
      // Ferme la feuille du portefeuille : sinon elle tourne jusqu'au delai.
      event.paymentFailed({ reason: "fail" });
      mesurerErreurCaisse(orderConfig, etape, "request_failed", "express_etape1");
      setError(messageErreur(err));
    }
  };

  return (
    /* Masque tant que Stripe n'a pas dit quels boutons il peut afficher :
       sans portefeuille (Firefox, Android sans Google Pay), un titre
       « Achat express » au-dessus d'un vide ferait croire a une panne. */
    <div className={disponible ? "caisse-express" : "caisse-express caisse-express--attente"}>
      <div className="bloc">
        <div className="bloc__tete">
          <Icone nom="eclair" taille={17} />
          {t("expressCheckout")}
        </div>
        <ExpressCheckoutElement
          options={{
            emailRequired: true,
            // Le transporteur a besoin d'un telephone, comme dans le formulaire.
            phoneNumberRequired: estPhysique,
            shippingAddressRequired: estPhysique,
            /* Un seul code refuse par Stripe fait echouer la creation de
               l'element, et la caisse entiere plantait pour un tirage. Le
               formulaire classique garde ces pays. */
            allowedShippingCountries: estPhysique
              ? COUNTRIES.map((c) => c.code).filter((c) => !PAYS_HORS_STRIPE.has(c))
              : undefined,
            /* Apple Pay refuse d'ouvrir une feuille avec adresse de livraison
               sans au moins un tarif. Le PaymentIntent porte deja la livraison
               dans son montant : le tarif reste a zero, sinon la feuille la
               compterait deux fois. Seul le libelle dit qu'elle est comprise. */
            shippingRates: estPhysique
              ? [{ id: "livraison-incluse", amount: 0, displayName: t("expressShippingIncluded") }]
              : undefined,
          }}
          onReady={({ availablePaymentMethods }) => setDisponible(Boolean(availablePaymentMethods))}
          // Aucun calcul de port selon l'adresse : on accepte tout pays propose.
          onShippingAddressChange={({ resolve }) => resolve()}
          onConfirm={confirmer}
        />
        {error && (
          <p className="alerte alerte--erreur" role="alert">
            <Icone nom="alerte" taille={15} />
            {error}
          </p>
        )}
      </div>
      <div className="separateur-ou">{t("expressOrFillIn")}</div>
    </div>
  );
}

/* ─── Payment Form ────────────────────────────────────────────────── */
function PaymentForm({
  onClose,
  clientSecret,
  formData,
  orderConfig,
  montant,
}: {
  onClose: () => void;
  clientSecret: string;
  /** Montant du a payer, deja formate dans la devise du visiteur. */
  montant: string;
  formData: FormDataCaisse;
  orderConfig: OrderConfig;
}) {
  const t = useTranslations("checkout");
  const stripe = useStripe();
  const elements = useElements();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // Temps de chargement du formulaire Stripe, mesure a son affichage.
  const [monteLe] = useState(() => Date.now());

  const getPaymentIntentId = () => idPaymentIntent(clientSecret);

  // Insert order as PENDING in PostgreSQL
  const insertPendingOrder = () => insererCommandeEnAttente(clientSecret, formData, orderConfig);

  // ─── Card payment flow ─────────────────────────────────────────────
  const handleCardPayment = async () => {
    if (!stripe || !elements) {
      console.error("[CARD] Stripe pas pret");
      setError("Le système de paiement n'est pas prêt.");
      return;
    }

    setLoading(true);
    setError("");
    mesure(MESURES.paiementLance, { checkout_id: orderConfig.checkoutId, method: "card", value: orderConfig.total, style: orderConfig.style });

    let etape: "validate" | "create_order" | "confirm" = "validate";
    try {
      // 1. Validate elements
      const { error: submitError } = await elements.submit();
      if (submitError) {
        console.error("[CARD] validation refusee :", submitError.type, submitError.code ?? "");
        mesurerErreurCaisse(orderConfig, "validate", submitError.code ?? submitError.type, "card");
        setError(submitError.message || "Erreur de validation.");
        return;
      }

      // 2. Insert PENDING order
      etape = "create_order";
      await insertPendingOrder();

      // 3. Confirm payment
      etape = "confirm";
      const successUrl = `${window.location.origin}/success?lang=${langueCourante()}`;

      const { error: stripeError, paymentIntent } = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: successUrl },
        redirect: "if_required",
      });

      if (stripeError) {
        console.error("[CARD] paiement refuse :", stripeError.type, stripeError.code ?? "");
        mesurerErreurCaisse(orderConfig, "confirm", stripeError.code ?? stripeError.type, "card");
        setError(stripeError.message || "Erreur de paiement.");
      } else if (paymentIntent) {
        // Payment succeeded inline — manually redirect
        const redirectUrl = `/success?payment_intent=${paymentIntent.id}&lang=${langueCourante()}`;
        window.location.href = redirectUrl;
      }
      // Ni erreur ni PaymentIntent : Stripe a deja redirige vers la page de succes.
    } catch (err) {
      console.error("[CARD] erreur inattendue :", err instanceof Error ? err.name : "inconnue");
      mesurerErreurCaisse(orderConfig, etape, "request_failed", "card");
      setError(messageErreur(err));
    } finally {
      setLoading(false);
    }
  };

  // ─── Express Checkout flow (Apple Pay / Google Pay) ────────────────
  const handleExpressPayment = async () => {
    if (!stripe || !elements) {
      console.error("[EXPRESS] Stripe pas pret");
      return;
    }

    setLoading(true);
    setError("");
    mesure(MESURES.paiementLance, { checkout_id: orderConfig.checkoutId, method: "express", value: orderConfig.total, style: orderConfig.style });

    let etape: "create_order" | "confirm" = "create_order";
    try {
      // 1. Do NOT call elements.submit() — the wallet already submitted
      // 2. Insert PENDING order BEFORE confirming (redirect will lose JS context)
      await insertPendingOrder();

      // 3. Confirm — no redirect option = defaults to "always"
      etape = "confirm";
      const successUrl = `${window.location.origin}/success?lang=${langueCourante()}`;

      const { error: stripeError } = await stripe.confirmPayment({
        elements,
        confirmParams: { return_url: successUrl },
      });

      // If we reach here, there was an error (redirect didn't happen)
      if (stripeError) {
        console.error("[EXPRESS] paiement refuse :", stripeError.type, stripeError.code ?? "");
        mesurerErreurCaisse(orderConfig, "confirm", stripeError.code ?? stripeError.type, "express");
        setError(stripeError.message || "Erreur de paiement.");
      } else {
        // Fallback: shouldn't happen but just in case
        const piId = getPaymentIntentId();
        window.location.href = `/success?payment_intent=${piId}&lang=${langueCourante()}`;
      }
    } catch (err) {
      console.error("[EXPRESS] erreur inattendue :", err instanceof Error ? err.name : "inconnue");
      mesurerErreurCaisse(orderConfig, etape, "request_failed", "express");
      setError(messageErreur(err));
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await handleCardPayment();
  };

  return (
    /* Le formulaire EST l'etage central de la modale : c'est lui qui defile,
       et son pied reste visible. Avant, les deux boutons se trouvaient au bas
       d'un bloc qui defilait avec le reste. */
    <form onSubmit={handleSubmit} className="paiement-forme">
      <div className="modale__corps">
        <div className="recap-commande">
          <span className="recap-commande__photo">
            {orderConfig.photoUrls[0] ? (
              /* Blob Vercel : hors du domaine configure pour l'optimiseur. */
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={storageDisplayUrl(orderConfig.photoUrls[0])} alt="" />
            ) : orderConfig.imageProduit ? (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img src={orderConfig.imageProduit} alt="" />
            ) : (
              <Icone nom="image" taille={22} />
            )}
          </span>
          <div className="recap-commande__corps">
            <div className="recap-commande__support">{orderConfig.printOption}</div>
            <p className="recap-commande__detail" data-prive>{formData.email}</p>
          </div>
          <div className="recap-commande__prix">
            <b>{montant}</b>
          </div>
        </div>

        {/* Achat express : Apple Pay / Google Pay natifs. */}
        <div className="bloc">
          <div className="bloc__tete">
            <Icone nom="eclair" taille={17} />
            {t("expressCheckout")}
          </div>
          <ExpressCheckoutElement
            onConfirm={async () => {
              await handleExpressPayment();
            }}
          />
        </div>

        <div className="separateur-ou">{t("or")}</div>

        <div className="bloc">
          <div className="bloc__tete">
            <Icone nom="carte-bancaire" taille={17} />
            {t("cardPayment")}
          </div>
          <PaymentElement
            onReady={() =>
              mesure(MESURES.formulairePaiementPret, { checkout_id: orderConfig.checkoutId, context: "portrait", load_ms: Date.now() - monteLe })
            }
            onLoadError={(e) =>
              mesure(MESURES.formulairePaiementErreur, { checkout_id: orderConfig.checkoutId, context: "portrait", type: e.error?.type ?? null })
            }
            options={{
              /* Le formulaire de carte s'ouvre d'emblee. En accordeon replie,
                 il fallait d'abord toucher « Carte bancaire » : un geste de
                 plus, sur un ecran ou rien ne disait qu'il fallait le faire.
                 La carte passe en tete pour que ce soit elle qui soit ouverte,
                 les autres moyens suivent dans l'ordre choisi par Stripe. */
              layout: {
                type: "accordion",
                defaultCollapsed: false,
                radios: false,
                spacedAccordionItems: true,
              },
              paymentMethodOrder: ["card"],
              fields: {
                billingDetails: {
                  email: "auto" as const,
                  name: "auto" as const,
                  phone: "auto" as const,
                  address: "auto" as const,
                },
              },
            }}
          />
        </div>

        {error && (
          <p className="alerte alerte--erreur" role="alert">
            <Icone nom="alerte" taille={16} />
            {error}
          </p>
        )}
      </div>

      <div className="modale__pied">
        <div className="modale__pied-duo">
          <button type="button" onClick={onClose} className="bouton bouton--fantome">
            {t("cancel")}
          </button>
          <button type="submit" disabled={!stripe || loading} className="bouton bouton--primaire">
            {loading ? t("paymentInProgress") : t("payNow")}
          </button>
        </div>
      </div>
    </form>
  );
}

/* ═══ MODAL ═══════════════════════════════════════════════════════════ */
export default function CheckoutModal({
  open,
  onClose,
  orderConfig,
  supplementPoster,
  supplementToile,
  onChangerSupport,
  packNoel,
}: {
  open: boolean;
  onClose: () => void;
  orderConfig: OrderConfig;
  /** Prix du poster simple dans la devise courante, pour la case de la caisse. */
  supplementPoster?: number;
  /** Prix de la toile, proposee a cote du poster pour Noel (« prete a offrir »). */
  supplementToile?: number;
  /** Change le support sur la fiche ; la caisse suit par `orderConfig`. */
  onChangerSupport?: (support: PrintKey) => void;
  /** Pack Noel (carte de voeux + calendrier), en saison seulement. */
  packNoel?: { supplement: number; actif: boolean; basculer: (on: boolean) => void };
}) {
  const t = useTranslations("checkout");
  /* La case « ajoute le poster » ne s'affiche qu'a qui a choisi le numerique.
     Une fois cochee, la commande devient un poster : on retient qu'elle l'est
     devenue ICI, pour laisser la case visible et decochable. */
  const [posterAjoute, setPosterAjoute] = useState<null | "posterSimple" | "canvas">(null);
  /* Meme logique pour le Pack Noel : la case reste visible une fois cochee,
     avec le prix qu'elle affichait au moment du clic. */
  const [packAjoute, setPackAjoute] = useState<number | null>(null);
  const [step, setStep] = useState<"info" | "payment" | "success">("info");
  const [clientSecret, setClientSecret] = useState("");
  /* Montant pour lequel `clientSecret` vaut, en etat et non plus seulement en
     reference : le paiement express de l'etape 1 en depend pour s'afficher,
     et une reference lue au rendu ne redessine rien quand elle change. */
  const [signatureSecret, setSignatureSecret] = useState("");
  const [loadingIntent, setLoadingIntent] = useState(false);
  const [processing, setProcessing] = useState(false);

  // Form fields
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [address, setAddress] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [city, setCity] = useState("");
  const [postalCode, setPostalCode] = useState("");
  // La fiche charge cette modale avec ssr: false : le cookie est disponible
  // des son premier rendu, sans changer le HTML pendant une hydratation.
  const [countryCode, setCountryCode] = useState(() => {
    const detected = typeof document === "undefined" ? undefined
      : document.cookie.match(/(?:^| )cartoonova_country=([^;]+)/)?.[1]?.toUpperCase();
    return detected && COUNTRIES.some((c) => c.code === detected) ? detected : "FR";
  });
  /* Suggestions d'adresse : actives pendant la frappe dans le champ adresse,
     coupees des qu'une proposition est choisie ou que le champ est quitte. */
  const locale = useLocale();
  const [rechercheAdresse, setRechercheAdresse] = useState(false);
  const [indexAdresse, setIndexAdresse] = useState(-1);
  const { suggestions: adresses, source: sourceAdresse } = useSuggestionsAdresse(
    address,
    countryCode,
    locale,
    rechercheAdresse
  );
  const choisirAdresse = (a: AdresseSuggeree) => {
    setAddress(a.ligne1);
    setPostalCode(a.codePostal);
    setCity(a.ville);
    setRechercheAdresse(false);
    setIndexAdresse(-1);
    mesure(MESURES.adresseSuggeree, { country: countryCode, style: orderConfig.style });
    document.getElementById("checkout-adresse2")?.focus();
  };
  const [phonePrefix, setPhonePrefix] = useState(() => getCallingCode(countryCode));
  const [phone, setPhone] = useState("");
  const [formError, setFormError] = useState("");
  const tCountry = useTranslations("checkout.countries");

  // Options cadeau
  const [estCadeau, setEstCadeau] = useState(false);
  /* Facultatif : sert a savoir pour quoi on achete, et donc quoi mettre dans
     les annonces. Rien n'est choisi par defaut. */
  const [occasion, setOccasion] = useState<Occasion | null>(null);
  const [messageCadeau, setMessageCadeau] = useState("");
  const [emailDestinataire, setEmailDestinataire] = useState("");
  const [dateRemise, setDateRemise] = useState("");

  /* Une date de remise dans le passe n'a pas de sens : le selecteur commence
     demain. Calcule une fois au montage — `new Date()` au rendu changerait de
     valeur a chaque passage et ferait diverger serveur et navigateur. */
  const [demain] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    return d.toISOString().slice(0, 10);
  });

  // Code promo
  const [promoInput, setPromoInput] = useState("");
  const [promoChecking, setPromoChecking] = useState(false);
  const [promoError, setPromoError] = useState("");
  const [applied, setApplied] = useState<{ code: string; discount: number; total: number } | null>(null);
  /* Le champ promo est replie derriere un lien. La boutique n'a aucun code
     public : un champ visible envoyait les gens en chercher un ailleurs, et
     certains ne revenaient pas. Il reste ouvert des qu'il a quelque chose a
     montrer (code accepte ou refus). */
  const [promoOuvert, setPromoOuvert] = useState(false);
  const promoVisible = promoOuvert || Boolean(applied) || Boolean(promoError);

  /* Comparaison sur la cle du support, pas sur son libelle : `printOption` est
     traduit, et vaut "Digitale" en italien. La comparaison au mot "Digital"
     echouait donc, et le client italien devait remplir nom, adresse, ville,
     code postal et telephone — 13 champs — pour recevoir un fichier par
     e-mail. `printKey` est stable quelle que soit la langue. */
  const isDigital = orderConfig.printKey === "digital";
  const { currency, formatRaw: formatPrice } = useCurrency();
  /* Lue dans l'effet d'ouverture sans en devenir une dependance, comme la configuration. */
  const deviseCourante = useRef(currency);
  const configCourante = useRef(orderConfig);
  useLayoutEffect(() => {
    deviseCourante.current = currency;
    configCourante.current = orderConfig;
  }, [currency, orderConfig]);

  /** Signature du montant pour lequel `clientSecret` a ete cree, "" si aucun. */
  const signaturePreparee = useRef("");
  /** Numero de la derniere requete lancee : une reponse plus ancienne est ignoree. */
  const numeroRequete = useRef(0);

  // Ajuster uniquement l'etat de cette modale avant de rendre sa fermeture.
  const [ouverturePrecedente, setOuverturePrecedente] = useState(open);
  if (ouverturePrecedente !== open) {
    setOuverturePrecedente(open);
    if (!open) {
      setStep("info");
      setClientSecret("");
      setSignatureSecret("");

      setFormError("");
      setPromoOuvert(false);
      setPromoInput("");
      setPromoError("");
      setApplied(null);
      setEstCadeau(false);
      setOccasion(null);
      setMessageCadeau("");
      setEmailDestinataire("");
      setDateRemise("");
      setPosterAjoute(null);
      setPackAjoute(null);
    }
  }

  // Invalider les requetes fermees et mesurer uniquement les ouvertures.
  useEffect(() => {
    if (!open) {
      signaturePreparee.current = "";
      numeroRequete.current++;
      return;
    }
    /* Lu dans une reference : `orderConfig` est un objet neuf a chaque rendu
       de la fiche — qui se re-rend a chaque defilement, pour sa barre
       collante. En dependance, il faisait partir cet evenement en rafale :
       236 « caisse ouverte » pour une seule personne le 13 juillet 2026. */
    const config = configCourante.current;
    filmerCaisse();
    mesure(MESURES.caisseOuverte, {
      checkout_id: config.checkoutId,
      style: config.style,
      value: config.total,
      format: config.format,
      print_option: config.printOption,
      people: config.people,
      animals: config.animals,
    });
    mesurerPixelChatgpt("checkout_started", {
      type: "contents",
      amount: enCentimes(config.total),
      currency: deviseCourante.current,
      contents: [{ id: config.style, content_type: "product", quantity: 1 }],
    });
  }, [open]);

  /* Une boite de dialogue doit se fermer a Echap, et la page derriere ne doit
     pas defiler quand on fait defiler la modale. Ni l'un ni l'autre n'etait
     gere : sur mobile, un doigt sur le formulaire emportait la fiche produit. */
  const boiteRef = useRef<HTMLDivElement>(null);

  /* Fermeture sans achat.
     C'est le trou le plus large de la mesure actuelle : la caisse s'ouvrait,
     et si le client repartait, plus rien. Un depart a l'etape « adresse » et
     un depart devant le formulaire de carte sont deux problemes sans rapport
     — l'un est un formulaire trop long, l'autre une hesitation sur le
     paiement — et rien ne permettait de les distinguer.
     `step` est lu dans une reference : le gestionnaire de fermeture est fige
     a la premiere ouverture et lirait sinon toujours "info". */
  const etapeCourante = useRef(step);
  useLayoutEffect(() => {
    etapeCourante.current = step;
  }, [step]);

  const fermer = useCallback(() => {
    if (etapeCourante.current !== "success") {
      mesure(MESURES.caisseAbandonnee, {
        checkout_id: orderConfig.checkoutId,
        step: etapeCourante.current,
        style: orderConfig.style,
        value: orderConfig.total,
        print_option: orderConfig.printOption,
      });
    }
    onClose();
  }, [onClose, orderConfig.checkoutId, orderConfig.style, orderConfig.total, orderConfig.printOption]);

  /* Retour du telephone = fermer la caisse, quelle que soit l'etape : il
     ramenait a la page precedente et faisait perdre toute la configuration. */
  useRetourFerme(open, fermer);

  useEffect(() => {
    if (!open) return;
    /* Accessibilite : a l'ouverture le focus restait sur le bouton
       « Commander », derriere la fenetre — un lecteur d'ecran ou un clavier
       continuaient de parcourir la fiche. Il entre maintenant dans la caisse
       (sur le champ e-mail), y reste (Tab boucle a l'interieur), et revient
       au bouton d'origine a la fermeture. */
    const declencheur = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(
        boiteRef.current?.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])'
        ) ?? []
      ).filter((el) => el.offsetParent !== null);
    const auClavier = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        fermer();
        return;
      }
      if (e.key !== "Tab") return;
      const liste = focusables();
      if (!liste.length) return;
      const premier = liste[0];
      const dernier = liste[liste.length - 1];
      const actif = document.activeElement;
      if (e.shiftKey && (actif === premier || !boiteRef.current?.contains(actif))) {
        e.preventDefault();
        dernier.focus();
      } else if (!e.shiftKey && (actif === dernier || !boiteRef.current?.contains(actif))) {
        e.preventDefault();
        premier.focus();
      }
    };
    document.addEventListener("keydown", auClavier);
    const debordementInitial = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    /* Sur ecran tactile, donner le focus au champ ouvrirait le clavier et
       masquerait la moitie de la caisse avant meme que le client l'ait lue :
       le focus va alors a la fenetre elle-meme, ce qui suffit aux lecteurs
       d'ecran. Au clavier et a la souris, directement au champ e-mail. */
    const tactile = window.matchMedia("(pointer: coarse)").matches;
    const champEmail = tactile ? null : boiteRef.current?.querySelector<HTMLInputElement>("#checkout-email");
    (champEmail ?? boiteRef.current)?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", auClavier);
      document.body.style.overflow = debordementInitial;
      declencheur?.focus?.({ preventScroll: true });
    };
  }, [open, fermer]);

  const amountDue = applied ? applied.total : orderConfig.total;

  /* ─── preparation anticipee du paiement ───────────────────────────────
     Le PaymentIntent etait cree au clic sur « Continuer vers le paiement » :
     le client attendait alors l'aller-retour serveur (Stripe cree l'intent
     cote API) AVANT que l'iframe de paiement ne commence seulement a se
     monter. On le prepare maintenant des l'ouverture de la modale, pendant
     qu'il remplit ses coordonnees.

     Un intent vaut pour UN montant, et `/api/checkout` en cree un nouveau a
     chaque appel — il n'en met aucun a jour. La signature ci-dessous retient
     le montant pour lequel le secret courant a ete cree ; code promo compris.
     Sans elle, un client qui saisit un code apres l'ouverture paierait le
     montant plein via un secret perime. */
  const signatureMontant = JSON.stringify({
    ...pricingPayload(orderConfig),
    currency,
    promoCode: applied?.code ?? null,
  });
  const preparerPaiement = (signature: string): Promise<boolean> => {
    const numero = ++numeroRequete.current;
    // Pose des maintenant : une seconde passe de l'effet pendant que la
    // requete est en vol ne doit pas creer un intent de plus.
    signaturePreparee.current = signature;
    // Snapshot authorization before the asynchronous request, never at response.
    const guideSession = localGiftGuide.captureCheckout();

    return fetch("/api/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        orderConfig: pricingPayload(orderConfig),
        currency,
        promoCode: applied?.code ?? null,
        description: orderConfig.description,
        style: orderConfig.style,
        // Le serveur refuse de creer un PaymentIntent sans photo.
        photoUrls: orderConfig.photoUrls,
        // Langue du site : c'est elle, et non le pays de l'IP, qui choisira
        // la langue des e-mails et des pages apres-vente.
        lang: locale,
      }),
    })
      .then(async (r) => ({ data: await r.json().catch(() => null), status: r.status, ok: r.ok }))
      .then(({ data, status, ok }) => {
        if (numero !== numeroRequete.current) return false;
        if (!ok || !data?.clientSecret) {
          signaturePreparee.current = "";
          mesurerErreurCaisse(orderConfig, "prepare", ok ? "missing_intent" : "http", undefined, status);
          return false;
        }
        /* On retient le code que le serveur a REELLEMENT accorde, pas celui
           qu'on lui a demande. Un code refuse (expire, inconnu) revient a
           `promoCode: null` et l'intent est deja au montant plein : sans
           cette correction, `setApplied(null)` juste en dessous faisait
           repasser la signature a « sans promo », l'effet ne s'y retrouvait
           plus et creait un troisieme intent pour rien. */
        signaturePreparee.current = JSON.stringify({
          ...pricingPayload(orderConfig),
          currency,
          promoCode: data.promoCode ?? null,
        });
        // Local-only observational linkage, never a paid conversion signal.
        localGiftGuide.attachCheckout(data.clientSecret, guideSession);
        setSignatureSecret(signaturePreparee.current);
        setClientSecret(data.clientSecret);
        // Le serveur fait foi sur le montant : si le code a expire entre la
        // verification et le paiement, l'affichage suit le montant reel.
        if (typeof data.total === "number") {
          setApplied(
            data.promoCode
              ? { code: data.promoCode, discount: data.discount, total: data.total }
              : null
          );
        }
        return true;
      })
      .catch(() => {
        if (numero === numeroRequete.current) {
          signaturePreparee.current = "";
          mesurerErreurCaisse(orderConfig, "prepare", "request_failed");
        }
        return false;
      });
  };

  /* Prepare a l'ouverture, puis a chaque fois que le montant change (code
     promo applique ou retire). En silence : un echec ici ne doit rien
     afficher a quelqu'un qui remplit encore son adresse — `goToPayment`
     reessaiera et parlera, lui. */
  useEffect(() => {
    if (!open || signaturePreparee.current === signatureMontant) return;
    preparerPaiement(signatureMontant);
    // preparerPaiement est recreee a chaque rendu ; la garde de signature
    // ci-dessus est ce qui empeche les appels en double, pas les dependances.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, signatureMontant]);

  /* Le recapitulatif titre deja le support choisi : le repeter dans la ligne
     de detail donnait « Portrait Encadré / Portrait · 1 personne · Namek ·
     Portrait Encadré ». La note libre pour l'artiste, elle, est ajoutee apres
     un « | » et doit rester intacte. */
  const [optionsCommande] = orderConfig.description.split(" | ");
  const detailCommande = optionsCommande
    .split(" · ")
    .filter((part) => part !== orderConfig.printOption)
    .join(" · ");

  const applyPromo = async () => {
    const code = promoInput.trim();
    if (!code || promoChecking) return;

    setPromoChecking(true);
    setPromoError("");

    try {
      const res = await fetch("/api/promo/validate", {
        method: "POST",
        signal: typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(15_000) : undefined,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderConfig: pricingPayload(orderConfig),
          currency,
          promoCode: code,
        }),
      });
      const data = await res.json();

      if (res.ok && data.valid) {
        setApplied({ code, discount: data.discount, total: data.total });
        mesure(MESURES.promoAccepte, { code, discount: data.discount, style: orderConfig.style });
      } else {
        setApplied(null);
        setPromoError(t("promoInvalid"));
        mesure(MESURES.promoRefuse, { code, reason: data.reason ?? "unknown" });
      }
    } catch {
      setApplied(null);
      setPromoError(t("errorTechnical"));
    } finally {
      setPromoChecking(false);
    }
  };

  // Create Payment Intent when moving to payment step (NO DB insert here)
  const goToPayment = () => {
    setFormError("");

    /* Un refus de validation etait invisible : le client restait sur l'etape 1
       et finissait par fermer, ce qui se lisait comme un abandon spontane.
       Nommer le champ fautif est ce qui transforme « le tunnel perd 30 % a
       l'etape adresse » en « le champ telephone perd 30 % ». Seul le nom du
       champ part — jamais sa valeur. */
    const refuser = (champ: string, message: string) => {
      mesure(MESURES.champInvalide, {
        field: champ,
        style: orderConfig.style,
        is_digital: isDigital,
      });
      setFormError(message);
    };

    if (!emailValide(email)) {
      refuser("email", t("errorValidEmail"));
      return;
    }
    if (!isDigital) {
      if (!firstName.trim() || !lastName.trim()) {
        refuser("nom", t("errorNameRequired"));
        return;
      }
      if (!address.trim() || !city.trim() || !postalCode.trim()) {
        refuser("adresse", t("errorAddressRequired"));
        return;
      }
      if (!codePostalValide(countryCode, postalCode)) {
        refuser("code_postal", t("errorPostalCode"));
        return;
      }
      if (!phone.trim()) {
        refuser("telephone", t("errorPhoneRequired"));
        return;
      }
    }

    // L'e-mail du destinataire est facultatif, mais s'il est saisi il doit etre
    // valide : c'est la seule adresse qui recevra le portrait.
    if (estCadeau && emailDestinataire.trim() && !emailValide(emailDestinataire)) {
      refuser("email_destinataire", t("errorValidEmail"));
      return;
    }

    mesure(MESURES.coordonneesValidees, {
      checkout_id: orderConfig.checkoutId,
      style: orderConfig.style,
      value: orderConfig.total,
      is_digital: isDigital,
      has_address: !isDigital,
      is_gift: estCadeau,
      has_promo: Boolean(applied),
      occasion,
    });

    /* Panier retenu pour une relance unique par e-mail (mention RGPD sous le
       champ e-mail). Sans attente ni message : une relance perdue ne doit
       jamais retarder ni bloquer le paiement. */
    fetch("/api/checkout/lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        locale: langueCourante(),
        style: orderConfig.style,
        printKey: orderConfig.printKey,
        total: amountDue,
        currency,
      }),
    }).catch(() => {});

    setStep("payment");

    // Prepare pendant la saisie et toujours valable pour ce montant : on
    // enchaine directement sur le formulaire de carte, sans attente.
    if (clientSecret && signaturePreparee.current === signatureMontant) return;

    setLoadingIntent(true);
    preparerPaiement(signatureMontant).then((pret) => {
      setLoadingIntent(false);
      if (pret) return;
      /* Echec : on ramene a l'etape 1 pour montrer l'erreur. Avant, l'etape
         de paiement restait affichee sans secret — et comme sa condition
         d'attente est `loadingIntent || !clientSecret`, le rond tournait
         indefiniment sur un tunnel deja mort. */
      setStep("info");
      setFormError(t("errorPaymentInit"));
    });
  };

  if (!open) return null;

  const cadeau: OptionsCadeau | null = estCadeau
    ? {
        message: messageCadeau.trim() || null,
        recipientEmail: emailDestinataire.trim() || null,
        deliverAfter: dateRemise || null,
      }
    : null;

  /* Le paiement express de l'etape 1 n'apparait qu'avec un secret prepare
     pour le montant AFFICHE : un poster ajoute ou un code promo applique
     rendent le secret courant faux, et le portefeuille debiterait l'ancien
     montant. Il disparait le temps que le nouveau secret arrive. */
  const secretAJour = Boolean(clientSecret) && signatureSecret === signatureMontant;

  const titreEtape =
    step === "success" ? t("orderConfirmed") : step === "payment" ? t("securePayment") : t("yourInfo");
  const sousEtape =
    step === "success"
      ? t("thankYou")
      : step === "payment"
        ? t("paymentMethods")
        : isDigital
          ? t("digitalDelivery")
          : t("physicalDelivery");

  return (
    <div data-checkout-modal className="modale animate-fadeIn">
      <div className="modale__voile" onClick={fermer} />

      <div
        className="modale__boite"
        role="dialog"
        aria-modal="true"
        aria-labelledby="modale-titre"
        tabIndex={-1}
        ref={boiteRef}
      >
        <div className="modale__entete">
          <span className="modale__entete-icone">
            <Icone
              nom={step === "success" ? "fete" : step === "payment" ? "carte-bancaire" : "presse-papiers"}
              taille={22}
            />
          </span>
          <div className="modale__entete-texte">
            <p className="modale__titre" id="modale-titre">{titreEtape}</p>
            <p className="modale__sous">{sousEtape}</p>
          </div>
          {step !== "success" && (
            <span className="modale__compteur">
              {step === "info" ? t("step1Of2") : t("step2Of2")}
            </span>
          )}
          <button type="button" onClick={fermer} className="modale__fermer" aria-label={t("close")}>
            <Icone nom="croix" taille={15} />
          </button>
        </div>

        {/* Avancement du tunnel : lisible sans être lu. */}
        <div className="modale__jauge" aria-hidden="true">
          <span style={{ width: step === "info" ? "50%" : "100%" }} />
        </div>

        {/* ─── STEP 1: INFO ─── */}
        {step === "info" && (
          <>
            <div className="modale__corps">
              {/* Recapitulatif. La photo envoyee par le client n'apparaissait
                  nulle part dans le tunnel : c'est pourtant la seule chose qui
                  prouve qu'on paie pour LE bon portrait. */}
              <div className="recap-commande">
                <span className="recap-commande__photo">
                  {orderConfig.photoUrls[0] ? (
                    /* Blob Vercel : hors du domaine configure pour l'optimiseur. */
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={storageDisplayUrl(orderConfig.photoUrls[0])} alt="" />
                  ) : orderConfig.imageProduit ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img src={orderConfig.imageProduit} alt="" />
                  ) : (
                    <Icone nom="image" taille={22} />
                  )}
                </span>
                <div className="recap-commande__corps">
                  <div className="recap-commande__support">{orderConfig.printOption}</div>
                  <p className="recap-commande__detail" data-prive>
                    {detailCommande}
                    {/* La note (texte de la carte Pokemon, precisions) est pour
                        l'illustrateur : elle s'affichait telle quelle ici. */}
                  </p>
                </div>
                <div className="recap-commande__prix">
                  {applied && <s>{formatPrice(orderConfig.total)}</s>}
                  <b>{formatPrice(amountDue)}</b>
                </div>
              </div>

              <div className="champ-groupe">
                <label className={labelClass} htmlFor="checkout-email">{t("emailAddress")}</label>
                <input
                  id="checkout-email"
                  type="email"
                  autoComplete="email"
                  aria-describedby="checkout-email-aide"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("emailPlaceholder")}
                  className={inputClass}
                />
                {/* Faute de frappe probable sur le domaine (gmail.con…) : on
                    propose la correction, le client tranche. Une adresse
                    fausse lui faisait perdre confirmation, apercu et portrait. */}
                {suggestionEmail(email) && (
                  <p className="caisse-suggestion" role="status">
                    {t.rich("emailSuggestion", {
                      email: suggestionEmail(email) ?? "",
                      lien: (texte) => (
                        <button type="button" onClick={() => setEmail(suggestionEmail(email) ?? email)}>
                          {texte}
                        </button>
                      ),
                    })}
                  </p>
                )}
                {/* A quoi sert l'adresse, avant la mention de relance : sur 60 jours,
                    31 caisses ouvertes pour un fichier, 10 paiements lances. */}
                <p id="checkout-email-aide" className="caisse-apercu">{t("emailApercu")}</p>
                {/* Information RGPD : l'adresse sert aussi a une relance
                    unique du panier (voir goToPayment). */}
                <p className="caisse-mention">{t("cartReminderNotice")}</p>
              </div>

              {/* Apres l'e-mail, avant la case poster : sur mobile, le seul champ
                  obligatoire d'un fichier etait coupe par la barre du bas, sous
                  un grand encadre « ajoute le poster » (sessions du 12 octobre
                  2026 : caisses fermees en 2 secondes). Le paiement express
                  apparait apres quelques secondes ; sous l'e-mail, il ne
                  deplace plus le champ que le client est en train de lire. La cle remonte un
                  <Elements> neuf a chaque nouveau secret : Stripe n'accepte
                  pas qu'on change le clientSecret d'une instance montee. */}
              {secretAJour && (
                <Elements
                  key={clientSecret}
                  stripe={stripePromise}
                  options={{ clientSecret, appearance: apparenceStripe, locale: locale as StripeElementLocale }}
                >
                  <ExpressEtape1
                    clientSecret={clientSecret}
                    orderConfig={orderConfig}
                    estPhysique={!isDigital}
                    emailSaisi={email}
                    cadeau={cadeau}
                    occasion={occasion}
                    nomPays={(code) => (COUNTRIES.some((c) => c.code === code) ? tCountry(code) : code)}
                  />
                </Elements>
              )}

              {!isDigital && (
                <p className="modale__rassurance">
                  <Icone nom="cadeau" taille={13} style={{ display: "inline-block", verticalAlign: "-2px", marginRight: 6 }} />
                  {t("orderByGuidance")}
                </p>
              )}

              {/* Physical-only fields */}
              {!isDigital && (
                <>
                  <div className="champ-duo">
                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="checkout-prenom">{t("firstName")}</label>
                      <input id="checkout-prenom" type="text" autoComplete="given-name" value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder={t("firstNamePlaceholder")} className={inputClass} />
                    </div>
                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="checkout-nom">{t("lastName")}</label>
                      <input id="checkout-nom" type="text" autoComplete="family-name" value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder={t("lastNamePlaceholder")} className={inputClass} />
                    </div>
                  </div>

                  <div className="champ-groupe">
                    <label className={labelClass} htmlFor="checkout-adresse">{t("address")}</label>
                    <input
                      id="checkout-adresse"
                      type="text"
                      autoComplete="address-line1"
                      value={address}
                      onChange={(e) => {
                        setAddress(e.target.value);
                        setRechercheAdresse(true);
                        setIndexAdresse(-1);
                      }}
                      onBlur={() => setTimeout(() => setRechercheAdresse(false), 150)}
                      onKeyDown={(e) => {
                        if (!adresses.length) return;
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          setIndexAdresse((i) => (i + 1) % adresses.length);
                        } else if (e.key === "ArrowUp") {
                          e.preventDefault();
                          setIndexAdresse((i) => (i <= 0 ? adresses.length - 1 : i - 1));
                        } else if (e.key === "Enter" && indexAdresse >= 0) {
                          e.preventDefault();
                          choisirAdresse(adresses[indexAdresse]);
                        } else if (e.key === "Escape") {
                          // Ferme la liste sans fermer la caisse.
                          e.stopPropagation();
                          e.nativeEvent.stopImmediatePropagation();
                          setRechercheAdresse(false);
                        }
                      }}
                      role="combobox"
                      aria-expanded={adresses.length > 0}
                      aria-controls="checkout-adresse-liste"
                      aria-autocomplete="list"
                      aria-activedescendant={indexAdresse >= 0 ? `checkout-adresse-${indexAdresse}` : undefined}
                      placeholder={t("addressPlaceholder")}
                      className={inputClass}
                    />
                    {adresses.length > 0 && (
                      <div className="caisse-adresses">
                        <ul id="checkout-adresse-liste" role="listbox" aria-label={t("adresseSuggestions")}>
                          {adresses.map((a, i) => (
                            <li
                              key={a.id}
                              id={`checkout-adresse-${i}`}
                              role="option"
                              aria-selected={i === indexAdresse}
                              className={i === indexAdresse ? "actif" : undefined}
                              // mousedown plutot que click : il passe avant le blur du champ.
                              onMouseDown={(e) => {
                                e.preventDefault();
                                choisirAdresse(a);
                              }}
                            >
                              {a.libelle}
                            </li>
                          ))}
                        </ul>
                        <p className="caisse-adresses__source">
                          {sourceAdresse === "ban" ? "Base Adresse Nationale" : "© OpenStreetMap"}
                        </p>
                      </div>
                    )}
                  </div>

                  <div className="champ-groupe">
                    <label className={labelClass} htmlFor="checkout-adresse2">{t("addressLine2")}</label>
                    <input id="checkout-adresse2" type="text" autoComplete="address-line2" value={addressLine2} onChange={(e) => setAddressLine2(e.target.value)} placeholder={t("addressLine2Placeholder")} className={inputClass} />
                  </div>

                  <div className="champ-duo">
                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="checkout-ville">{t("city")}</label>
                      <input id="checkout-ville" type="text" autoComplete="address-level2" value={city} onChange={(e) => setCity(e.target.value)} placeholder={t("cityPlaceholder")} className={inputClass} />
                    </div>
                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="checkout-cp">{t("postalCode")}</label>
                      <input id="checkout-cp" type="text" autoComplete="postal-code" value={postalCode} onChange={(e) => setPostalCode(e.target.value)} placeholder={t("postalCodePlaceholder")} className={inputClass} />
                    </div>
                  </div>

                  <div className="champ-groupe">
                    <label className={labelClass} htmlFor="checkout-pays">{t("country")}</label>
                    <select id="checkout-pays" autoComplete="country-name" value={countryCode} onChange={(e) => { setCountryCode(e.target.value); setPhonePrefix(getCallingCode(e.target.value)); }} className={inputClass}>
                      {[...COUNTRIES]
                        .sort((a, b) => tCountry(a.code).localeCompare(tCountry(b.code)))
                        .map((c) => (
                          <option key={c.code} value={c.code}>{tCountry(c.code)}</option>
                        ))}
                    </select>
                  </div>

                  <div className="champ-duo champ-duo--prefixe">
                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="checkout-prefixe">{t("phonePrefix")}</label>
                      <select id="checkout-prefixe" value={phonePrefix} onChange={(e) => setPhonePrefix(e.target.value)} className={inputClass}>
                        {[...new Set(COUNTRIES.map((c) => c.callingCode))]
                          .sort((a, b) => Number(a.replace("+", "")) - Number(b.replace("+", "")))
                          .map((code) => (
                            <option key={code} value={code}>{code}</option>
                          ))}
                      </select>
                    </div>
                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="checkout-tel">{t("phone")}</label>
                      <input id="checkout-tel" type="tel" autoComplete="tel-national" aria-describedby="checkout-tel-aide" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder={t("phonePlaceholder")} className={inputClass} />
                    </div>
                  </div>
                  <p id="checkout-tel-aide" className="caisse-email__note">{t("phoneDeliveryHint")}</p>
                </>
              )}

              {!promoVisible ? (
                <button
                  type="button"
                  className="caisse-lien-promo"
                  aria-expanded={false}
                  onClick={() => setPromoOuvert(true)}
                >
                  {t("promoToggle")}
                </button>
              ) : (
                <div className="champ-groupe">
                  <label className={labelClass} htmlFor="promo-code">{t("promoLabel")}</label>
                  <div className="champ-avec-bouton">
                    <input
                      id="promo-code"
                      type="text"
                      // Ouvert par un clic sur le lien : le curseur l'y attend.
                      autoFocus={promoOuvert && !applied}
                      value={promoInput}
                      onChange={(e) => {
                        setPromoInput(e.target.value.toUpperCase());
                        setPromoError("");
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          void applyPromo();
                        }
                      }}
                      placeholder={t("promoPlaceholder")}
                      autoComplete="off"
                      className={inputClass}
                      style={{ textTransform: "uppercase" }}
                    />
                    <button
                      type="button"
                      onClick={applyPromo}
                      disabled={promoChecking || !promoInput.trim()}
                      className="bouton bouton--fantome"
                      style={{ padding: "12px 20px", fontSize: 15, minHeight: 0, flex: "none" }}
                    >
                      {t("promoApply")}
                    </button>
                  </div>
                  {promoChecking && <p role="status">{t("promoChecking")}</p>}
                  {applied && (
                    <p className="alerte alerte--succes" role="status">
                      <Icone nom="coche" taille={15} />
                      {t("promoApplied", { code: applied.code })} — −{formatPrice(applied.discount)}
                    </p>
                  )}
                  {promoError && (
                    <p className="alerte alerte--erreur" role="alert">
                      <Icone nom="alerte" taille={15} />
                      {promoError}
                    </p>
                  )}
                </div>
              )}

              {/* ─── OPTIONS CADEAU ───
                  Toute la marque parle de cadeau — pages « idées cadeaux »,
                  date limite de commande, occasions — mais au moment de payer
                  rien n'était prévu pour offrir. Replié par défaut : ceux qui
                  achètent pour eux ne voient qu'une ligne de plus. */}
              {/* Les pastilles d'occasion ont ete retirees (29/11/2026) : coupees sur
                  mobile et sans effet sur la commande. */}

              <div className="bloc">
                <button
                  type="button"
                  onClick={() => {
                    mesure(MESURES.cadeauBascule, {
                      active: !estCadeau,
                      style: orderConfig.style,
                    });
                    setEstCadeau((v) => !v);
                  }}
                  aria-expanded={estCadeau}
                  className="cadeau__bascule"
                >
                  <span className="cadeau__case" aria-hidden="true">
                    {estCadeau && <Icone nom="coche" taille={13} />}
                  </span>
                  <span className="cadeau__titre">
                    <Icone nom="cadeau" taille={15} style={{ display: "inline-block", verticalAlign: "-2px", marginRight: 7 }} />
                    {t("giftToggle")}
                  </span>
                  <span className="cadeau__aide">{t("giftHint")}</span>
                </button>

                {estCadeau && (
                  <div className="cadeau__champs">
                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="cadeau-message">
                        {t("giftMessageLabel")}
                      </label>
                      <textarea
                        id="cadeau-message"
                        value={messageCadeau}
                        maxLength={300}
                        onChange={(e) => setMessageCadeau(e.target.value)}
                        placeholder={t("giftMessagePlaceholder")}
                        className={inputClass}
                        style={{ minHeight: 78, resize: "vertical" }}
                      />
                    </div>

                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="cadeau-email">
                        {t("giftRecipientLabel")}
                      </label>
                      <input
                        id="cadeau-email"
                        type="email"
                        value={emailDestinataire}
                        onChange={(e) => setEmailDestinataire(e.target.value)}
                        placeholder="destinataire@email.com"
                        autoComplete="off"
                        className={inputClass}
                      />
                      <p className="cadeau__note">{t("giftRecipientHint")}</p>
                    </div>

                    <div className="champ-groupe">
                      <label className={labelClass} htmlFor="cadeau-date">
                        {t("giftDateLabel")}
                      </label>
                      <input
                        id="cadeau-date"
                        type="date"
                        value={dateRemise}
                        min={demain}
                        onChange={(e) => setDateRemise(e.target.value)}
                        className={inputClass}
                      />
                      <p className="cadeau__note">{t("giftDateHint")}</p>
                    </div>
                  </div>
                )}
              </div>

              {/* Case « ajoute le poster » : pour qui a choisi le numerique.
                  Cochee, elle change le support sur la fiche ; le total, les
                  champs d'adresse et le paiement suivent d'eux-memes. */}
              {onChangerSupport && supplementPoster !== undefined && (isDigital || posterAjoute) && (
                <>
                  {([
                    ["posterSimple", supplementPoster, "addPoster", "addPosterSub"],
                    /* La toile, « prete a offrir » : meme mecanique que le poster. */
                    ...(supplementToile !== undefined ? [["canvas", supplementToile, "addCanvas", "addCanvasSub"] as const] : []),
                  ] as const).map(([cle, supplement, titre, sous]) => (
                    <label className="ajout-poster" key={cle}>
                      <input
                        type="checkbox"
                        checked={posterAjoute === cle}
                        onChange={(e) => {
                          const ajoute = e.target.checked;
                          setPosterAjoute(ajoute ? cle : null);
                          onChangerSupport(ajoute ? cle : "digital");
                          mesure(MESURES.posterAjouteCaisse, {
                            ajoute,
                            support: cle,
                            style: orderConfig.style,
                            value: supplement,
                          });
                        }}
                      />
                      <span>
                        <b>{t(titre, { prix: formatPrice(supplement) })}</b>
                        <small>{t(sous)}</small>
                      </span>
                    </label>
                  ))}
                </>
              )}

              {packNoel && (!packNoel.actif || packAjoute !== null) && (
                <label className="ajout-poster">
                  <input
                    type="checkbox"
                    checked={packNoel.actif}
                    onChange={(e) => {
                      const ajoute = e.target.checked;
                      const prix = packAjoute ?? packNoel.supplement;
                      setPackAjoute(prix);
                      packNoel.basculer(ajoute);
                      mesure(MESURES.packNoelAjouteCaisse, { ajoute, style: orderConfig.style, value: prix });
                    }}
                  />
                  <span>
                    <b>{t("addPackNoel", { prix: formatPrice(packAjoute ?? packNoel.supplement) })}</b>
                    <small>{t("addPackNoelSub")}</small>
                  </span>
                </label>
              )}
            </div>

            {/* Pied fixe : le total et l'action ne quittent plus l'ecran. Sur
                un support physique, le formulaire fait treize champs — le
                bouton se trouvait tout en bas, apres le telephone. */}
            <div className="modale__pied">
              {formError && (
                <p className="alerte alerte--erreur" role="alert">
                  <Icone nom="alerte" taille={16} />
                  {formError}
                </p>
              )}
              {/* Pied resserre (29/11/2026) : il prenait 60 % de l'ecran d'un
                  telephone. Total (livraison comprise), bouton, une ligne. */}
              <div className="modale__total">
                <span>
                  {t("totalToPay")}
                  {orderConfig.shipping > 0 && (
                    <small className="modale__total-port">{t("shippingLine")} {formatPrice(orderConfig.shipping)}</small>
                  )}
                </span>
                <b>
                  {applied && <s>{formatPrice(orderConfig.total)}</s>}
                  {formatPrice(amountDue)}
                </b>
              </div>
              <button type="button" onClick={goToPayment} className="bouton bouton--primaire">
                {t("continueToPayment")}
              </button>
              {/* La caisse ne renvoyait nulle part vers les CGV, que le client
                  accepte pourtant en payant (CGV art. 1). Lien dans sa langue :
                  les CGV sont traduites dans les dix langues. */}
              <p className="caisse-cgv">
                <Icone nom="cadenas" taille={12} style={{ display: "inline-block", verticalAlign: "-2px", marginRight: 5 }} />
                {t.rich("accepterCgv", {
                  lien: (texte) => (
                    <a href={`/${locale}/cgv`} target="_blank" rel="noopener">
                      {texte}
                    </a>
                  ),
                })}
              </p>
            </div>
          </>
        )}

        {/* ─── STEP 2: PAYMENT ─── */}
        {step === "payment" && (
          <>
            {loadingIntent || !clientSecret ? (
              <div className="modale__corps">
                <div className="modale__chargement">
                  <div className="rotatif" />
                  <p>{t("loadingPayment")}</p>
                </div>
              </div>
            ) : (
              /* Habillage : voir `apparenceStripe`. La cle remonte l'instance
                 si le secret change entre deux passages a l'etape 2. */
              <Elements
                key={clientSecret}
                stripe={stripePromise}
                options={{ clientSecret, appearance: apparenceStripe, locale: locale as StripeElementLocale }}
              >
                <PaymentForm
                  onClose={() => setStep("info")}
                  clientSecret={clientSecret}
                  formData={{
                    email,
                    firstName,
                    lastName,
                    address,
                    addressLine2,
                    city,
                    postalCode,
                    country: tCountry(countryCode),
                    countryCode,
                    phone: `${phonePrefix} ${phone}`.trim(),
                    gift: cadeau,
                    occasion,
                  }}
                  orderConfig={orderConfig}
                  montant={formatPrice(amountDue)}
                />
              </Elements>
            )}
          </>
        )}

        {/* ─── STEP 3: SUCCESS ─── */}
        {step === "success" && (
          <>
            <div className="modale__corps">
              {processing ? (
                <div className="modale__chargement">
                  <div className="rotatif" />
                  <p>{t("savingOrder")}</p>
                </div>
              ) : (
                <div className="modale__succes">
                  <Icone nom="fete" taille={54} style={{ margin: "0 auto 16px", color: "var(--accent-texte)" }} />
                  <h3>{t("orderConfirmedTitle")}</h3>
                  <p>
                    {t("confirmationEmailSent")} <strong data-prive>{email}</strong>.
                  </p>
                  <p>{t("artistsAtWork")}</p>
                </div>
              )}
            </div>
            {!processing && (
              <div className="modale__pied">
                <button type="button" onClick={onClose} className="bouton bouton--primaire">
                  {t("close")}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
