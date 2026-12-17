import { recoverFinal } from "@/lib/recoverFinal";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Toutes les 10 min depuis le VPS (vps/executer.sh cron-reparer). Numérique simple : journal local et message Resend concordants, sans renvoi. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "Cron unavailable" }, { status: 503 });
  if (request.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const r = await recoverFinal();
    return Response.json({ reparees: r.repaired, restantes: r.pending });
  } catch {
    console.error("[REPARER-LIVRAISONS] passage impossible.");
    return Response.json({ error: "Réparation indisponible" }, { status: 503 });
  }
}
