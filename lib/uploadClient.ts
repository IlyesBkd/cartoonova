"use client";
import { upload } from "@vercel/blob/client";
import { isPrivateStorageReference } from "./storageDisplay";
import { noterEchecPhoto, type EtapePhoto } from "./diagnosticPhoto";

type UploadScope = { purpose: "checkout"; product: string } | { purpose: "depot" | "poster"; token: string } | { purpose: "admin"; orderId: string };
type Context = { context: string; prefix: string; expiresAt: number; provider?: "vps" };
const contexts = new Map<string, Promise<Context>>();
// Concurrent products must not mint competing first-session cookies. Browser
// Web Locks extend the serialization to other tabs where supported.
let checkoutContextQueue: Promise<void> = Promise.resolve();
export const PHOTO_MAX_MIB = 10;
const LIMITE_OCTETS = PHOTO_MAX_MIB * 1024 * 1024;
const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif" };
export const PHOTO_ACCEPT = [...Object.keys(EXTENSIONS), ".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"].join(",");

export function photoType(file: File): string | undefined {
  if (Object.hasOwn(EXTENSIONS, file.type)) return file.type;
  if (file.type && file.type !== "application/octet-stream") return;
  const extension = file.name.split(".").pop()?.toLowerCase();
  return extension === "jpeg" ? "image/jpeg" : Object.keys(EXTENSIONS).find(type => EXTENSIONS[type] === extension);
}

/* Une photo d'iPhone recente depasse souvent 10 Mio (16 refus « Image limitee
   a 10 Mio. » sur Safari mobile en 30 jours, novembre 2026) et certains
   telephones envoient un type vide ou inconnu. Plutot que de refuser, on
   reduit la photo dans le navigateur : 4000 px de cote suffisent largement
   pour dessiner un portrait. Si le navigateur ne sait pas la decoder, on garde
   le fichier d'origine et les controles habituels s'appliquent. */
export async function allegerPhoto(file: File): Promise<File> {
  const tropLourde = file.size > LIMITE_OCTETS * 0.9;
  const typeInconnu = !Object.hasOwn(EXTENSIONS, file.type);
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
  constructor(message: string, public relancable: boolean, public code: "network" | "format" | "size" | "quota" = "network", public type = "refus", public statut: number | null = null) {
    super(message);
  }
}
const QUOTA = "Trop d'envois de photos aujourd'hui. Réessayez demain ou écrivez-nous.";

export function codeEchecPhoto(error: unknown) {
  return error instanceof EchecDepot ? error.code : "network";
}

function erreurDepot(status: number, relancable: boolean) {
  return status === 429
    ? new EchecDepot(QUOTA, false, "quota", "http", status)
    : new EchecDepot("Dépôt indisponible, réessayez dans un instant.", relancable, "network", "http", status);
}

async function avecDelaiDepot<T>(timeout: number, operation: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const signal = controller.signal;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    return await operation(signal);
  } catch (error) {
    if (signal.aborted) throw new EchecDepot("Le dépôt a dépassé le délai de réponse.", true, "network", "timeout");
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function fetchDepot(url: string, options: RequestInit, timeout = 22_000) {
  return avecDelaiDepot(timeout, signal => fetch(url, { ...options, signal }));
}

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

/* Deux nouveaux essais : tout de suite, puis apres trois secondes, le temps
   qu'un telephone retrouve le reseau. */
const PAUSES_AVANT_ESSAI = [0, 3_000];
type Suivi = { etape: EtapePhoto };

/** Contexts stay in browser memory only; filenames never contain customer data. */
export async function uploadImage(original: File, scope: UploadScope) {
  const type = photoType(original);
  if (!type) throw new EchecDepot("Format d'image invalide.", false, "format");
  const normalisee = original.type === type ? original : new File([original], original.name, { type, lastModified: original.lastModified });
  const file = await allegerPhoto(normalisee);
  if (!file.size || file.size > LIMITE_OCTETS) throw new EchecDepot("Image limitée à 10 Mio.", false, "size");
  const key = JSON.stringify(scope);
  const suivi: Suivi = { etape: "session" };
  const debut = Date.now();
  for (let essai = 1; ; essai++) {
    const attempt = deposer(file, scope, suivi);
    const initial = contexts.get(key);
    try {
      return { ...await attempt, file };
    } catch (error) {
      const relancable = error instanceof EchecDepot ? error.relancable : error instanceof TypeError;
      if (!relancable || essai > PAUSES_AVANT_ESSAI.length) {
        noterEchecPhoto(error, {
          upload_step: suivi.etape,
          error_type: error instanceof EchecDepot ? error.type : error instanceof Error ? error.name : "inconnu",
          http_status: error instanceof EchecDepot ? error.statut : null,
          size_kb: Math.round(file.size / 1024),
          attempts: essai,
          duration_ms: Date.now() - debut,
        });
        throw error;
      }
      if (contexts.get(key) === initial) contexts.delete(key);
      const pause = PAUSES_AVANT_ESSAI[essai - 1];
      if (pause) await new Promise(resolve => setTimeout(resolve, pause));
    }
  }
}

async function deposer(file: File, scope: UploadScope, suivi: Suivi) {
  suivi.etape = "session";
  const key = JSON.stringify(scope);
  let pending = contexts.get(key);
  if (!pending || (await pending).expiresAt <= Date.now() + 120_000) {
    const issue = async () => {
      const response = await fetchDepot("/api/upload/context", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(scope),
      });
      if (!response.ok) throw erreurDepot(response.status, response.status >= 500);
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
  const extension = EXTENSIONS[file.type];
  const pathname = `${context.prefix}${crypto.randomUUID()}.${extension}`;
  if (context.provider === "vps") {
    suivi.etape = "preparation";
    // Fail closed: never publish to Blob as a fallback after a private failure.
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())))
      .map(byte => byte.toString(16).padStart(2, "0")).join("");
    suivi.etape = "autorisation";
    const reserved = await fetchDepot("/api/upload/vps-grant", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pathname, context: context.context, sha256, size: file.size, contentType: file.type }),
    });
    if (!reserved.ok) throw erreurDepot(reserved.status, reserved.status === 403 || reserved.status >= 500);
    const { url, grant, reference } = await reserved.json() as { url: string; grant: string; reference: string };
    const destination = new URL(url);
    if (destination.protocol !== "https:" || destination.username || destination.password || destination.search || destination.hash || !grant || !isPrivateStorageReference(reference) || reference !== `vps://private/${pathname}`) {
      throw new Error("Dépôt privé invalide.");
    }
    suivi.etape = "transfert";
    const stored = await fetchDepot(destination.href, {
      method: "PUT", headers: { Authorization: `Bearer ${grant}`, "Content-Type": file.type },
      body: file, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
    }, 45_000);
    if (!stored.ok) throw erreurDepot(stored.status, stored.status === 403 || stored.status >= 500);
    suivi.etape = "verification";
    const complete = () => fetchDepot("/api/upload/complete", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reference, context: context.context }),
    });
    // Completion is idempotent. Recheck the same file before uploading a second copy.
    let completed = await complete().catch(() => null);
    if (!completed || completed.status >= 500) completed = await complete().catch(() => null);
    if (!completed) throw new EchecDepot("Vérification du dépôt indisponible.", false);
    if (!completed.ok) throw erreurDepot(completed.status, completed.status === 403);
    return { url: reference };
  }
  suivi.etape = "transfert";
  return avecDelaiDepot(45_000, abortSignal => upload(pathname, file, {
    access: "public", handleUploadUrl: "/api/upload", clientPayload: context.context, abortSignal,
  }));
}
