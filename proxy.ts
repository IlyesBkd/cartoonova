import createMiddleware from "next-intl/middleware";
import { NextRequest, NextResponse } from "next/server";
import { routing } from "./i18n/routing";
import { locales, defaultLocale, COOKIE_LANGUE_CHOISIE } from "./i18n/config";
import { getCurrencyFromCountry } from "./lib/currency";
import { ENTETE_PAGE_APRES_PAIEMENT } from "./lib/pageApresPaiement";

const intlMiddleware = createMiddleware(routing);

/* La correspondance pays → devise vivait ici, recopiee de `lib/currency.ts`.
   Les deux tables ont diverge, comme deux tables finissent toujours par le
   faire : la Suisse etait dans l'une et pas dans l'autre. Le serveur rendait
   donc la page en francs, puis le cookie pose ici la faisait basculer en
   euros apres hydratation — les prix changeaient sous les yeux du visiteur.

   Une seule table desormais, celle de `lib/currency.ts`, importee des deux
   cotes. Le commentaire de `lib/db.ts` le disait deja : « Deux tables pour la
   meme chose finissent par diverger, et c'est le prix affiche qui en paie le
   prix. » */

// Country → Locale preference for root-path geo-redirect
const countryLocaleMap: Record<string, (typeof locales)[number]> = {
  FR: "fr", BE: "fr", LU: "fr", MC: "fr", CH: "fr",
  /* France d'outre-mer. Ces codes ne figuraient nulle part, et un visiteur de
     Guadeloupe, de Martinique ou de La Reunion tombait donc sur le repli
     final — le site ANGLAIS. Des Francais servis en anglais, avec un compte a
     rebours de livraison calcule pour la metropole.
     Antilles et Guyane, ocean Indien, Atlantique Nord : */
  GP: "fr", MQ: "fr", GF: "fr", BL: "fr", MF: "fr",
  RE: "fr", YT: "fr", PM: "fr",
  /* Pacifique. Les delais d'acheminement y sont sans commune mesure avec la
     metropole : si le physique s'y vend un jour, le rappel « commandez avant
     le X » devra en tenir compte. Le numerique, lui, n'a pas ce probleme. */
  NC: "fr", PF: "fr", WF: "fr",
  DE: "de", AT: "de", LI: "de",
  ES: "es", AR: "es", MX: "es", CL: "es", CO: "es", PE: "es", VE: "es", UY: "es", PY: "es", BO: "es", EC: "es", DO: "es", GT: "es", CR: "es", PA: "es", HN: "es", NI: "es", SV: "es", CU: "es",
  IT: "it", SM: "it", VA: "it",
  /* Pas de BE ici : la Belgique reste sur le francais. La Flandre parle
     neerlandais mais cherche massivement en anglais ; a rouvrir quand Search
     Console montrera une demande flamande reelle. */
  NL: "nl",
  PL: "pl",
  SE: "sv",
  DK: "da",
  /* Le Bresil n'est pas redirige ici : le contenu est en portugais
     europeen, les prix en euros et la livraison depuis la France. hreflang
     « pt » suffit a lui servir du portugais depuis Google. */
  PT: "pt",
};

const CURRENCY_COOKIE = "cartoonova_currency";
const COUNTRY_COOKIE = "cartoonova_country";

export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const apresPaiement = /^(?:\/success|\/(suivi|depot)\/([^/]+))\/?$/.exec(pathname);
  if (apresPaiement) {
    // Le layout racine reçoit le contexte de l'URL pour rendre la langue dès le premier HTML.
    const parametres = new URLSearchParams({ page: apresPaiement[1] ?? "success" });
    if (apresPaiement[2]) {
      try {
        parametres.set("token", decodeURIComponent(apresPaiement[2]));
      } catch {
        // Une URL mal encodée ne peut pas désigner une commande.
      }
    } else {
      for (const cle of ["lang", "payment_intent"]) {
        const valeurs = request.nextUrl.searchParams.getAll(cle);
        if (valeurs.length === 1) parametres.set(cle, valeurs[0]);
      }
    }
    const headers = new Headers(request.headers);
    headers.set(ENTETE_PAGE_APRES_PAIEMENT, parametres.toString());
    return NextResponse.next({ request: { headers } });
  }
  const country = request.headers.get("x-vercel-ip-country") || "";

  /* Apex → www. Normalement traite en amont par la redirection de domaine
     Vercel ; ce garde-fou existe pour que l'intention soit versionnee ici et
     pour couvrir le cas ou la requete arriverait quand meme sur l'apex. Le
     domaine canonique est celui de `lib/site.ts`. */
  const host = request.headers.get("host") ?? "";
  if (host === "cartoonova.com") {
    const cible = new URL(request.nextUrl.toString());
    cible.protocol = "https:";
    cible.host = "www.cartoonova.com";
    // URL.host without an explicit port retains the incoming internal port.
    cible.port = "";
    if (pathname === "/") {
      const chosen = request.cookies.get(COOKIE_LANGUE_CHOISIE)?.value;
      const valid = chosen && (locales as readonly string[]).includes(chosen) ? chosen : null;
      cible.pathname = `/${valid ?? countryLocaleMap[country.toUpperCase()] ?? "en"}`;
      // Locale negotiation is not permanent even when host/protocol normalise.
      return NextResponse.redirect(cible, 307);
    }
    const first = pathname.split("/")[1];
    if (!(locales as readonly string[]).includes(first) && !/^(?:api|_next|ingest|success|confirm-poster|depot|suivi|bonus|bon|tirage)$/.test(first) && !pathname.includes(".")) {
      cible.pathname = `/${defaultLocale}${pathname}`;
    }
    return NextResponse.redirect(cible, 308);
  }

  // Root-path geo-redirect: send the user to the locale matching their country
  // before next-intl falls back to the default. Une langue choisie dans le
  // selecteur passe avant le pays (COOKIE_LANGUE_CHOISIE) ; une simple visite
  // d'une page dans une autre langue, non.
  if (pathname === "/") {
    const cookieLocale = request.cookies.get(COOKIE_LANGUE_CHOISIE)?.value;
    const validCookie = cookieLocale && (locales as readonly string[]).includes(cookieLocale) ? cookieLocale : null;
    const fromCountry = country ? countryLocaleMap[country.toUpperCase()] : null;
    const target = validCookie ?? fromCountry ?? "en";
    /* 307 volontaire, et surtout pas 308 : la cible depend du pays et du
       cookie. Un permanent serait mis en cache par le navigateur — un visiteur
       passe une fois par un reseau etranger resterait bloque sur cette langue
       — et par Google, qui figerait la langue vue par son robot. Une
       redirection qui varie ne peut pas etre permanente.
       C'est `x-default` qui donne a Google la version stable de repli.
       La requete suit : une annonce qui pointe sur le domaine nu porte son
       identifiant de clic (`oppref`, `gclid`) et ses `utm_*` ; les perdre ici
       rendait la vente impossible a attribuer. */
    const cible = new URL(`/${target}`, request.url);
    cible.search = request.nextUrl.search;
    return NextResponse.redirect(cible);
  }

  /* Anciennes URL sans prefixe de langue — /avis, /cgv, /simpson… — heritees
     du site d'avant l'internationalisation.
     Le releve Search Console du 2026-08-17 les montre encore indexees et
     captant 490 des 536 impressions du site, soit 91 %. La cause est le 307
     emis par next-intl : un temporaire demande explicitement a Google de
     conserver l'ancienne URL. Elles ne se consolidaient donc jamais.
     Ici, un 308 vers la langue par defaut : permanent, donc consolidant, et
     deterministe — contrairement a la racine, la cible ne depend de rien. */
  const premierSegment = pathname.split("/")[1];
  if (premierSegment && !(locales as readonly string[]).includes(premierSegment)) {
    const cible = new URL(`/${defaultLocale}${pathname}`, request.url);
    cible.search = request.nextUrl.search;
    return NextResponse.redirect(cible, 308);
  }

  // Skip next-intl for /confirm-poster (standalone pages,
  // reached from an e-mail, no locale prefix)
  if (
    pathname.startsWith("/confirm-poster") ||
    pathname.startsWith("/tirage/")
  ) {
    console.log("[PROXY] ✅ standalone bypass — skipping next-intl:", pathname);
    const response = NextResponse.next();

    const existingCurrency = request.cookies.get(CURRENCY_COOKIE)?.value;
    if (!existingCurrency) {
      const detectedCurrency = getCurrencyFromCountry(country) ?? "EUR";
      response.cookies.set(CURRENCY_COOKIE, detectedCurrency, {
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
        sameSite: "lax",
      });
    }

    if (country && !request.cookies.get(COUNTRY_COOKIE)?.value) {
      response.cookies.set(COUNTRY_COOKIE, country.toUpperCase(), {
        path: "/",
        maxAge: 60 * 60 * 24 * 365,
        sameSite: "lax",
      });
    }

    return response;
  }

  // Run next-intl middleware for all other routes
  console.log("[PROXY] Running next-intl for:", pathname);
  const response = intlMiddleware(request);

  // Currency detection — only set if no cookie exists
  const existingCurrency = request.cookies.get(CURRENCY_COOKIE)?.value;

  if (!existingCurrency) {
    const detectedCurrency = getCurrencyFromCountry(country) ?? "EUR";

    response.cookies.set(CURRENCY_COOKIE, detectedCurrency, {
      path: "/",
      maxAge: 60 * 60 * 24 * 365, // 1 year
      sameSite: "lax",
    });
  }

  if (country && !request.cookies.get(COUNTRY_COOKIE)?.value) {
    response.cookies.set(COUNTRY_COOKIE, country.toUpperCase(), {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
    });
  }

  return response;
}

export const config = {
  matcher: [
    // Match all pathnames except API routes, static files, etc.
    // `suivi` rejoint `success` et `confirm-poster` : ces pages arrivent depuis
    // un e-mail, portent leur propre coque et tirent la langue du pays detecte
    // a la commande — un prefixe de langue n'aurait rien a y faire. Sans cette
    // exclusion, /suivi/... etait redirige vers /fr/suivi/... qui n'existe pas.
    //
    // `ingest` est la reecriture vers PostHog (voir next.config.ts). Sans cette
    // exclusion, la regle « premier segment inconnu » plus haut renverrait un
    // 308 vers /fr/ingest/... : la requete de mesure ne suit pas la
    // redirection, et absolument aucun evenement n'arriverait.
    // `depot` rejoint la liste : la page de depot des photos arrive par
    // e-mail, tire sa langue du pays detecte a la commande, et un prefixe de
    // langue n'y aurait rien a faire. Sans cette exclusion, /depot/... etait
    // redirige vers /fr/depot/... qui n'existe pas.
    // `bonus/` et `bon/` (avec la barre) : cadeaux offerts et bon cadeau
    // imprimable, meme regle que `suivi`. La barre evite d'exclure aussi
    // `/bon-cadeau`, qui est une page de langue ordinaire.
    "/((?!api|_next|_vercel|ingest|success|confirm-poster|depot|suivi|bonus/|bon/|tirage/|.*\\..*).*)",
    "/success",
    "/suivi/:token",
    "/depot/:token",
  ],
};
