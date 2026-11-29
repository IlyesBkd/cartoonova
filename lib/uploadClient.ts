"use client";
import { upload } from "@vercel/blob/client";
import { isPrivateStorageReference } from "./storageDisplay";

type UploadScope = { purpose: "checkout"; product: string } | { purpose: "depot" | "poster"; token: string } | { purpose: "admin"; orderId: string };
type Context = { context: string; prefix: string; expiresAt: number; provider?: "vps" };
const contexts = new Map<string, Promise<Context>>();
// Concurrent products must not mint competing first-session cookies. Browser
// Web Locks extend the serialization to other tabs where supported.
let checkoutContextQueue: Promise<void> = Promise.resolve();
const LIMITE_OCTETS = 10 * 1024 * 1024;
const FORMATS_ACCEPTES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

/* Une photo d'iPhone recente depasse souvent 10 Mio (16 refus « Image limitee
   a 10 Mio. » sur Safari mobile en 30 jours, novembre 2026) et certains
   telephones envoient un type vide ou inconnu. Plutot que de refuser, on
   reduit la photo dans le navigateur : 4000 px de cote suffisent largement
   pour dessiner un portrait. Si le navigateur ne sait pas la decoder, on garde
   le fichier d'origine et les controles habituels s'appliquent. */
export async function allegerPhoto(file: File): Promise<File> {
  const tropLourde = file.size > LIMITE_OCTETS * 0.9;
  const typeInconnu = !FORMATS_ACCEPTES.has(file.type);
  if (!tropLourde && !typeInconnu) return file;
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;
  try {
    const image = await createImageBitmap(file);
    const echelle = Math.min(1, 4000 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * echelle));
    canvas.height = Math.max(1, Math.round(image.height * echelle));
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close?.();
    for (const qualite of [0.9, 0.8, 0.7]) {
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", qualite));
      if (blob && blob.size <= LIMITE_OCTETS * 0.95) {
        const nom = (file.name || "photo").replace(/\.[^.]*$/, "") + ".jpg";
        return new File([blob], nom, { type: "image/jpeg", lastModified: file.lastModified });
      }
    }
  } catch {
    /* Format que ce navigateur ne decode pas : on laisse les controles decider. */
  }
  return file;
}

/* Un refus du serveur, avec de quoi decider si une nouvelle tentative a un sens. */
class EchecDepot extends Error {
  constructor(message: string, public relancable: boolean) { super(message); }
}
const QUOTA = "Trop d'envois de photos aujourd'hui. Réessayez demain ou écrivez-nous.";

/* Le serveur lie une session de depot a l'adresse IP. Sur iPhone (4G, relais
   prive iCloud) l'IP change en cours de route : le depot etait alors refuse et
   affichait a tort « quota atteint » (16/11 : une cliente bloquee 7 minutes).
   Sur un refus de ce genre, on repart d'une session neuve, une seule fois. */
/* Deux echecs de photo que le client peut regler lui-meme, s'il sait quoi
   faire (audit du 29/11/2026, 5 echecs sur 9 en une semaine) :
   - « illisible » : photo iCloud ou Google Photos pas encore telechargee sur
     le telephone ; le navigateur recoit un fichier qu'il ne peut pas lire.
   - « heic » : photo d'iPhone au format HEIC, que seul Safari sait decoder.
   Le message generique « Erreur lors de l'upload » ne disait ni l'un ni l'autre. */
const MESSAGES_ECHEC_PHOTO: Record<string, { illisible: string; heic: string }> = {
  fr: { illisible: "Cette photo n'est pas encore sur ton téléphone (iCloud ou Google Photos). Ouvre-la une fois dans ta galerie pour la télécharger, ou fais-en une capture d'écran, puis réessaie.", heic: "Ce navigateur ne lit pas les photos HEIC de l'iPhone. Ouvre la page dans Safari, ou envoie une capture d'écran de la photo." },
  en: { illisible: "This photo isn't on your phone yet (iCloud or Google Photos). Open it once in your gallery to download it, or take a screenshot of it, then try again.", heic: "This browser can't read iPhone HEIC photos. Open the page in Safari, or send a screenshot of the photo." },
  de: { illisible: "Dieses Foto ist noch nicht auf deinem Handy (iCloud oder Google Fotos). Öffne es einmal in deiner Galerie, damit es geladen wird, oder mach einen Screenshot davon, und versuche es erneut.", heic: "Dieser Browser kann HEIC-Fotos vom iPhone nicht lesen. Öffne die Seite in Safari oder sende einen Screenshot des Fotos." },
  it: { illisible: "Questa foto non è ancora sul tuo telefono (iCloud o Google Foto). Aprila una volta nella galleria per scaricarla, oppure fanne uno screenshot, poi riprova.", heic: "Questo browser non legge le foto HEIC dell'iPhone. Apri la pagina in Safari oppure invia uno screenshot della foto." },
  es: { illisible: "Esta foto aún no está en tu teléfono (iCloud o Google Fotos). Ábrela una vez en tu galería para descargarla, o haz una captura de pantalla, y vuelve a intentarlo.", heic: "Este navegador no lee las fotos HEIC del iPhone. Abre la página en Safari o envía una captura de pantalla de la foto." },
  nl: { illisible: "Deze foto staat nog niet op je telefoon (iCloud of Google Foto's). Open hem één keer in je galerij om hem te downloaden, of maak er een screenshot van, en probeer het opnieuw.", heic: "Deze browser kan HEIC-foto's van de iPhone niet lezen. Open de pagina in Safari of stuur een screenshot van de foto." },
  pt: { illisible: "Esta foto ainda não está no teu telemóvel (iCloud ou Google Fotos). Abre-a uma vez na galeria para a descarregar, ou faz uma captura de ecrã, e tenta de novo.", heic: "Este navegador não lê fotos HEIC do iPhone. Abre a página no Safari ou envia uma captura de ecrã da foto." },
  pl: { illisible: "Tego zdjęcia nie ma jeszcze na telefonie (iCloud lub Zdjęcia Google). Otwórz je raz w galerii, aby się pobrało, albo zrób zrzut ekranu, i spróbuj ponownie.", heic: "Ta przeglądarka nie odczytuje zdjęć HEIC z iPhone'a. Otwórz stronę w Safari albo wyślij zrzut ekranu zdjęcia." },
  sv: { illisible: "Fotot finns inte på telefonen än (iCloud eller Google Foto). Öppna det en gång i galleriet så att det laddas ner, eller ta en skärmbild, och försök igen.", heic: "Den här webbläsaren kan inte läsa HEIC-foton från iPhone. Öppna sidan i Safari eller skicka en skärmbild av fotot." },
  da: { illisible: "Billedet er ikke på din telefon endnu (iCloud eller Google Fotos). Åbn det én gang i dit galleri, så det hentes, eller tag et skærmbillede, og prøv igen.", heic: "Denne browser kan ikke læse HEIC-billeder fra iPhone. Åbn siden i Safari, eller send et skærmbillede af billedet." },
};

/** Message a montrer pour un echec de photo, ou null s'il n'y a rien de plus precis a dire. */
export function messageEchecPhoto(erreur: unknown, fichier: File | undefined, lang: string): string | null {
  const t = MESSAGES_ECHEC_PHOTO[lang] ?? MESSAGES_ECHEC_PHOTO.en;
  const nom = erreur instanceof Error ? erreur.name : "";
  const texte = erreur instanceof Error ? erreur.message : String(erreur ?? "");
  if (nom === "NotReadableError" || /could not be read|NotReadable/i.test(texte)) return t.illisible;
  const heic = fichier && (/image\/hei[cf]/i.test(fichier.type) || /\.hei[cf]$/i.test(fichier.name));
  if (heic && /Format d'image invalide/.test(texte)) return t.heic;
  return null;
}

/** Contexts stay in browser memory only; filenames never contain customer data. */
export async function uploadImage(original: File, scope: UploadScope) {
  const file = await allegerPhoto(original);
  try {
    return await deposer(file, scope);
  } catch (error) {
    const relancable = error instanceof EchecDepot ? error.relancable : error instanceof TypeError;
    if (!relancable) throw error;
    contexts.delete(JSON.stringify(scope));
    return await deposer(file, scope);
  }
}

async function deposer(file: File, scope: UploadScope) {
  const key = JSON.stringify(scope);
  let pending = contexts.get(key);
  if (!pending || (await pending).expiresAt <= Date.now() + 120_000) {
    const issue = async () => {
      const response = await fetch("/api/upload/context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scope),
      });
      if (!response.ok) throw new EchecDepot(response.status === 429 ? QUOTA : "Dépôt indisponible, réessayez dans un instant.", false);
      return await response.json() as Context;
    };
    if (scope.purpose === "checkout") {
      pending = checkoutContextQueue.then(async () => {
        if (typeof navigator !== "undefined" && navigator.locks) {
          return await navigator.locks.request("cartoonova-photo-session", issue);
        }
        return await issue();
      });
      checkoutContextQueue = pending.then(() => {}, () => {});
    } else pending = issue();
    contexts.set(key, pending);
  }
  let context: Context;
  try { context = await pending; } catch (error) { contexts.delete(key); throw error; }
  const extensions: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" };
  const extension = extensions[file.type];
  if (!extension) throw new Error("Format d'image invalide.");
  const pathname = `${context.prefix}${crypto.randomUUID()}.${extension}`;
  if (context.provider === "vps") {
    // Fail closed: never publish to Blob as a fallback after a private failure.
    if (!file.size || file.size > 10 * 1024 * 1024) throw new Error("Image limitée à 10 Mio.");
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())))
      .map(byte => byte.toString(16).padStart(2, "0")).join("");
    const reserved = await fetch("/api/upload/vps-grant", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pathname, context: context.context, sha256, size: file.size, contentType: file.type }),
    });
    if (!reserved.ok) throw new EchecDepot(reserved.status === 429 ? QUOTA : "Dépôt indisponible, réessayez dans un instant.", reserved.status === 403 || reserved.status >= 500);
    const { url, grant, reference } = await reserved.json() as { url: string; grant: string; reference: string };
    const destination = new URL(url);
    if (destination.protocol !== "https:" || destination.username || destination.password || destination.search || destination.hash || !grant || !isPrivateStorageReference(reference) || reference !== `vps://private/${pathname}`) {
      throw new Error("Dépôt privé invalide.");
    }
    const stored = await fetch(destination.href, {
      method: "PUT", headers: { Authorization: `Bearer ${grant}`, "Content-Type": file.type },
      body: file, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    });
    if (!stored.ok) throw new Error("Dépôt privé impossible.");
    const completed = await fetch("/api/upload/complete", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reference, context: context.context }),
    });
    if (!completed.ok) throw new EchecDepot("Vérification et sauvegarde du dépôt impossibles.", completed.status === 403 || completed.status >= 500);
    return { url: reference };
  }
  return upload(pathname, file, {
    access: "public", handleUploadUrl: "/api/upload", clientPayload: context.context,
  });
}
