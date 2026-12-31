"use client";
import { CATALOGUE_EN_LIGNE as STYLES_PUBLIES } from "@/lib/catalogue";

import Image from "next/image";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useLien } from "@/components/useLien";
import { useCurrency } from "@/components/CurrencyProvider";
import { CATEGORIES, CATEGORIES_AFFICHAGE, type Categorie } from "@/lib/catalogue";
import Etoiles from "@/components/tj/Etoiles";
import Icone from "@/components/tj/Icone";
import { mesure } from "@/lib/analytics";
import { MESURES } from "@/lib/evenementsMesure";
import QuizStyle from "@/components/QuizStyle";

export interface CarteCatalogue {
  slug: string;
  univers: string;
  categorie: Categorie;
  /** Deux visuels au plus : le second s'affiche au survol. */
  visuels: string[];
  accroche: string;
  nbDecors: number;
  vedette: boolean;
  /** Rang dans « Les plus demandes », -1 sinon. */
  populaire: number;
  /** Slug canonique (etiquettes du quiz). */
  cle: string;
}

/* Page catalogue. Bâtie sur le vocabulaire du système : en-tête de page, barre
   de tri collante, .styles-grille par catégorie, puis les blocs de réassurance
   du paquet. Le tri et la recherche restent côté client — 36 fiches tiennent
   en mémoire, aucune raison de repasser par le serveur. */

/* Noms des filtres, dans les mots du client (29/11/2026) : « Portrait Manga
   (10) » se lisait comme une fiche technique. Sans « Portrait », sans compte,
   avec une vignette de la categorie. */
export const LIBELLES_COURTS: Record<string, Record<Categorie, string>> = {
  fr: { cartoon: "Dessins animés", manga: "Manga", comics: "Super-héros", cinema: "Films & séries" },
  en: { cartoon: "Cartoons", manga: "Manga", comics: "Superheroes", cinema: "Movies & TV" },
  de: { cartoon: "Zeichentrick", manga: "Manga", comics: "Superhelden", cinema: "Filme & Serien" },
  it: { cartoon: "Cartoni", manga: "Manga", comics: "Supereroi", cinema: "Film e serie" },
  es: { cartoon: "Dibujos animados", manga: "Manga", comics: "Superhéroes", cinema: "Cine y series" },
  nl: { cartoon: "Tekenfilms", manga: "Manga", comics: "Superhelden", cinema: "Films & series" },
  pt: { cartoon: "Desenhos animados", manga: "Manga", comics: "Super-heróis", cinema: "Filmes e séries" },
  pl: { cartoon: "Kreskówki", manga: "Manga", comics: "Superbohaterowie", cinema: "Filmy i seriale" },
  sv: { cartoon: "Tecknat", manga: "Manga", comics: "Superhjältar", cinema: "Film & serier" },
  da: { cartoon: "Tegnefilm", manga: "Manga", comics: "Superhelte", cinema: "Film & serier" },
};

/* Deux cartes par ligne jusqu'a 1000 px, meme sur telephone : annoncer 92vw y
   faisait telecharger des images de 1200 px pour 165 affiches. */
const TAILLES_CARTE = "(max-width: 1000px) 46vw, 24vw";

export default function Catalogue({
  produits,
  nomsCategorie,
  prixDepart,
}: {
  produits: CarteCatalogue[];
  nomsCategorie: Record<Categorie, string>;
  prixDepart: number;
}) {
  const t = useTranslations("tj");
  const tc = useTranslations("collections");
  const tp = useTranslations("product");
  const lien = useLien();
  const locale = useLocale();
  const libelle = (c: Categorie) => (LIBELLES_COURTS[locale] ?? LIBELLES_COURTS.fr)[c] ?? nomsCategorie[c];
  const vignette = (c: Categorie) => produits.find((p) => p.categorie === c && p.visuels[0])?.visuels[0];
  const { format: formatPrix } = useCurrency();

  const [filtre, setFiltre] = useState<Categorie | "tous">("tous");
  const [recherche, setRecherche] = useState("");
  /* Sur telephone, la recherche se replie derriere une loupe : la barre
     collante tenait 150 px sur 812 avec le champ ouvert. */
  const [rechercheOuverte, setRechercheOuverte] = useState(false);
  const [quizOuvert, setQuizOuvert] = useState(false);
  const fermerQuiz = useCallback(() => setQuizOuvert(false), []);
  /* Sur telephone, chaque categorie montre 4 styles et se deplie sur place
     (29/11/2026) : les rails a faire glisser cachaient 10 styles sur 12. */
  const [deplies, setDeplies] = useState<Set<string>>(new Set());
  const PAR_DEFAUT = 4;
  const grilleRepliable = (cle: string, liste: CarteCatalogue[]) => {
    // Un seul style de plus ne merite pas un bouton : il s'affiche.
    const ouvert = deplies.has(cle) || liste.length - PAR_DEFAUT <= 1;
    const reste = liste.length - PAR_DEFAUT;
    return (
      <>
        <div className="styles-grille">
          {liste.map((p, i) => (
            <div key={p.slug} className={!ouvert && i >= PAR_DEFAUT ? "carte-enveloppe carte-enveloppe--repliee" : "carte-enveloppe"}>
              {carte(p)}
            </div>
          ))}
        </div>
        {!ouvert && reste > 0 && (
          <button
            type="button"
            className="catalogue-voir-plus"
            onClick={() => setDeplies((d) => new Set(d).add(cle))}
          >
            {t("voirAutres", { n: reste })} ↓
          </button>
        )}
      </>
    );
  };
  const populaires = useMemo(
    () => produits.filter((p) => p.populaire >= 0).sort((a, b) => a.populaire - b.populaire),
    [produits]
  );

  const terme = recherche.trim().toLowerCase();

  const resultats = useMemo(() => {
    let liste = produits;
    if (filtre !== "tous") liste = liste.filter((p) => p.categorie === filtre);
    if (terme) {
      liste = liste.filter(
        (p) =>
          p.univers.toLowerCase().includes(terme) ||
          nomsCategorie[p.categorie].toLowerCase().includes(terme)
      );
    }
    return liste;
  }, [produits, filtre, terme, nomsCategorie]);

  // Une recherche casse le regroupement : on montre une grille à plat, c'est
  // ce qu'on attend quand on cherche un nom précis.
  const enRecherche = terme.length > 0;
  const categoriesAffichees = filtre === "tous" ? CATEGORIES_AFFICHAGE : [filtre];

  const compte = `${resultats.length} ${
    resultats.length > 1 ? t("produitsCompte") : t("catalogueCompteUn")
  }`;

  /* Recherche interne et filtre par categorie.
     `resultats` accompagne le terme : une recherche a zero resultat est la
     donnee la plus utile du catalogue — elle nomme un univers que des
     visiteurs cherchent et que le site ne vend pas. Aucune autre source ne
     donne cette liste, pas meme Search Console, qui ne voit que ce sur quoi
     le site se positionne deja.
     Une seconde d'attente : sans elle, « simpson » partirait en sept
     evenements, un par lettre. */
  useEffect(() => {
    if (!terme && filtre === "tous") return;
    const minuteur = window.setTimeout(() => {
      mesure(MESURES.catalogueFiltre, {
        recherche: terme || null,
        categorie: filtre,
        resultats: resultats.length,
      });
    }, 1000);
    return () => window.clearTimeout(minuteur);
  }, [terme, filtre, resultats.length]);

  /* Quel style est clique depuis le catalogue, et depuis quelle recherche.
     Le catalogue compte trente-six fiches : sans cette mesure, rien ne dit
     lesquelles portent le trafic, ni quels termes de recherche interne ne
     trouvent rien — c'est-a-dire quels univers manquent au catalogue. */
  const carteStyle = (p: CarteCatalogue, prioritaire: boolean) => (
    <Link
      className="carte"
      href={lien(`/${p.slug}`)}
      // Mesure faite ici, avec plus de details : l'ecouteur global l'ignore.
      data-suivi="manuel"
      key={p.slug}
      onClick={() =>
        mesure(MESURES.produitClique, {
          slug: p.slug,
          univers: p.univers,
          category: p.categorie,
          vedette: p.vedette,
          source: "catalogue",
          recherche: recherche.trim() || null,
        })
      }
    >
      <div className="carte__visuel">
        {/* Pastilles « Best-seller » et « N decors » retirees (29/11/2026) : elles
            couvraient l image, surtout sur mobile. */}

        {p.visuels[0] ? (
          <>
            <Image
              className="carte__image"
              src={p.visuels[0]}
              alt={p.univers}
              width={800}
              height={800}
              sizes={TAILLES_CARTE}
              loading={prioritaire ? "eager" : "lazy"}
              fetchPriority={prioritaire ? "high" : undefined}
            />
            {p.visuels[1] && (
              <Image
                className="carte__image carte__image--survol"
                src={p.visuels[1]}
                alt=""
                aria-hidden="true"
                width={800}
                height={800}
                sizes={TAILLES_CARTE}
              />
            )}
          </>
        ) : (
          <div className="carte__image substitut">
            <span>{p.univers}</span>
            <small>{nomsCategorie[p.categorie]}</small>
          </div>
        )}
      </div>

      <div className="carte__corps">
        <h3>{p.univers}</h3>
        <p>{p.accroche}</p>
        <div className="carte__prix">
          <i>{tc("fromPrice")}</i> {formatPrix(prixDepart)}
        </div>
      </div>
    </Link>
  );
  const carte = (p: CarteCatalogue) => carteStyle(p, false);

  return (
    <>
      {/* ═══ EN-TÊTE ═══ */}
      <section className="entete-page entete-catalogue">
        <div className="enveloppe">
          <div className="hero__oeil" style={{ justifyContent: "center" }}>
            <Etoiles /> {t("heroOeil")}
          </div>
          <h1>
            {t("catalogueTitre", { count: STYLES_PUBLIES.length })} <span className="accent">{t("catalogueAccent")}</span>
          </h1>
          <p>{t("catalogueSous")}</p>
          {/* Le prix, dit une fois ici plutot que sous chacune des 35 cartes. */}
          <p className="entete-catalogue__prix">{t("catalogueDesPrix", { prix: formatPrix(prixDepart) })}</p>

          <div className="atouts" style={{ justifyContent: "center" }}>
            <div className="atout">
              <span><Icone nom="palette" taille={15} /></span> {produits.length} {t("produitsCompte")}
            </div>
            <div className="atout">
              <span><Icone nom="categories" taille={15} /></span> {CATEGORIES.length} {t("categoriesCompte")}
            </div>
            <div className="atout">
              <span><Icone nom="crayon" taille={15} /></span> {tp("handDrawn")}
            </div>
            <div className="atout">
              <span><Icone nom="eclair" taille={15} /></span> {tp("delivery48h")}
            </div>
          </div>
        </div>
      </section>

      {/* ═══ BARRE DE TRI ═══ */}
      <div className="barre-tri">
        <div className="enveloppe barre-tri__contenu">
          <div className="filtres">
            <button
              type="button"
              className="filtre"
              aria-pressed={filtre === "tous"}
              onClick={() => setFiltre("tous")}
            >
              {t("filtreTous")}
            </button>
            {CATEGORIES_AFFICHAGE.map((c) => (
              <button
                key={c}
                type="button"
                className="filtre filtre--vignette"
                aria-pressed={filtre === c}
                onClick={() => setFiltre(c)}
              >
                {vignette(c) && (
                  <Image className="filtre__vignette" src={vignette(c)!} alt="" width={56} height={56} sizes="28px" />
                )}
                {libelle(c)}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="barre-tri__loupe"
            aria-label={t("rechercherPlaceholder")}
            aria-expanded={rechercheOuverte}
            onClick={() => setRechercheOuverte((o) => !o)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
            </svg>
          </button>
          <label className="recherche" data-ouverte={rechercheOuverte || recherche ? "" : undefined}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="M20 20l-3.5-3.5" strokeLinecap="round" />
            </svg>
            <span className="oeil">{t("rechercherPlaceholder")}</span>
            <input
              type="search"
              value={recherche}
              onChange={(e) => setRecherche(e.target.value)}
              placeholder={t("rechercherPlaceholder")}
            />
            {recherche && (
              <button type="button" aria-label={t("effacerRecherche")} onClick={() => setRecherche("")}>
                ×
              </button>
            )}
          </label>
        </div>
      </div>

      {/* ═══ GRILLE ═══ */}
      <section className="section catalogue-page" id="styles" style={{ paddingTop: "clamp(28px, 4vw, 44px)" }}>
        <div className="enveloppe">
          {/* Le compte ne s'affiche que pendant une recherche : sinon il repetait
              « Tous (35) » et le titre. Il reste lu par les lecteurs d'ecran. */}
          <p className={enRecherche ? "catalogue-compte" : "catalogue-compte sr-only"} aria-live="polite">
            {compte}
          </p>

          {resultats.length === 0 ? (
            <div className="catalogue-vide">
              <h3>{t("aucunResultat")}</h3>
              <p>{t("aucunResultatAide")}</p>
              <button
                type="button"
                className="bouton bouton--primaire"
                onClick={() => {
                  setRecherche("");
                  setFiltre("tous");
                }}
              >
                {t("filtreTous")}
              </button>
            </div>
          ) : enRecherche ? (
            <div className="styles-grille">{resultats.map(carte)}</div>
          ) : (
            <>
              {filtre === "tous" && populaires.length > 0 && (
                <div className="catalogue-groupe catalogue-groupe--populaires">
                  <h3>{t("catalogueSelection")}</h3>
                  <div className="styles-grille">{populaires.slice(0, PAR_DEFAUT).map((p, i) => carteStyle(p, i < 2))}</div>
                </div>
              )}
              {categoriesAffichees.map((c, i) => {
                const liste = resultats.filter((p) => p.categorie === c);
                if (liste.length === 0) return null;
                const seule = filtre !== "tous";
                return (
                  <div key={c}>
                    <div className={seule ? "catalogue-groupe catalogue-groupe--grille" : "catalogue-groupe"}>
                      <h3 id={c}>
                        {libelle(c)}
                        {seule && (
                          <button type="button" className="catalogue-groupe__voir" onClick={() => setFiltre("tous")}>
                            ← {t("filtreTous")}
                          </button>
                        )}
                      </h3>
                      {seule ? <div className="styles-grille">{liste.map(carte)}</div> : grilleRepliable(c, liste)}
                    </div>
                    {/* Pour qui hesite entre 35 styles : le guide cadeau, une fois. */}
                    {!seule && i === 0 && (
                      <button type="button" className="catalogue-guide" onClick={() => setQuizOuvert(true)}>
                        <b>{t("guideTitre")}</b>
                        <span>{t("guideBouton")} →</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </>
          )}
        </div>
      </section>

      <QuizStyle
        ouvert={quizOuvert}
        onFermer={fermerQuiz}
        locale={locale}
        styles={produits.map((p) => ({ cle: p.cle, univers: p.univers, href: lien(`/${p.slug}`), visuel: p.visuels[0] }))}
      />

      {/* La section « Trois étapes, c'est tout » vivait ici. Retirée du site :
          l'accueil porte déjà un « Comment ça marche » illustré et détaillé
          (section .hiw), dont celle-ci n'était qu'un résumé en trois cartes. */}

      {/* Les sections « Atouts » et la banniere finale vivaient ici. Retirees
          le 2 octobre 2026 : la premiere repetait les quatre atouts du haut de
          page, la seconde renvoyait a la grille de cette meme page. Elles
          ajoutaient trois ecrans sur mobile. */}
    </>
  );
}
