/**
 * Pourquoi une photo n'est pas partie. « network » recouvrait presque tout, et
 * 13 personnes en 90 jours sont restees sans explication (audit du 30/12/2026).
 *
 * Jamais de photo, de nom de fichier, d'adresse ni de message d'erreur brut :
 * seulement l'etape, la famille d'erreur et des nombres.
 */
export type EtapePhoto = "preparation" | "session" | "autorisation" | "transfert" | "verification";
export interface DiagnosticPhoto {
  upload_step: EtapePhoto;
  error_type: string;
  http_status: number | null;
  size_kb: number;
  attempts: number;
  duration_ms: number;
}

const diagnostics = new WeakMap<object, DiagnosticPhoto>();

export function noterEchecPhoto(erreur: unknown, diagnostic: DiagnosticPhoto) {
  if (erreur && typeof erreur === "object") diagnostics.set(erreur, diagnostic);
}

export function diagnosticEchecPhoto(erreur: unknown): Partial<DiagnosticPhoto> {
  return (erreur && typeof erreur === "object" && diagnostics.get(erreur)) || {};
}
