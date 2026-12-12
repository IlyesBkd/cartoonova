import { useState } from 'react';
import { storageDisplayUrl } from '@/lib/storageDisplay';
import { estPhysique } from '@/lib/supportCommande';
import type { DbOrder,OrderOptions } from '@/lib/db';

export function PortraitPair({order,options,busy,save,onDirty}:{
  order:DbOrder; options:OrderOptions; busy:boolean;
  save:(first:File|null,second:File|null)=>Promise<void>;
  onDirty:(dirty:boolean)=>void;
}) {
  const [files,setFiles]=useState<(File|null)[]>([null,null]);
  const images=[order.final_image_url,order.second_image_url] as const;
  const labels=[estPhysique(options)?'1 · Pour impression et numérique':'1 · Principal','2 · Numérique uniquement'];
  const dirty=files.some(Boolean);
  const [reset,setReset]=useState(0);
  return <section aria-label="Portraits finaux" className="space-y-3 text-xs text-emerald-950">
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {labels.map((label,i)=><div key={label} className="min-w-0 rounded-lg border border-emerald-200 bg-white p-2">
        <p className="font-bold">{label}</p>
        <p className="mb-2 break-words">{i===0?options.background:options.extraDecorKey}</p>
        {images[i] ? <a href={storageDisplayUrl(images[i]!) } target="_blank" rel="noopener noreferrer">
          <img className="mb-2 h-40 w-full object-contain" alt={`Portrait enregistré ${i+1}`} src={storageDisplayUrl(images[i]!)}/>
        </a> : <p className="my-4 text-center">Aucun fichier enregistré</p>}
        <label className="block">{images[i]?'Remplacer':'Choisir'} le portrait {i+1}
          <input key={reset} type="file" className="mt-1 block w-full text-xs" accept="image/jpeg,image/webp,image/png" disabled={busy}
            onChange={e=>{const next=[...files];next[i]=e.target.files?.[0]??null;setFiles(next);onDirty(next.some(Boolean));}}/>
        </label>
      </div>)}
    </div>
    <p>Le dépôt enregistre les deux portraits ensemble, sans envoi. Il annule toute programmation en cours.</p>
    <button type="button" className="w-full rounded-lg bg-emerald-800 p-2 font-bold text-white disabled:opacity-50"
      disabled={busy || !dirty || images.some((url,i)=>!url&&!files[i])}
      onClick={()=>save(files[0],files[1])}>{busy?'Traitement…':'Enregistrer les deux portraits'}</button>
    {dirty && <button type="button" disabled={busy} className="underline" onClick={()=>{setFiles([null,null]);setReset(x=>x+1);onDirty(false);}}>Annuler la sélection</button>}
  </section>;
}
