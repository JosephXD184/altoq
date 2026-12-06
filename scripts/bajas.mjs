// ALTOQ · bajas de fútbol (lesiones y sanciones) desde Transfermarkt. Se ejecuta en GitHub Actions; no necesita clave.
// Antes se usaba API-Football, pero la cuenta gratis quedó suspendida (dic. 2026).
// Escribe <out>/tm.json → { at, teams:[{ id, name, items:[{ n, pos, t:'inj'|'susp', d, from, to }] }] }
import { mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';

const OUT = process.argv[2] || 'out';
const BASE = 'https://www.transfermarkt.es';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
// Ligas y torneos de ALTOQ (códigos de Transfermarkt)
const LEAGUES = ['ES1', 'GB1', 'IT1', 'L1', 'FR1', 'BRA1', 'AR1N', 'TDeA'].map((c) => `/x/startseite/wettbewerb/${c}`);
const CUPS = ['CL', 'EL', 'UCOL', 'CLI'].map((c) => `/x/teilnehmer/pokalwettbewerb/${c}`);
mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let blocked = 0;
async function get(path) {
  for (let i = 0; i < 2; i++) {
    const r = await fetch(BASE + path, { headers: { 'User-Agent': UA, 'Accept-Language': 'es-ES,es;q=0.9' } }).catch(() => null);
    if (r?.ok) return r.text();
    if (r && (r.status === 403 || r.status === 429)) blocked++;
    await sleep(3000);
  }
  return null;
}
const clean = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/&#039;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const isoDate = (s) => { const m = String(s || '').match(/(\d{2})\/(\d{2})\/(\d{4})/); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

// 1) equipos de cada liga y torneo
const teams = new Map();
for (const p of [...LEAGUES, ...CUPS]) {
  const h = await get(p); await sleep(800);
  if (!h) { console.error('sin lista', p); continue; }
  for (const m of h.matchAll(/<a title="([^"]+)" href="\/[^"]*\/startseite\/verein\/(\d+)/g)) if (!teams.has(m[2])) teams.set(m[2], clean(m[1]));
}
console.log(teams.size, 'equipos');
if (!teams.size) { console.error('Transfermarkt no respondió (¿bloqueo?)'); process.exit(1); }

// 2) bajas de cada equipo: tabla "Sanciones y lesiones" (la segunda, "Amenazados de sanción", no cuenta)
function parse(h) {
  const start = h.indexOf('<table class="items">'); if (start < 0) return [];
  const end = h.indexOf('content-box-headline', start); const t = h.slice(start, end > 0 ? end : undefined);
  const out = []; let sec = 'Lesiones';
  const parts = t.split(/(?=<tr class="(?:odd|even)">)|(?=<tr><td class="extrarow)/);
  for (const r of parts) {
    const ex = r.match(/^<tr><td class="extrarow[^>]*>([^<]*)/); if (ex) { sec = clean(ex[1]); continue; }
    const name = r.match(/<a title="([^"]+)" href="\/[^"]*\/profil\/spieler\/\d+/); if (!name) continue;
    const pos = r.match(/<\/tr>\s*<tr>\s*<td>([^<]+)<\/td>/);
    const outer = r.slice(r.indexOf('</table>') + 8);
    const tds = [...outer.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((x) => clean(x[1]));
    // lesiones: edad, motivo, desde, hasta, partidos · sanciones: edad, motivo, desde, hasta/partidos
    out.push({ n: clean(name[1]), pos: pos ? clean(pos[1]) : '', t: /sanci|sperr/i.test(sec) ? 'susp' : 'inj', d: tds[1] || '', from: isoDate(tds[2]), to: isoDate(tds[3]) });
  }
  return out;
}
const res = [];
const ids = [...teams.keys()];
for (let i = 0; i < ids.length; i += 2) {
  const batch = ids.slice(i, i + 2);
  const pages = await Promise.all(batch.map((id) => get(`/x/sperrenundverletzungen/verein/${id}`)));
  batch.forEach((id, k) => { if (pages[k]) res.push({ id, name: teams.get(id), items: parse(pages[k]) }); });
  await sleep(700);
  if (blocked > 20) { console.error('Transfermarkt está bloqueando las peticiones'); break; }
}
const n = res.reduce((s, t) => s + t.items.length, 0);
console.log(res.length, 'equipos leídos,', n, 'bajas');
// si falla mucho, se conserva el archivo anterior
const f = `${OUT}/tm.json`;
if (res.length < teams.size * 0.6 && existsSync(f)) { console.error('Demasiados fallos: se conserva el archivo anterior'); process.exit(1); }
const prev = existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
// equipos que esta vez fallaron: se quedan con lo de la vez anterior
for (const t of prev?.teams || []) if (!res.some((x) => x.id === t.id)) res.push(t);
writeFileSync(f, JSON.stringify({ at: Date.now(), teams: res }));
