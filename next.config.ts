import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { VERSION_VISUELS } from "./lib/versionVisuels";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

// Only the configured private upload origin is allowed; reads stay same-origin.
// Never interpolate arbitrary environment text into a CSP directive.
const STORAGE_UPLOAD_ORIGIN = (() => {
  if (process.env.CARTOONOVA_STORAGE_PROVIDER !== "vps" || !process.env.STORAGE_VPS_ORIGIN) return "";
  const url = new URL(process.env.STORAGE_VPS_ORIGIN);
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("STORAGE_VPS_ORIGIN must be an exact HTTPS origin");
  }
  return ` ${url.origin}`;
})();

/* Politique de securite du contenu bloquante. Les pages etant
   statiques, pas de nonce possible : 'unsafe-inline' reste necessaire pour
   gtag, le pixel Meta et les scripts d'amorcage de Next. A rendre bloquante
   strictement noncee seulement apres validation d'un rendu dynamique ou
   hashes Next compatibles ISR. Risque residuel : scripts inline autorises.
   Origines : Stripe (paiement, Apple Pay, Google Pay), Google Ads,
   Meta, PostHog, Vercel Blob (televersement des photos), API Adresse et
   Photon (suggestions d'adresse), Google Fonts (maquettes). */

/* Domaines Google nationaux. Une conversion Google Ads part vers
   doubleclick.net, puis est redirigee vers le Google du pays du client
   (www.google.de pour un Allemand) : signale le 6 octobre 2026 sur une vraie
   vente. La CSP n'accepte pas de joker sur l'extension (google.*) : chaque
   pays doit etre liste, ici ceux des marches du site et de leurs voisins. */
const GOOGLE_PAYS = [
  "com", "fr", "de", "es", "it", "nl", "pl", "se", "dk", "pt", "co.uk", "ch", "be",
  "at", "ie", "lu", "no", "fi", "ca", "com.au", "co.nz", "com.br", "com.mx",
]
  .map((tld) => `https://www.google.${tld}`)
  .join(" ");

const CSP = [
  "default-src 'self'",
  // 'unsafe-eval' seulement en developpement : le rechargement a chaud en a besoin.
  // 'wasm-unsafe-eval' : autorise le WebAssembly (et lui seul, pas eval). Signale
  // le 3 octobre 2026 par un rapport, sans doute Stripe ou une extension.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${process.env.NODE_ENV === "development" ? " 'unsafe-eval'" : ""} https://js.stripe.com https://*.js.stripe.com https://www.googletagmanager.com https://www.googleadservices.com https://*.doubleclick.net https://www.google.com https://connect.facebook.net https://bzrcdn.openai.com https://vercel.live`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https://*.blob.vercel-storage.com",
  `connect-src 'self' https://api.stripe.com https://*.stripe.com https://*.stripe.network https://maps.googleapis.com https://vercel.com https://blob.vercel-storage.com https://*.blob.vercel-storage.com https://api-adresse.data.gouv.fr https://data.geopf.fr https://photon.komoot.io https://eu.i.posthog.com https://eu-assets.i.posthog.com ${GOOGLE_PAYS} https://*.doubleclick.net https://www.googleadservices.com https://pagead2.googlesyndication.com https://*.google-analytics.com https://www.facebook.com https://connect.facebook.net https://bzr.openai.com https://bzrcdn.openai.com https://vercel.live wss://ws-us3.pusher.com${STORAGE_UPLOAD_ORIGIN}`,
  "frame-src 'self' https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://pay.google.com https://www.googletagmanager.com https://td.doubleclick.net https://www.facebook.com https://vercel.live",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "script-src-attr 'none'",
  "base-uri 'self'",
  "form-action 'self' https://hooks.stripe.com",
  "frame-ancestors 'none'",
  "report-uri /api/csp",
].join("; ");

const EN_TETES_SECURITE = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
  // payment : Apple Pay et Google Pay passent par l'iframe de Stripe.
  {
    key: "Permissions-Policy",
    value: 'camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com")',
  },
  { key: "Content-Security-Policy", value: CSP },
];

const nextConfig: NextConfig = {
  // Local verification builds can be isolated without touching the serving tree.
  distDir: process.env.CARTOONOVA_BUILD_DIR || ".next",

  reactCompiler: true,

  /* Deux mises en page racines (`app/[locale]` et `app/(hors-langue)`) : la
     404 des URL inconnues vit dans `app/global-not-found.tsx`. */
  experimental: {
    turbopackFileSystemCacheForBuild: false,
    globalNotFound: true,
  },

  // ssh2 utilise les API reseau natives de Node et doit rester charge par le
  // runtime serveur Vercel, hors du bundle des Server Components.
  serverExternalPackages: ["ssh2"],

  /* La carte de voeux et le calendrier embarquent les polices du site (seules
     a couvrir le polonais, le suedois et le danois). Sans cette ligne, le
     dossier public n'accompagne pas la fonction et le generateur doit les
     retelecharger depuis le site. */
  outputFileTracingIncludes: {
    "/api/orders/extras": ["./public/polices/rebond-*.woff"],
  },

  /* PostHog sert ses evenements depuis notre propre domaine.
     `eu.i.posthog.com` figure dans EasyPrivacy, la liste appliquee par defaut
     par uBlock Origin et par Brave : appele en direct, il est bloque chez une
     part importante des visiteurs europeens — et ce sont silencieusement les
     memes qui manquent dans chaque entonnoir. Reecrit ici, le trafic sort de
     www.cartoonova.com et ne ressemble plus a du tiers.
     Deux chemins : les fichiers du SDK viennent du domaine d'actifs, les
     evenements du domaine d'ingestion. */
  async rewrites() {
    return [
      {
        source: "/ingest/static/:path*",
        destination: "https://eu-assets.i.posthog.com/static/:path*",
      },
      {
        source: "/ingest/:path*",
        destination: "https://eu.i.posthog.com/:path*",
      },
    ];
  },

  async headers() {
    return [{ source: "/(.*)", headers: EN_TETES_SECURITE }];
  },

  /* Adresses de l'ancienne boutique Shopify (`/products/…`, `/pages/…`,
     `/collections/…`). Elles restent dans des favoris et dans des index : la
     semaine du 8 au 14 octobre 2026, quatre visites ont fini en 404 sur
     /fr/products/portrait-personnalise-simpsons et /fr/pages/contact. Les
     plus precises d'abord : la premiere regle qui correspond gagne. */
  async redirects() {
    const L = ":locale(fr|en|de|es|it|nl|pt|pl|sv|da)";
    return [
      /* Page des avis retiree (29/11/2026), puis formulaire /avis/nouveau
         (31/12/2026), decisions d'Ilyes. Les anciens e-mails y menent encore. */
      { source: `/${L}/avis`, destination: "/:locale", permanent: false },
      { source: `/${L}/avis/nouveau`, destination: "/:locale", permanent: false },
      { source: `/${L}/products/:slug(.*simpson.*)`, destination: "/:locale/simpson", permanent: true },
      { source: "/products/:slug(.*simpson.*)", destination: "/fr/simpson", permanent: true },
      { source: `/${L}/products/:slug*`, destination: "/:locale/collections", permanent: true },
      { source: "/products/:slug*", destination: "/fr/collections", permanent: true },
      { source: `/${L}/pages/contact`, destination: "/:locale/contact", permanent: true },
      { source: "/pages/contact", destination: "/fr/contact", permanent: true },
      { source: `/${L}/pages/:slug*`, destination: "/:locale", permanent: true },
      { source: "/pages/:slug*", destination: "/fr", permanent: true },
      { source: `/${L}/collections/:slug+`, destination: "/:locale/collections", permanent: true },
      /* Autres adresses Shopify encore visitees par Google : signalees en 4xx dans
         Search Console le 26/11/2026 (panier, compte, blog, recherche, politiques). */
      { source: `/${L}/cart`, destination: "/:locale", permanent: true },
      { source: "/cart", destination: "/fr", permanent: true },
      { source: `/${L}/account/:slug*`, destination: "/:locale", permanent: true },
      { source: "/account/:slug*", destination: "/fr", permanent: true },
      { source: `/${L}/account`, destination: "/:locale", permanent: true },
      { source: "/account", destination: "/fr", permanent: true },
      { source: `/${L}/blogs/:slug*`, destination: "/:locale/blog", permanent: true },
      { source: "/blogs/:slug*", destination: "/fr/blog", permanent: true },
      { source: `/${L}/search`, destination: "/:locale/collections", permanent: true },
      { source: "/search", destination: "/fr/collections", permanent: true },
      { source: `/${L}/policies/refund-policy`, destination: "/:locale/garantie", permanent: true },
      { source: "/policies/refund-policy", destination: "/fr/garantie", permanent: true },
      { source: `/${L}/policies/privacy-policy`, destination: "/:locale/politique-de-confidentialite", permanent: true },
      { source: "/policies/privacy-policy", destination: "/fr/politique-de-confidentialite", permanent: true },
      { source: `/${L}/policies/legal-notice`, destination: "/:locale/mentions-legales", permanent: true },
      { source: "/policies/legal-notice", destination: "/fr/mentions-legales", permanent: true },
      { source: `/${L}/policies/:slug*`, destination: "/:locale/cgv", permanent: true },
      { source: "/policies/:slug*", destination: "/fr/cgv", permanent: true },
    ];
  },

  /* PostHog appelle certains points de terminaison avec une barre finale.
     Sans cela, Next y repond par une redirection que la requete de mesure ne
     suit pas, et l'evenement est perdu. */
  skipTrailingSlashRedirect: true,

  images: {
    formats: ["image/avif", "image/webp"],
    // Liste blanche des images locales. La premiere ligne garde le
    // comportement d'origine (tout chemin, sans requete) ; la seconde autorise
    // le jeton de version des visuels du catalogue, et lui seul.
    localPatterns: [
      { pathname: "/**", search: "" },
      { pathname: "/catalogue/**", search: `?v=${VERSION_VISUELS}` },
    ],
    /* Seize tailles candidates produisaient 306 attributs `srcSet` sur la seule
       page d'accueil, soit 35 Ko — 18 % du document. Une vignette de 170 px y
       declarait des candidats jusqu'a 2048 w, que le navigateur n'utilisera
       jamais. Dix suffisent : les paliers retires (750 et 1080) sont a moins
       de 12 % de leur voisin, et 2048 ne servait qu'aux ecrans 4K en double
       densite. */
    deviceSizes: [360, 640, 828, 1200, 1920],
    imageSizes: [32, 64, 128, 256, 384],
    minimumCacheTTL: 31536000,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "www.figma.com",
        pathname: "/api/mcp/asset/**",
      },
      {
        protocol: "https",
        hostname: "www.cartoonova.com",
      },
      /* Les portraits finaux, sur le stockage Vercel Blob. La page de
         validation les servait tels quels, en pleine resolution : 6 s de LCP
         au 75e centile, sur la page qui decide de l'impression. */
      {
        protocol: "https",
        hostname: "*.public.blob.vercel-storage.com",
        pathname: "/final/**",
      },
    ],
  },
};

export default withNextIntl(nextConfig);
