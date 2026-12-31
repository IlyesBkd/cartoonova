/**
 * HTML d'un e-mail vers du texte simple, pour le support.
 *
 * html-to-text depend de domutils, dont les failles connues (documents enormes
 * ou tres imbriques) n'ont pas encore de correctif compatible au 31/12/2026.
 * N'importe qui peut ecrire au support : on borne donc la taille et la
 * profondeur, et un e-mail illisible ne doit jamais arreter la lecture des autres.
 */
const TAILLE_MAX = 500_000;
const PROFONDEUR_MAX = 200;
/* Au-dela, la conversion prend plusieurs secondes : on se contente d'oter les
   balises. Un vrai e-mail reste tres loin de ce nombre. */
const IMBRICATION_MAX = 2_000;
const SANS_FERMETURE = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;

function tropImbrique(html: string): boolean {
  let ouvertes = 0;
  for (const [, fin, nom] of html.matchAll(/<(\/?)([a-z][a-z0-9:-]*)/gi)) {
    if (SANS_FERMETURE.test(nom)) continue;
    if (fin) ouvertes = Math.max(0, ouvertes - 1);
    else if (++ouvertes > IMBRICATION_MAX) return true;
  }
  return false;
}

function sansBalises(html: string): string {
  return html.replace(/<[^<>]*>/g, " ").replace(/[ \t]+/g, " ").trim();
}

export async function texteDepuisHtml(html: string): Promise<string> {
  // Une photo collee dans le message pese des millions de caracteres : on
  // l'enleve avant de couper, sinon le texte qui la suit serait perdu.
  const court = html.replace(/\bdata:[^"'\s<>)]*/gi, "").slice(0, TAILLE_MAX);
  if (tropImbrique(court)) return sansBalises(court);
  try {
    const { convert } = await import("html-to-text");
    return convert(court, {
      wordwrap: false,
      limits: { maxInputLength: TAILLE_MAX, maxDepth: PROFONDEUR_MAX },
      selectors: [
        { selector: "img", format: "skip" },
        { selector: "a", options: { ignoreHref: true } },
      ],
    });
  } catch {
    return sansBalises(court);
  }
}
