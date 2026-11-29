import { headers } from "next/headers";
import DocumentHorsLangue, { metadataHorsLangue } from "@/components/DocumentHorsLangue";
import { locales, defaultLocale } from "@/i18n/config";
import "../globals.css";

export const metadata = metadataHorsLangue;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const brut = (await headers()).get("X-NEXT-INTL-LOCALE");
  const langue = brut && (locales as readonly string[]).includes(brut) ? brut : defaultLocale;
  return <DocumentHorsLangue langue={langue}>{children}</DocumentHorsLangue>;
}
