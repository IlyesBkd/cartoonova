import type { Metadata } from "next";
import Script from "next/script";
import { GOOGLE_ADS_ACTIF, GOOGLE_ADS_ID } from "@/lib/googleAds";
import { META_PIXEL_ID } from "@/lib/metaPixel";
import PostHogProvider from "@/components/PostHogProvider";

/** La vérification Pinterest doit rester disponible sur les pages sans préfixe de langue. */
export const metadataHorsLangue: Metadata = {
  verification: {
    other: { "p:domain_verify": "ff0cf4c9c801e4e24e2cef418cee0b49" },
  },
};

export default function DocumentHorsLangue({ children, langue }: { children: React.ReactNode; langue: string }) {
  return (
    <html lang={langue}>
      {/* eslint-disable-next-line @next/next/no-head-element -- Document racine partagé entre deux layouts. */}
      <head>
        {/* Les deux seules fontes du premier ecran : Kefir 800 porte h1/h2/h3,
            Rebond 500 le corps de texte. Sans prechargement, le navigateur ne
            les decouvre qu'apres avoir analyse la feuille de style — et sur le
            catalogue comme sur la page pilier, l'element du LCP est
            justement le h1. Les sept autres graisses restent chargees a la
            demande : precharger ce qui ne sert pas retarde ce qui sert. */}
        <link rel="preload" href="/polices/kefir-800.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        <link rel="preload" href="/polices/rebond-500.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
        {/* Atma manquait, et c'est elle qui decalait la page. Releve de cascade
            sur mobile bride : Kefir arrivait a 2 327 ms, Rebond a 2 156 ms —
            mais Atma, decouverte seulement quand la feuille de style est
            analysee, demarrait a 2 420 ms pour n'arriver qu'a 5 594 ms. Le
            decalage mesure tombait a 5 403 ms : les mots accentues du titre
            changeaient de largeur, le h1 se recomposait, et tout le bloc hero
            remontait de 29 px. J'avais d'abord accuse Kefir a tort. */}
        <link rel="preload" href="/polices/atma-700.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body>
        {/* Google Ads — gtag.js, coupe tant qu'aucune campagne ne tourne (lib/googleAds.ts) */}
        {GOOGLE_ADS_ACTIF && (
          <>
            <Script
              src={`https://www.googletagmanager.com/gtag/js?id=${GOOGLE_ADS_ID}`}
              strategy="afterInteractive"
            />
            <Script id="gtag-init" strategy="afterInteractive">
              {`
                window.dataLayer = window.dataLayer || [];
                function gtag(){dataLayer.push(arguments);}
                gtag('js', new Date());
                gtag('config', '${GOOGLE_ADS_ID}');
              `}
            </Script>
          </>
        )}

        {/* Meta Pixel — inactive until NEXT_PUBLIC_META_PIXEL_ID is set (see notesmanuel.md) */}
        {META_PIXEL_ID && (
          <>
            <Script id="meta-pixel-init" strategy="afterInteractive">
              {`
                !function(f,b,e,v,n,t,s)
                {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
                n.callMethod.apply(n,arguments):n.queue.push(arguments)};
                if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
                n.queue=[];t=b.createElement(e);t.async=!0;
                t.src=v;s=b.getElementsByTagName(e)[0];
                s.parentNode.insertBefore(t,s)}(window, document,'script',
                'https://connect.facebook.net/en_US/fbevents.js');
                fbq('init', '${META_PIXEL_ID}');
                fbq('track', 'PageView');
              `}
            </Script>
            <noscript>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                height="1"
                width="1"
                style={{ display: "none" }}
                src={`https://www.facebook.com/tr?id=${META_PIXEL_ID}&ev=PageView&noscript=1`}
                alt=""
              />
            </noscript>
          </>
        )}

        <PostHogProvider>{children}</PostHogProvider>
      </body>
    </html>
  );
}
