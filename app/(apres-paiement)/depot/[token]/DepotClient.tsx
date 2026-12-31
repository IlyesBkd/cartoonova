"use client";
import { diagnosticEchecPhoto } from "@/lib/diagnosticPhoto";
import { storageDisplayUrl } from "@/lib/storageDisplay";

import { useCallback, useEffect, useRef, useState } from "react";
import { codeEchecPhoto, messageEchecPhoto, uploadImage } from "@/lib/uploadClient";
import PhotoPrivacyNotice from "@/components/PhotoPrivacyNotice";
import { depotPhotosPage, type Lang } from "@/lib/email-i18n";
import { clientActionCopy } from "@/lib/i18n/clientActions";
import { depotBouton } from "@/lib/i18n/fiche";
import { MAX_PHOTOS } from "@/lib/orderPhotos";
import { mesure } from "@/lib/analytics";
import { MESURES, type NomEvenement } from "@/lib/evenementsMesure";

function VignetteLocale({ file, termine }: { file: File; termine: (visible: boolean) => void }) {
  const [illisible, setIllisible] = useState(false);
  const mesureFaite = useRef(false);
  const attacher = useCallback((image: HTMLImageElement | null) => {
    if (!image) return;
    const url = URL.createObjectURL(file);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const style = "w-full aspect-square rounded-lg border border-gray-200";

  if (illisible) return <span className={`${style} grid place-items-center overflow-hidden break-all p-1 text-xs`}>{file.name}</span>;
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={attacher} alt="" className={`${style} object-cover`} onLoad={() => {
    if (mesureFaite.current) return;
    mesureFaite.current = true;
    termine(true);
  }} onError={() => {
    setIllisible(true);
    if (mesureFaite.current) return;
    mesureFaite.current = true;
    termine(false);
  }} />;
}

/**
 * Depot des photos apres paiement.
 *
 * Reprend le mecanisme de la fiche produit — `upload` de `@vercel/blob/client`
 * vers `/api/upload` — parce que c'est le meme geste : le fichier part
 * directement au stockage, jamais par notre serveur. Ce qui change est ce qui
 * suit : la liste d'URL est confiee a `/api/orders/photos`, qui la rattache a
 * la commande grace au jeton signe du lien.
 */
export default function DepotClient({ token, orderId, lang, initialPhotos = [] }: { token: string; orderId: string; lang: Lang; initialPhotos?: string[] }) {
  const t = depotPhotosPage[lang];
  const tb = depotBouton[lang];
  const copy = clientActionCopy[lang];
  const [existingPhotos, setExistingPhotos] = useState(initialPhotos);
  const [replacement, setReplacement] = useState(false);
  const champFichier = useRef<HTMLInputElement>(null);

  const [photos, setPhotos] = useState<{ url: string; file: File; vignetteTerminee: (visible: boolean) => void }[]>([]);
  const [envoiEnCours, setEnvoiEnCours] = useState(false);
  const [enregistrement, setEnregistrement] = useState(false);
  const [survol, setSurvol] = useState(false);
  const [erreur, setErreur] = useState("");
  const [termine, setTermine] = useState(false);
  const ouvertureMesuree = useRef(false);
  const enCours = useRef(false);
  const mesurerDepot = useCallback((nom: NomEvenement, proprietes?: Record<string, unknown>) => {
    // Le client peut quitter ce lien dès la confirmation de l'enregistrement.
    mesure(nom, { order_id: orderId, locale: lang, stage: "post_payment", ...proprietes }, { send_instantly: true });
  }, [lang, orderId]);

  /* L'ouverture de la page compte autant que l'envoi : sans elle, on sait
     combien de clients deposent leurs photos, jamais combien ont ouvert le
     lien sans aller au bout. C'est cette difference qui dira si le probleme
     est l'e-mail ou la page. */
  useEffect(() => {
    if (ouvertureMesuree.current) return;
    ouvertureMesuree.current = true;
    mesurerDepot(MESURES.depotOuvert);
  }, [mesurerDepot]);

  /* Un tableau plutot que la FileList : celle-ci est vivante, et la remise a
     zero du champ (voir plus bas) la viderait pendant l'envoi. */
  const envoyer = async (fichiers: File[]) => {
    if (!fichiers.length || enCours.current) return;
    const file_count = fichiers.length;
    mesurerDepot(MESURES.envoiPhotoDemarre, { file_count });
    if (photos.length + file_count + (replacement ? 0 : existingPhotos.length) > MAX_PHOTOS) {
      mesurerDepot(MESURES.envoiPhotoEchoue, { file_count, step: "selection", reason: "quota" });
      setErreur(copy.quota);
      return;
    }
    enCours.current = true;
    setEnvoiEnCours(true);
    setErreur("");
    const debut = Date.now();
    const lot: { url: string; file: File }[] = [];
    let fichierEnCours: File | undefined;
    try {
      for (const fichier of fichiers) {
        fichierEnCours = fichier;
        const { url, file } = await uploadImage(fichier, { purpose: "depot", token });
        lot.push({ url, file });
      }
    } catch (erreur) {
      setErreur(messageEchecPhoto(erreur, fichierEnCours, lang) ?? t.error);
      mesurerDepot(MESURES.envoiPhotoEchoue, { file_count, step: "upload", reason: codeEchecPhoto(erreur), ...diagnosticEchecPhoto(erreur) });
    } finally {
      if (lot.length) {
        mesurerDepot(MESURES.photoEnvoyee, { file_count: lot.length, duration_ms: Date.now() - debut });
        let terminees = 0;
        let visibles = 0;
        const vignetteTerminee = (visible: boolean) => {
          terminees++;
          if (visible) visibles++;
          if (terminees !== lot.length) return;
          if (visibles) mesurerDepot(MESURES.apercusPhotosPrets, { file_count: visibles });
          if (visibles !== terminees) {
            mesurerDepot(MESURES.envoiPhotoEchoue, { file_count: terminees - visibles, step: "preview", reason: "decode" });
          }
        };
        setPhotos((p) => [...p, ...lot.map(photo => ({ ...photo, vignetteTerminee }))]);
      }
      enCours.current = false;
      setEnvoiEnCours(false);
    }
  };

  const valider = async (operation: "add" | "remove" | "replace" = replacement ? "replace" : "add", selection = photos.map(({ url }) => url)) => {
    if (!selection.length || enCours.current) return;
    if (operation === "replace" && !window.confirm(copy.confirm)) return;
    enCours.current = true;
    setEnregistrement(true);
    setErreur("");
    const contexte = { file_count: selection.length, step: "save", operation };
    try {
      const r = await fetch("/api/orders/photos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, photoUrls: selection, operation, ...(operation !== "add" ? { expectedPhotos: existingPhotos } : {}) }),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok) {
        setErreur(data?.error ?? t.error);
        mesurerDepot(MESURES.envoiPhotoEchoue, { ...contexte, reason: "http", http_status: r.status });
        return;
      }
      if (operation === "remove") {
        setExistingPhotos(data.photoUrls);
        return;
      }
      setTermine(true);
    } catch {
      setErreur(t.error);
      mesurerDepot(MESURES.envoiPhotoEchoue, { ...contexte, reason: "network" });
    } finally {
      enCours.current = false;
      setEnregistrement(false);
    }
  };

  if (termine) {
    return (
      <div className="text-center space-y-1 bg-emerald-50 border border-emerald-200 rounded-xl p-4">
        <p className="font-black text-emerald-700">{t.doneTitle}</p>
        <p className="text-sm text-emerald-700">{t.doneBody}</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Le lien de depot s'ouvre depuis l'e-mail, donc le plus souvent sur
          un telephone : « glissez vos photos ici » n'y designe rien. Un vrai
          bouton dit l'action et ouvre la phototheque ; le glisser-deposer
          reste possible sur toute la zone, et n'est annonce qu'aux ecrans a
          souris : sur un ecran tactile, la phrase decrirait un geste
          impossible. */}
      <div
        className={`rounded-xl border-2 border-dashed p-3 text-center transition-colors ${
          survol ? "border-yellow-500 bg-yellow-50" : "border-transparent"
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setSurvol(true);
        }}
        onDragLeave={() => setSurvol(false)}
        onDrop={(e) => {
          e.preventDefault();
          setSurvol(false);
          envoyer(Array.from(e.dataTransfer.files));
        }}
      >
        <button
          type="button"
          onClick={() => champFichier.current?.click()}
          disabled={envoiEnCours || enregistrement || photos.length + (replacement ? 0 : existingPhotos.length) >= MAX_PHOTOS}
          className="bouton bouton--primaire w-full disabled:opacity-60 disabled:cursor-not-allowed"
        >
          {envoiEnCours ? (
            t.sending
          ) : (
            <>
              <span aria-hidden="true">📷</span> {photos.length > 0 ? tb.boutonAutre : tb.bouton}
            </>
          )}
        </button>
        <p className="mt-3 text-xs text-black/50 [@media(hover:none)]:hidden">{tb.glisser}</p>
      </div>

      {/* Hors du bouton : un champ imbrique dans un bouton est du HTML
          invalide, et son clic remonterait au parent. */}
      <input
        ref={champFichier}
        type="file"
        multiple
        accept="image/*"
        hidden
        onChange={(e) => {
          envoyer(Array.from(e.target.files ?? []));
          // Sans cela, reprendre la meme photo apres une erreur ne declenche rien.
          e.target.value = "";
        }}
      />

      <p className="text-sm">{copy.hint}</p>
      <div className="grid grid-cols-4 gap-2">
        {existingPhotos.map(url => <div key={url}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={storageDisplayUrl(url, { token })} alt="" className="w-full aspect-square object-cover rounded-lg" />
          <button type="button" aria-label={copy.remove} disabled={enregistrement || envoiEnCours} onClick={() => valider("remove", [url])}>{copy.remove}</button>
        </div>)}
      </div>
      <select aria-label={`${copy.add} / ${copy.replace}`} value={replacement ? "replace" : "add"} disabled={enregistrement || envoiEnCours} onChange={e => setReplacement(e.target.value === "replace")}>
        <option value="add">{copy.add}</option>
        <option value="replace">{copy.replace}</option>
      </select>
      <PhotoPrivacyNotice locale={lang} />
      <p className="text-xs text-black/50">{t.hint}</p>

      {photos.length > 0 && (
        <div className="grid grid-cols-4 gap-2">
          {photos.map(({ url, file, vignetteTerminee }) => <VignetteLocale key={url} file={file} termine={vignetteTerminee} />)}
        </div>
      )}

      {erreur && (
        <p className="text-sm font-bold text-red-600" role="alert">
          {erreur}
        </p>
      )}

      <button
        type="button"
        onClick={() => valider()}
        disabled={!photos.length || enregistrement || envoiEnCours}
        className="w-full bg-black text-white font-black text-sm py-3 rounded-xl hover:bg-gray-800 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {enregistrement ? t.sending : replacement ? copy.replace : copy.add}
      </button>
    </div>
  );
}
