import type { Locale } from "../i18n/config";

/**
 * Calendrier des temps forts commerciaux.
 *
 * Une seule source pour les deux usages qui en dependent :
 *  - la barre promo et le hero, qui changent de discours selon la periode ;
 *  - le rappel de date limite de commande de la fiche produit.
 *
 * Les dates ne sont pas listees annee par annee : elles sont CALCULEES a
 * partir de regles. Une table 2026-2028 aurait demande a etre reecrite en
 * 2029, et surtout elle aurait fige la fete des meres de cinq marches a la
 * main — c'est exactement la ou une table se trompe.
 */

/* ═══ delais annonces ═══════════════════════════════════════════════════
   2 jours ouvres de dessin (le delai du numerique), 1 jour pour que le client
   valide l'apercu avant tirage, puis l'impression et la livraison Gelato.

   Celles-ci comptaient 3 jours, alors que l'e-mail d'expedition annonce
   « 3 a 7 jours ouvres » — et que la validation de l'apercu n'etait comptee
   nulle part. La date limite de Noel tombait ainsi le 18 decembre : un client
   qui commandait ce jour-la recevait son poster apres le 25. Les dates limites
   prennent desormais le haut de la fourchette ; le bas ne sert qu'aux textes
   qui annoncent un delai (« 6 a 10 jours ouvres »). */
export const DRAWING_BUSINESS_DAYS = 2;
export const VALIDATION_BUSINESS_DAYS = 1;
export const PRINT_SHIPPING_MIN_BUSINESS_DAYS = 3;
export const PRINT_SHIPPING_BUSINESS_DAYS = 7;
export const TOTAL_MIN_BUSINESS_DAYS =
  DRAWING_BUSINESS_DAYS + VALIDATION_BUSINESS_DAYS + PRINT_SHIPPING_MIN_BUSINESS_DAYS;
export const TOTAL_BUSINESS_DAYS =
  DRAWING_BUSINESS_DAYS + VALIDATION_BUSINESS_DAYS + PRINT_SHIPPING_BUSINESS_DAYS;
/** Le numerique : le dessin, plus un jour de marge pour une retouche. */
export const DIGITAL_BUSINESS_DAYS = DRAWING_BUSINESS_DAYS + 1;

/** Retire `days` jours ouvres (samedi/dimanche exclus, jours feries non geres). */
export function subtractBusinessDays(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  let remaining = days;
  while (remaining > 0) {
    result.setDate(result.getDate() - 1);
    const weekday = result.getDay();
    if (weekday !== 0 && weekday !== 6) remaining--;
  }
  return result;
}

/** Derniere date de commande d'un portrait IMPRIME pour le recevoir avant `target`. */
export function getOrderByDate(target: Date): Date {
  return subtractBusinessDays(target, TOTAL_BUSINESS_DAYS);
}

/** Derniere date de commande d'un portrait NUMERIQUE pour le recevoir avant `target`. */
export function getDigitalOrderByDate(target: Date): Date {
  return subtractBusinessDays(target, DIGITAL_BUSINESS_DAYS);
}

/* ═══ calendrier ════════════════════════════════════════════════════════ */

export const CLES_EVENEMENT = [
  "saintValentin",
  "feteDesMeres",
  "feteDesPeres",
  "halloween",
  "blackFriday",
  "noel",
] as const;

export type CleEvenement = (typeof CLES_EVENEMENT)[number];

const DIMANCHE = 0;
const JEUDI = 4;

type Regle =
  /** Date fixe du calendrier. */
  | { type: "fixe"; mois: number; jour: number }
  /** N-ieme <jourSemaine> du mois, eventuellement decale de quelques jours. */
  | { type: "nieme"; mois: number; jourSemaine: number; n: number; decalageJours?: number }
  /** Dernier <jourSemaine> du mois. */
  | { type: "dernier"; mois: number; jourSemaine: number }
  /** Paques + N jours (N negatif = avant). Couvre le Careme et l'Ascension. */
  | { type: "paques"; decalage: number }
  /** Fete des meres francaise : voir `feteDesMeresFr`. */
  | { type: "feteDesMeresFr" };

interface DefEvenement {
  cle: CleEvenement;
  /** Regle par defaut, appliquee a tout marche sans surcharge. */
  regle: Regle;
  parLocale?: Partial<Record<Locale, Regle>>;
  /** Nombre de jours avant l'evenement ou la campagne s'ouvre. */
  joursAvant: number;
  /**
   * true  : cadeau a livrer. La fenetre se ferme a la derniere date de
   *         commande — au-dela, promettre une livraison a temps serait faux.
   * false : moment commercial sans livraison associee (Black Friday). La
   *         fenetre se ferme le jour meme.
   */
  livraison: boolean;
  /** Evenement sans livraison seulement : jours apres la date ou la fenetre reste ouverte (Cyber Monday). */
  joursApres?: number;
}

/**
 * Les dates de fete des meres et des peres different d'un marche a l'autre.
 * C'est la raison pour laquelle elles etaient absentes du site : les inscrire
 * a une date unique en aurait donne une fausse pour au moins trois pays.
 * Chaque marche porte donc sa propre regle.
 */
const EVENEMENTS: DefEvenement[] = [
  {
    cle: "saintValentin",
    regle: { type: "fixe", mois: 2, jour: 14 },
    joursAvant: 30,
    livraison: true,
  },
  {
    cle: "feteDesMeres",
    // France : dernier dimanche de mai, sauf collision avec la Pentecote.
    regle: { type: "feteDesMeresFr" },
    parLocale: {
      /* Le marche anglophone est celui des Etats-Unis : c'est le pays que
         cible la source Merchant `EN`, et le dollar la devise du flux. La
         regle etait celle du Royaume-Uni — Mothering Sunday, quatrieme
         dimanche du Careme, en mars — ce qui lancait la campagne deux mois
         trop tot pour le marche reellement adresse.
         A rebasculer sur `{ type: "paques", decalage: -21 }` le jour ou le
         flux anglais ciblera GB en livres. */
      en: { type: "nieme", mois: 5, jourSemaine: DIMANCHE, n: 2 },
      es: { type: "nieme", mois: 5, jourSemaine: DIMANCHE, n: 1 },
      de: { type: "nieme", mois: 5, jourSemaine: DIMANCHE, n: 2 },
      it: { type: "nieme", mois: 5, jourSemaine: DIMANCHE, n: 2 },
      nl: { type: "nieme", mois: 5, jourSemaine: DIMANCHE, n: 2 },
      da: { type: "nieme", mois: 5, jourSemaine: DIMANCHE, n: 2 },
      pt: { type: "nieme", mois: 5, jourSemaine: DIMANCHE, n: 1 },
      // Pologne : date fixe, elle ne bouge pas d'une annee a l'autre.
      pl: { type: "fixe", mois: 5, jour: 26 },
      /* Suede : dernier dimanche de mai, comme la France — mais sans le report
         de Pentecote. La regle francaise donnerait donc une date fausse les
         annees de collision, d'ou une regle propre plutot qu'un repli. */
      sv: { type: "dernier", mois: 5, jourSemaine: DIMANCHE },
    },
    joursAvant: 28,
    livraison: true,
  },
  {
    cle: "feteDesPeres",
    // France, Royaume-Uni et Pays-Bas : 3e dimanche de juin.
    regle: { type: "nieme", mois: 6, jourSemaine: DIMANCHE, n: 3 },
    parLocale: {
      // Espagne, Italie et Portugal : la Saint-Joseph, date fixe.
      es: { type: "fixe", mois: 3, jour: 19 },
      it: { type: "fixe", mois: 3, jour: 19 },
      pt: { type: "fixe", mois: 3, jour: 19 },
      // Allemagne : Vatertag = jeudi de l'Ascension = Paques + 39 jours.
      de: { type: "paques", decalage: 39 },
      // Pologne : 23 juin. Danemark : 5 juin, jour de la Constitution.
      pl: { type: "fixe", mois: 6, jour: 23 },
      da: { type: "fixe", mois: 6, jour: 5 },
      /* Suede : deuxieme dimanche de NOVEMBRE, six mois apres tout le monde.
         C'est l'ecart le plus large de la table, et celui qu'un repli sur la
         regle francaise ratait le plus largement. */
      sv: { type: "nieme", mois: 11, jourSemaine: DIMANCHE, n: 2 },
    },
    joursAvant: 24,
    livraison: true,
  },
  {
    cle: "halloween",
    regle: { type: "fixe", mois: 10, jour: 31 },
    joursAvant: 20,
    livraison: true,
  },
  {
    cle: "blackFriday",
    // Lendemain du 4e jeudi de novembre. « 4e vendredi » serait faux les
    // annees ou le 1er novembre tombe un vendredi : le vendredi qui suit le
    // 4e jeudi est alors le 5e du mois.
    regle: { type: "nieme", mois: 11, jourSemaine: JEUDI, n: 4, decalageJours: 1 },
    joursAvant: 5,
    livraison: false,
    joursApres: 3,
  },
  {
    cle: "noel",
    regle: { type: "fixe", mois: 12, jour: 25 },
    joursAvant: 40,
    livraison: true,
  },
];

/** Fin de journee locale : les fenetres se comparent a la journee entiere. */
function jour(annee: number, mois: number, date: number): Date {
  return new Date(annee, mois - 1, date, 23, 59, 59, 999);
}

function ajouterJours(date: Date, jours: number): Date {
  const resultat = new Date(date.getTime());
  resultat.setDate(resultat.getDate() + jours);
  return resultat;
}

/** Dimanche de Paques (gregorien) — algorithme de Meeus/Jones/Butcher. */
export function paques(annee: number): Date {
  const a = annee % 19;
  const b = Math.floor(annee / 100);
  const c = annee % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const total = h + l - 7 * m + 114;
  return jour(annee, Math.floor(total / 31), (total % 31) + 1);
}

/** N-ieme `jourSemaine` du mois (n commence a 1). */
function niemeJourSemaine(annee: number, mois: number, jourSemaine: number, n: number): Date {
  const premier = new Date(annee, mois - 1, 1);
  const decalage = (jourSemaine - premier.getDay() + 7) % 7;
  return jour(annee, mois, 1 + decalage + (n - 1) * 7);
}

/** Dernier `jourSemaine` du mois. */
function dernierJourSemaine(annee: number, mois: number, jourSemaine: number): Date {
  const dernier = new Date(annee, mois, 0); // jour 0 du mois suivant = dernier du mois
  const recul = (dernier.getDay() - jourSemaine + 7) % 7;
  return jour(annee, mois, dernier.getDate() - recul);
}

/**
 * Fete des meres francaise : dernier dimanche de mai, reporte au premier
 * dimanche de juin quand ce dimanche est celui de la Pentecote (Paques + 49).
 * La collision ne se produit pas entre 2026 et 2028, mais elle se produira :
 * la regle est ecrite plutot que constatee, sinon le site se trompera un jour
 * sans que personne ne s'en apercoive.
 */
function feteDesMeresFr(annee: number): Date {
  const dernierDimancheDeMai = dernierJourSemaine(annee, 5, DIMANCHE);
  const pentecote = ajouterJours(paques(annee), 49);
  const memeJour =
    dernierDimancheDeMai.getMonth() === pentecote.getMonth() &&
    dernierDimancheDeMai.getDate() === pentecote.getDate();
  return memeJour ? niemeJourSemaine(annee, 6, DIMANCHE, 1) : dernierDimancheDeMai;
}

function resoudre(regle: Regle, annee: number): Date {
  switch (regle.type) {
    case "fixe":
      return jour(annee, regle.mois, regle.jour);
    case "nieme":
      return ajouterJours(
        niemeJourSemaine(annee, regle.mois, regle.jourSemaine, regle.n),
        regle.decalageJours ?? 0
      );
    case "dernier":
      return dernierJourSemaine(annee, regle.mois, regle.jourSemaine);
    case "paques":
      return ajouterJours(paques(annee), regle.decalage);
    case "feteDesMeresFr":
      return feteDesMeresFr(annee);
  }
}

/** Date d'un evenement pour un marche et une annee donnes. */
export function dateEvenement(cle: CleEvenement, locale: Locale, annee: number): Date {
  const def = EVENEMENTS.find((e) => e.cle === cle);
  if (!def) throw new Error(`Evenement inconnu : ${cle}`);
  return resoudre(def.parLocale?.[locale] ?? def.regle, annee);
}

export interface EvenementActif {
  cle: CleEvenement;
  /** Date de l'evenement lui-meme. */
  date: Date;
  /** Derniere date de commande d'un imprime pour recevoir a temps, ou null si non livrable. */
  commanderAvant: Date | null;
  /** Derniere date de commande d'un numerique, ou null si non livrable. */
  commanderAvantNumerique: Date | null;
  /**
   * « impression » tant qu'un imprime arrive a temps ; « numerique » ensuite,
   * jusqu'a la date limite du numerique. La campagne ne s'eteignait plus a la
   * date limite d'impression qu'au prix d'un mensonge — elle se taisait alors
   * qu'un portrait numerique pouvait encore arriver pour le 25.
   */
  phase: "impression" | "numerique" | null;
}

/**
 * Evenement a mettre en avant maintenant pour ce marche, ou null hors periode.
 *
 * Quand deux fenetres se chevauchent — Black Friday tombe toujours dans celle
 * de Noel — c'est l'echeance la plus proche qui gagne : c'est celle qui presse.
 *
 * `livraisonSeulement` restreint aux evenements associes a une livraison, pour
 * le rappel de date limite de la fiche produit : « commandez avant le X » n'a
 * aucun sens pour un Black Friday.
 */
export function evenementActif(
  locale: Locale,
  maintenant: Date = new Date(),
  { livraisonSeulement = false, cle }: { livraisonSeulement?: boolean; cle?: CleEvenement } = {}
): EvenementActif | null {
  let meilleur: EvenementActif | null = null;

  for (const def of EVENEMENTS) {
    if (cle && def.cle !== cle) continue;
    if (livraisonSeulement && !def.livraison) continue;

    // Deux annees : fin decembre, la prochaine Saint-Valentin est celle de
    // l'annee suivante.
    for (const annee of [maintenant.getFullYear(), maintenant.getFullYear() + 1]) {
      const date = resoudre(def.parLocale?.[locale] ?? def.regle, annee);
      const commanderAvant = def.livraison ? getOrderByDate(date) : null;
      const commanderAvantNumerique = def.livraison ? getDigitalOrderByDate(date) : null;
      const fermeture = commanderAvantNumerique ?? ajouterJours(date, def.joursApres ?? 0);
      const ouverture = ajouterJours(date, -def.joursAvant);

      if (maintenant < ouverture || maintenant > fermeture) continue;
      if (!meilleur || date < meilleur.date) {
        const phase = !commanderAvant
          ? null
          : maintenant <= commanderAvant
            ? "impression"
            : "numerique";
        meilleur = { cle: def.cle, date, commanderAvant, commanderAvantNumerique, phase };
      }
    }
  }

  return meilleur;
}

/**
 * Ce que la barre promo et le hero recoivent : deja serialise et deja
 * formate. La date est mise en forme cote serveur — la formater dans le
 * composant client ferait dependre le rendu des donnees ICU du navigateur,
 * qui ne sont pas toujours celles de Node, et l'hydratation divergerait.
 */
/**
 * Ce que le hero et la barre savent afficher.
 *
 * `anniversaire` n'est pas une date du calendrier : c'est le discours tenu
 * hors campagne. Sept mois sur douze ne portent aucun temps fort — mars,
 * avril, juillet, aout et septembre sont entierement vides — et le site y
 * servait un texte permanent identique toute l'annee. Un anniversaire, lui,
 * il y en a en permanence : c'est le seul angle cadeau qu'on puisse tenir
 * sans inventer une fete.
 */
export type CleAffichee = CleEvenement | "anniversaire";

/**
 * Code promo du Black Friday, affiche dans la barre seulement pendant sa
 * validite (code cree dans l'admin le 20/11/2026, decision d'Ilyes). La fin
 * d'affichage precede la fin du code de six heures : les pages restent en
 * cache jusqu'a six heures (layout), un code expire ne doit pas s'afficher.
 */
export const OFFRE_BLACK_FRIDAY = {
  code: "BF2026",
  remise: 20,
  debut: new Date("2026-11-26T23:00:00Z"),
  finAffichage: new Date("2026-11-30T17:00:00Z"),
  fin: new Date("2026-11-30T22:59:59Z"),
};

export interface EvenementAffiche {
  cle: CleAffichee;
  /** « 22 mai », deja dans la langue du marche. Vide hors campagne livrable.
      En phase « numerique », c'est la date limite du numerique. */
  dateLimite: string;
  phase: "impression" | "numerique" | null;
  /** Code promo du moment, seulement pendant sa validite (Black Friday). */
  offre?: { code: string; remise: number; fin: string };
  /** Du 18 au 24 decembre : le dessin n'a plus toujours le temps d'etre fait,
      le bandeau pousse le bon cadeau (envoye tout de suite par e-mail). */
  bonCadeau?: boolean;
}

/** Option « decor de Noel offert » des fiches : du 1er novembre au 25 decembre, heure de Paris. */
export function saisonDecorNoel(date: Date = new Date()): boolean {
  const [mois, jour] = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", month: "numeric", day: "numeric" })
    .format(date).split("/").map(Number);
  return mois === 11 || (mois === 12 && jour <= 25);
}

/** Du 18 au 24 decembre inclus, a l'heure de Paris. */
export function derniereMinuteNoel(date: Date = new Date()): boolean {
  const [mois, jour] = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", month: "numeric", day: "numeric" })
    .format(date).split("/").map(Number);
  return mois === 12 && jour >= 18 && jour <= 24;
}

/**
 * Toujours un discours a afficher : le temps fort du moment s'il y en a un,
 * l'angle anniversaire sinon. La fonction ne renvoie donc plus `null`.
 *
 * `evenementActif` continue, elle, de ne connaitre que les vraies dates : le
 * rappel « commandez avant le X » de la fiche produit s'appuie dessus, et il
 * n'aurait aucun sens pour un anniversaire dont personne ne connait la date.
 */
export function evenementAffiche(
  locale: Locale,
  maintenant: Date = new Date()
): EvenementAffiche {
  /* Derniere minute : apres la date limite du numerique, la campagne de Noel
     se taisait jusqu'au 25 ; c'est pourtant la semaine du bon cadeau. */
  if (derniereMinuteNoel(maintenant)) return { cle: "noel", dateLimite: "", phase: null, bonCadeau: true };
  const actif = evenementActif(locale, maintenant);
  if (!actif) return { cle: "anniversaire", dateLimite: "", phase: null };
  const limite = actif.phase === "numerique" ? actif.commanderAvantNumerique : actif.commanderAvant;
  const o = OFFRE_BLACK_FRIDAY;
  const offre =
    actif.cle === "blackFriday" && maintenant >= o.debut && maintenant < o.finAffichage
      ? {
          code: o.code,
          remise: o.remise,
          fin: new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", timeZone: "Europe/Paris" }).format(o.fin),
        }
      : undefined;
  return {
    cle: actif.cle,
    dateLimite: limite
      ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(limite)
      : "",
    phase: actif.phase,
    ...(offre ? { offre } : {}),
  };
}

/**
 * Pack Noel et carte de voeux (« Joyeux Noel ») sur la fiche : du 1er octobre au
 * 25 decembre inclus, a l'heure de Paris. Ensuite, le calendrier reste seul.
 */
export function saisonPackNoel(date: Date = new Date()): boolean {
  const [mois, jour] = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", month: "numeric", day: "numeric" })
    .format(date).split("/").map(Number);
  return mois === 10 || mois === 11 || (mois === 12 && jour <= 25);
}

/**
 * Saison de la carte de voeux et du calendrier (options F-6/F-7) : du
 * 1er octobre au 31 janvier inclus, a l'heure de Paris. Le mois est lu dans
 * le fuseau de Paris plutot que dans celui du navigateur : un client a
 * Montreal ou a Sydney voit la meme fenetre que la boutique.
 *
 * C'est aussi la fenetre du serveur, pour la carte comme pour le calendrier : une
 * commande commencee avant la fin du pack doit pouvoir se terminer.
 */
export function saisonCartesEtCalendrier(date: Date = new Date()): boolean {
  const mois = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Paris", month: "numeric" }).format(date)
  );
  return mois >= 10 || mois === 1;
}
