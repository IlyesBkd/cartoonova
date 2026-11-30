import { lireChoixMesure, enregistrerChoixMesure, observerChoixMesure, rechargerSansMesure } from "@/lib/consentementMesure";
import { chargerPixelChatgpt } from "@/lib/pixelChatgpt";
import type { PostHog, Properties, CaptureResult } from "posthog-js";
import type { NomEvenement } from "@/lib/evenementsMesure";
import { proprietesMesure, urlMesure } from "@/lib/confidentialiteMesure";

/**
 * Chargement differe de PostHog.
 *
 * Le SDK etait importe en statique par le provider qui enveloppe toute
 * l'application, donc present dans le bundle initial de chaque page : 282 Ko
 * mesures sur l'accueil, 18 % de tout le JavaScript charge. Il n'a pourtant
 * rien a faire avant que la page ne soit interactive — aucun de ses appels ne
 * participe au rendu.
 *
 * Ici il est importe a la premiere mesure, c'est-a-dire juste apres
 * l'hydratation, quand la vue de page part. Le telechargement quitte le
 * chemin critique sans qu'aucun evenement ne soit perdu : la promesse est
 * partagee, les appels suivants la reutilisent.
 *
 * Ce module est le SEUL point d'entree cote client. Rien d'autre n'importe
 * `posthog-js` : c'est ce qui garantit que la configuration de
 * confidentialite ci-dessous s'applique partout, sans exception.
 */

/* ═══ ou partent les evenements ═════════════════════════════════════════
   Pas `eu.i.posthog.com` en direct. Ce domaine figure dans EasyPrivacy, que
   uBlock Origin et Brave appliquent par defaut : sur un trafic europeen, la
   part de visiteurs qui le bloquent est loin d'etre marginale, et ce sont
   silencieusement les memes visiteurs qui manquent dans chaque entonnoir.
   Les requetes passent donc par notre propre domaine, reecrit vers PostHog
   dans `next.config.ts`. `ui_host` reste le vrai domaine : c'est lui qui
   construit les liens « voir dans PostHog » de la barre d'outils. */
const CHEMIN_INGESTION = "/ingest";

/* Le domaine de l'application, pas celui de l'ingestion : `NEXT_PUBLIC_POSTHOG_HOST`
   vaut `eu.i.posthog.com`, qui recoit les evenements mais ne sert aucune page. */
const HOTE_INTERFACE = process.env.NEXT_PUBLIC_POSTHOG_UI_HOST || "https://eu.posthog.com";


/* ═══ hygiene des donnees personnelles ══════════════════════════════════
   Trois fuites possibles, toutes fermees ici plutot que sur chaque appel :
   un oubli sur un seul appel suffirait a envoyer l'adresse d'un client. */

/** Adresses reservees aux tests : une session de test ne doit rien compter. */
const MOTIF_ADRESSE_TEST = /@(resend\.dev|example\.(com|org|net))$/i;

/** Identity fields must never be redacted into a shared person. */
const CLES_IDENTITE = ["distinct_id", "$anon_distinct_id", "$device_id", "$user_id", "alias"];

/** SDK URLs that page and source reports rely on: kept as origin + path, never `[url]`. */
const URLS_SDK = ["$current_url", "$referrer", "$initial_current_url", "$initial_referrer"];

/** Cleans one payload (properties, $set, $set_once) and restores its SDK URLs, path only. */
function nettoyerCharge(charge: Properties): Properties {
  const propre = proprietesMesure(charge);
  for (const cle of URLS_SDK) {
    if (typeof charge[cle] === "string") propre[cle] = urlMesure(charge[cle]);
  }
  return propre;
}

/** Cookie pose par `/api/admin/auth` sur le navigateur de l'admin. */
export const COOKIE_INTERNE = "cn_interne";

/**
 * Trafic qui ne vient pas d'un client : robots d'audit (Playwright, Chrome
 * sans tete, Lighthouse), developpement local, et le navigateur de l'admin.
 * Au 30/09/2026, ces visites pesaient plus que les vraies dans les
 * entonnoirs : avec 0 a 2 commandes par mois, quelques passages de test
 * suffisaient a fausser chaque taux.
 */
function traficInterne(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (navigator.webdriver) return true;
    if (/HeadlessChrome|Lighthouse|Chrome-Lighthouse|PTST/i.test(navigator.userAgent)) return true;
    if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return true;
    return document.cookie.split("; ").includes(`${COOKIE_INTERNE}=1`);
  } catch {
    return false;
  }
}

/**
 * Dernier filet avant l'envoi. Il s'applique a TOUS les evenements, y compris
 * ceux que PostHog genere lui-meme — `$autocapture`, `$exception`,
 * `$pageview` — que notre code ne construit pas et ou une adresse peut donc
 * arriver par un chemin qu'on n'a pas prevu : un e-mail dans un parametre
 * d'URL, un lien de suivi, le libelle d'un bouton.
 */
/* Exporte pour etre testable : c'est la fonction qui, mal ecrite, a confondu
   deux clients sous une meme identite. Elle ne merite pas de rester hors de
   portee d'une verification. */
export function filtrerAvantEnvoi(evenement: CaptureResult | null): CaptureResult | null {
  if (traficInterne() || lireChoixMesure() !== "granted") return null;
  if (!evenement?.properties) return evenement;
  const id = evenement.properties.distinct_id;
  if (typeof id === "string" && MOTIF_ADRESSE_TEST.test(id)) return null;
  /* Le film de la caisse passe aussi par ce filtre (le commentaire de
     session_recording supposait le contraire). Nettoye comme un evenement, son
     instantane complet etait coupe a 15 niveaux et ses adresses remplacees par
     « [url] » : PostHog le rejetait, et aucune video n'etait lisible (verifie
     le 29/11/2026). Sa confidentialite tient aux masques de session_recording :
     champs saisis masques, [data-prive] masque, Stripe bloque. */
  if (evenement.event === "$snapshot") return evenement;

  // Never merge legacy email identities into one redacted person. Drop only
  // this unsafe event; client() resets legacy persisted identities below.
  for (const cle of CLES_IDENTITE) {
    const identite = evenement.properties[cle];
    if (typeof identite === "string" && /@|%40|https?:|\//i.test(identite)) return null;
  }
  // The SDK token is the PUBLIC project key, required for ingestion, not an
  // access token from a customer URL. Restore this one SDK-owned field only.
  const tokenProjet = evenement.properties.token;
  /* Only the payloads are cleaned. The envelope (uuid, event, timestamp) must
     reach PostHog untouched: run through proprietesMesure, the timestamp Date
     became {} and every browser event was rejected from 25/10/2026 to this fix. */
  evenement.properties = nettoyerCharge(evenement.properties);
  if (evenement.$set) evenement.$set = nettoyerCharge(evenement.$set);
  if (evenement.$set_once) evenement.$set_once = nettoyerCharge(evenement.$set_once);
  if (tokenProjet === process.env.NEXT_PUBLIC_POSTHOG_KEY) evenement.properties.token = tokenProjet;

  return evenement;
}

/* ═══ le client ═════════════════════════════════════════════════════════ */

let chargement: Promise<PostHog | null> | null = null;
let sdkActif: PostHog | null = null;
observerChoixMesure((choix) => {
  if (choix === "granted" || !sdkActif) return;
  sdkActif.opt_out_capturing();
  // The installed SDK's public opt-out does NOT discard already batched
  // events; shutdown flushes them. Discard those queues BEFORE shutdown.
  // These private shapes are exercised against the real installed SDK by
  // consent-adversarial, including delayed transport. Recheck on upgrades.
  const interne = sdkActif as unknown as {
    _requestQueue?: { _queue: unknown[] };
    _retryQueue?: { _queue: unknown[] };
    __request_queue?: unknown[];
  };
  for (const file of [interne._requestQueue?._queue, interne._retryQueue?._queue, interne.__request_queue]) {
    if (Array.isArray(file)) file.length = 0;
  }
  void sdkActif.shutdown();
  sdkActif = null;
  rechargerSansMesure(choix);
});

/** Proprietes globales posees avant que le SDK ne soit charge. */
let globalesEnAttente: Properties = {};

function client(): Promise<PostHog | null> {
  if (typeof window === "undefined" || lireChoixMesure() !== "granted") return Promise.resolve(null);

  const cle = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!cle) return Promise.resolve(null);

  /* Ni robots, ni nous-memes. Releve d'octobre 2026 sur 60 jours : 91 sessions
     « Chrome / Linux / Etats-Unis » — des navigateurs pilotes, qui faisaient
     croire que /en ne convertissait rien — et 35 sessions sur l'admin, comptees
     comme des visites. `navigator.webdriver` est leve par Playwright, Puppeteer
     et Selenium ; les robots des assistants qui affichent la page aussi. */
  if (navigator.webdriver || /^\/(?:[a-z]{2}\/)?admin(?:\/|$)/.test(window.location.pathname)) {
    return Promise.resolve(null);
  }

  chargement ??= import("posthog-js")
    .then(({ default: posthog }) => {
      if (lireChoixMesure() !== "granted") {
        chargement = null;
        return null;
      }
      posthog.init(cle, {
        /* Notre domaine, reecrit vers PostHog. Voir CHEMIN_INGESTION. */
        api_host: CHEMIN_INGESTION,
        ui_host: HOTE_INTERFACE,

        /* Les defauts de la bibliotheque ont change plusieurs fois ; les
           epingler evite qu'une montee de version modifie en silence ce qui
           est mesure. */
        defaults: "2026-01-30",

        person_profiles: "identified_only",
        // No feature flags are used here. Their evaluation transport bypasses
        // before_send and includes the raw initial URL/person properties.
        advanced_disable_feature_flags: true,

        /* La vue de page est envoyee a la main par `PostHogProvider` : avec
           l'App Router, une navigation client ne recharge pas la page et
           l'automatisme en manquerait la majorite. */
        capture_pageview: false,
        capture_pageleave: true,

        /* Erreurs JavaScript non rattrapees et promesses rejetees. Sans elles,
           un tunnel casse par une exception ne se voit que par la chute des
           conversions, sans jamais dire pourquoi. */
        capture_exceptions: true,

        /* Web Vitals. Le suivi des Core Web Vitals existait par releves
           manuels (`data/seo/cwv-local-*.md`) ; la mesure de terrain, elle,
           dit ce que vivent les vrais visiteurs. */
        capture_performance: { web_vitals: true },

        /* Clics morts et clics de rage : les deux signaux qui designent un
           element qui parait cliquable et ne l'est pas. Sur une fiche produit
           a configurateur, c'est exactement le type de panne qui coute une
           commande sans laisser de trace. */
        capture_dead_clicks: true,
        rageclick: true,

        /* Carte de chaleur des clics et du defilement. */
        enable_heatmaps: true,

        /* Masque gclid, fbclid et consorts dans les URL enregistrees, plus la
           liste ci-dessous : la page de suivi porte un jeton signe dans son
           chemin, et le lien de desinscription une adresse e-mail. */
        mask_personal_data_properties: true,
        custom_personal_data_properties: ["email", "token", "payment_intent"],

        /* Les valeurs saisies ne sont jamais envoyees, quelle que soit la
           propriete qui les porterait. */
        before_send: filtrerAvantEnvoi,

        /* Toute la visite est filmee (decision d'Ilyes du 29/11/2026 : le
           film de la seule caisse ne disait pas pourquoi les visiteurs
           partaient avant). Champs saisis masques, [data-prive] masque,
           elements Stripe bloques ; voir filtrerAvantEnvoi pour les snapshots. */
        disable_session_recording: false,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: "[data-prive]",
          blockSelector: ".StripeElement, iframe[name^='__privateStripeFrame'], [data-prive-bloc]",
        },

        /* Aucun sondage n'existe dans le code, et PostHog telechargeait tout
           de meme surveys.js — 98 Ko sur chaque page. */
        disable_surveys: true,

        /* Un visiteur qui a demande a ne pas etre suivi ne l'est pas. */
        respect_dnt: true,

        // The application gate respects saved refusal and withdrawal before
        // importing this SDK. New visitors use the default analytics policy.
        opt_out_capturing_by_default: false,
      });

      // Existing local storage may still contain an email distinct_id from
      // the old release. Reset before flags/events can reuse that identity.
      if (posthog.get_distinct_id()?.includes("@")) posthog.reset();
      if (Object.keys(globalesEnAttente).length) {
        posthog.register(globalesEnAttente);
      }

      sdkActif = posthog;
      return posthog;
    })
    .catch(() => null);

  return chargement.then((posthog) => lireChoixMesure() === "granted" ? posthog : null);
}

/* ═══ surface publique ══════════════════════════════════════════════════ */

/**
 * Enregistre un evenement. Volontairement sans valeur de retour et sans
 * attente : la mesure ne doit jamais retarder ni faire echouer ce qu'elle
 * observe — surtout dans le tunnel de commande.
 *
 * Le nom est contraint par `NomEvenement` : une faute de frappe cree sinon un
 * evenement jumeau qui n'apparait dans aucun entonnoir et que personne ne
 * remarque avant des semaines.
 */
export function mesure(nom: NomEvenement, proprietes?: Record<string, unknown>, options?: { send_instantly?: boolean }): void {
  void client().then((posthog) => posthog?.capture(nom, proprietesMesure(proprietes), options));
}

function mesureCaisseAutorisee(): boolean {
  return typeof window !== "undefined" &&
    lireChoixMesure() === "granted" &&
    !traficInterne() &&
    navigator.doNotTrack !== "1" &&
    navigator.doNotTrack !== "yes";
}

export function creerIdentifiantCaisse(): string | undefined {
  if (mesureCaisseAutorisee()) return globalThis.crypto?.randomUUID?.();
}

export function contexteCaisse(checkoutId?: string): { checkoutId?: string; checkoutSessionId?: string } {
  if (!checkoutId || !mesureCaisseAutorisee()) return {};
  try {
    return { checkoutId, checkoutSessionId: sdkActif?.get_session_id() || undefined };
  } catch {
    return { checkoutId };
  }
}

/**
 * Proprietes jointes a tous les evenements suivants — langue, devise, pays.
 *
 * Elles etaient jusqu'ici recopiees a la main dans quelques appels et absentes
 * de tous les autres, ce qui rendait impossible la seule question qui compte
 * pour l'ouverture des marches anglophones : est-ce que le taux de conversion
 * differe par marche.
 *
 * L'appel fonctionne avant que le SDK ne soit charge : les valeurs sont mises
 * de cote et posees a l'initialisation.
 */
export function contexte(proprietes: Properties): void {
  proprietes = proprietesMesure(proprietes);
  globalesEnAttente = { ...globalesEnAttente, ...proprietes };
  void client().then((posthog) => posthog?.register(proprietes));
}

/** Identify with a server-provided pseudonym or order ID, never an email.
 * Existing email callers keep the anonymous session and safe segmentation.
 */
export function identifier(identifiant: string, proprietes?: Properties): void {
  // No browser-side email hash: it is dictionary-reversible. Email callers
  // retain the SDK anonymous identity and safe business segmentation.
  if (/@|%40|https?:|\//i.test(identifiant)) {
    if (proprietes) proprietesPersonne(proprietes);
    return;
  }
  if (!/^(?:person_[a-f0-9]{64}|order_[a-zA-Z0-9_-]+)$/.test(identifiant)) return;
  void client().then((posthog) => posthog?.identify(identifiant, proprietesMesure(proprietes)));
}

/** Proprietes de la personne (et non de l'evenement) : marche, devise, LTV. */
export function proprietesPersonne(proprietes: Properties): void {
  void client().then((posthog) => posthog?.setPersonProperties(proprietesMesure(proprietes)));
}

/**
 * Detache la session de la personne. A appeler quand un visiteur repart d'une
 * page de commande partagee — sans quoi le poste d'un cybercafe attribuerait
 * les commandes suivantes au client precedent.
 */
export function oublier(): void {
  void client().then((posthog) => posthog?.reset());
}

/**
 * Film anonymise du seul parcours de caisse (decision d'Ilyes du 21/11/2026),
 * mentionne dans la politique de confidentialite. Jamais pour un visiteur qui
 * a refuse la mesure : `client()` ne charge alors pas le SDK.
 */
export function filmerCaisse(): void {
  void client().then((posthog) => {
    if (posthog && !posthog.sessionRecordingStarted()) posthog.startSessionRecording(true);
  });
}

/* ═══ consentement ══════════════════════════════════════════════════════ */

export type EtatConsentement = "granted" | "denied" | "pending";

/** Choix deja exprime ; `pending` reste sans mesure jusqu'a un accord explicite. */
export async function etatConsentement(): Promise<EtatConsentement> {
  return lireChoixMesure();
}

export function accepterMesure(): void {
  enregistrerChoixMesure("granted");
  chargerPixelChatgpt();
  void client().then((posthog) => posthog?.opt_in_capturing());
}

export function refuserMesure(): void {
  enregistrerChoixMesure("denied");
  // Synchronous observer also handles preferences and other tabs.
  sdkActif?.opt_out_capturing();
}
