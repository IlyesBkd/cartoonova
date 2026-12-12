import { requireAdmin } from '@/lib/adminAuth';
import { withFreshDatabaseClient } from '@/lib/db';
import { recordSupportRetouch } from '@/lib/supportRetouch';
import { notifyRetouch } from '@/lib/hermesRetouch';

export async function POST(req: Request) {
  const refusal = await requireAdmin(req);
  if (refusal) return refusal;
  const data = await req.json().catch(() => null);
  if (data?.verified !== true || typeof data.orderId !== 'string' || !Number.isInteger(data.messageId) ||
      typeof data.note !== 'string' || !data.note.trim() || data.note.length>2000 ||
      Object.keys(data).some(k=>!['verified','orderId','messageId','note'].includes(k))) {
    return Response.json({error:'Vérification requise.'},{status:400});
  }
  try {
    const {messageId,orderId,note}=data;
    const retouchId=await withFreshDatabaseClient(db=>recordSupportRetouch(db,{messageId,orderId,note,automatic:false}));
    if (!retouchId) return Response.json({error:'Dossier non éligible ou demande déjà enregistrée.'},{status:409});
    const accepted=await notifyRetouch(orderId,retouchId).catch(()=>false);
    return Response.json({retouchId,accepted},{status:201,headers:{'Cache-Control':'private, no-store'}});
  } catch {
    return Response.json({error:'État incertain. Vérifier l’historique avant toute reprise.'},{status:503});
  }
}
