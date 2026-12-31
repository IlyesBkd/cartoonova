/**
 * Vignette « Fichier numerique » des fiches importees : le portrait dans un
 * telephone, sur fond transparent. Avant, elle reprenait la galerie, donc un
 * cadre — sur seize fiches, la meme image que le « Portrait Encadre ».
 *
 *   node scripts/vignettes-numerique.mjs [slug…]
 *
 * Ecrit `public/catalogue/<slug>/supports/digital.webp`, que lit `lib/visuels.ts`.
 */
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const CATALOGUE = path.resolve(import.meta.dirname, "../public/catalogue");
const L = 276, H = 408, BORD = 18, HAUT = 30, RAYON = 48;

/** Le tirage dans l'image : colonnes et lignes majoritairement non blanches. */
async function tirage(fichier) {
  const { data, info } = await sharp(fichier).flatten({ background: "#fff" }).raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels: n } = info;
  const plein = (x, y) => { const i = (y * w + x) * n; return Math.min(data[i], data[i + 1], data[i + 2]) < 235; };
  const part = (longueur, test) => { let c = 0; for (let k = 0; k < longueur; k += 4) if (test(k)) c++; return c / (longueur / 4); };
  const xs = [...Array(w).keys()].filter((x) => part(h, (y) => plein(x, y)) > 0.45);
  const ys = [...Array(h).keys()].filter((y) => part(w, (x) => plein(x, y)) > 0.35);
  return { left: xs[0], top: ys[0], width: xs.at(-1) - xs[0], height: ys.at(-1) - ys[0] };
}

const demandes = process.argv.slice(2);
for (const slug of fs.readdirSync(CATALOGUE).filter((s) => !demandes.length || demandes.includes(s))) {
  const galerie = path.join(CATALOGUE, slug, "galerie");
  if (!fs.existsSync(path.join(galerie, "01.webp"))) continue;
  /* Gabarit complet (six visuels, avant/apres en tete) : le 02 est un poster
     sans cadre. Ailleurs, on prend le 01 et on rogne son cadre. */
  const complet = fs.existsSync(path.join(galerie, "06.webp")) && !/superman/.test(slug);
  const source = path.join(galerie, complet ? "02.webp" : "01.webp");
  const t = await tirage(source);
  const [mx, my] = complet ? [0.03, 0.03] : [0.08, 0.06];
  const zone = { left: Math.round(t.left + t.width * mx), top: Math.round(t.top + t.height * my), width: Math.round(t.width * (1 - 2 * mx)), height: Math.round(t.height * (1 - 2 * my)) };
  const lE = L - 2 * BORD, hE = H - 2 * HAUT;
  const ecran = await sharp(source).flatten({ background: "#fff" }).extract(zone).toBuffer()
    .then((b) => sharp(b).resize(lE, hE, { fit: "cover" })
      .composite([{ input: Buffer.from(`<svg width="${lE}" height="${hE}"><rect width="${lE}" height="${hE}" rx="16"/></svg>`), blend: "dest-in" }]).png().toBuffer());
  const coque = Buffer.from(`<svg width="${L}" height="${H}"><rect width="${L}" height="${H}" rx="${RAYON}" fill="#2a2552"/><rect x="${L / 2 - 26}" y="12" width="52" height="7" rx="3.5" fill="#fff" opacity=".35"/></svg>`);
  const sortie = path.join(CATALOGUE, slug, "supports");
  fs.mkdirSync(sortie, { recursive: true });
  const telephone = await sharp(coque).composite([{ input: ecran, left: BORD, top: HAUT }]).png().toBuffer();
  /* Toile au format des vignettes (92 × 68) : le CSS les rogne en `cover`. */
  await sharp({ create: { width: 600, height: 444, channels: 4, background: "#0000" } })
    .composite([{ input: telephone, left: (600 - L) / 2, top: (444 - H) / 2 }])
    .webp({ quality: 82 }).toFile(path.join(sortie, "digital.webp"));
  console.log(slug, complet ? "02" : "01", JSON.stringify(t));
}
