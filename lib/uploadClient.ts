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
