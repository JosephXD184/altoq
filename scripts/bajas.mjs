// ALTOQ · bajas de fútbol (lesionados, dudas y sancionados con fecha prevista de regreso)
// Fuente: tablas públicas de sportsgambler.com/injuries/football/ (permitidas en su robots.txt). Sin clave.
// Se ejecuta en GitHub Actions cada pocas horas y escribe <out>/injuries.json:
// { at, src, leagues: { slug: actualizado }, teams: { "Arsenal": [{ name, pos, type, reason, ret, gp }] } }
//   type: 'missing' (lesionado), 'doubtful' (duda), 'susp' (sancionado) · ret: 'AAAA-MM-DD' o null
import { mkdirSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';

const OUT = process.argv[2] || 'out';
const BASE = 'https://www.sportsgambler.com/injuries/football/';
// Ligas y copas de ALTOQ y las de los rivales que llegan a Europa y Libertadores
const PAGES = [
  'england-premier-league', 'spain-la-liga', 'italy-serie-a', 'germany-bundesliga', 'france-ligue-1',
  'brazil-serie-a', 'argentine-primera-division', 'uefa-champions-league', 'uefa-europa-league', 'uefa-europa-conference-league',
  'conmebol-copa-libertadores', 'conmebol-copa-sudamericana', 'spain-copa-del-rey', 'germany-dfb-pokal', 'italy-coppa-italia',
  'england-championship', 'spain-la-liga-2', 'italy-serie-b', 'germany-2-bundesliga', 'england-fa-cup', 'england-efl-cup',
  'portugal-primeira-liga', 'netherlands-eredivisie', 'belgium-first-division-a', 'turkey-super-lig', 'scottish-premiership',
  'austria-bundesliga', 'switzerland-super-league', 'greece-super-league-1', 'denmark-superliga', 'norway-eliteserien',
  'sweden-allsvenskan', 'poland-ekstraklasa', 'mexico-liga-mx', 'usa-mls',
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const txt = (s) => String(s || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
const span = (row, cls) => { const m = row.match(new RegExp(`<span class="${cls}[^"]*">([\\s\\S]*?)</span>`)); return m ? txt(m[1]) : ''; };

function parse(html) {
  const teams = {};
  // cada equipo: <h3 class="injuries-title" ...><a ...>Equipo</a></h3> y sus filas hasta el siguiente equipo
  const parts = html.split(/<h3 class="injuries-title"/).slice(1);
  for (const p of parts) {
    const team = txt((p.match(/>([\s\S]*?)<\/h3>/) || [])[1]);
    if (!team) continue;
    const rows = p.split('<div class="inj-container">').slice(1);
    const list = [];
    for (const r of rows) {
      const name = span(r, 'inj-player');
      if (!name || name === 'Name') continue;
      const cls = (r.match(/<span class="inj-type ([a-z-]*)"/) || [])[1] || '';
      const reason = span(r, 'inj-info');
      const type = /redcard|yellow|susp/.test(cls) || /card|suspen/i.test(reason) ? 'susp' : /question/.test(cls) ? 'doubtful' : 'missing';
      const ret = (span(r, 'inj-return h-sm').match(/\d{4}-\d{2}-\d{2}/) || [])[0] || null;
      const gp = +span(r, 'inj-game h-sm') || 0;
      list.push({ name, pos: span(r, 'inj-position h-sm') || null, type, reason, ret, gp });
    }
    teams[team] = list;
  }
  const upd = txt((html.match(/Last Updated:([^<]*)/) || [])[1]);
  return { teams, upd };
}

const out = { at: Date.now(), src: 'sportsgambler', leagues: {}, teams: {} };
let ok = 0;
for (const slug of PAGES) {
  try {
    const r = await fetch(BASE + slug + '/', { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; altoq-bajas/1.0)', 'Accept-Language': 'en' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const { teams, upd } = parse(await r.text());
    const n = Object.keys(teams).length;
    if (!n) throw new Error('sin equipos (¿cambió la página?)');
    out.leagues[slug] = upd || 'ok';
    // un equipo sale en su liga y en las copas: se juntan sin repetir jugadores (gana el dato con fecha)
    for (const [t, list] of Object.entries(teams)) {
      const cur = (out.teams[t] ||= []);
      for (const x of list) {
        const i = cur.findIndex((y) => y.name === x.name);
        if (i < 0) cur.push(x); else if (!cur[i].ret && x.ret) cur[i] = x;
      }
    }
    ok++;
    console.log(slug, n, 'equipos', upd);
  } catch (e) {
    out.leagues[slug] = 'error: ' + e.message;
    console.error(slug, e.message);
  }
  await sleep(1500);
}
mkdirSync(OUT, { recursive: true });
if (ok === 0) { console.error('Ninguna página respondió'); process.exit(1); }
writeFileSync(`${OUT}/injuries.json`, JSON.stringify(out));
console.log('Listo:', ok, '/', PAGES.length, 'páginas,', Object.keys(out.teams).length, 'equipos,', Object.values(out.teams).reduce((s, l) => s + l.length, 0), 'bajas');
// los archivos por día del sistema anterior (API-Football) ya no se usan
for (const n of readdirSync(OUT)) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(n)) unlinkSync(`${OUT}/${n}`);
