import { TELEGRAM_ACTIF } from "./telegram";
import postgres from "postgres";
import { signalSupportIncoming } from "./supportNotificationSignal";
import { canDepositPhotos, canRespondToPreview } from "./clientOrderPolicy";
import { assurerSchemaRetouches } from "./retouches";
import { validRetoucheNote } from "./retouchePolicy";
import { validatePhotoOwnership } from "./photoOwnership";
import { ClientActionError } from "./clientActionError";
import { MAX_PHOTOS } from "./orderPhotos";
import { estPhysique } from "./supportCommande";
import { timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";
import { Client as SshClient } from "ssh2";
import type { Prices, PriceSet, PricesByCurrency } from "./types";
import { DEFAULT_PRICE_SET, DEFAULT_PRICES_BY_CURRENCY } from "./types";
import type { Currency } from "./currency";
import { convertPrice, currencies, exchangeRates } from "./currency";
import type { OrigineVisite } from "./origineVisite";

/* Le schema du VPS est provisionne avant le deploiement. Ne pas executer de
   DDL au demarrage des fonctions serverless : chaque instance le repetait et
   pouvait attendre un verrou PostgreSQL. Le bootstrap reste actif en local. */
export const runtimeSchemaBootstrapEnabled = process.env.VERCEL !== "1";

// ─── Connexion PostgreSQL sur le VPS ─────────────────────────────────
/* Le quota Neon a bloque l'admin (HTTP 402). En production, le PostgreSQL du
   VPS reste lie a localhost et chaque instance Vercel ouvre un tunnel SSH
   epingle vers lui. Les jobs GitHub ouvrent le meme tunnel avant de lancer
   leurs scripts. Une connexion PostgreSQL par instance limite la charge du
   VPS. Le mot de passe PostgreSQL protege aussi le tunnel SSH. Une URL locale
   sans tunnel convient aux runners GitHub et au developpement via `ssh -L`;
   les URL distantes directes conservent TLS pour les environnements locaux. */
type ClientSql = ReturnType<typeof postgres>;
let clientSql: ClientSql | undefined;

function openDatabaseTunnel(hosts: string[], ports: number[], silenceMs: number): Promise<Duplex> {
  const [databaseHost] = hosts;
  const [databasePort] = ports;
  const sshHost = process.env.DATABASE_SSH_HOST;
  const sshUser = process.env.DATABASE_SSH_USER;
  const privateKey = process.env.DATABASE_SSH_PRIVATE_KEY;
  const expectedFingerprint = process.env.DATABASE_SSH_HOST_KEY_SHA256?.toLowerCase();

  if (!databaseHost || !databasePort || !sshHost || !sshUser || !privateKey) {
    throw new Error("Configuration du tunnel SSH PostgreSQL manquante.");
  }
  if (!expectedFingerprint || !/^[a-f0-9]{64}$/.test(expectedFingerprint)) {
    throw new Error("DATABASE_SSH_HOST_KEY_SHA256 doit contenir l'empreinte SHA-256 hexadecimale de la cle SSH du VPS.");
  }

  return new Promise((resolve, reject) => {
    const ssh = new SshClient();
    let settled = false;
    let forwardedSocket: Duplex | undefined;
    let forwardOutTimer: ReturnType<typeof setTimeout> | undefined;
    const clearForwardOutTimer = () => {
      if (forwardOutTimer) {
        clearTimeout(forwardOutTimer);
        forwardOutTimer = undefined;
      }
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearForwardOutTimer();
      ssh.end();
      reject(error);
    };

    ssh.once("error", fail);
    ssh.once("close", () => {
      if (!settled) {
        fail(new Error("La connexion SSH a ferme avant l'ouverture du tunnel PostgreSQL."));
      } else if (forwardedSocket && !forwardedSocket.destroyed) {
        forwardedSocket.destroy(new Error("La connexion SSH PostgreSQL a ete fermee."));
      }
    });
    ssh.once("ready", () => {
      forwardOutTimer = setTimeout(() => {
        fail(new Error("Delai depasse pour l'ouverture du canal SSH PostgreSQL."));
      }, 8_000);
      ssh.forwardOut("127.0.0.1", 0, databaseHost, databasePort, (error, socket) => {
        clearForwardOutTimer();
        if (settled) {
          socket?.destroy();
          return;
        }
        if (error) return fail(new Error("Impossible d'ouvrir le canal SSH PostgreSQL."));
        settled = true;
        forwardedSocket = socket;
        // postgres.js n’envoie le message de fin que si readyState vaut "open".
        // Un canal SSH est un Duplex, sans cet attribut de net.Socket. Sans lui,
        // end() attend son délai maximal et laisse la session SQL inactive.
        if (!("readyState" in socket)) {
          Object.defineProperty(socket, "readyState", {
            get() {
              if (socket.destroyed || socket.closed) return "closed";
              if (socket.readable) return socket.writable ? "open" : "readOnly";
              return socket.writable ? "writeOnly" : "closed";
            },
          });
        }
        // Un canal SSH peut rester ouvert alors que plus aucun octet de
        // PostgreSQL n'arrive. Sans garde, la requête attend les 300 s de
        // Vercel et le bouton de connexion semble inerte.
        let inactivityTimer: ReturnType<typeof setTimeout>;
        const refreshInactivityTimer = () => {
          clearTimeout(inactivityTimer);
          inactivityTimer = setTimeout(() => {
            (socket as Duplex).destroy(new Error("Le tunnel PostgreSQL ne répond plus."));
          }, silenceMs);
        };
        socket.on("data", refreshInactivityTimer);
        socket.once("close", () => clearTimeout(inactivityTimer));
        refreshInactivityTimer();
        ssh.removeListener("error", fail);
        ssh.on("error", () => {
          if (!socket.destroyed) socket.destroy();
        });
        socket.once("close", () => ssh.end());
        resolve(socket);
      });
    });

    const sshPort = Number(process.env.DATABASE_SSH_PORT || 22);
    if (!Number.isInteger(sshPort) || sshPort < 1 || sshPort > 65_535) {
      fail(new Error("DATABASE_SSH_PORT doit etre un port valide."));
      return;
    }

    ssh.connect({
      host: sshHost,
      port: sshPort,
      username: sshUser,
      privateKey,
      hostHash: "sha256",
      algorithms: { serverHostKey: ["ssh-ed25519"] },
      hostVerifier: (fingerprint: string | Buffer) => {
        if (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/i.test(fingerprint)) return false;
        return timingSafeEqual(Buffer.from(fingerprint, "hex"), Buffer.from(expectedFingerprint, "hex"));
      },
      readyTimeout: 10_000,
      keepaliveInterval: 15_000,
      keepaliveCountMax: 2,
    });
  });
}

function createDatabaseClient(delivery = false): ClientSql {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL manquante.");
  const databaseHost = new URL(databaseUrl).hostname;
  const usesSshTunnel = Boolean(process.env.DATABASE_SSH_HOST);
  const databaseIsLocal = ["127.0.0.1", "localhost", "::1"].includes(databaseHost);
  const options = {
    // La génération de centaines de pages lance plusieurs lectures en
    // parallèle. Le build dispose de son propre processus ; ce pool élargi
    // évite que les pages attendent en file derrière une seule connexion SSH.
    max: process.env.CARTOONOVA_BUILD === "1" ? 3 : 1,
    max_pipeline: 1,
    // Les fonctions Vercel peuvent être suspendues avec leur tunnel SSH encore
    // ouvert. Fermer vite une connexion inactive évite de réutiliser un canal
    // devenu muet lors de l'invocation suivante.
    // A locked delivery is silent while Resend and its independent journal run.
    idle_timeout: delivery ? 90 : process.env.VERCEL === "1" ? 1 : 20,
    max_lifetime: delivery ? 180 : process.env.VERCEL === "1" ? 30 : 1800,
    connect_timeout: 15,
    prepare: false,
    ssl: usesSshTunnel || databaseIsLocal ? false : "verify-full",
    ...(usesSshTunnel
      ? { socket: (connection: { host: string[]; port: number[] }) => openDatabaseTunnel(connection.host, connection.port, delivery ? 90_000 : 15_000) }
      : {}),
  } as NonNullable<Parameters<typeof postgres>[1]> & {
    socket?: (connection: { host: string[]; port: number[] }) => Promise<Duplex>;
  };
  return postgres(databaseUrl, options);
}

function getClientSql(): ClientSql {
  return clientSql ??= createDatabaseClient();
}

/** Une connexion par lecture admin, fermée avant que Vercel suspende la fonction. */
export async function withFreshDatabaseClient<T>(run: (client: ClientSql) => Promise<T>, role?: "delivery"): Promise<T> {
  const client = createDatabaseClient(role === "delivery");
  try {
    return await run(client);
  } finally {
    await client.end({ timeout: 1 });
  }
}

/* L'interface actuelle n'utilise que les requetes taguees. Garder le client
   paresseux evite qu'un build Next sans secrets d'execution tente de se
   connecter a la base.

   JSON : toujours ecrire `${JSON.stringify(x)}::text::jsonb`, jamais
   `${JSON.stringify(x)}::jsonb`. Avec `::jsonb`, la bibliotheque `postgres`
   voit un parametre jsonb et le serialise une seconde fois : la base stocke
   une chaine au lieu d'un tableau, et la lecture casse (`sections.map is not
   a function`). C'est arrive des la bascule depuis Neon, le 25/09/2026. */
export const sql = ((strings: TemplateStringsArray, ...values: unknown[]) =>
  Reflect.apply(getClientSql(), undefined, [strings, ...values])) as ClientSql;

// ─── Orders ──────────────────────────────────────────────────────────
/** Options cadeau saisies au paiement. Absentes quand ce n'est pas un cadeau. */
export interface GiftOptions {
  message: string | null;
  recipientEmail: string | null;
  /** Date AAAA-MM-JJ avant laquelle le portrait ne doit pas etre envoye. */
  deliverAfter: string | null;
}

export interface OrderOptions {
  checkoutId?: string;
  checkoutSessionId?: string;
  format: string;
  people: number;
  animals: number;
  background: string;
  printOption: string;
  gift?: GiftOptions | null;
  /** « Pour quelle occasion ? », cle de lib/occasions.ts (facultatif, 14 octobre 2026). */
  occasion?: string | null;
  style?: string;
  description?: string;
  phone?: string;
  postalCode?: string;
  city?: string;
  country?: string;
  addressLine2?: string;
  /** Options payantes, lues sur le PaymentIntent a la creation (1er octobre 2026). */
  banner?: boolean;
  extraDecor?: boolean;
  /** Cle du second decor (meme vocabulaire que `background`). */
  extraDecorKey?: string | null;
  /** Dessin promis sous 24 h, week-end compris. */
  express?: boolean;
  /** Options numeriques de saison : carte de voeux et calendrier 2027 en PDF (F-6/F-7). */
  carteVoeux?: boolean;
  calendrier?: boolean;
  /** Livraison facturee (impressions), lue sur le PaymentIntent. Absente avant le 2 octobre 2026. */
  shippingAmount?: number;
}

export interface DbOrder {
  id: string;
  payment_intent_id: string;
  customer_email: string;
  customer_name: string | null;
  customer_address: string | null;
  total_price: number;
  currency: string;
  options: OrderOptions;
  photo_urls: string[];
  /** Premier dépôt non vide observé côté PostgreSQL. Null = historique inconnu. */
  photos_received_at?: string | null;
  /** Dernière modification réelle des références photos, retrait compris. */
  photos_updated_at?: string | null;
  status: string;
  created_at: string;
  /** Date de paiement, posee par `marquerPayee`. Null = jamais payee. C'est
      elle, et non `status`, qui dit si une commande est payee : l'admin
      remplace 'PAID' par son propre statut de suivi. */
  paid_at: string | null;
  detected_country: string | null;
  /** Langue du site au paiement. Null sur les commandes anterieures a octobre 2026. */
  langue?: string | null;
  final_image_url: string | null;
  second_image_url?: string | null;
  final_image_sent_at: string | null;
  /** Date a laquelle l'e-mail d'illustration finale doit partir.
      Null = rien de programme (jamais programme, annule, ou deja parti). */
  final_image_scheduled_at: string | null;
  poster_confirmation_token: string | null;
  poster_confirmation_image_url: string | null;
  poster_confirmation_email: string | null;
  poster_confirmation_message_id: string | null;
  poster_confirmation_sent_at: string | null;
  poster_confirmation_status: "confirmed" | "changes_requested" | null;
  poster_confirmation_responded_at: string | null;
  poster_confirmation_note: string | null;
  poster_confirmation_photos: string[] | null;
  /** Cout de revient en euros. Null tant qu'il n'a pas ete saisi. */
  cout: number | null;
  /** Ce que ce cout recouvre — impression, port, sous-traitance. */
  cout_note: string | null;
  /** Numero de commande chez l'imprimeur (Optimal Print). Usage interne. */
  fournisseur_ref: string | null;
  /** Lien de suivi du colis, tel que le transporteur le fournit. */
  suivi_url: string | null;
  /** All parcels share this supplier group; no inferred product attribution. */
  shipping_details?: import("./orderShippingGroup").ShippingDetails | null;
  /** Nom du transporteur, saisi librement. Null quand il n'est pas connu. */
  suivi_transporteur: string | null;
  /** Date de remise au transporteur. Null tant que le colis n'est pas parti. */
  expedie_le: string | null;
  /** Date du dernier envoi de l'e-mail d'expedition au client. */
  expedition_email_envoye_le: string | null;
  /* Ajoutees par `ensureOrderPromoSchema` dans app/api/order/create : les
     colonnes existaient en base mais pas dans le type, donc toute lecture les
     ignorait silencieusement. */
  promo_code: string | null;
  discount_amount: number | null;
  /* Posee par `ensureLifecycleSchema`, meme oubli que ci-dessus : le tableau
     de bord ne pouvait pas savoir qu'un avis avait deja ete demande. */
  review_request_sent_at: string | null;
  /** Date a laquelle l'absence de photos a ete signalee. Null = jamais. */
  photos_alerte_le: string | null;
  /** Origine de la premiere visite. Null pour les commandes anterieures. */
  origine: OrigineVisite | null;
  /** Statut impose par l'admin. Null = calcule (lib/statutCommande.ts). */
  statut_force?: string | null;
  retouches?: import('./retouches').Retouche[];
}

export async function getOrders(querySql: ClientSql = sql): Promise<DbOrder[]> {
  /* `SELECT *` ne ramene que les colonnes qui existent. Sans cette garantie,
     le tableau de bord d'une base pas encore migree afficherait un bloc
     Expedition vide et sans explication. */
  await ensureExpeditionSchema();
  await ensureEnvoiProgrammeSchema();
  await ensurePaidAtSchema();
  await ensureStatutForceSchema();
  const rows = await querySql`SELECT * FROM orders ORDER BY created_at DESC`;
  return rows as unknown as DbOrder[];
}

export async function getOrderByPaymentId(paymentIntentId: string): Promise<DbOrder | null> {
  const rows = await sql`
    SELECT * FROM orders WHERE payment_intent_id = ${paymentIntentId}
  `;
  return (rows[0] as unknown as DbOrder) || null;
}

/** Lecture d'une commande par identifiant, pour la page de suivi client. */
export async function getOrderById(orderId: string): Promise<DbOrder | null> {
  const rows = await sql`SELECT * FROM orders WHERE id = ${orderId}::uuid`;
  return (rows[0] as unknown as DbOrder) || null;
}

/* Pendant local de migrations/2026-10-statut-force.sql. */
let statutForceSchemaReady: Promise<void> | null = null;

async function ensureStatutForceSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (statutForceSchemaReady) return statutForceSchemaReady;
  statutForceSchemaReady = (async () => {
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS statut_force TEXT`;
  })().catch((e) => {
    statutForceSchemaReady = null;
    throw e;
  });
  return statutForceSchemaReady;
}

/**
 * Force le statut affiche dans le tableau de bord, ou rend la main au calcul
 * automatique (lib/statutCommande.ts) avec `null`.
 *
 * Colonne a part plutot que `status` : celle-ci porte deja le paiement
 * (PENDING / PAID), et les anciens statuts saisis a la main y sont restes. Les
 * relire comme des forcages figerait toutes les commandes passees.
 */
export async function forcerStatutCommande(orderId: string, statut: string | null): Promise<void> {
  await ensureStatutForceSchema();
  await sql`
    UPDATE orders SET statut_force = ${statut} WHERE id = ${orderId}::uuid
  `;
}

/**
 * Passe une commande en PAID — au plus une fois, quoi qu'il arrive.
 *
 * C'est la piece qui rend le webhook Stripe sur : deux appelants tentent
 * desormais cette transition en meme temps. Stripe emet
 * `payment_intent.succeeded` a l'instant meme ou il redirige le navigateur
 * vers /success, et les deux chemins courent l'un contre l'autre.
 *
 * La verification etait jusqu'ici un `SELECT` suivi d'un `UPDATE` — deux
 * requetes separees. Avec un seul appelant cela passait. Avec deux, les deux
 * lisent PENDING avant que l'un des deux n'ecrive, et les deux se croient
 * legitimes : deux e-mails de confirmation au client, deux notifications
 * Discord, un chiffre d'affaires double.
 *
 * Ici la lecture et l'ecriture sont la meme requete. La condition
 * `paid_at IS NULL` est evaluee par PostgreSQL au moment de l'ecriture, sous
 * le verrou de ligne : le second appelant ne trouve plus rien a mettre a jour
 * et repart avec `false`. Un seul declenche les effets de bord.
 *
 * La garde portait sur `status <> 'PAID'`, mais l'admin remplace ce statut
 * (new, in_progress...) : un webhook rejoue apres son passage aurait refinalise
 * la commande. `paid_at`, lui, n'est jamais efface. Le statut ne passe a 'PAID'
 * que s'il etait encore PENDING, pour ne pas ecraser un suivi deja saisi.
 *
 * Renvoie `true` au gagnant, `false` a tous les autres.
 */
export async function marquerPayee(orderId: string): Promise<boolean> {
  await ensurePaidAtSchema();
  const rows = await sql`
    UPDATE orders
    SET paid_at = NOW(),
        status = CASE WHEN status = 'PENDING' THEN 'PAID' ELSE status END
    WHERE id = ${orderId}::uuid AND paid_at IS NULL
    RETURNING id
  `;
  return rows.length > 0;
}

/* Pendant local de migrations/2026-10-paid-at.sql. Exportee : d'autres modules
   (relances) filtrent sur `paid_at IS NOT NULL` et doivent pouvoir s'assurer
   que la colonne existe sur une base de developpement. */
let paidAtSchemaReady: Promise<void> | null = null;

export async function ensurePaidAtSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (paidAtSchemaReady) return paidAtSchemaReady;
  paidAtSchemaReady = (async () => {
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ`;
    /* Meme rattrapage que la migration : sans lui, une base locale existante
       verrait toutes ses commandes payees comme impayees. */
    await sql`
      UPDATE orders SET paid_at = created_at
      WHERE paid_at IS NULL AND status <> 'PENDING' AND payment_intent_id IS NOT NULL
    `;
    await sql`CREATE INDEX IF NOT EXISTS orders_paid_at_idx ON orders (paid_at) WHERE paid_at IS NOT NULL`;
  })().catch((e) => {
    paidAtSchemaReady = null;
    throw e;
  });
  return paidAtSchemaReady;
}

/** Serialize reference-photo additions with phase changes and other tabs. */
export async function enregistrerPhotosCommande(
  orderId: string,
  photoUrls: string[],
  operation: "add" | "remove" | "replace" = "add",
  expectedPhotos?: string[]
): Promise<{ order: DbOrder; changed: boolean; firstDeposit: boolean; telegramKey?:string }> {
  return getClientSql().begin(async tx => {
    const [row] = await tx`SELECT * FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    if (!row) throw new ClientActionError(404, "Commande introuvable.");
    const order = row as unknown as DbOrder;
    if (!canDepositPhotos(order)) throw new ClientActionError(409, "Le dépôt de photos est fermé pour cette commande.");
    // Removal cannot attach a reference; allow exact legacy retries after removal.
    const ownership = operation === "remove" ? null : await validatePhotoOwnership(photoUrls, order, "depot", tx);
    if (ownership) throw new ClientActionError(403, ownership.error);
    const previous = order.photo_urls ?? [];
    const next = operation === "remove" ? previous.filter(url => !photoUrls.includes(url))
      : operation === "replace" ? [...new Set(photoUrls)] : [...new Set([...previous, ...photoUrls])];
    const unchanged = JSON.stringify(previous) === JSON.stringify(next);
    if (operation !== "add" && !unchanged && JSON.stringify(previous) !== JSON.stringify(expectedPhotos)) {
      throw new ClientActionError(409, "Les photos ont changé. Rechargez la page avant de les retirer ou remplacer.");
    }
    if (next.length > MAX_PHOTOS) throw new ClientActionError(400, `Maximum ${MAX_PHOTOS} photos.`);
    if (JSON.stringify(previous) === JSON.stringify(next)) return { order, changed: false, firstDeposit: false };
    const [updated] = await tx`UPDATE orders SET photo_urls = ${JSON.stringify(next)}::text::jsonb
      WHERE id = ${orderId}::uuid RETURNING *`;
    const telegramKey = previous.length===0 && next.length && TELEGRAM_ACTIF && process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX==='1' ?
      await (await import('./siteTelegramIntent')).recordOrderIntent(tx,{type:'photos',commande:updated as unknown as DbOrder,nombre:next.length}) : undefined;
    return { order: updated as unknown as DbOrder, changed: true, ...(telegramKey ? {telegramKey}:{}), firstDeposit: previous.length === 0 };
  });
}

/** Commandes payees dont les photos manquent encore, pour la relance. */
/**
 * Commandes payees sans photo, dans une fenetre bornee des DEUX cotes.
 *
 * La borne haute manquait, et c'est ce qui a produit une alerte quotidienne
 * pendant cinq mois : une commande de 159 jours ressortait a chaque passage,
 * franchissait le seuil, declenchait le signalement, et recommencait le
 * lendemain. Meme raison que pour le panier abandonne — au-dela d'un certain
 * age le contexte a disparu, et un rappel de plus ne sauve rien.
 */
export async function getOrdersAwaitingPhotos(
  minHours: number,
  maxJours = 30
): Promise<DbOrder[]> {
  await ensurePaidAtSchema();
  /* `paid_at` et non `status = 'PAID'` : une commande deja reprise par l'admin
     (statut new / in_progress) restait sinon invisible a la relance. */
  const rows = await sql`
    SELECT * FROM orders
    WHERE paid_at IS NOT NULL
      AND (photo_urls IS NULL OR jsonb_array_length(photo_urls) = 0)
      AND created_at < NOW() - (${minHours} || ' hours')::interval
      AND created_at > NOW() - (${maxJours} || ' days')::interval
    ORDER BY created_at
  `;
  return rows as unknown as DbOrder[];
}

/** Marque qu'on a signale cette commande, pour ne pas le refaire chaque nuit. */
export async function marquerAlertePhotos(orderId: string): Promise<void> {
  if(TELEGRAM_ACTIF && process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX==='1') {
    await getClientSql().begin(async tx=>{
      const rows=await tx`UPDATE orders SET photos_alerte_le=now() WHERE id=${orderId}::uuid AND photos_alerte_le IS NULL RETURNING id`;
      if(rows.length) await (await import('./siteTelegramIntent')).insertIntent(tx,`missing-photos:${orderId}`,{method:'sendMessage',topic:28206,text:`⏳ COMMANDE BLOQUÉE — photos jamais envoyées · #${orderId.slice(0,8)}`});
    });
  }else await sql`UPDATE orders SET photos_alerte_le = NOW() WHERE id = ${orderId}::uuid`;
}

/**
 * Enregistre le cout de revient d'une commande.
 *
 * `null` efface la saisie plutot que d'ecrire zero : « pas encore renseigne »
 * et « ne m'a rien coute » sont deux choses differentes, et les confondre
 * fausserait toute moyenne.
 */
export type PassageNumerique =
  | { ok: true; avant: string | null }
  | { ok: false; raison: "introuvable" | "deja_numerique" | "chez_imprimeur" | "expediee" };

/**
 * Passe une commande physique en portrait numerique seul (le client garde le
 * fichier, le poster ou la toile est rembourse a part, dans Stripe).
 *
 * Il n'existait aucun moyen de le faire : le 25/11/2026, une cliente a ete
 * remboursee de son poster et sa commande est restee « poster », si bien que
 * rien ne disait d'envoyer le fichier final, et l'imprimeur restait a commander.
 *
 * Une seule requete, gardee par PostgreSQL : refus si la commande est deja chez
 * l'imprimeur (`fournisseur_ref`) ou partie (`suivi_url`, `expedie_le`). L'ancien
 * support reste dans les options (`supportAvant`) et une ligne part dans
 * l'historique client. Le remboursement, lui, ne se fait PAS ici.
 */
export async function passerCommandeEnNumerique(orderId: string, motif: string | null): Promise<PassageNumerique> {
  {
    const rows = (await sql`
      UPDATE orders o SET options = o.options || jsonb_build_object(
          'printKey', 'digital',
          'printOption', 'Digital',
          'supportAvant', o.options->>'printKey',
          'supportAvantLibelle', o.options->>'printOption',
          'passeEnNumeriqueLe', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
          'passeEnNumeriqueMotif', ${motif}::text)
      WHERE o.id = ${orderId}::uuid
        AND coalesce(o.options->>'printKey', '') <> 'digital'
        AND o.fournisseur_ref IS NULL AND o.suivi_url IS NULL AND o.expedie_le IS NULL
      RETURNING o.options->>'supportAvant' AS avant, o.customer_email AS email`) as unknown as { avant: string | null; email: string | null }[];
    if (rows.length) {
      const { avant, email } = rows[0];
      if (email) {
        try {
          await sql`INSERT INTO customer_history_events (customer_email, order_id, kind, status, subject, body, details)
            VALUES (${email.trim().toLowerCase()}, ${orderId}::uuid, 'order.support', 'recorded',
              'Commande passée en numérique', ${motif},
              ${JSON.stringify({ field: "printKey", before: avant, after: "digital" })}::text::jsonb)`;
        } catch {
          /* Table absente sur une base ancienne : le passage reste valable. */
          console.error("[passerCommandeEnNumerique] historique client non ecrit");
        }
      }
      return { ok: true, avant };
    }
    const etat = (await sql`
      SELECT options->>'printKey' pk, fournisseur_ref ref, suivi_url suivi, expedie_le::text exp
      FROM orders WHERE id = ${orderId}::uuid`) as unknown as { pk: string | null; ref: string | null; suivi: string | null; exp: string | null }[];
    if (!etat.length) return { ok: false, raison: "introuvable" };
    const e = etat[0];
    if (e.pk === "digital") return { ok: false, raison: "deja_numerique" };
    if (e.suivi || e.exp) return { ok: false, raison: "expediee" };
    return { ok: false, raison: "chez_imprimeur" };
  }
}

export async function enregistrerCoutCommande(
  orderId: string,
  cout: number | null,
  note: string | null
): Promise<void> {
  await ensurePosterConfirmationSchema();
  await sql`
    UPDATE orders SET cout = ${cout}, cout_note = ${note}
    WHERE id = ${orderId}::uuid
  `;
}

// ─── Expedition (commandes physiques) ────────────────────────────────

/**
 * Les colonnes du suivi de colis.
 *
 * Posees a part plutot qu'ajoutees a `ensurePosterConfirmationSchema` : ce
 * bloc-la porte deja trois sujets etrangers a son nom, et chaque ajout rend
 * plus difficile de savoir quelle migration a pose quoi.
 */
let expeditionSchemaReady: Promise<void> | null = null;

async function ensureExpeditionSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (expeditionSchemaReady) return expeditionSchemaReady;
  expeditionSchemaReady = (async () => {
    /* Le numero de commande chez l'imprimeur. Il ne part JAMAIS au client :
       c'est la reference qui permet de retrouver le dossier chez le
       sous-traitant quand un colis se perd, rien d'autre. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS fournisseur_ref TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS suivi_url TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS suivi_transporteur TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS expedie_le TIMESTAMPTZ`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS expedition_email_envoye_le TIMESTAMPTZ`;
  })().catch((e) => {
    expeditionSchemaReady = null;
    throw e;
  });
  return expeditionSchemaReady;
}

/**
 * Enregistre le dossier d'expedition, sans rien envoyer au client.
 *
 * Les trois champs s'ecrivent ensemble parce qu'ils se saisissent ensemble :
 * le tableau de bord les presente dans le meme bloc et poste toujours l'etat
 * complet. `null` efface — c'est ainsi qu'on corrige une faute de frappe.
 */
export async function enregistrerExpedition(
  orderId: string,
  fournisseurRef: string | null,
  suiviUrl: string | null,
  transporteur: string | null,
  /** Pose le cout s'il est encore vide, jamais par-dessus une saisie. */
  coutEstime: number | null = null
): Promise<void> {
  await ensureExpeditionSchema();
  await ensurePosterConfirmationSchema();
  const estimer = fournisseurRef !== null && coutEstime !== null;
  await sql`
    UPDATE orders
    SET fournisseur_ref = ${fournisseurRef},
        suivi_url = ${suiviUrl},
        suivi_transporteur = ${transporteur},
        cout_note = CASE WHEN cout IS NULL AND ${estimer} THEN 'estimation Optimal Print' ELSE cout_note END,
        cout = CASE WHEN cout IS NULL AND ${estimer} THEN ${coutEstime}::numeric ELSE cout END
    WHERE id = ${orderId}::uuid
  `;
}

/**
 * Marque le colis comme parti et l'e-mail comme envoye.
 *
 * `expedie_le` ne se reecrit pas a chaque renvoi : la date d'expedition est
 * celle du premier depart, meme si le client redemande le lien trois jours
 * plus tard. La date d'e-mail, elle, suit le dernier envoi.
 *
 * Le statut « Expediee » du tableau de bord se deduit de `expedie_le`
 * (lib/statutCommande.ts) : rien d'autre a ecrire.
 */
export async function marquerExpediee(orderId: string): Promise<void> {
  await ensureExpeditionSchema();
  await sql`
    UPDATE orders
    SET expedie_le = COALESCE(expedie_le, NOW()),
        expedition_email_envoye_le = NOW()
    WHERE id = ${orderId}::uuid
  `;
}

export async function updateOrderFinalImage(orderId: string, finalImageUrl: string): Promise<void> {
  await ensurePosterConfirmationSchema();
  await sql`
    UPDATE orders SET final_image_url = ${finalImageUrl},
      final_image_scheduled_at = NULL,
      poster_confirmation_token = NULL,
      poster_confirmation_sent_at = NULL,
      poster_confirmation_status = NULL,
      poster_confirmation_responded_at = NULL,
      poster_confirmation_image_url = NULL,
      poster_confirmation_email = NULL,
      poster_confirmation_message_id = NULL
    WHERE id = ${orderId}::uuid AND final_image_url IS DISTINCT FROM ${finalImageUrl}
  `;
}

export async function markFinalImageSent(orderId: string): Promise<void> {
  await ensureEnvoiProgrammeSchema();
  /* Le rendez-vous est efface en meme temps : il est tenu. Le laisser en place
     ferait ressortir la commande au passage suivant du cron, qui renverrait le
     meme portrait au meme client. */
  await sql`
    UPDATE orders
    SET final_image_sent_at = NOW(), final_image_scheduled_at = NULL
    WHERE id = ${orderId}::uuid
  `;
}

// ─── Envoi differe de l'illustration finale ──────────────────────────
/* Voir lib/envoiProgramme.ts pour le calcul de la date, et le cron
   `lifecycle-emails` pour l'envoi lui-meme. */

let envoiProgrammeSchemaReady: Promise<void> | null = null;

async function ensureEnvoiProgrammeSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (envoiProgrammeSchemaReady) return envoiProgrammeSchemaReady;
  envoiProgrammeSchemaReady = (async () => {
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS final_image_scheduled_at TIMESTAMPTZ`;
    /* Le cron balaie la table entiere a chaque passage pour trouver les quelques
       commandes echues. L'index partiel ne porte que sur celles en attente. */
    await sql`
      CREATE INDEX IF NOT EXISTS orders_final_image_scheduled_idx
      ON orders (final_image_scheduled_at)
      WHERE final_image_scheduled_at IS NOT NULL
    `;
  })().catch((e) => {
    envoiProgrammeSchemaReady = null;
    throw e;
  });
  return envoiProgrammeSchemaReady;
}

/** Pose ou deplace le rendez-vous d'envoi. Ecrase une programmation existante. */
export async function programmerEnvoiImageFinale(orderId: string, quand: Date, expected?: Pick<DbOrder, "final_image_url" | "second_image_url" | "customer_email">): Promise<void> {
  await ensureEnvoiProgrammeSchema();
  await getClientSql().begin(async tx => {
    const [current] = await tx`SELECT * FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    const { assertDeliveryEligible, DeliveryPolicyError } = await import("./deliveryPolicy");
    if (!current) throw new DeliveryPolicyError("Commande introuvable.", 404);
    if (expected && (current.final_image_url !== expected.final_image_url ||
        (current.second_image_url ?? null) !== (expected.second_image_url ?? null) || current.customer_email !== expected.customer_email)) {
      throw new DeliveryPolicyError("Portraits ou destinataire modifiés, rechargez la commande.");
    }
    assertDeliveryEligible(current as unknown as DbOrder, "schedule", quand);
    if (current.final_image_sent_at) throw new DeliveryPolicyError("Portrait déjà livré.");
    await tx`UPDATE orders SET final_image_scheduled_at = ${quand.toISOString()} WHERE id = ${orderId}::uuid`;
  });
}

/** Retire le rendez-vous sans rien envoyer. */
export async function annulerEnvoiImageFinale(orderId: string): Promise<void> {
  await ensureEnvoiProgrammeSchema();
  await sql`
    UPDATE orders SET final_image_scheduled_at = NULL WHERE id = ${orderId}::uuid
  `;
}

/**
 * Programme l'envoi seulement si rien n'est deja prevu ni deja parti.
 *
 * Le depot d'image passe par ici, et « Remplacer » emprunte exactement le meme
 * chemin que le premier depot : sans cette condition, corriger un detail apres
 * coup repousserait l'envoi d'un ou deux jours de plus a chaque correction, et
 * remplacer l'image d'une commande deja livree en programmerait un second envoi.
 *
 * Renvoie la date canonique (sans déplacer un rendez-vous existant), ou null
 * si la version a changé, l'accord physique ne correspond plus, ou l'envoi est
 * déjà parti. L'appelant doit traiter cette absence de ligne comme un conflit.
 */
export async function programmerEnvoiImageFinaleSiLibre(
  orderId: string,
  quand: Date,
  version: Pick<DbOrder, "final_image_url" | "customer_email" | "options">
): Promise<Date | null> {
  await ensureEnvoiProgrammeSchema();
  const physique = estPhysique(version.options);
  const rows = await sql`
    UPDATE orders
    SET final_image_scheduled_at = COALESCE(final_image_scheduled_at, ${quand.toISOString()}::timestamptz)
    WHERE id = ${orderId}::uuid
      AND final_image_sent_at IS NULL
      AND paid_at IS NOT NULL
      AND final_image_url = ${version.final_image_url}
      AND customer_email = ${version.customer_email}
      AND options IS NOT DISTINCT FROM ${JSON.stringify(version.options)}::text::jsonb
      AND (${!physique} OR (
        poster_confirmation_status = 'confirmed'
        AND poster_confirmation_token NOT LIKE 'pending:%' AND poster_confirmation_token <> ''
        AND btrim(poster_confirmation_message_id) <> ''
        AND poster_confirmation_responded_at >= poster_confirmation_sent_at
        AND poster_confirmation_image_url = final_image_url
        AND poster_confirmation_email = customer_email
      ))
    RETURNING final_image_scheduled_at
  `;
  return rows.length ? new Date(rows[0].final_image_scheduled_at) : null;
}

/** Commande dont l'illustration finale doit partir maintenant. */
export interface CommandeAEnvoyer {
  id: string;
  customer_email: string;
  customer_name: string | null;
  detected_country: string | null;
  langue?: string | null;
  final_image_url: string;
  second_image_url?: string | null;
  options: OrderOptions;
}

/**
 * Commandes echues : la date est passee et l'image est toujours la.
 *
 * `final_image_url IS NOT NULL` n'est pas de la prudence de facade — l'admin
 * peut remplacer l'image entre la programmation et l'envoi, et une commande
 * sans image produirait un e-mail avec une balise `img` vide.
 */
export async function getOrdersDueForFinalImage(): Promise<CommandeAEnvoyer[]> {
  await ensureEnvoiProgrammeSchema();
  const rows = await sql`
    SELECT id, customer_email, customer_name, detected_country, langue, final_image_url, to_jsonb(orders)->>'second_image_url' AS second_image_url, options
    FROM orders
    WHERE final_image_scheduled_at IS NOT NULL
      AND final_image_scheduled_at <= NOW()
      AND final_image_sent_at IS NULL
      AND final_image_url IS NOT NULL
      AND customer_email IS NOT NULL
    ORDER BY final_image_scheduled_at ASC
  `;
  return rows as unknown as CommandeAEnvoyer[];
}

// ─── Poster confirmation ─────────────────────────────────────────────

let posterConfirmationSchemaReady: Promise<void> | null = null;

async function ensurePosterConfirmationSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (posterConfirmationSchemaReady) return posterConfirmationSchemaReady;
  posterConfirmationSchemaReady = (async () => {
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_token TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_sent_at TIMESTAMPTZ`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_status TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_responded_at TIMESTAMPTZ`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_note TEXT`;
    /* Photos jointes a une demande de retouche. Une demande sur un portrait est
       presque toujours visuelle — un tatouage oublie, une coupe de cheveux, une
       photo de reference — et sans ce champ le client devait sortir de la page
       pour envoyer un e-mail. C'est exactement ce qui s'est passe en mai. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_photos JSONB`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_image_url TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_email TEXT`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS poster_confirmation_message_id TEXT`;
    // Legacy invitations have no proven sent-image version. Do not guess it
    // from the current portrait: it might already have been replaced.
    await sql`UPDATE orders SET poster_confirmation_token = NULL
      WHERE poster_confirmation_token IS NOT NULL AND poster_confirmation_token NOT LIKE 'pending:%'
        AND (poster_confirmation_image_url IS NULL OR poster_confirmation_email IS NULL)`;
    /* Ce que la commande a coute, EN EUROS.
       Le chiffre d'affaires arrive en neuf devises ; la depense, elle, se
       fait dans une seule — imprimeur, expedition, illustrateur. Stocker les
       deux dans la meme unite rendrait la marge incalculable sans connaitre
       le taux du jour de la commande, qu'on ne garde pas. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS cout NUMERIC`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS cout_note TEXT`;
    /* D'ou vient le client, retenu au premier contact. La question s'est posee
       sur une vente reelle sans pouvoir etre tranchee : rien n'etait garde ici,
       et la reponse dormait dans un outil tiers. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS origine JSONB`;
    /* Langue du site au paiement, lue par `langueCommande`. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS langue TEXT`;
    /* Date du signalement « photos jamais envoyees ». Sans elle, l'alerte
       repartait a chaque passage du cron pour la meme commande. */
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS photos_alerte_le TIMESTAMPTZ`;
  })().catch((e) => {
    posterConfirmationSchemaReady = null;
    throw e;
  });
  return posterConfirmationSchemaReady;
}

// A reservation is not an invitation. Keep any earlier evidence untouched until
// acceptance. A crash or ambiguous transport leaves a non-replayable claim.
export async function setPosterConfirmationToken(
  orderId: string, token: string, imageUrl: string, email: string, previousToken: string | null,
  previousStatus: DbOrder["poster_confirmation_status"]
): Promise<boolean> {
  await ensurePosterConfirmationSchema();
  const rows = await sql`
    UPDATE orders SET poster_confirmation_token = ${`pending:${token}`}
    WHERE id = ${orderId}::uuid AND final_image_url = ${imageUrl} AND customer_email = ${email}
      AND paid_at IS NOT NULL AND final_image_sent_at IS NULL AND expedie_le IS NULL
      AND poster_confirmation_token IS NOT DISTINCT FROM ${previousToken}
      AND poster_confirmation_status IS NOT DISTINCT FROM ${previousStatus}
      AND (poster_confirmation_token IS NULL OR poster_confirmation_token NOT LIKE 'pending:%')
    RETURNING id
  `;
  return rows.length > 0;
}

/** Publish the invitation, provider receipt and support thread atomically. */
export async function recordPosterConfirmationMessage(
  orderId: string, token: string, messageId: string, imageUrl: string, email: string
): Promise<boolean> {
  await ensureSupportInboxSchema();
  const rows = await sql`
    UPDATE orders SET poster_confirmation_token = ${token},
      poster_confirmation_message_id = ${messageId}, poster_confirmation_sent_at = clock_timestamp(),
      poster_confirmation_image_url = ${imageUrl}, poster_confirmation_email = ${email},
      poster_confirmation_status = NULL, poster_confirmation_responded_at = NULL,
      poster_confirmation_note = NULL, poster_confirmation_photos = NULL,
      last_outbound_message_id = ${messageId}
    WHERE id = ${orderId}::uuid AND poster_confirmation_token = ${`pending:${token}`}
      AND paid_at IS NOT NULL AND final_image_sent_at IS NULL AND expedie_le IS NULL
      AND final_image_url = ${imageUrl} AND customer_email = ${email} AND btrim(${messageId}::text) <> ''
    RETURNING id
  `;
  return rows.length > 0;
}

export async function releasePosterConfirmation(orderId: string, token: string, previousToken: string | null): Promise<void> {
  await sql`UPDATE orders SET poster_confirmation_token = ${previousToken}
    WHERE id = ${orderId}::uuid AND poster_confirmation_token = ${`pending:${token}`}`;
}

export async function getOrderByConfirmationToken(token: string): Promise<DbOrder | null> {
  await ensurePosterConfirmationSchema();
  const rows = await sql`
    SELECT * FROM orders WHERE poster_confirmation_token = ${token}
      AND poster_confirmation_sent_at IS NOT NULL AND poster_confirmation_token NOT LIKE 'pending:%'
      AND btrim(poster_confirmation_message_id) <> ''
      AND poster_confirmation_image_url = final_image_url
      AND poster_confirmation_email = customer_email
  `;
  return (rows[0] as unknown as DbOrder) || null;
}

export async function recordPosterConfirmationResponse(
  token: string,
  status: "confirmed" | "changes_requested",
  note?: string | null,
  photos?: string[] | null,
  previousRespondedAt?: string | null
): Promise<{ order: DbOrder | null; changed: boolean; conflict: boolean; retouchId?:number; telegramKey?:string }> {
  await ensurePosterConfirmationSchema();
  if (note !== null && !validRetoucheNote(note)) throw new ClientActionError(400, "Demande de retouche invalide.");
  if (status === "changes_requested") await assurerSchemaRetouches();
  const normalizedNote = note ?? null;
  const normalizedPhotos = photos?.length ? photos : null;
  return getClientSql().begin(async tx => {
    const [row] = await tx`SELECT * FROM orders WHERE poster_confirmation_token = ${token}
      AND poster_confirmation_sent_at IS NOT NULL AND poster_confirmation_token NOT LIKE 'pending:%'
      AND btrim(poster_confirmation_message_id) <> ''
      AND poster_confirmation_image_url = final_image_url
      AND poster_confirmation_email = customer_email FOR UPDATE`;
    if (!row) return { order: null, changed: false, conflict: false };
    const current = row as unknown as DbOrder;
    if (!canRespondToPreview(current)) throw new ClientActionError(409, "Cette commande ne peut plus recevoir de réponse à cet aperçu.");
    const sameResponse = current.poster_confirmation_status === status &&
      (current.poster_confirmation_note ?? null) === normalizedNote &&
      JSON.stringify(current.poster_confirmation_photos ?? null) === JSON.stringify(normalizedPhotos);
    if (sameResponse) return { order: current, changed: false, conflict: false };
    const date = current.poster_confirmation_responded_at;
    if ((date ? new Date(date).getTime() : null) !== (previousRespondedAt ? Date.parse(previousRespondedAt) : null)) {
      return { order: current, changed: false, conflict: true };
    }
    // Same order lock as support conversion. An identical text-only request for
    // this preview must not start a second workshop or acknowledgement.
    if (status==='changes_requested' && normalizedNote?.trim() && !normalizedPhotos &&
        current.poster_confirmation_sent_at && !current.poster_confirmation_status) {
      const [pending]=await tx`SELECT 1 FROM retouches r WHERE order_id=${current.id}::uuid
        AND to_jsonb(r)->>'support_channel' IS NOT NULL
        AND (to_jsonb(r)->>'demandee_le')::timestamptz>=${current.poster_confirmation_sent_at}
        AND lower(btrim(note))=lower(${normalizedNote.trim()}) LIMIT 1`;
      if (pending) return {order:current,changed:false,conflict:false};
    }
    const ownership = await validatePhotoOwnership(photos ?? [], current, "poster", tx);
    if (ownership) throw new ClientActionError(403, ownership.error);
    const [updated] = await tx`UPDATE orders
      SET poster_confirmation_status = ${status}, poster_confirmation_responded_at = clock_timestamp(),
        poster_confirmation_note = ${normalizedNote},
        poster_confirmation_photos = ${normalizedPhotos ? JSON.stringify(normalizedPhotos) : null}::text::jsonb
      WHERE id = ${current.id}::uuid RETURNING *`;
    if (status === "changes_requested") {
      let saved;
      if (TELEGRAM_ACTIF) {
        // Bind the dedicated notification to the actual history row. Neither a
        // duplicate response nor a losing editor can get past the row lock above.
        [saved] = await tx`WITH saved AS (
          INSERT INTO retouches (order_id, note, photos)
          VALUES (${current.id}::uuid, ${normalizedNote}, ${JSON.stringify(photos ?? [])}::text::jsonb)
          RETURNING id, order_id, note, photos
        ) INSERT INTO public.retouch_telegram_intents (retouch_id, order_ref, original_note, previous_status, photo_count, printer_ordered)
          SELECT id, left(order_id::text, 8), note, ${date ? current.poster_confirmation_status ?? 'inconnue' : null}, jsonb_array_length(photos), ${/^\d{6,10}$/.test(current.fournisseur_ref ?? '')} FROM saved RETURNING retouch_id`;
      } else {
        [saved] = await tx`INSERT INTO retouches (order_id, note, photos)
          VALUES (${current.id}::uuid, ${normalizedNote}, ${JSON.stringify(photos ?? [])}::text::jsonb) RETURNING id AS retouch_id`;
      }
      return { order: updated as unknown as DbOrder, changed: true, conflict: false, retouchId: Number(saved.retouch_id) };
    }
    const telegramKey=TELEGRAM_ACTIF && process.env.CARTOONOVA_SITE_TELEGRAM_OUTBOX==='1' ? await (await import('./siteTelegramIntent')).recordOrderIntent(tx,
      {type:'reponse',commande:updated as unknown as DbOrder,avant:date ? current.poster_confirmation_status ?? 'inconnue' : null,maintenant:status}) : undefined;
    return { order: updated as unknown as DbOrder, changed: true, conflict: false,...(telegramKey?{telegramKey}:{}) };
  });
}

// ─── Support inbox (IMAP sync) ────────────────────────────────────────

export type SupportMessageCategory = "customer" | "notification" | "spam";

export interface SupportMessage {
  id: number;
  message_id: string;
  from_email: string;
  subject: string | null;
  body_text: string | null;
  received_at: string;
  order_id: string | null;
  read_at: string | null;
  created_at: string;
  category: SupportMessageCategory | null;
  /** Ce qui est PARTI en reponse a ce message, du plus ancien au plus recent. */
  replies: SupportReply[];
}

/**
 * Une reponse envoyee depuis l'admin.
 *
 * ── Pourquoi une table et pas un `replied_at` sur le message ─────────────
 *
 * Une colonne de date dirait qu'on a repondu, pas CE QU'ON A REPONDU. Or
 * c'est la seule chose qui compte quand le client relance trois jours plus
 * tard : sans le texte parti, on relit sa question et on redige une deuxieme
 * fois, parfois autrement. Le fil est la matiere du support, pas son
 * horodatage.
 *
 * Et une reponse n'est pas unique. Un echange de retouches en compte trois ou
 * quatre sur le meme message d'origine — exactement la raison qui a fait
 * naitre la table `retouches` a cote de `poster_confirmation_note`.
 */
export interface SupportReply {
  id: number;
  /**
   * Le message auquel on repond — null quand c'est nous qui ouvrons le fil.
   *
   * Une question posee dans la case « instructions » a la commande n'est
   * arrivee par aucun e-mail : il n'y a rien a quoi se rattacher, et pourtant
   * il faut y repondre. C'etait le dernier endroit du tableau de bord ou un
   * `mailto:` restait la seule issue.
   */
  support_message_id: number | null;
  /**
   * La commande concernee. Recopiee du message parent quand il y en a un.
   *
   * Sans cette colonne, un courrier ouvert depuis une fiche commande
   * n'appartiendrait a rien : ni a un fil, ni a une commande. Il faudrait le
   * chercher par l'adresse du client, ce qui est exactement le repli fragile
   * que la synchro IMAP n'utilise qu'en dernier recours.
   */
  order_id: string | null;
  to_email: string;
  subject: string;
  body_text: string;
  /**
   * Vrai quand un brouillon IA a servi de base — meme corrige a la main
   * avant l'envoi.
   *
   * Ce n'est pas une statistique pour le plaisir. Le jour ou un client
   * conteste une promesse qu'on lui aurait faite par e-mail, savoir si la
   * phrase vient d'un modele ou d'une personne change la lecture de
   * l'echange.
   */
  assistee_ia: boolean;
  /** Identifiant Resend de l'envoi. Null si le fournisseur n'en a pas rendu. */
  provider_id: string | null;
  attachments?: Array<{ id: string; name: string }>;
  sent_at: string;
}

let supportInboxSchemaReady: Promise<void> | null = null;

async function ensureSupportInboxSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (supportInboxSchemaReady) return supportInboxSchemaReady;
  supportInboxSchemaReady = (async () => {
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS last_outbound_message_id TEXT`;
    await sql`
      CREATE TABLE IF NOT EXISTS support_messages (
        id SERIAL PRIMARY KEY,
        message_id TEXT UNIQUE NOT NULL,
        from_email TEXT NOT NULL,
        subject TEXT,
        body_text TEXT,
        received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        order_id UUID REFERENCES orders(id),
        read_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    await sql`ALTER TABLE support_messages ADD COLUMN IF NOT EXISTS category TEXT`;
    await sql`
      CREATE TABLE IF NOT EXISTS support_replies (
        id                 SERIAL PRIMARY KEY,
        support_message_id INTEGER REFERENCES support_messages(id) ON DELETE CASCADE,
        order_id           UUID REFERENCES orders(id),
        to_email           TEXT NOT NULL,
        subject            TEXT NOT NULL,
        body_text          TEXT NOT NULL,
        assistee_ia        BOOLEAN NOT NULL DEFAULT FALSE,
        provider_id        TEXT,
        sent_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    /* Les deux assouplissements qui suivent portent sur une table peut-etre
       deja creee par la version precedente : `CREATE TABLE IF NOT EXISTS` ne
       la modifie pas, ces deux lignes si. */
    await sql`ALTER TABLE support_replies ALTER COLUMN support_message_id DROP NOT NULL`;
    await sql`ALTER TABLE support_replies ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES orders(id)`;
    /* La lecture se fait par message dans l'onglet Support, par commande dans
       la fiche : les deux chemins ont leur index. */
    await sql`
      CREATE INDEX IF NOT EXISTS support_replies_message
      ON support_replies (support_message_id, sent_at)
    `;
    await sql`
      CREATE INDEX IF NOT EXISTS support_replies_commande
      ON support_replies (order_id, sent_at)
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS imap_sync_state (
        id TEXT PRIMARY KEY DEFAULT 'singleton',
        last_uid INTEGER NOT NULL DEFAULT 0,
        last_synced_at TIMESTAMPTZ
      )
    `;
    await sql`INSERT INTO imap_sync_state (id, last_uid) VALUES ('singleton', 0) ON CONFLICT (id) DO NOTHING`;
  })().catch((e) => {
    supportInboxSchemaReady = null;
    throw e;
  });
  return supportInboxSchemaReady;
}

export async function setOrderLastOutboundMessageId(orderId: string, messageId: string): Promise<void> {
  await ensureSupportInboxSchema();
  await sql`UPDATE orders SET last_outbound_message_id = ${messageId} WHERE id = ${orderId}::uuid`;
}

export async function findOrderByOutboundMessageId(messageId: string): Promise<{ id: string } | null> {
  await ensureSupportInboxSchema();
  const rows = await sql`SELECT id FROM orders WHERE last_outbound_message_id = ${messageId} LIMIT 1`;
  return (rows[0] as { id: string }) || null;
}

export async function findOrderByCustomerEmail(email: string): Promise<{ id: string } | null> {
  const rows = await sql`
    SELECT id FROM orders WHERE lower(customer_email) = lower(${email}) ORDER BY created_at DESC LIMIT 1
  `;
  return (rows[0] as { id: string }) || null;
}

export async function getImapSyncState(): Promise<{ lastUid: number }> {
  await ensureSupportInboxSchema();
  const rows = await sql`SELECT last_uid FROM imap_sync_state WHERE id = 'singleton'`;
  return { lastUid: Number(rows[0]?.last_uid ?? 0) };
}

export async function setImapSyncState(lastUid: number): Promise<void> {
  await ensureSupportInboxSchema();
  await sql`
    UPDATE imap_sync_state SET last_uid = ${lastUid}, last_synced_at = NOW() WHERE id = 'singleton'
  `;
}

export async function insertSupportMessage(msg: {
  messageId: string;
  fromEmail: string;
  subject: string | null;
  bodyText: string | null;
  receivedAt: Date;
  orderId: string | null;
  category: SupportMessageCategory | null;
  retouchNote?: string;
}): Promise<{ isNew: boolean }> {
  await ensureSupportInboxSchema();
  async function notifyInserted(id: unknown) {
    if (typeof process === 'undefined' || process.env.VERCEL_ENV !== 'production' || !process.env.HERMES_SUPPORT_URL) return;
    try {
      const channel = msg.messageId.startsWith('contact-') ? 'contact' : 'email';
      const {orderId,retouchNote:note}=msg;
      if (channel==='email' && orderId && note && msg.category==='customer' && process.env.HERMES_RETOUCH_URL) {
        try {
          const {recordSupportRetouch}=await import('./supportRetouch');
          const retouchId=await withFreshDatabaseClient(db=>recordSupportRetouch(db,{
            messageId:Number(id),orderId,note,automatic:true,
          }));
          if (retouchId) {
            const accepted=await (await import('./hermesRetouch')).notifyRetouch(orderId,retouchId);
            if (accepted) return;
            console.warn('support_retouch_unconfirmed');
          }
        } catch { console.warn('support_retouch_review'); }
      }
      (await import('./hermesSupport')).scheduleSupport(Number(id), channel, msg.fromEmail, msg.category);
    } catch { console.warn('support_hook_unavailable'); }
  }
  // Seuls les formulaires rejoignent la file Telegram du chat. L'insertion et
  // la mise en file sont atomiques ; un message déjà présent ne renotifie pas.
  if (TELEGRAM_ACTIF && msg.messageId.startsWith("contact-")) {
    const rows = await sql`
      WITH message AS (
        INSERT INTO support_messages (message_id, from_email, subject, body_text, received_at, order_id, category)
        VALUES (
          ${msg.messageId}, ${msg.fromEmail}, ${msg.subject}, ${msg.bodyText}, ${msg.receivedAt.toISOString()},
          ${msg.orderId ? msg.orderId : null}::uuid, ${msg.category}
        )
        ON CONFLICT (message_id) DO NOTHING
        RETURNING id
      ), notification AS (
        INSERT INTO chat_telegram_notifications (support_message_id)
        SELECT id FROM message
        RETURNING id
      )
      SELECT id FROM message
    `;
    // Requête autonome terminée : message et file déjà validés en autocommit.
    if (rows.length > 0) await notifyInserted(rows[0].id);
    if (rows.length > 0) await signalSupportIncoming(sql, "chat");
    return { isNew: rows.length > 0 };
  }
  const rows = await sql`
    INSERT INTO support_messages (message_id, from_email, subject, body_text, received_at, order_id, category)
    VALUES (
      ${msg.messageId}, ${msg.fromEmail}, ${msg.subject}, ${msg.bodyText}, ${msg.receivedAt.toISOString()},
      ${msg.orderId ? msg.orderId : null}::uuid, ${msg.category}
    )
    ON CONFLICT (message_id) DO NOTHING
    RETURNING id
  `;
  // Le signal reste distinct du stockage : son échec ne peut pas l'annuler.
  if (rows.length > 0) await notifyInserted(rows[0].id);
  if (TELEGRAM_ACTIF && rows.length > 0) await signalSupportIncoming(sql, "email");
  return { isNew: rows.length > 0 };
}

/* Les reponses voyagent AVEC les messages, dans la meme requete.

   L'alternative — une seconde route que le tableau de bord appellerait en
   plus — reproduirait le defaut que le fil de la fiche commande vient de
   corriger : une information deja en base, mais invisible faute d'etre
   chargee. Ici le cout est nul, le sous-select ne ramenant que les reponses
   des deux cents messages affiches. */
export async function getSupportMessages(querySql: ClientSql = sql): Promise<SupportMessage[]> {
  await ensureSupportInboxSchema();
  const rows = await querySql`
    SELECT
      m.*,
      COALESCE(
        (
          SELECT json_agg(r ORDER BY r.sent_at)
          FROM support_replies r
          WHERE r.support_message_id = m.id
        ),
        '[]'::json
      ) AS replies
    FROM support_messages m
    ORDER BY m.received_at DESC
    LIMIT 200
  `;
  return rows as unknown as SupportMessage[];
}

/** Un message et son fil, pour les routes qui repondent. */
export async function getSupportMessageById(id: number, querySql: ClientSql = sql): Promise<SupportMessage | null> {
  await ensureSupportInboxSchema();
  const rows = await querySql`
    SELECT
      m.*,
      COALESCE(
        (
          SELECT json_agg(r ORDER BY r.sent_at)
          FROM support_replies r
          WHERE r.support_message_id = m.id
        ),
        '[]'::json
      ) AS replies
    FROM support_messages m
    WHERE m.id = ${id}
  `;
  return (rows[0] as unknown as SupportMessage) || null;
}

export async function insertSupportReply(reply: {
  supportMessageId: number | null;
  orderId: string | null;
  toEmail: string;
  subject: string;
  bodyText: string;
  assisteeIa: boolean;
  providerId: string | null;
}): Promise<SupportReply> {
  await ensureSupportInboxSchema();
  const rows = await sql`
    INSERT INTO support_replies (support_message_id, order_id, to_email, subject, body_text, assistee_ia, provider_id)
    VALUES (
      ${reply.supportMessageId}, ${reply.orderId ? reply.orderId : null}::uuid, ${reply.toEmail},
      ${reply.subject}, ${reply.bodyText}, ${reply.assisteeIa}, ${reply.providerId}
    )
    RETURNING *
  `;
  return rows[0] as unknown as SupportReply;
}

/**
 * Tout ce qui est parti du support, recemment.
 *
 * La fiche commande ne peut pas se contenter des reponses portees par les
 * messages recus : un courrier qu'on a ouvert soi-meme n'est accroche a aucun
 * message, et resterait invisible la ou on vient justement verifier si on a
 * ecrit au client. C'est la meme lecon que le fil de la fiche commande — une
 * donnee deja en base ne sert a rien tant qu'elle n'est pas chargee.
 */
export async function getSupportOutbox(querySql: ClientSql = sql): Promise<SupportReply[]> {
  await ensureSupportInboxSchema();
  const rows = await querySql`SELECT * FROM support_replies ORDER BY sent_at DESC LIMIT 200`;
  return rows as unknown as SupportReply[];
}

export async function markSupportMessageRead(id: number): Promise<void> {
  await ensureSupportInboxSchema();
  await sql`UPDATE support_messages SET read_at = NOW() WHERE id = ${id}`;
}

export async function getUnclassifiedSupportMessages(limit: number): Promise<SupportMessage[]> {
  await ensureSupportInboxSchema();
  const rows = await sql`
    SELECT * FROM support_messages WHERE category IS NULL ORDER BY received_at DESC LIMIT ${limit}
  `;
  return rows as unknown as SupportMessage[];
}

export async function countUnclassifiedSupportMessages(): Promise<number> {
  await ensureSupportInboxSchema();
  const rows = await sql`SELECT COUNT(*)::int AS c FROM support_messages WHERE category IS NULL`;
  return Number(rows[0]?.c ?? 0);
}

export async function setSupportMessageCategory(id: number, category: SupportMessageCategory): Promise<void> {
  await ensureSupportInboxSchema();
  await sql`UPDATE support_messages SET category = ${category} WHERE id = ${id}`;
}

// ─── Prices ──────────────────────────────────────────────────────────

let pricesSchemaReady: Promise<void> | null = null;

async function ensurePricesSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (pricesSchemaReady) return pricesSchemaReady;
  pricesSchemaReady = (async () => {
    await sql`ALTER TABLE prices ADD COLUMN IF NOT EXISTS data JSONB`;
    const rows = await sql`SELECT data, base, fullbody_extra, extra_person, extra_animal, digital, canvas, poster, poster_simple FROM prices WHERE id = 'singleton'`;
    if (!rows.length) return;
    const r = rows[0] as Record<string, unknown>;
    if (r.data) return;
    const eur: PriceSet = {
      base: Number(r.base),
      fullbodyExtra: Number(r.fullbody_extra),
      extraPerson: Number(r.extra_person),
      extraAnimal: Number(r.extra_animal),
      digital: Number(r.digital),
      canvas: Number(r.canvas),
      poster: Number(r.poster),
      posterSimple: Number(r.poster_simple),
      // Les anciennes colonnes ne connaissaient pas les options payantes.
      banner: DEFAULT_PRICE_SET.banner,
      extraDecor: DEFAULT_PRICE_SET.extraDecor,
      express: DEFAULT_PRICE_SET.express,
      carteVoeux: DEFAULT_PRICE_SET.carteVoeux,
      calendrier: DEFAULT_PRICE_SET.calendrier,
      shipping: DEFAULT_PRICE_SET.shipping,
    };
    const scale = (rate: number): PriceSet =>
      Object.fromEntries(
        Object.entries(eur).map(([k, v]) => [k, k === "digital" ? v : Math.ceil((v as number) * rate)])
      ) as unknown as PriceSet;
    /* Les taux venaient d'etre recopies ici, en dur, a cote de ceux de
       lib/currency.ts. Deux tables pour la meme chose finissent par diverger,
       et c'est le prix affiche qui en paie le prix. Une seule source, et le
       jeu se remplit tout seul quand une devise s'ajoute. */
    const seeded = Object.fromEntries(
      currencies.map((devise) => [
        devise,
        devise === "EUR" ? eur : scale(exchangeRates[devise]),
      ])
    ) as PricesByCurrency;
    await sql`UPDATE prices SET data = ${JSON.stringify(seeded)}::text::jsonb WHERE id = 'singleton'`;
  })().catch((e) => {
    pricesSchemaReady = null;
    throw e;
  });
  return pricesSchemaReady;
}

export async function getPrices(): Promise<Prices> {
  return getPricesForCurrency("EUR");
}

export async function getPricesForCurrency(currency: Currency): Promise<PriceSet> {
  await ensurePricesSchema();
  const rows = await sql`SELECT data FROM prices WHERE id = 'singleton'`;
  if (!rows.length || !rows[0].data) {
    const eur = DEFAULT_PRICES_BY_CURRENCY.EUR;
    return currency === "EUR" ? eur : DEFAULT_PRICES_BY_CURRENCY[currency];
  }
  const data = completerGrille(rows[0].data as Partial<Record<Currency, Partial<PriceSet>>>);
  const set = data[currency];
  if (set) return set;
  const eur = data.EUR;
  return Object.fromEntries(
    Object.entries(eur).map(([k, v]) => [k, k === "digital" ? v : convertPrice(v as number, currency)])
  ) as unknown as PriceSet;
}

/* La grille en base ne connait que les champs qui existaient quand elle a ete
   enregistree. Sans ce complement, un champ ajoute plus tard (banderole, decor
   supplementaire, express) valait `undefined` : le total devenait `NaN` et la
   creation du paiement echouait. Les valeurs par defaut comblent les trous ;
   ce qui est en base garde toujours la main. */
function completerGrille(data: Partial<Record<Currency, Partial<PriceSet>>>): PricesByCurrency {
  const complete = {} as PricesByCurrency;
  for (const [devise, defaut] of Object.entries(DEFAULT_PRICES_BY_CURRENCY) as [Currency, PriceSet][]) {
    const enBase = data[devise];
    if (enBase) complete[devise] = { ...defaut, ...enBase };
  }
  return complete;
}

export async function getAllPrices(querySql: ClientSql = sql): Promise<PricesByCurrency> {
  await ensurePricesSchema();
  const rows = await querySql`SELECT data FROM prices WHERE id = 'singleton'`;
  if (!rows.length || !rows[0].data) return DEFAULT_PRICES_BY_CURRENCY;
  return { ...DEFAULT_PRICES_BY_CURRENCY, ...completerGrille(rows[0].data) };
}

export async function updateAllPrices(data: PricesByCurrency): Promise<void> {
  await ensurePricesSchema();
  await sql`UPDATE prices SET data = ${JSON.stringify(data)}::text::jsonb WHERE id = 'singleton'`;
}

// ─── Newsletter ──────────────────────────────────────────────────────

export interface NewsletterSubscriber {
  id: number;
  email: string;
  locale: string | null;
  source: string | null;
  created_at: string;
  unsubscribed_at: string | null;
  /** Nombre d'emails de la sequence de bienvenue deja envoyes (0 = aucun). */
  welcome_step: number;
}

let newsletterSchemaReady: Promise<void> | null = null;

async function ensureNewsletterSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (newsletterSchemaReady) return newsletterSchemaReady;
  newsletterSchemaReady = (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS newsletter_subscribers (
        id SERIAL PRIMARY KEY,
        email TEXT UNIQUE NOT NULL,
        locale TEXT,
        source TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        unsubscribed_at TIMESTAMPTZ
      )
    `;
    await sql`ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS welcome_step INTEGER NOT NULL DEFAULT 0`;
    await sql`ALTER TABLE newsletter_subscribers ADD COLUMN IF NOT EXISTS welcome_last_sent_at TIMESTAMPTZ`;
  })().catch((e) => {
    newsletterSchemaReady = null;
    throw e;
  });
  return newsletterSchemaReady;
}

/**
 * Enregistre un email. Idempotent : une re-inscription du meme email met a jour
 * la locale/source et annule une eventuelle desinscription, sans erreur.
 * Retourne true si c'est une premiere inscription.
 */
export async function subscribeToNewsletter(params: {
  email: string;
  locale?: string | null;
  source?: string | null;
}): Promise<{ created: boolean }> {
  await ensureNewsletterSchema();
  const email = params.email.trim().toLowerCase();
  const rows = await sql`
    INSERT INTO newsletter_subscribers (email, locale, source)
    VALUES (${email}, ${params.locale ?? null}, ${params.source ?? null})
    ON CONFLICT (email) DO UPDATE SET
      locale = COALESCE(EXCLUDED.locale, newsletter_subscribers.locale),
      source = COALESCE(EXCLUDED.source, newsletter_subscribers.source),
      unsubscribed_at = NULL
    RETURNING (xmax = 0) AS created
  `;
  return { created: Boolean(rows[0]?.created) };
}

export async function getNewsletterSubscribers(): Promise<NewsletterSubscriber[]> {
  await ensureNewsletterSchema();
  const rows = await sql`
    SELECT * FROM newsletter_subscribers
    WHERE unsubscribed_at IS NULL
    ORDER BY created_at DESC
  `;
  return rows as unknown as NewsletterSubscriber[];
}

/**
 * Abonnes en attente de l'etape `step` de la sequence de bienvenue, inscrits
 * depuis au moins `days` jours. Un desabonnement sort definitivement de la file.
 */
export async function getSubscribersDueForWelcome(
  step: number,
  days: number
): Promise<NewsletterSubscriber[]> {
  await ensureNewsletterSchema();
  const rows = await sql`
    SELECT * FROM newsletter_subscribers
    WHERE unsubscribed_at IS NULL
      AND welcome_step = ${step - 1}
      AND created_at < NOW() - (${days} * INTERVAL '1 day')
    ORDER BY created_at ASC
  `;
  return rows as unknown as NewsletterSubscriber[];
}

/** Avance le compteur uniquement si l'etape attendue est bien la precedente. */
export async function markWelcomeStepSent(email: string, step: number): Promise<void> {
  await ensureNewsletterSchema();
  await sql`
    UPDATE newsletter_subscribers
    SET welcome_step = ${step}, welcome_last_sent_at = NOW()
    WHERE lower(email) = lower(${email}) AND welcome_step = ${step - 1}
  `;
}

export async function unsubscribeFromNewsletter(email: string): Promise<void> {
  await ensureNewsletterSchema();
  // Upsert : un client qui se desabonne sans s'etre jamais inscrit doit quand
  // meme entrer dans la liste de suppression, sinon les emails de cycle de vie
  // continueraient de partir.
  await sql`
    INSERT INTO newsletter_subscribers (email, source, unsubscribed_at)
    VALUES (${email.trim().toLowerCase()}, 'unsubscribe', NOW())
    ON CONFLICT (email) DO UPDATE SET unsubscribed_at = NOW()
  `;
}

// ─── Emails de cycle de vie (post-achat) ─────────────────────────────

export interface LifecycleOrder {
  id: string;
  customer_email: string;
  customer_name: string | null;
  detected_country: string | null;
  langue?: string | null;
  final_image_sent_at: string;
  /** Devise de la commande ; lue seulement par les demandes d'avis (montant du bon). */
  currency?: string | null;
}

let lifecycleSchemaReady: Promise<void> | null = null;

async function ensureLifecycleSchema(): Promise<void> {
  if (!runtimeSchemaBootstrapEnabled) return;
  if (lifecycleSchemaReady) return lifecycleSchemaReady;
  lifecycleSchemaReady = (async () => {
    await ensureNewsletterSchema();
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS review_request_sent_at TIMESTAMPTZ`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS review_reminder_sent_at TIMESTAMPTZ`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS reorder_email_sent_at TIMESTAMPTZ`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS abandoned_email_sent_at TIMESTAMPTZ`;
    await sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS langue TEXT`;
  })().catch((e) => {
    lifecycleSchemaReady = null;
    throw e;
  });
  return lifecycleSchemaReady;
}

/**
 * Commandes livrees depuis au moins `days` jours et jamais relancees pour un avis.
 *
 * « Livree » = le fichier envoye OU le colis parti. La requete ne regardait que
 * le fichier : une commande imprimee n'en recoit pas, et aucun des clients qui
 * avaient paye un tirage n'a jamais ete sollicite. Le plus recent des deux
 * fait foi, et sort sous le nom `final_image_sent_at` que lisent les appelants.
 */
export async function getOrdersDueForReviewRequest(days: number): Promise<LifecycleOrder[]> {
  await ensureLifecycleSchema();
  await ensureExpeditionSchema();
  const rows = await sql`
    SELECT id, customer_email, customer_name, detected_country, langue,
           GREATEST(final_image_sent_at, expedie_le) AS final_image_sent_at, currency
    FROM orders o
    WHERE GREATEST(o.final_image_sent_at, o.expedie_le) IS NOT NULL
      AND GREATEST(o.final_image_sent_at, o.expedie_le) < NOW() - (${days} * INTERVAL '1 day')
      AND o.review_request_sent_at IS NULL
      AND o.customer_email IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM newsletter_subscribers n
        WHERE lower(n.email) = lower(o.customer_email) AND n.unsubscribed_at IS NOT NULL
      )
    ORDER BY 6 ASC
  `;
  return rows as unknown as LifecycleOrder[];
}

/**
 * Relance unique de la demande d'avis : demande envoyee depuis au moins
 * `days` jours, toujours sans avis, jamais relancee. Colonne ajoutee par
 * migrations/2026-10-avis-relance.sql.
 */
export async function getOrdersDueForReviewReminder(days: number): Promise<LifecycleOrder[]> {
  await ensureLifecycleSchema();
  const rows = await sql`
    SELECT id, customer_email, customer_name, detected_country, langue, final_image_sent_at, currency
    FROM orders o
    WHERE o.review_request_sent_at IS NOT NULL
      AND o.review_request_sent_at < NOW() - (${days} * INTERVAL '1 day')
      AND o.review_reminder_sent_at IS NULL
      AND o.customer_email IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.order_id = o.id::text)
      AND NOT EXISTS (
        SELECT 1 FROM newsletter_subscribers n
        WHERE lower(n.email) = lower(o.customer_email) AND n.unsubscribed_at IS NOT NULL
      )
    ORDER BY o.review_request_sent_at ASC
  `;
  return rows as unknown as LifecycleOrder[];
}

export async function markReviewReminderSent(orderId: string): Promise<void> {
  await ensureLifecycleSchema();
  await sql`UPDATE orders SET review_reminder_sent_at = NOW() WHERE id = ${orderId}::uuid`;
}

/** Commandes livrees depuis au moins `days` jours et jamais relancees pour un autre style. */
export async function getOrdersDueForReorderEmail(days: number): Promise<LifecycleOrder[]> {
  await ensureLifecycleSchema();
  const rows = await sql`
    SELECT DISTINCT ON (lower(o.customer_email))
      o.id, o.customer_email, o.customer_name, o.detected_country, o.langue, o.final_image_sent_at
    FROM orders o
    WHERE o.final_image_sent_at IS NOT NULL
      AND o.final_image_sent_at < NOW() - (${days} * INTERVAL '1 day')
      AND o.reorder_email_sent_at IS NULL
      AND o.customer_email IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM newsletter_subscribers n
        WHERE lower(n.email) = lower(o.customer_email) AND n.unsubscribed_at IS NOT NULL
      )
    ORDER BY lower(o.customer_email), o.final_image_sent_at DESC
  `;
  return rows as unknown as LifecycleOrder[];
}

/** Commande restee en PENDING : le client a saisi son e-mail puis n'a pas fini. */
export interface AbandonedOrder {
  id: string;
  payment_intent_id: string;
  customer_email: string;
  customer_name: string | null;
  detected_country: string | null;
  langue?: string | null;
  total_price: number;
  currency: string;
  options: OrderOptions;
  created_at: string;
}

/**
 * Commandes abandonnees depuis au moins `hours` heures et jamais relancees.
 *
 * La fenetre haute (`maxDays`) evite de reveiller un panier vieux de six mois :
 * passe un certain delai, la relance ressemble a du harcelement et le contexte
 * d'achat a disparu.
 */
export async function getOrdersDueForAbandonedEmail(
  hours: number,
  maxDays: number
): Promise<AbandonedOrder[]> {
  await ensureLifecycleSchema();
  await ensurePaidAtSchema();
  const rows = await sql`
    SELECT o.id, o.payment_intent_id, o.customer_email, o.customer_name,
           o.detected_country, o.langue, o.total_price, o.currency, o.options, o.created_at
    FROM orders o
    WHERE o.status = 'PENDING'
      AND o.created_at < NOW() - (${hours} * INTERVAL '1 hour')
      AND o.created_at > NOW() - (${maxDays} * INTERVAL '1 day')
      AND o.abandoned_email_sent_at IS NULL
      AND o.customer_email IS NOT NULL
      -- Un client qui a fini par payer, meme sur une autre tentative, ne doit
      -- pas recevoir « vous avez oublie quelque chose ». paid_at plutot que
      -- status = 'PAID' : l'admin remplace ce statut des qu'il prend la main.
      AND NOT EXISTS (
        SELECT 1 FROM orders p
        WHERE lower(p.customer_email) = lower(o.customer_email)
          AND p.paid_at IS NOT NULL
          AND p.created_at >= o.created_at - INTERVAL '1 day'
      )
      AND NOT EXISTS (
        SELECT 1 FROM newsletter_subscribers n
        WHERE lower(n.email) = lower(o.customer_email) AND n.unsubscribed_at IS NOT NULL
      )
    ORDER BY o.created_at ASC
  `;
  return rows as unknown as AbandonedOrder[];
}

export async function markAbandonedEmailSent(orderId: string): Promise<void> {
  await ensureLifecycleSchema();
  await sql`UPDATE orders SET abandoned_email_sent_at = NOW() WHERE id = ${orderId}::uuid`;
}

export async function markReviewRequestSent(orderId: string): Promise<void> {
  await ensureLifecycleSchema();
  await sql`UPDATE orders SET review_request_sent_at = NOW() WHERE id = ${orderId}::uuid`;
}

/**
 * Marque toutes les commandes de ce client, pas seulement celle qui a declenche
 * l'envoi : sinon un client ayant plusieurs anciennes commandes recevrait la
 * meme relance une fois par commande.
 */
export async function markReorderEmailSent(email: string): Promise<void> {
  await ensureLifecycleSchema();
  await sql`
    UPDATE orders SET reorder_email_sent_at = NOW()
    WHERE lower(customer_email) = lower(${email}) AND reorder_email_sent_at IS NULL
  `;
}
