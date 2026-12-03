import { CATALOGUE } from "./catalogue";
import { decrireSupport } from "./supportCommande";
import { traduireNotification } from "./notificationFrancais";
import type { DbOrder } from "./db";

type Reponse = NonNullable<DbOrder["poster_confirmation_status"]>;
export type EvenementCommande = { type: "paiement"; commande: DbOrder }
  | { type: "photos"; commande: DbOrder; nombre: number }
  | { type: "reponse"; commande: DbOrder; avant: Reponse | "inconnue" | null; maintenant: Reponse };
const styles = new Map(CATALOGUE.map(p => [p.slug, p.univers]));

// Only catalogue/channel labels may cross the Telegram boundary, never raw cookie values.
function canal(valeur?: string | null): string | null {
  const v = valeur?.toLowerCase().replace(/^www\./, "");
  if (!v) return null;
  if (/^google(?:\.(?:com|fr|de|it|es|nl|be|ca|co\.uk|com\.au|pl|se|dk|ch))?$/.test(v)) return "Google";
  const labels: Record<string, string> = { chatgpt: "ChatGPT", openai: "OpenAI", bing: "Bing", instagram: "Instagram", facebook: "Facebook", meta: "Meta", pinterest: "Pinterest", newsletter: "Newsletter", direct: "Direct" };
  if (v === "direct.com" || v === "newsletter.com") return null;
  const key = v.replace(/\.com$/, "");
  return Object.hasOwn(labels, key) ? labels[key] : null;
}
const pays = new Intl.DisplayNames(["fr"], { type: "region", fallback: "none" });

type Traducteur = typeof traduireNotification;
const indisponible = "Traduction indisponible — consulter la demande dans l’admin.";
const regle = "Préserver le reste (règle de retouche).";
const etats = { confirmed: "Portrait validé", changes_requested: "Retouche demandée", inconnue: "Réponse précédente inconnue" };

async function demandeFr(note: string, traduire: Traducteur) {
  // Hide quoted inscriptions from translation, then restore the exact originals.
  // Refuse a partial translation, a missing marker or private contact/capability links.
  if (/(?:https?:\/\/|www\.|[\w.+%-]+@[\w.-]+\.[a-z]{2,}|\/confirm-poster\/|INSCRIPTION_CNV_)/i.test(note)) return null;
  const citations: string[] = [];
  const marque = (i: number) => `INSCRIPTION_CNV_${i}_FIN`;
  const masqueCitations = note.replace(/"[^"]*"|«[^»]*»|“[^”]*”|‘[^’]*’|(?<![\p{L}\d])'[^'\n]+'(?![\p{L}\d])/gu, citation => marque(citations.push(citation) - 1));
  // Unquoted lettering immediately following a writing verb, e.g. "write HAPPY BIRTHDAY".
  const masque = masqueCitations.replace(/((?<![\p{L}])(?:[Ww]rite|[Éé]crire|[Éé]crivez|[Ii]nscrire|[Ii]nscrivez|[Ss]crivi|[Ee]scribe)\s*:?\s+)([\p{Lu}\d]{2,}(?:[ \t]+[\p{Lu}\d]{2,})*)(?![\p{L}\d_])/gu,
    (_, verbe, inscription) => verbe + marque(citations.push(inscription) - 1));
  try {
    const fr = (await traduire(masque))?.trim();
    if (!fr || fr.length > 3500 || /[\u202a-\u202e\u2066-\u2069]/u.test(fr)) return null;
    if (citations.some((_, i) => fr.split(marque(i)).length !== 2)) return null;
    const restaurer = (s: string) => s.replace(/\s*\n\s*/g, " ").replace(/INSCRIPTION_CNV_(\d+)_FIN/g, (_, i) => citations[Number(i)] ?? "");
    const changer: string[] = [], garder: string[] = [];
    // A conjunction only introduces a separate instruction before an explicit verb;
    // alternatives ("ou") stay together, and quoted wording is still masked here.
    const clauses = fr.split(/(?<=[.!?;])\s+|\n+|,?\s+(?:mais|et)\s+(?=(?:garder|gardez|conserver|conservez|préserver|préservez|changer|changez|modifier|modifiez|ne pas)\b)/i);
    for (const phrase of clauses.filter(Boolean)) {
      // Classify only explicit preservation. Keep a mixed clause intact rather than infer intent.
      const conservation = /^(?:(?:merci de |veuillez |il faut )?(?:garder|gardez|conserver|conservez|préserver|préservez|laisser|laissez|ne (?:pas (?:changer|modifier|toucher)|(?:changez|modifiez|touchez) pas))\b|à garder\s*:)/i.test(phrase);
      (conservation ? garder : changer).push(restaurer(phrase));
    }
    const texte = restaurer(fr);
    if (texte.length > 3500) return null;
    return {texte, changer: changer.join(" "), garder: garder.join(" "), ambigu: /\?|peut-être|je ne sais pas|pas sûr|à préciser/i.test(fr)};
  } catch { return null; }
}

export async function texteCommandeTelegram(e: EvenementCommande, ref: string, traduire: Traducteur = traduireNotification): Promise<string> {
  const o = e.commande;
  const opts = typeof o.options === "string" ? JSON.parse(o.options) : o.options;
  const style = styles.get(opts?.style) ?? "Style non renseigné";
  const s = decrireSupport(opts);
  const support = s.cle && s.libelle ? [s.libelle, s.taille].filter(Boolean).join(" ") : "Support non renseigné";
  const personnes = Number.isInteger(opts?.people) && opts.people > 0 ? `${opts.people} personne${opts.people > 1 ? "s" : ""}` : "Nombre de personnes inconnu";
  if (e.type === "photos") {
    return `📸 ${e.nombre} ${e.nombre === 1 ? "photo reçue" : "photos reçues"} · #${ref}\n${style} · ${personnes} · ${support}`;
  }
  if (e.type === "paiement") {
    const animaux = Number.isInteger(opts?.animals) && opts.animals > 0 ? `${opts.animals} ${opts.animals === 1 ? "animal" : "animaux"}` : null;
    const code = o.currency?.toUpperCase();
    const prix = /^[A-Z]{3}$/.test(code) && o.total_price != null && Number.isFinite(Number(o.total_price)) ?
      new Intl.NumberFormat("fr-FR", {style: "currency", currency: code, currencyDisplay: "code"}).format(Number(o.total_price)) : "Montant inconnu";
    const ip = /^[A-Z]{2}$/.test(o.detected_country ?? "") ? pays.of(o.detected_country!) : null;
    const premier = o.origine;
    const canalUtm = canal(premier?.utm_source);
    const referent = canal(premier?.referent);
    const source = canalUtm ?? (premier?.utm_source && referent === "Direct" ? null : referent);
    const medium = premier?.utm_medium?.toLowerCase();
    const precision = canalUtm && /^(cpc|ppc|paid|paid_search|paid_social)$/.test(medium ?? "") ? " (publicité)" : "";
    const codePays = o.detected_country ?? "";
    const paysAffiche = ip && ip !== codePays ? `${String.fromCodePoint(...Array.from(codePays, c => 0x1f1e6 + c.charCodeAt(0) - 65))} ${ip}` : "Pays inconnu";
    const icones: Record<string, string> = {Google:"🔎", Bing:"🔎", ChatGPT:"🤖", OpenAI:"🤖", Instagram:"📷", Facebook:"📱", Meta:"📱", Pinterest:"📌", Newsletter:"✉️", Direct:"➡️"};
    const origine = source ? `${icones[source] ?? "🔗"} ${source}${precision}` : "Source inconnue";
    return `🎉 Nouvelle commande · #${ref}${opts?.express === true ? " · ⚡ Express 24 h" : ""}\n💰 ${prix}\n${[style, personnes, animaux, support].filter(Boolean).join(" · ")}\n${paysAffiche} · ${origine}`;
  }
  if (e.avant || e.maintenant === "changes_requested") {
    const note = o.poster_confirmation_note?.trim();
    const fr = note ? await demandeFr(note, traduire) : null;
    if (e.avant) {
      return [`🔄 Réponse modifiée · #${ref}`, `${etats[e.avant]} → ${etats[e.maintenant]}`,
        note ? `Demande du client : ${fr?.texte ?? indisponible}` : null,
        fr?.ambigu ? "À préciser avec le client." : null,
        /^\d{6,10}$/.test(o.fournisseur_ref ?? "") ? "⚠️ Commande déjà passée chez l’imprimeur." : null,
      ].filter(Boolean).join("\n");
    }
    return [`✏️ Retouche · #${ref}`, `🎨 À changer : ${fr ? fr.changer || "Aucune modification précisée." : note ? indisponible : "Non précisé par le client."}`,
      `🔒 À garder : ${fr?.garder || regle}`, fr?.ambigu ? "À préciser avec le client." : null,
    ].filter(Boolean).join("\n");
  }
  const date = o.poster_confirmation_responded_at && new Date(o.poster_confirmation_responded_at);
  const heure = date && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("fr-FR", {
    timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit",
  }).format(date).replace(":", " h ") : null;
  return `✅ Portrait validé · #${ref}\n👤 Le client a confirmé son visuel${heure ? ` à ${heure}` : " (heure non renseignée)"}.\n🖼️ ${style} · ${support}`;
}
