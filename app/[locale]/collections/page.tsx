import type { Metadata } from "next";
import { CATALOGUE_EN_LIGNE as STYLES_PUBLIES } from "@/lib/catalogue";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { type Locale } from "@/i18n/config";
import { SITE_URL } from "@/lib/site";
import Catalogue, { type CarteCatalogue } from "@/components/pages/Catalogue";
import {
  CATALOGUE_EN_LIGNE,
  CATEGORIES,
  NOMS_CATEGORIE,
  SLUG_PHARE,
  descriptionProduit,
  slugProduit,
  titreProduit,
  universProduit,
  type Categorie,
} from "@/lib/catalogue";
import { visuelsProduit } from "@/lib/visuels";
import { prixEnCache } from "@/lib/lecturesCache";
import { DEFAULT_PRICE_SET } from "@/lib/types";
import { metadataPage, urlAbsolue } from "@/lib/seo";
import JsonLd from "@/components/JsonLd";
import { filAriane } from "@/lib/donneesStructurees";

// Un seul univers est annonce best-seller sur le site. Le slug etait ecrit ici
// en dur ; il vient maintenant de `SLUG_PHARE`, l'unique endroit du code ou le
// produit phare est declare — voir lib/catalogue.ts.

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale: brut } = await params;
  const locale = brut as Locale;
  const t = await getTranslations({ locale, namespace: "tj" });

  return metadataPage({
    locale,
    chemin: "/collections",
    titre: t("catalogueMetaTitle"),
    description: t("catalogueSous"),
  });
}

/* Rail « Les plus demandes » en tete du catalogue (29/11/2026) : commandes et
   pages les plus vues (Simpson, Pokemon, Playmobil, Disney, Lego, One Piece). */
const POPULAIRES = [
  "simpson",
  "carte-pokemon-personnalisee",
  "portrait-playmobil-personnalise",
  "disney",
  "portrait-lego-personnalise",
  "onepiece",
];

export default async function Page({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: brut } = await params;
  setRequestLocale(brut);
  const locale = brut as Locale;

  const produits: CarteCatalogue[] = CATALOGUE_EN_LIGNE.map((p) => {
    const visuels = visuelsProduit(p.slug);
    return {
      // Slug de la langue courante pour le lien ; les visuels restent ranges
      // sous le slug canonique.
      slug: slugProduit(p, locale),
      univers: universProduit(p, locale),
      categorie: p.categorie,
      visuels: visuels.galerie.slice(0, 2),
      accroche: accrocheCourte(descriptionProduit(p, locale)),
      nbDecors: visuels.decors.length,
      vedette: p.slug === SLUG_PHARE,
      populaire: POPULAIRES.indexOf(p.slug),
      cle: p.slug,
    };
  });

  const nomsCategorie = Object.fromEntries(
    CATEGORIES.map((c) => [c, NOMS_CATEGORIE[c][locale]])
  ) as Record<Categorie, string>;

  let prixDepart = DEFAULT_PRICE_SET.base;
  try {
    prixDepart = (await prixEnCache("EUR")).base;
  } catch {
    // Repli sur la grille par defaut si la base est injoignable.
  }

  // Fil d'Ariane (donnees structurees) : Accueil > cette page.
  const tArianeNav = await getTranslations({ locale: brut, namespace: "nav" });
  const tArianePage = await getTranslations({ locale: brut, namespace: "tj" });
  const ariane = filAriane([
    [tArianeNav("home"), urlAbsolue(brut)],
    [tArianePage("catalogueTitre", { count: STYLES_PUBLIES.length }), urlAbsolue(brut, "/collections")],
  ]);

  return (
    <>
      <JsonLd noeuds={[ariane]} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "ItemList",
            numberOfItems: produits.length,
            itemListElement: CATALOGUE_EN_LIGNE.map((p, i) => ({
              "@type": "ListItem",
              position: i + 1,
              name: titreProduit(p, locale),
              url: `${SITE_URL}/${locale}/${slugProduit(p, locale)}`,
            })),
          }),
        }}
      />
      <Catalogue
        produits={produits}
        nomsCategorie={nomsCategorie}
        prixDepart={prixDepart}
      />
    </>
  );
}

/** Premiere phrase de la description : la carte n'a la place que d'une ligne. */
function accrocheCourte(description: string): string {
  const fin = description.search(/[.!?]\s/);
  const phrase = fin > 0 ? description.slice(0, fin + 1) : description;
  return phrase.length > 96 ? `${phrase.slice(0, 93).trimEnd()}…` : phrase;
}
