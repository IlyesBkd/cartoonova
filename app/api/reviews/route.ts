import { diagnosticJournal } from "@/lib/confidentialiteMesure";
import { NextRequest, NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import {
  tousLesAvis,
  changerStatutAvis,
  type StatutAvis,
} from "@/lib/reviewsDb";
import { refuserSiPasAdmin } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";

/** Liste complete, pour la moderation depuis l'administration. */
export async function GET(req: NextRequest) {
  const refus = await refuserSiPasAdmin(req);
  if (refus) return refus;

  try {
    return NextResponse.json(await tousLesAvis());
  } catch (error) {
    console.error("[GET /api/reviews]", diagnosticJournal(error));
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}

const STATUTS: StatutAvis[] = ["publie", "en_attente", "rejete"];

export async function PATCH(req: NextRequest) {
  const refus = await refuserSiPasAdmin(req);
  if (refus) return refus;

  try {
    const body = (await req.json()) as { id?: unknown; statut?: unknown };
    const id = Number(body.id);
    const statut = body.statut as StatutAvis;

    if (!Number.isInteger(id) || !STATUTS.includes(statut)) {
      return NextResponse.json({ error: "requete_invalide" }, { status: 400 });
    }

    await changerStatutAvis(id, statut);
    // Publie ou retire : /avis et les etoiles des fiches doivent suivre tout de suite.
    revalidateTag("avis", { expire: 0 });
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[PATCH /api/reviews]", diagnosticJournal(error));
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
