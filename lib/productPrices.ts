import type { Currency } from "./currency";
import type { Prices } from "./types";

export const PRICE_MESSAGES: Record<string, { unavailable: string; retry: string; loading: string }> = {
  fr: { loading: "Chargement…", unavailable: "Les prix sont temporairement indisponibles.", retry: "Réessayer" },
  en: { loading: "Loading…", unavailable: "Prices are temporarily unavailable.", retry: "Try again" },
  de: { loading: "Wird geladen…", unavailable: "Die Preise sind vorübergehend nicht verfügbar.", retry: "Erneut versuchen" },
  es: { loading: "Cargando…", unavailable: "Los precios no están disponibles temporalmente.", retry: "Reintentar" },
  it: { loading: "Caricamento…", unavailable: "I prezzi sono temporaneamente non disponibili.", retry: "Riprova" },
  nl: { loading: "Laden…", unavailable: "De prijzen zijn tijdelijk niet beschikbaar.", retry: "Opnieuw proberen" },
  pt: { loading: "A carregar…", unavailable: "Os preços estão temporariamente indisponíveis.", retry: "Tentar novamente" },
  pl: { loading: "Ładowanie…", unavailable: "Ceny są chwilowo niedostępne.", retry: "Spróbuj ponownie" },
  sv: { loading: "Laddar…", unavailable: "Priserna är tillfälligt otillgängliga.", retry: "Försök igen" },
  da: { loading: "Indlæser…", unavailable: "Priserne er midlertidigt utilgængelige.", retry: "Prøv igen" },
};

/** Older editorial copy spells out the original €5 tariff. The current
 * approved offer is also the reference for the editorial copy and FAQ. */
export function actualiserPrixEditorial(texte: string, prix: string): string {
  return texte.replace(/(?<![\p{L}\d.,])5[\u0020\u00a0\u202f]*(?:EUR\b|€|euros?\b|£)|(?<![\p{L}])(?:EUR|€|£)[\u0020\u00a0\u202f]*5(?![\d.,])/giu, () => prix);
}

/** One bounded attempt. A visible retry is preferable to an infinite spinner. */
export async function loadProductPrices(
  currency: Currency,
  { signal, fetcher = fetch }: { signal?: AbortSignal; fetcher?: typeof fetch } = {},
): Promise<Prices> {
  const controller = new AbortController();
  const cancel = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => controller.abort(new Error("Prices timed out")), 8000);
  let onAbort: () => void = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(controller.signal.reason);
    controller.signal.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) cancel();
  });
  try {
    return await Promise.race([read(), cancelled]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    controller.signal.removeEventListener("abort", onAbort);
  }

  async function read(): Promise<Prices> {
    const response = await fetcher(`/api/prices?currency=${currency}`, { signal: controller.signal });
    if (!response.ok) throw new Error("Prices unavailable");
    const prices: unknown = await response.json();
    const fields: (keyof Prices)[] = ["base", "fullbodyExtra", "extraPerson", "extraAnimal", "digital", "canvas", "poster", "posterSimple", "banner", "extraDecor", "express", "carteVoeux", "calendrier", "shipping"];
    if (!prices || typeof prices !== "object" || fields.some((field) => {
      const value = (prices as Record<string, unknown>)[field];
      return typeof value !== "number" || !Number.isFinite(value) || value < 0;
    })) throw new Error("Invalid prices");
    return prices as Prices;
  }
}
