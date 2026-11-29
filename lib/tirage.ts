import { getPricesForCurrency, type DbOrder } from "./db";
import { computeShipping } from "./pricing";
import { estNumerique } from "./supportCommande";
import { deviseValide } from "./bonCadeauMontants";
import type { Lang } from "./email-i18n";
import type { Currency } from "./currency";

/* Poster d'un portrait deja livre en numerique.

   Le client du fichier numerique recevait, une semaine plus tard, un e-mail
   qui le renvoyait vers la fiche produit : il aurait du recommander un
   portrait entier pour avoir un tirage. Ici, le lien du mail de livraison
   mene a une page qui imprime LE portrait livre — poster 30x40 au prix de la
   grille, plus la livraison — sans rien redessiner. La commande creee suit
   ensuite le circuit normal (webhook, page de succes, admin). */

export function commandeTirable(order: DbOrder | null | undefined): order is DbOrder {
  return Boolean(
    order &&
      order.paid_at &&
      order.final_image_url &&
      order.final_image_sent_at &&
      order.statut_force !== "rembourse" &&
      estNumerique(order.options)
  );
}

export interface DevisTirage {
  devise: Currency;
  poster: number;
  port: number;
  total: number;
}

/** Le prix vient toujours de la grille en base, dans la devise de la commande. */
export async function devisTirage(order: Pick<DbOrder, "currency">): Promise<DevisTirage> {
  const devise = deviseValide(order.currency) ?? "EUR";
  const prix = await getPricesForCurrency(devise);
  const poster = Math.round(prix.posterSimple * 100) / 100;
  const port = computeShipping(prix, "posterSimple");
  return { devise, poster, port, total: Math.round((poster + port) * 100) / 100 };
}

export interface TextesTirage {
  /** Bloc du mail de livraison. */
  emailTitre: string;
  emailTexte: (poster: string, port: string) => string;
  emailBouton: string;
  /** Page de commande. */
  titre: string;
  intro: string;
  ligne: (poster: string, port: string) => string;
  adresse: string;
  payer: (total: string) => string;
  envoi: string;
  ferme: string;
  erreur: string;
}

export const TEXTES_TIRAGE: Record<Lang, TextesTirage> = {
  fr: {
    emailTitre: "Envie de l'avoir au mur ?",
    emailTexte: (p, l) => `Ton portrait en poster 30×40 sur papier mat, livré chez toi : ${p} (+ ${l} de livraison). Rien à refaire, on imprime celui-ci.`,
    emailBouton: "Commander le poster",
    titre: "Ton portrait en poster 30×40",
    intro: "On imprime le portrait que tu as reçu, sur papier mat, et on te l'envoie.",
    ligne: (p, l) => `Poster 30×40 : ${p} · livraison : ${l}`,
    adresse: "Adresse de livraison",
    payer: (t) => `Payer ${t}`,
    envoi: "Paiement en cours…",
    ferme: "Ce lien n'est plus disponible pour cette commande. Écris-nous en répondant à l'e-mail reçu.",
    erreur: "Le paiement n'a pas pu être préparé. Réessaie dans un instant.",
  },
  en: {
    emailTitre: "Want it on your wall?",
    emailTexte: (p, l) => `Your portrait as a 30×40 poster on matte paper, delivered to you: ${p} (+ ${l} shipping). Nothing to redo, we print this one.`,
    emailBouton: "Order the poster",
    titre: "Your portrait as a 30×40 poster",
    intro: "We print the portrait you received, on matte paper, and send it to you.",
    ligne: (p, l) => `30×40 poster: ${p} · shipping: ${l}`,
    adresse: "Delivery address",
    payer: (t) => `Pay ${t}`,
    envoi: "Processing payment…",
    ferme: "This link is no longer available for this order. Reply to the email you received and we'll help.",
    erreur: "The payment could not be prepared. Please try again in a moment.",
  },
  de: {
    emailTitre: "Lust, es an die Wand zu hängen?",
    emailTexte: (p, l) => `Dein Porträt als Poster 30×40 auf mattem Papier, zu dir geliefert: ${p} (+ ${l} Versand). Nichts neu zu machen, wir drucken genau dieses.`,
    emailBouton: "Poster bestellen",
    titre: "Dein Porträt als Poster 30×40",
    intro: "Wir drucken das Porträt, das du erhalten hast, auf mattem Papier und schicken es dir.",
    ligne: (p, l) => `Poster 30×40: ${p} · Versand: ${l}`,
    adresse: "Lieferadresse",
    payer: (t) => `${t} bezahlen`,
    envoi: "Zahlung läuft…",
    ferme: "Dieser Link ist für diese Bestellung nicht mehr verfügbar. Antworte einfach auf die erhaltene E-Mail.",
    erreur: "Die Zahlung konnte nicht vorbereitet werden. Versuche es gleich noch einmal.",
  },
  it: {
    emailTitre: "Vuoi appenderlo al muro?",
    emailTexte: (p, l) => `Il tuo ritratto in poster 30×40 su carta opaca, consegnato a casa: ${p} (+ ${l} di spedizione). Niente da rifare, stampiamo proprio questo.`,
    emailBouton: "Ordina il poster",
    titre: "Il tuo ritratto in poster 30×40",
    intro: "Stampiamo il ritratto che hai ricevuto, su carta opaca, e te lo spediamo.",
    ligne: (p, l) => `Poster 30×40: ${p} · spedizione: ${l}`,
    adresse: "Indirizzo di consegna",
    payer: (t) => `Paga ${t}`,
    envoi: "Pagamento in corso…",
    ferme: "Questo link non è più disponibile per questo ordine. Rispondi all'e-mail che hai ricevuto.",
    erreur: "Non è stato possibile preparare il pagamento. Riprova tra un attimo.",
  },
  es: {
    emailTitre: "¿Lo quieres en la pared?",
    emailTexte: (p, l) => `Tu retrato en póster 30×40 en papel mate, enviado a tu casa: ${p} (+ ${l} de envío). Nada que rehacer, imprimimos este.`,
    emailBouton: "Pedir el póster",
    titre: "Tu retrato en póster 30×40",
    intro: "Imprimimos el retrato que recibiste, en papel mate, y te lo enviamos.",
    ligne: (p, l) => `Póster 30×40: ${p} · envío: ${l}`,
    adresse: "Dirección de entrega",
    payer: (t) => `Pagar ${t}`,
    envoi: "Procesando el pago…",
    ferme: "Este enlace ya no está disponible para este pedido. Responde al e-mail que recibiste.",
    erreur: "No se pudo preparar el pago. Inténtalo de nuevo en un momento.",
  },
  nl: {
    emailTitre: "Zin om het aan de muur te hangen?",
    emailTexte: (p, l) => `Je portret als poster 30×40 op mat papier, bij je thuis bezorgd: ${p} (+ ${l} verzending). Niets opnieuw te doen, we printen precies dit portret.`,
    emailBouton: "Poster bestellen",
    titre: "Je portret als poster 30×40",
    intro: "We printen het portret dat je hebt ontvangen op mat papier en sturen het naar je toe.",
    ligne: (p, l) => `Poster 30×40: ${p} · verzending: ${l}`,
    adresse: "Bezorgadres",
    payer: (t) => `${t} betalen`,
    envoi: "Betaling bezig…",
    ferme: "Deze link is niet meer beschikbaar voor deze bestelling. Beantwoord de e-mail die je kreeg.",
    erreur: "De betaling kon niet worden voorbereid. Probeer het zo opnieuw.",
  },
  pt: {
    emailTitre: "Queres tê-lo na parede?",
    emailTexte: (p, l) => `O teu retrato em póster 30×40 em papel mate, entregue em casa: ${p} (+ ${l} de envio). Nada a refazer, imprimimos este.`,
    emailBouton: "Encomendar o póster",
    titre: "O teu retrato em póster 30×40",
    intro: "Imprimimos o retrato que recebeste, em papel mate, e enviamos-to.",
    ligne: (p, l) => `Póster 30×40: ${p} · envio: ${l}`,
    adresse: "Morada de entrega",
    payer: (t) => `Pagar ${t}`,
    envoi: "A processar o pagamento…",
    ferme: "Este link já não está disponível para esta encomenda. Responde ao e-mail que recebeste.",
    erreur: "Não foi possível preparar o pagamento. Tenta novamente daqui a pouco.",
  },
  pl: {
    emailTitre: "Chcesz powiesić go na ścianie?",
    emailTexte: (p, l) => `Twój portret jako plakat 30×40 na matowym papierze, z dostawą do domu: ${p} (+ ${l} za wysyłkę). Nic nie trzeba poprawiać, drukujemy właśnie ten.`,
    emailBouton: "Zamów plakat",
    titre: "Twój portret jako plakat 30×40",
    intro: "Drukujemy otrzymany portret na matowym papierze i wysyłamy go do Ciebie.",
    ligne: (p, l) => `Plakat 30×40: ${p} · wysyłka: ${l}`,
    adresse: "Adres dostawy",
    payer: (t) => `Zapłać ${t}`,
    envoi: "Trwa płatność…",
    ferme: "Ten link nie jest już dostępny dla tego zamówienia. Odpowiedz na otrzymany e-mail.",
    erreur: "Nie udało się przygotować płatności. Spróbuj ponownie za chwilę.",
  },
  sv: {
    emailTitre: "Vill du ha den på väggen?",
    emailTexte: (p, l) => `Ditt porträtt som poster 30×40 på matt papper, levererad hem till dig: ${p} (+ ${l} frakt). Inget att göra om, vi trycker just den här.`,
    emailBouton: "Beställ postern",
    titre: "Ditt porträtt som poster 30×40",
    intro: "Vi trycker porträttet du fick på matt papper och skickar det till dig.",
    ligne: (p, l) => `Poster 30×40: ${p} · frakt: ${l}`,
    adresse: "Leveransadress",
    payer: (t) => `Betala ${t}`,
    envoi: "Betalningen behandlas…",
    ferme: "Länken är inte längre tillgänglig för den här beställningen. Svara på mejlet du fick.",
    erreur: "Betalningen kunde inte förberedas. Försök igen om en stund.",
  },
  da: {
    emailTitre: "Lyst til at hænge det op?",
    emailTexte: (p, l) => `Dit portræt som plakat 30×40 på mat papir, leveret til dig: ${p} (+ ${l} i fragt). Intet at lave om, vi trykker netop dette.`,
    emailBouton: "Bestil plakaten",
    titre: "Dit portræt som plakat 30×40",
    intro: "Vi trykker det portræt, du har modtaget, på mat papir og sender det til dig.",
    ligne: (p, l) => `Plakat 30×40: ${p} · fragt: ${l}`,
    adresse: "Leveringsadresse",
    payer: (t) => `Betal ${t}`,
    envoi: "Betalingen behandles…",
    ferme: "Linket er ikke længere tilgængeligt for denne ordre. Svar på den e-mail, du har modtaget.",
    erreur: "Betalingen kunne ikke forberedes. Prøv igen om et øjeblik.",
  },
};
