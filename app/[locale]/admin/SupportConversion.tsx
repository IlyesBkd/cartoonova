import { useState } from 'react';
import { adminFetch } from '@/lib/adminFetch';
import type { DbOrder, SupportMessage } from '@/lib/db';

export function SupportConversion({message,orders,refresh}:{message:SupportMessage;orders:DbOrder[];refresh:()=>Promise<void>}) {
  const [status,setStatus]=useState('');
  const candidates=orders.filter(o=>o.customer_email?.trim().toLowerCase()===message.from_email.trim().toLowerCase()
    && (!message.order_id || message.order_id===o.id) && o.paid_at && (o.final_image_sent_at || o.poster_confirmation_sent_at));
  const existing=candidates.flatMap(o=>o.retouches ?? []).find(r=>r.supportMessageId===message.id);
  if (status) return <p role="status" className="text-sm font-semibold">{status}</p>;
  if (existing) return <p>Retouche #{existing.id} enregistrée</p>;
  if (!candidates.length) return null;
  return <details className="rounded-xl border border-violet-200 p-3 text-sm">
    <summary className="cursor-pointer font-semibold">Créer une retouche sans répondre au client</summary>
    <form className="mt-3 grid gap-3" onSubmit={async e=>{
      e.preventDefault();
      const form=new FormData(e.currentTarget);
      setStatus('Vérification…');
      try {
        const res=await adminFetch('/api/support/retouch',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({messageId:message.id,orderId:form.get('order'),note:form.get('note'),verified:form.has('verified')})});
        const data=await res.json();
        if (!res.ok) setStatus(data.error || 'Vérifier la commande.');
        else setStatus(`Retouche #${data.retouchId} enregistrée · ${data.accepted?'atelier prévenu':'réception atelier non confirmée, vérifier sans relancer'}.`);
        await refresh();
      } catch {setStatus('État incertain : vérifier l’historique sans relancer.');}
    }}>
      <select name="order" defaultValue="" aria-label="Commande concernée" required className="min-w-0 rounded-lg border p-2">
        <option value="">Sélectionner une commande vérifiée</option>
        {candidates.map(o=><option key={o.id} value={o.id}>#{o.id.slice(0,8)} · {new Date(o.created_at).toLocaleDateString('fr-FR')}</option>)}
      </select>
      <textarea name="note" required maxLength={2000} aria-label="Modification demandée" placeholder="Modification précise, sans citation ni lien" className="rounded-lg border p-2" />
      <label><input type="checkbox" name="verified" required /> J’ai vérifié l’identité, le portrait envoyé et la demande.</label>
      <button className="rounded-lg bg-violet-800 p-2 font-semibold text-white" type="submit">Enregistrer et prévenir l’atelier</button>
    </form>
  </details>;
}
