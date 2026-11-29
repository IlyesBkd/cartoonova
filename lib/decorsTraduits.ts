/* Noms des decors deposes dans public/catalogue/<produit>/decors : ils viennent
   des noms de fichiers, en francais, et s'affichaient tels quels dans les dix
   langues (« Vallee de la fin » sur la fiche allemande ; exploration du
   29/11/2026). Un nom absent d'ici reste affiche tel quel. */
export const DECORS_TRADUITS: Record<string, Record<string, string>> = {
  "Electrique": { fr: "Électrique", en: "Electric", de: "Elektro", it: "Elettrico", es: "Eléctrico", nl: "Elektrisch", pt: "Elétrico", pl: "Elektryczny", sv: "Elektrisk", da: "Elektrisk" },
  "Eau": { fr: "Eau", en: "Water", de: "Wasser", it: "Acqua", es: "Agua", nl: "Water", pt: "Água", pl: "Woda", sv: "Vatten", da: "Vand" },
  "Plante": { fr: "Plante", en: "Grass", de: "Pflanze", it: "Erba", es: "Planta", nl: "Gras", pt: "Planta", pl: "Trawa", sv: "Gräs", da: "Græs" },
  "Psy": { fr: "Psy", en: "Psychic", de: "Psycho", it: "Psico", es: "Psíquico", nl: "Psychisch", pt: "Psíquico", pl: "Psychiczny", sv: "Psykisk", da: "Psykisk" },
  "Feu": { fr: "Feu", en: "Fire", de: "Feuer", it: "Fuoco", es: "Fuego", nl: "Vuur", pt: "Fogo", pl: "Ogień", sv: "Eld", da: "Ild" },
  "École de sorcier": { fr: "École de sorciers", en: "Sorcery school", de: "Zauberschule", it: "Scuola di stregoneria", es: "Escuela de hechicería", nl: "Tovenaarsschool", pt: "Escola de feitiçaria", pl: "Szkoła magii", sv: "Trollkarlsskola", da: "Troldmandsskole" },
  "Vallée de la fin": { fr: "Vallée de la Fin", en: "Valley of the End", de: "Tal des Endes", it: "Valle della Fine", es: "Valle del Fin", nl: "Vallei van het Einde", pt: "Vale do Fim", pl: "Dolina Końca", sv: "Slutets dal", da: "Endens dal" },
  "Terrain d'entraînement": { fr: "Terrain d'entraînement", en: "Training ground", de: "Trainingsplatz", it: "Campo di allenamento", es: "Campo de entrenamiento", nl: "Trainingsveld", pt: "Campo de treino", pl: "Pole treningowe", sv: "Träningsplan", da: "Træningsplads" },
  "Jour": { fr: "Jour", en: "Day", de: "Tag", it: "Giorno", es: "Día", nl: "Dag", pt: "Dia", pl: "Dzień", sv: "Dag", da: "Dag" },
  "Nuit": { fr: "Nuit", en: "Night", de: "Nacht", it: "Notte", es: "Noche", nl: "Nacht", pt: "Noite", pl: "Noc", sv: "Natt", da: "Nat" },
  "Château hanté": { fr: "Château hanté", en: "Haunted castle", de: "Spukschloss", it: "Castello infestato", es: "Castillo encantado", nl: "Spookkasteel", pt: "Castelo assombrado", pl: "Nawiedzony zamek", sv: "Spökslott", da: "Spøgelsesslot" },
  "Love": { fr: "Amour", en: "Love", de: "Liebe", it: "Amore", es: "Amor", nl: "Liefde", pt: "Amor", pl: "Miłość", sv: "Kärlek", da: "Kærlighed" },
  "Portrait": { fr: "Portrait", en: "Portrait", de: "Porträt", it: "Ritratto", es: "Retrato", nl: "Portret", pt: "Retrato", pl: "Portret", sv: "Porträtt", da: "Portræt" },
  "Cimetière": { fr: "Cimetière", en: "Cemetery", de: "Friedhof", it: "Cimitero", es: "Cementerio", nl: "Begraafplaats", pt: "Cemitério", pl: "Cmentarz", sv: "Kyrkogård", da: "Kirkegård" },
};

export function traduireDecor(cle: string, locale: string): string {
  return DECORS_TRADUITS[cle]?.[locale] ?? cle;
}
