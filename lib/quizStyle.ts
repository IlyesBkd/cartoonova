/* Quiz « Trouve ton style » du catalogue (29/11/2026).

   Quatre questions, chacune donne des etiquettes ; chaque style porte les
   siennes. Le score additionne les etiquettes communes, ponderees : l'univers
   compte le plus, puis l'ambiance et le « pour qui », puis l'occasion. A score
   egal, l'ordre du catalogue tranche (le plus demande d'abord). */

export type Etiquette =
  | "solo" | "couple" | "famille" | "ami"
  | "cartoon" | "manga" | "heros" | "cine" | "jouet"
  | "drole" | "epique" | "tendre" | "retro";

export const ETIQUETTES_STYLE: Record<string, Etiquette[]> = {
  simpson: ["cartoon", "drole", "famille", "couple", "retro"],
  onepiece: ["manga", "epique", "solo", "ami"],
  "portrait-attaque-des-titans-personnalise": ["manga", "epique", "solo"],
  "portrait-bleach-personnalise": ["manga", "epique", "solo"],
  "portrait-death-note-personnalise": ["manga", "epique", "solo"],
  "portrait-demon-slayer-personnalise": ["manga", "epique", "tendre", "solo", "couple"],
  dbz: ["manga", "epique", "solo", "ami"],
  ghibli: ["manga", "tendre", "famille", "couple", "retro"],
  "portrait-hunter-x-hunter-personnalise": ["manga", "epique", "solo", "ami"],
  "portrait-jujutsu-kaisen-personnalise": ["manga", "epique", "solo"],
  "portrait-naruto-personnalise": ["manga", "epique", "ami", "couple"],
  "carte-pokemon-personnalisee": ["jouet", "drole", "couple", "ami", "solo"],
  "portrait-adventure-time-personnalise": ["cartoon", "drole", "ami", "famille"],
  disney: ["cartoon", "tendre", "couple", "famille"],
  "portrait-family-guy-personnalise": ["cartoon", "drole", "famille"],
  "portrait-futurama-personnalise": ["cartoon", "drole", "ami", "retro"],
  "portrait-lego-personnalise": ["jouet", "drole", "famille", "ami"],
  "portrait-playmobil-personnalise": ["jouet", "tendre", "famille", "retro"],
  rickandmorty: ["cartoon", "drole", "ami"],
  "portrait-snoopy-personnalise": ["cartoon", "tendre", "famille", "retro"],
  "portrait-south-park-personnalise": ["cartoon", "drole", "ami"],
  "portrait-tintin-personnalise": ["cartoon", "retro", "epique", "famille", "solo"],
  "affiche-aquaman-personnalisee": ["heros", "epique", "solo"],
  "portrait-batman-personnalise": ["heros", "epique", "solo", "ami"],
  "affiche-black-panther-personnalisee": ["heros", "epique", "solo"],
  "affiche-deadpool-personnalisee": ["heros", "drole", "solo", "ami"],
  "affiche-joker-personnalisee": ["heros", "epique", "solo"],
  "portrait-spiderman-personnalise": ["heros", "epique", "solo", "ami", "famille"],
  "portrait-superman-personnalise": ["heros", "epique", "solo", "couple"],
  "affiche-wonderwoman-personnalisee": ["heros", "epique", "solo"],
  "portrait-harry-potter-personnalise": ["cine", "epique", "famille", "ami"],
  "portrait-indestructibles-personnalise": ["cine", "drole", "famille"],
  "portrait-star-wars-personnalise": ["cine", "epique", "famille", "ami"],
  "portrait-stranger-things-personnalise": ["cine", "retro", "ami"],
  "portrait-tim-burton-personnalise": ["cine", "retro", "couple", "tendre"],
};

export type CleQuestion = "pourQui" | "occasion" | "univers" | "ambiance";
export const POIDS: Record<CleQuestion, number> = { univers: 3, ambiance: 2, pourQui: 2, occasion: 1 };

/** Chaque reponse et ses etiquettes, dans l'ordre d'affichage. */
export const REPONSES: Record<CleQuestion, { cle: string; etiquettes: Etiquette[] }[]> = {
  pourQui: [
    { cle: "moi", etiquettes: ["solo"] },
    { cle: "couple", etiquettes: ["couple"] },
    { cle: "famille", etiquettes: ["famille"] },
    { cle: "amis", etiquettes: ["ami"] },
  ],
  occasion: [
    { cle: "anniversaire", etiquettes: ["drole"] },
    { cle: "noel", etiquettes: ["famille", "tendre"] },
    { cle: "amour", etiquettes: ["couple", "tendre"] },
    { cle: "plaisir", etiquettes: [] },
  ],
  univers: [
    { cle: "cartoon", etiquettes: ["cartoon"] },
    { cle: "manga", etiquettes: ["manga"] },
    { cle: "heros", etiquettes: ["heros"] },
    { cle: "cine", etiquettes: ["cine"] },
    { cle: "jouet", etiquettes: ["jouet"] },
  ],
  ambiance: [
    { cle: "drole", etiquettes: ["drole"] },
    { cle: "epique", etiquettes: ["epique"] },
    { cle: "tendre", etiquettes: ["tendre"] },
    { cle: "retro", etiquettes: ["retro"] },
  ],
};

export const ORDRE_QUESTIONS: CleQuestion[] = ["pourQui", "occasion", "univers", "ambiance"];

/** Les `n` styles les mieux notes, dans l'ordre du catalogue a score egal. */
export function recommander(cles: string[], reponses: Partial<Record<CleQuestion, string>>, n = 3): string[] {
  const scores = cles.map((cle, rang) => {
    const tags = new Set(ETIQUETTES_STYLE[cle] ?? []);
    let score = 0;
    for (const q of ORDRE_QUESTIONS) {
      const r = REPONSES[q].find((x) => x.cle === reponses[q]);
      for (const e of r?.etiquettes ?? []) if (tags.has(e)) score += POIDS[q];
    }
    return { cle, score, rang };
  });
  return scores.sort((a, b) => b.score - a.score || a.rang - b.rang).slice(0, n).map((s) => s.cle);
}

type Textes = {
  titre: string; etape: (i: number, n: number) => string; retour: string; fermer: string;
  resultat: string; resultatSous: string; refaire: string; voir: string;
  questions: Record<CleQuestion, string>;
  reponses: Record<string, string>;
};

export const TEXTES_QUIZ: Record<string, Textes> = {
  fr: { titre: "Trouve ton style", etape: (i, n) => `Question ${i} sur ${n}`, retour: "Retour", fermer: "Fermer", resultat: "Tes 3 styles", resultatSous: "Choisis celui qui te fait sourire.", refaire: "Refaire le quiz", voir: "Voir",
    questions: { pourQui: "C'est pour qui ?", occasion: "Pour quelle occasion ?", univers: "Quel univers te parle le plus ?", ambiance: "Plutôt quelle ambiance ?" },
    reponses: { moi: "Pour moi", couple: "En couple", famille: "En famille", amis: "Entre amis", anniversaire: "Un anniversaire", noel: "Noël", amour: "Par amour", plaisir: "Juste pour le plaisir", cartoon: "Dessins animés", manga: "Manga & animé", heros: "Super-héros", cine: "Films & séries", jouet: "Jeux & jouets", drole: "Drôle", epique: "Épique", tendre: "Tendre", retro: "Rétro" } },
  en: { titre: "Find your style", etape: (i, n) => `Question ${i} of ${n}`, retour: "Back", fermer: "Close", resultat: "Your 3 styles", resultatSous: "Pick the one that makes you smile.", refaire: "Take the quiz again", voir: "See",
    questions: { pourQui: "Who is it for?", occasion: "What's the occasion?", univers: "Which world do you like most?", ambiance: "What kind of mood?" },
    reponses: { moi: "For me", couple: "As a couple", famille: "As a family", amis: "With friends", anniversaire: "A birthday", noel: "Christmas", amour: "For love", plaisir: "Just for fun", cartoon: "Cartoons", manga: "Manga & anime", heros: "Superheroes", cine: "Movies & TV", jouet: "Games & toys", drole: "Funny", epique: "Epic", tendre: "Sweet", retro: "Retro" } },
  de: { titre: "Finde deinen Stil", etape: (i, n) => `Frage ${i} von ${n}`, retour: "Zurück", fermer: "Schließen", resultat: "Deine 3 Stile", resultatSous: "Wähle den, der dich zum Lächeln bringt.", refaire: "Quiz wiederholen", voir: "Ansehen",
    questions: { pourQui: "Für wen ist es?", occasion: "Zu welchem Anlass?", univers: "Welche Welt gefällt dir am meisten?", ambiance: "Welche Stimmung?" },
    reponses: { moi: "Für mich", couple: "Als Paar", famille: "Als Familie", amis: "Mit Freunden", anniversaire: "Ein Geburtstag", noel: "Weihnachten", amour: "Aus Liebe", plaisir: "Einfach so", cartoon: "Zeichentrick", manga: "Manga & Anime", heros: "Superhelden", cine: "Filme & Serien", jouet: "Spiele & Spielzeug", drole: "Lustig", epique: "Episch", tendre: "Zärtlich", retro: "Retro" } },
  it: { titre: "Trova il tuo stile", etape: (i, n) => `Domanda ${i} di ${n}`, retour: "Indietro", fermer: "Chiudi", resultat: "I tuoi 3 stili", resultatSous: "Scegli quello che ti fa sorridere.", refaire: "Rifai il quiz", voir: "Vedi",
    questions: { pourQui: "Per chi è?", occasion: "Per quale occasione?", univers: "Quale mondo ti piace di più?", ambiance: "Che atmosfera preferisci?" },
    reponses: { moi: "Per me", couple: "In coppia", famille: "In famiglia", amis: "Tra amici", anniversaire: "Un compleanno", noel: "Natale", amour: "Per amore", plaisir: "Solo per divertimento", cartoon: "Cartoni", manga: "Manga e anime", heros: "Supereroi", cine: "Film e serie", jouet: "Giochi e giocattoli", drole: "Divertente", epique: "Epica", tendre: "Tenera", retro: "Rétro" } },
  es: { titre: "Encuentra tu estilo", etape: (i, n) => `Pregunta ${i} de ${n}`, retour: "Atrás", fermer: "Cerrar", resultat: "Tus 3 estilos", resultatSous: "Elige el que te haga sonreír.", refaire: "Repetir el test", voir: "Ver",
    questions: { pourQui: "¿Para quién es?", occasion: "¿Para qué ocasión?", univers: "¿Qué universo te gusta más?", ambiance: "¿Qué ambiente prefieres?" },
    reponses: { moi: "Para mí", couple: "En pareja", famille: "En familia", amis: "Entre amigos", anniversaire: "Un cumpleaños", noel: "Navidad", amour: "Por amor", plaisir: "Solo por diversión", cartoon: "Dibujos animados", manga: "Manga y anime", heros: "Superhéroes", cine: "Cine y series", jouet: "Juegos y juguetes", drole: "Divertido", epique: "Épico", tendre: "Tierno", retro: "Retro" } },
  nl: { titre: "Vind je stijl", etape: (i, n) => `Vraag ${i} van ${n}`, retour: "Terug", fermer: "Sluiten", resultat: "Jouw 3 stijlen", resultatSous: "Kies degene waar je om moet lachen.", refaire: "Quiz opnieuw doen", voir: "Bekijk",
    questions: { pourQui: "Voor wie is het?", occasion: "Voor welke gelegenheid?", univers: "Welke wereld spreekt je het meest aan?", ambiance: "Welke sfeer?" },
    reponses: { moi: "Voor mij", couple: "Als stel", famille: "Als gezin", amis: "Met vrienden", anniversaire: "Een verjaardag", noel: "Kerst", amour: "Uit liefde", plaisir: "Gewoon voor de lol", cartoon: "Tekenfilms", manga: "Manga & anime", heros: "Superhelden", cine: "Films & series", jouet: "Games & speelgoed", drole: "Grappig", epique: "Episch", tendre: "Lief", retro: "Retro" } },
  pt: { titre: "Encontra o teu estilo", etape: (i, n) => `Pergunta ${i} de ${n}`, retour: "Voltar", fermer: "Fechar", resultat: "Os teus 3 estilos", resultatSous: "Escolhe o que te faz sorrir.", refaire: "Refazer o quiz", voir: "Ver",
    questions: { pourQui: "É para quem?", occasion: "Para que ocasião?", univers: "Que universo preferes?", ambiance: "Que ambiente?" },
    reponses: { moi: "Para mim", couple: "Em casal", famille: "Em família", amis: "Entre amigos", anniversaire: "Um aniversário", noel: "Natal", amour: "Por amor", plaisir: "Só por diversão", cartoon: "Desenhos animados", manga: "Manga e anime", heros: "Super-heróis", cine: "Filmes e séries", jouet: "Jogos e brinquedos", drole: "Divertido", epique: "Épico", tendre: "Terno", retro: "Retro" } },
  pl: { titre: "Znajdź swój styl", etape: (i, n) => `Pytanie ${i} z ${n}`, retour: "Wstecz", fermer: "Zamknij", resultat: "Twoje 3 style", resultatSous: "Wybierz ten, przy którym się uśmiechasz.", refaire: "Powtórz quiz", voir: "Zobacz",
    questions: { pourQui: "Dla kogo?", occasion: "Z jakiej okazji?", univers: "Który świat lubisz najbardziej?", ambiance: "Jaki klimat?" },
    reponses: { moi: "Dla mnie", couple: "We dwoje", famille: "Rodzinnie", amis: "Z przyjaciółmi", anniversaire: "Urodziny", noel: "Święta", amour: "Z miłości", plaisir: "Dla przyjemności", cartoon: "Kreskówki", manga: "Manga i anime", heros: "Superbohaterowie", cine: "Filmy i seriale", jouet: "Gry i zabawki", drole: "Zabawny", epique: "Epicki", tendre: "Czuły", retro: "Retro" } },
  sv: { titre: "Hitta din stil", etape: (i, n) => `Fråga ${i} av ${n}`, retour: "Tillbaka", fermer: "Stäng", resultat: "Dina 3 stilar", resultatSous: "Välj den som får dig att le.", refaire: "Gör quizet igen", voir: "Visa",
    questions: { pourQui: "Vem är det till?", occasion: "Vilket tillfälle?", univers: "Vilken värld gillar du mest?", ambiance: "Vilken stämning?" },
    reponses: { moi: "Till mig", couple: "Som par", famille: "Som familj", amis: "Med vänner", anniversaire: "En födelsedag", noel: "Jul", amour: "Av kärlek", plaisir: "Bara för skojs skull", cartoon: "Tecknat", manga: "Manga & anime", heros: "Superhjältar", cine: "Film & serier", jouet: "Spel & leksaker", drole: "Rolig", epique: "Episk", tendre: "Gullig", retro: "Retro" } },
  da: { titre: "Find din stil", etape: (i, n) => `Spørgsmål ${i} af ${n}`, retour: "Tilbage", fermer: "Luk", resultat: "Dine 3 stilarter", resultatSous: "Vælg den, der får dig til at smile.", refaire: "Tag quizzen igen", voir: "Se",
    questions: { pourQui: "Hvem er det til?", occasion: "Hvilken anledning?", univers: "Hvilken verden kan du bedst lide?", ambiance: "Hvilken stemning?" },
    reponses: { moi: "Til mig", couple: "Som par", famille: "Som familie", amis: "Med venner", anniversaire: "En fødselsdag", noel: "Jul", amour: "Af kærlighed", plaisir: "Bare for sjov", cartoon: "Tegnefilm", manga: "Manga & anime", heros: "Superhelte", cine: "Film & serier", jouet: "Spil & legetøj", drole: "Sjov", epique: "Episk", tendre: "Kærlig", retro: "Retro" } },
};
