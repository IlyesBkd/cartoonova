"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { evenementActif } from "@/lib/evenements";
import { useLien } from "@/components/useLien";
import type { Locale } from "@/i18n/config";

/* La date limite d'un temps fort (Noel d'abord), en gros au-dessus du bouton
   Commander. Elle n'existait qu'au milieu du bandeau de livraison, alors que
   c'est l'argument n°1 de decembre (audit du 28/11/2026).
   Elle suit le support choisi : tirage jusqu'a la date d'impression, puis le
   numerique et le bon cadeau quand l'impression n'arrive plus a temps. */
const subscribe = () => () => {};
const getSnapshot = () => new Date().toDateString();
const getServerSnapshot = () => "";
const JOUR_MS = 86_400_000;
const debutJour = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

export default function CompteARebours({ physique }: { physique: boolean }) {
  const t = useTranslations("gift");
  const locale = useLocale() as Locale;
  const lien = useLien();
  // Rendu cote client seulement : la date du jour du serveur (et son cache)
  // ne doit pas decider du nombre de jours affiche.
  const jour = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  if (!jour) return null;
  const maintenant = new Date();
  const ev = evenementActif(locale, maintenant, { livraisonSeulement: true });
  if (!ev || !ev.commanderAvant || !ev.commanderAvantNumerique) return null;

  const tropTardImpression = physique && ev.phase === "numerique";
  const limite = physique && !tropTardImpression ? ev.commanderAvant : ev.commanderAvantNumerique;
  const jours = Math.max(0, Math.round((debutJour(limite) - debutJour(maintenant)) / JOUR_MS));
  const event = t(`event_${ev.cle}` as "event_noel");
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "long" }).format(limite);

  return (
    <div className={`compte-rebours${jours <= 3 ? " compte-rebours--urgent" : ""}`} role="status">
      <span className="compte-rebours__icone" aria-hidden="true">{ev.cle === "noel" ? "🎄" : "🎁"}</span>
      <div>
        <strong>
          {tropTardImpression ? t("countdownTard", { event, date }) : t(physique ? "deadline" : "deadlineNumerique", { event, date })}
        </strong>
        <span className="compte-rebours__jours">{t("countdownJours", { n: jours })}</span>
        {tropTardImpression && (
          <Link href={lien("/bon-cadeau")} className="compte-rebours__lien">{t("countdownBon")}</Link>
        )}
      </div>
    </div>
  );
}
