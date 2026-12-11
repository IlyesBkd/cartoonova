import { sql } from "@/lib/db";
import { TELEGRAM_ACTIF } from "@/lib/telegram";
import { verifyDestination,drainOne,enrichOne } from "@/lib/siteTelegramSender";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;
function authorized(req:Request){
  const secret=process.env.SITE_TELEGRAM_DRAIN_SECRET;
  return !!secret && req.headers.get("authorization")===`Bearer ${secret}`;
}
function disabled() {
  return Response.json({ disabled: true, ready: false, producer: false, processed: 0, pending: 0, retrying: 0, unknown: 0, overdue: 0 });
}
async function counts(){
  const [row]=await sql`SELECT count(*) FILTER(WHERE enrichment='unknown' OR state='unknown' OR (state='sending' AND due_at<=now()))::int AS unknown,
    count(*) FILTER(WHERE state='pending')::int AS pending,
    count(*) FILTER(WHERE state='pending' AND attempts>0)::int AS retrying,
    count(*) FILTER(WHERE state='pending' AND due_at<now()-interval '2 minutes')::int AS overdue
    FROM site_telegram_outbox WHERE state IN ('pending','unknown','sending') OR enrichment='unknown'`;
  return row;
}
/** Read-only readiness probe; usable before switching producers. No synthetic writes. */
export async function GET(req:Request){
  if(!authorized(req))return Response.json({error:'Unauthorized'},{status:401});
  if (!TELEGRAM_ACTIF) return disabled();
  try{await verifyDestination();return Response.json({ready:true,producer:process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX==='1',...await counts()});}
  catch{return Response.json({ready:false},{status:503});}
}
export async function POST(req:Request){
  if(!authorized(req))return Response.json({error:'Unauthorized'},{status:401});
  if (!TELEGRAM_ACTIF) return disabled();
  try{
    const until=Date.now()+25000;let processed=0;
    while(processed<12 && Date.now()<until && await drainOne())processed++;
    if(Date.now()<until)await enrichOne();
    const status=await counts();return Response.json({processed,...status},{status:status.unknown||status.retrying||status.overdue?503:200});
  }catch{return Response.json({error:'Drain unavailable'},{status:503});}
}
