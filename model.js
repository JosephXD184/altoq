// ALTOQ · modelos propios (NBA v2.5, NFL, Fútbol v4). Todo se calcula en el navegador con datos de ESPN.
// Las cuotas NUNCA entran al ajuste: solo se usan después para comparar.

const BASE = (p) => `https://site.api.espn.com/apis/site/v2/sports/${p}`;
const STAND = (p, season) => `https://site.api.espn.com/apis/v2/sports/${p}/standings${season ? '?season=' + season : ''}`;
const getJ = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
const cache = new Map();
function memo(key, ms, fn) {
  const c = cache.get(key);
  if (c && Date.now() - c.t < ms) return c.p;
  const p = fn(); cache.set(key, { t: Date.now(), p }); p.catch(() => cache.delete(key)); return p;
}
const N = 50000;
const DAY = 864e5;

// ---------- utilidades numéricas ----------
function randn() { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function gamma(k) { // Marsaglia–Tsang, escala 1
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) { let x, v; do { x = randn(); v = 1 + c * x; } while (v <= 0); v = v * v * v; const u = Math.random(); if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v; }
}
function poisson(l) { const L = Math.exp(-l); let k = 0, p = 1; do { k++; p *= Math.random(); } while (p > L); return k - 1; }
function solve(A, b) { // Gauss con pivoteo parcial
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let m = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[m][i])) m = r;
    [A[i], A[m]] = [A[m], A[i]]; [b[i], b[m]] = [b[m], b[i]];
    const piv = A[i][i] || 1e-12;
    for (let r = i + 1; r < n; r++) { const f = A[r][i] / piv; if (!f) continue; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / (A[i][i] || 1e-12); }
  return x;
}
// Ridge ponderada. obs: [{y, w, x: {idx: val}}]; prior: {idx: [lambda, valorPrevio]}
function ridge(nParams, obs, prior) {
  const A = Array.from({ length: nParams }, () => new Array(nParams).fill(0)), b = new Array(nParams).fill(0);
  for (const o of obs) {
    const ks = Object.keys(o.x).map(Number);
    for (const i of ks) { b[i] += o.w * o.x[i] * o.y; for (const j of ks) A[i][j] += o.w * o.x[i] * o.x[j]; }
  }
  for (const [i, [lam, v0]] of Object.entries(prior)) { A[i][i] += lam; b[i] += lam * v0; }
  return solve(A, b);
}
const capP = (p, hi) => Math.min(hi, Math.max(1 - hi, p));
const noVig = (prices) => { const inv = prices.map((p) => (p ? 1 / p : 0)); const s = inv.reduce((a, b) => a + b, 0); return s ? inv.map((x) => x / s) : prices.map(() => null); };
const half = (x) => Math.floor(x) + 0.5;

// ---------- datos de la liga ----------
async function leagueTeams(path, season) {
  const j = await getJ(STAND(path, season));
  const out = [];
  for (const ch of j?.children || []) for (const e of ch.standings?.entries || []) {
    const st = Object.fromEntries((e.stats || []).map((s) => [s.name, s.value]));
    out.push({ id: String(e.team.id), abbr: e.team.abbreviation, gp: st.gamesPlayed ?? ((st.wins || 0) + (st.losses || 0) + (st.ties || 0)), gf: st.pointsFor, ga: st.pointsAgainst });
  }
  return out;
}
const scoreVal = (s) => (s && typeof s === 'object' ? +s.value : +s);
// Todos los partidos jugados de la temporada (sin duplicados), a partir del calendario de cada equipo
async function leagueGames(path, teams) {
  const scheds = await Promise.all(teams.map((t) => getJ(`${BASE(path)}/teams/${t.id}/schedule`)));
  const seen = new Map();
  for (const j of scheds) for (const e of j?.events || []) {
    const c = e.competitions?.[0]; if (!c?.status?.type?.completed || seen.has(e.id)) continue;
    if (e.seasonType && e.seasonType.type && e.seasonType.type !== 2 && !path.startsWith('soccer')) continue; // solo temporada regular
    const h = c.competitors.find((x) => x.homeAway === 'home'), a = c.competitors.find((x) => x.homeAway === 'away');
    const hp = scoreVal(h?.score), ap = scoreVal(a?.score);
    if (!isFinite(hp) || !isFinite(ap)) continue;
    seen.set(e.id, { id: e.id, date: new Date(e.date).getTime(), home: String(h.team?.id || h.id), away: String(a.team?.id || a.id), hp, ap, neutral: !!c.neutralSite });
  }
  return [...seen.values()].sort((x, y) => x.date - y.date);
}

// ---------- NBA v2.5 ----------
async function fitNBA(path) {
  const teams = await leagueTeams(path); const games = await leagueGames(path, teams);
  const idx = Object.fromEntries(teams.map((t, i) => [t.id, i])), n = teams.length;
  const now = Date.now(), P = 2 * n + 3, HCA = 2 * n + 1, B2B = 2 * n + 2;
  const lastPlayed = {}; const obs = [];
  for (const g of games) {
    if (idx[g.home] == null || idx[g.away] == null) continue;
    const awayB2B = lastPlayed[g.away] != null && g.date - lastPlayed[g.away] < 30 * 36e5;
    lastPlayed[g.home] = g.date; lastPlayed[g.away] = g.date;
    const w = Math.pow(0.5, (now - g.date) / DAY / 10);
    let hp = g.hp, ap = g.ap; const m = hp - ap, t = hp + ap;
    if (Math.abs(m) > 20) { const mm = Math.sign(m) * 20; hp = (t + mm) / 2; ap = (t - mm) / 2; }
    const h = idx[g.home], a = idx[g.away];
    obs.push({ y: hp, w, x: { 0: 1, [1 + h]: 1, [1 + n + a]: -1, [HCA]: 1 } });
    obs.push({ y: ap, w, x: { 0: 1, [1 + a]: 1, [1 + n + h]: -1, ...(awayB2B ? { [B2B]: -1 } : {}) } });
  }
  const prior = { [HCA]: [1, 2.5], [B2B]: [1, 1.5] };
  for (let i = 1; i <= 2 * n; i++) prior[i] = [1, 0];
  const beta = ridge(P, obs, prior);
  // DE del total: residuo real de los totales con el modelo ajustado (la guía no fija este valor)
  let se = 0, k = 0;
  for (const g of games) { const h = idx[g.home], a = idx[g.away]; if (h == null || a == null) continue; const pt = 2 * beta[0] + beta[1 + h] - beta[1 + n + a] + beta[1 + a] - beta[1 + n + h] + beta[HCA]; se += (g.hp + g.ap - pt) ** 2; k++; }
  const recent = games.filter((g) => now - g.date < 10 * DAY);
  const leagueTot10 = recent.length ? recent.reduce((s, g) => s + g.hp + g.ap, 0) / recent.length : null;
  return { kind: 'nba', teams, games, idx, n, beta, HCA, B2B, totalSD: k > 5 ? Math.sqrt(se / k) : 15, leagueTot10, lastPlayed, nGames: games.length };
}
const NBA_PNOPLAY = { Out: 1, Suspension: 1, Doubtful: 0.75, Questionable: 0.5, 'Day-To-Day': 0.5, Probable: 0.1 };
async function nbaInjuryPenalty(path, M, teamId, injuries) {
  let hard = 0, soft = 0; const notes = [];
  const teamGames = M.games.filter((g) => g.home === teamId || g.away === teamId);
  const wsum = teamGames.reduce((s, g) => s + Math.pow(0.5, (Date.now() - g.date) / DAY / 10), 0) || 1;
  for (const x of injuries) {
    const pNo = NBA_PNOPLAY[x.status]; const id = x.athlete?.id; if (pNo == null || !id) continue;
    const gl = await memo('glog' + id, 6e5, () => getJ(`https://site.web.api.espn.com/apis/common/v3/sports/${path}/athletes/${id}/gamelog`));
    const st = (gl?.seasonTypes || []).find((s) => /regular/i.test(s.displayName));
    const pi = (gl?.names || []).indexOf('points'), mi = (gl?.names || []).indexOf('minutes');
    const played = [];
    for (const c of st?.categories || []) if (c.type === 'event') for (const e of c.events || []) if (+e.stats[mi] > 0) played.push({ pts: +e.stats[pi] || 0, date: new Date(gl.events?.[e.eventId]?.gameDate).getTime() });
    const ppg = played.length ? played.reduce((s, g) => s + g.pts, 0) / played.length : 0;
    const tier = Math.max(0, Math.min(6, 0.2 * ppg - 1));
    const missedW = teamGames.filter((g) => !played.some((p) => Math.abs(p.date - g.date) < DAY)).reduce((s, g) => s + Math.pow(0.5, (Date.now() - g.date) / DAY / 10), 0);
    const frac = Math.min(1, missedW / wsum);
    const pen = tier * pNo * (1 - frac);
    if (x.status === 'Out' || x.status === 'Suspension') hard += pen; else soft += pen;
    if (pen > 0.05) notes.push(`${x.athlete.displayName} (${x.status}) −${pen.toFixed(1)} · tier ${tier.toFixed(1)}, ya fuera ${Math.round(frac * 100)}% de la ventana`);
  }
  return { hard, soft, notes };
}
function simNormal(mean, sd, fn) { let c = 0; for (let i = 0; i < N; i++) if (fn(mean + sd * randn())) c++; return c / N; }
async function predictNBA(M, ev, ctx) {
  const h = M.idx[ev.home_id], a = M.idx[ev.away_id]; if (h == null || a == null) return null;
  const n = M.n, b = M.beta;
  let homePts = b[0] + b[1 + h] - b[1 + n + a] + b[M.HCA];
  let awayPts = b[0] + b[1 + a] - b[1 + n + h];
  const start = new Date(ev.commence_time).getTime();
  const awayB2B = M.lastPlayed[ev.away_id] != null && start - M.lastPlayed[ev.away_id] < 30 * 36e5 && start > M.lastPlayed[ev.away_id];
  const injH = await nbaInjuryPenalty(ev.path, M, ev.home_id, ctx.injuries(ev.home_id));
  const injA = await nbaInjuryPenalty(ev.path, M, ev.away_id, ctx.injuries(ev.away_id));
  const b2bPen = awayB2B ? b[M.B2B] : 0;
  const penH = injH.hard + Math.min(4, injH.soft), penA = injA.hard + Math.min(4, injA.soft + b2bPen);
  homePts -= penH; awayPts -= penA;
  const margin = homePts - awayPts;
  const modelTotal = homePts + awayPts;
  const total = M.leagueTot10 ? 0.5 * modelTotal + 0.5 * M.leagueTot10 : modelTotal;
  const SD = 15.08;
  const pHome = capP(simNormal(margin, SD, (x) => x > 0), 0.94);
  const lines = ctx.lines;
  const out = {
    model: 'NBA v2.5', pHome, pAway: 1 - pHome, pDraw: null, margin, total, homePts, awayPts,
    sd: SD, totalSD: M.totalSD,
    context: [...(awayB2B ? [`Visitante en back-to-back (−${b2bPen.toFixed(1)} pts, cuenta en el tope de 4)`] : []), ...injH.notes.map((s) => ev.home_abbr + ': ' + s), ...injA.notes.map((s) => ev.away_abbr + ': ' + s)],
    nGames: M.nGames,
  };
  out.fairSpread = -balancedLine(margin, SD);
  // Desglose para explicar el porcentaje
  const tg = (id) => M.games.filter((g) => g.home === id || g.away === id);
  out.why = {
    kind: 'nba', netHome: b[1 + h] + b[1 + n + h], netAway: b[1 + a] + b[1 + n + a], hca: b[M.HCA],
    attHome: b[1 + h], defHome: b[1 + n + h], attAway: b[1 + a], defAway: b[1 + n + a],
    penH, penA, b2b: awayB2B ? b2bPen : 0, injNotesH: injH.notes, injNotesA: injA.notes,
    modelTotal, leagueTot10: M.leagueTot10, sd: SD, gpHome: tg(ev.home_id).length, gpAway: tg(ev.away_id).length,
  };
  if (lines.spreadHome != null) out.pCoverHome = simNormal(margin, SD, (x) => x + lines.spreadHome > 0);
  if (lines.total != null) out.pOver = simNormal(total, M.totalSD, (x) => x > lines.total);
  out.fairTotal = balancedLine(total, M.totalSD);
  return finishUS(out, lines, 'nba');
}
// Línea de medio punto donde cada lado está más cerca de 50% (Normal)
function balancedLine(mean, sd) {
  const c = [half(mean - 1), half(mean), half(mean) - 1].sort((x, y) => Math.abs(x - mean) - Math.abs(y - mean));
  return c[0];
}

// ---------- NFL ----------
async function fitNFL(path) {
  const teams = await leagueTeams(path); const games = await leagueGames(path, teams);
  const idx = Object.fromEntries(teams.map((t, i) => [t.id, i])), n = teams.length, P = 2 * n + 1;
  const now = Date.now(), HFA = 1.5;
  const mk = (weightFn) => {
    const obs = [];
    for (const g of games) {
      const h = idx[g.home], a = idx[g.away]; if (h == null || a == null) continue;
      const hf = g.neutral ? 0 : HFA / 2, w = weightFn(g);
      obs.push({ y: g.hp - hf, w, x: { 0: 1, [1 + h]: 1, [1 + n + a]: -1 } });
      obs.push({ y: g.ap + hf, w, x: { 0: 1, [1 + a]: 1, [1 + n + h]: -1 } });
    }
    return obs;
  };
  const pr = (lam) => { const p = {}; for (let i = 1; i <= 2 * n; i++) p[i] = [lam, 0]; return p; };
  const betaM = ridge(P, mk(() => 1), pr(1));
  const betaT = ridge(P, mk((g) => Math.pow(0.9, (now - g.date) / (7 * DAY))), pr(16));
  const gp = {}; for (const g of games) { gp[g.home] = (gp[g.home] || 0) + 1; gp[g.away] = (gp[g.away] || 0) + 1; }
  return { kind: 'nfl', teams, games, idx, n, betaM, betaT, HFA, gp, nGames: games.length };
}
function nflInjuryPenalty(injuries, leaders) {
  let pen = 0; const notes = [];
  for (const x of injuries) {
    const mult = x.status === 'Out' ? 1 : x.status === 'Doubtful' ? 0.5 : 0; if (!mult) continue;
    const id = String(x.athlete?.id), pos = x.athlete?.position?.abbreviation;
    let v = 0, why = '';
    if (pos === 'QB' && leaders.pass === id) { v = 2.0; why = 'QB titular (tier "bueno" por defecto; élite/medio N/D)'; }
    else if ((pos === 'WR' || pos === 'TE') && leaders.rec === id) { v = 0.75; why = pos + '1'; }
    else if (pos === 'RB' && leaders.rush === id) { v = 0.75; why = 'RB1'; }
    if (v) { pen += v * mult; notes.push(`${x.athlete.displayName} (${x.status}) −${(v * mult).toFixed(2)} · ${why}${mult < 1 ? ' · DUDOSA 50%' : ''}`); }
  }
  return { pen, notes };
}
async function predictNFL(M, ev, ctx) {
  const h = M.idx[ev.home_id], a = M.idx[ev.away_id]; if (h == null || a == null) return null;
  const n = M.n, hf = ev.neutral ? 0 : M.HFA / 2;
  const pts = (b) => [b[0] + b[1 + h] - b[1 + n + a] + hf, b[0] + b[1 + a] - b[1 + n + h] - hf];
  const [mh, ma] = pts(M.betaM), [th, ta] = pts(M.betaT);
  const injH = nflInjuryPenalty(ctx.injuries(ev.home_id), ctx.leaders(ev.home_id));
  const injA = nflInjuryPenalty(ctx.injuries(ev.away_id), ctx.leaders(ev.away_id));
  const margin = mh - ma - injH.pen + injA.pen;
  const total = th + ta - injH.pen - injA.pen;
  const avgGp = ((M.gp[ev.home_id] || 0) + (M.gp[ev.away_id] || 0)) / 2 || 1;
  const sigma = Math.sqrt(13.5 ** 2 + 1000 / avgGp);
  const sim = simDrives((total + margin) / 2, (total - margin) / 2, sigma);
  const lines = ctx.lines;
  const pHome = capP(sim.pHome, 0.92);
  const out = { model: 'NFL ridge', pHome, pAway: 1 - pHome, pDraw: null, margin, total, homePts: (total + margin) / 2, awayPts: (total - margin) / 2, sd: sigma, nGames: M.nGames,
    context: [...injH.notes.map((s) => ev.home_abbr + ': ' + s), ...injA.notes.map((s) => ev.away_abbr + ': ' + s)] };
  out.fairSpread = -sim.line(sim.margins, margin); out.fairTotal = sim.line(sim.totals, total);
  const bm = M.betaM;
  out.why = {
    kind: 'nfl', netHome: bm[1 + h] + bm[1 + n + h], netAway: bm[1 + a] + bm[1 + n + a], hfa: ev.neutral ? 0 : M.HFA,
    penH: injH.pen, penA: injA.pen, injNotesH: injH.notes, injNotesA: injA.notes, sigma, avgGp,
    gpHome: M.gp[ev.home_id] || 0, gpAway: M.gp[ev.away_id] || 0, totalModel: total,
  };
  if (lines.spreadHome != null) out.pCoverHome = sim.margins.filter((m) => m + lines.spreadHome > 0).length / N;
  if (lines.total != null) out.pOver = sim.totals.filter((t) => t > lines.total).length / N;
  return finishUS(out, lines, 'nfl');
}
// Simulación por drives: ~10,6 por equipo; TD 6/7/8, FG 3; prórroga; ruido de rating hasta la σ calibrada
function simDrives(eh, ea, sigma) {
  const TDV = 0.05 * 6 + 0.89 * 7 + 0.06 * 8, FGR = 0.68, D = 10.6;
  const rates = (e) => { const pt = Math.max(0.02, Math.min(0.6, e / (D * (TDV + 3 * FGR)))); return [pt, pt * FGR]; };
  const varTeam = (e) => { const [pt, pf] = rates(e); const m = pt * TDV + pf * 3, m2 = pt * (0.05 * 36 + 0.89 * 49 + 0.06 * 64) + pf * 9; return D * (m2 - m * m); };
  const sr = Math.sqrt(Math.max(0, sigma ** 2 - varTeam(eh) - varTeam(ea)));
  const margins = new Float32Array(N), totals = new Float32Array(N); let wins = 0;
  const td = () => { const u = Math.random(); return u < 0.05 ? 6 : u < 0.94 ? 7 : 8; };
  const play = (e) => { const [pt, pf] = rates(e); const nd = Math.random() < 0.6 ? 11 : 10; let s = 0; for (let d = 0; d < nd; d++) { const u = Math.random(); if (u < pt) s += td(); else if (u < pt + pf) s += 3; } return s; };
  for (let i = 0; i < N; i++) {
    const z = sr * randn();
    let hs = play(Math.max(1, eh + z / 2)), as = play(Math.max(1, ea - z / 2));
    if (hs === as) { const [ph] = rates(eh), [pa] = rates(ea); if (Math.random() < ph / (ph + pa)) hs += 3; else as += 3; }
    margins[i] = hs - as; totals[i] = hs + as; if (hs > as) wins++;
  }
  const line = (arr, mean) => { const cands = [half(mean - 1), half(mean), half(mean + 1) - 1, half(mean) - 1]; let best = cands[0], bd = 9; for (const c of cands) { let k = 0; for (let i = 0; i < N; i += 5) if (arr[i] > c) k++; const d = Math.abs(k / (N / 5) - 0.5); if (d < bd) { bd = d; best = c; } } return best; };
  return { pHome: wins / N, margins: Array.from(margins), totals: Array.from(totals), line };
}

// Comparación con el mercado y veredicto (NBA/NFL)
function finishUS(out, lines, kind) {
  const fair = (p) => (p ? 1 / p : null);
  out.fairHome = fair(out.pHome); out.fairAway = fair(out.pAway);
  if (lines.mlHome && lines.mlAway) {
    const [mh, ma] = noVig([lines.mlHome, lines.mlAway]);
    out.mktHome = mh; out.mktAway = ma; out.ppHome = (out.pHome - mh) * 100;
    out.evHome = out.pHome * lines.mlHome - 1; out.evAway = out.pAway * lines.mlAway - 1;
  }
  const picks = [];
  if (out.ppHome == null && lines.spreadHome == null && lines.total == null) { out.verdict = 'N/D'; out.verdictWhy = 'La casa no publica líneas para este partido'; out.picks = []; return out; }
  if (out.ppHome != null && Math.abs(out.ppHome) > 10) { out.verdict = 'Revisar'; out.verdictWhy = `El modelo se separa ${Math.abs(out.ppHome).toFixed(1)} pp del mercado (>10 pp): no hay pick`; out.picks = []; return out; }
  if (kind === 'nba') {
    if (lines.spreadHome != null && Math.abs(out.margin - -lines.spreadHome) >= 3) {
      const homeSide = out.margin > -lines.spreadHome;
      picks.push({ market: 'spreads', side: homeSide ? 'home' : 'away', p: homeSide ? out.pCoverHome : 1 - out.pCoverHome, why: `margen modelo ${out.margin.toFixed(1)} vs línea ${-lines.spreadHome}` });
    }
    if (lines.total != null && Math.abs(out.total - lines.total) >= 8) {
      const over = out.total > lines.total;
      picks.push({ market: 'totals', side: over ? 'Over' : 'Under', p: over ? out.pOver : 1 - out.pOver, why: `total modelo ${out.total.toFixed(1)} vs ${lines.total}` });
    }
  } else { // NFL: solo es apostable una cuota que supere la cuota justa
    if (lines.mlHome && out.pHome * lines.mlHome > 1) picks.push({ market: 'h2h', side: 'home', p: out.pHome, price: lines.mlHome });
    if (lines.mlAway && out.pAway * lines.mlAway > 1) picks.push({ market: 'h2h', side: 'away', p: out.pAway, price: lines.mlAway });
    if (out.pCoverHome != null) {
      if (lines.spreadHomePrice && out.pCoverHome * lines.spreadHomePrice > 1) picks.push({ market: 'spreads', side: 'home', p: out.pCoverHome, price: lines.spreadHomePrice });
      if (lines.spreadAwayPrice && (1 - out.pCoverHome) * lines.spreadAwayPrice > 1) picks.push({ market: 'spreads', side: 'away', p: 1 - out.pCoverHome, price: lines.spreadAwayPrice });
    }
    if (out.pOver != null) {
      if (lines.overPrice && out.pOver * lines.overPrice > 1) picks.push({ market: 'totals', side: 'Over', p: out.pOver, price: lines.overPrice });
      if (lines.underPrice && (1 - out.pOver) * lines.underPrice > 1) picks.push({ market: 'totals', side: 'Under', p: 1 - out.pOver, price: lines.underPrice });
    }
  }
  out.picks = picks;
  out.verdict = picks.length ? 'Ventaja' : 'No apostar';
  out.verdictWhy = picks.length ? '' : kind === 'nba' ? 'Sin ventaja: hándicap a <3 pts y total a <8 pts de la casa' : 'Ninguna cuota de la casa supera la cuota justa del modelo';
  return out;
}

// ---------- Fútbol v4 ----------
const SOCCER_OK = ['soccer/eng.1', 'soccer/esp.1', 'soccer/ita.1', 'soccer/ger.1', 'soccer/fra.1', 'soccer/bra.1', 'soccer/arg.1'];
// Ataque/defensa de cada equipo frente a la media de su liga (temporada actual + 15 partidos "ficticios" de la anterior)
function soccerRatings(teams, prev) {
  const prevAvg = prev.reduce((s, t) => s + (t.gf || 0), 0) / Math.max(1, prev.reduce((s, t) => s + (t.gp || 0), 0));
  const prevMap = Object.fromEntries(prev.map((t) => [t.id, t]));
  const gpTot = teams.reduce((s, t) => s + (t.gp || 0), 0);
  const media = teams.reduce((s, t) => s + (t.gf || 0), 0) / Math.max(1, gpTot) || prevAvg || 1.35;
  const K = 15, Pp = 0.8, R = {};
  for (const t of teams) {
    const p = prevMap[t.id];
    let attPrev, defPrev, promoted = false;
    if (p && p.gp && prevAvg) { attPrev = 1 + Pp * ((p.gf / p.gp) / prevAvg - 1); defPrev = 1 + Pp * ((p.ga / p.gp) / prevAvg - 1); }
    else { attPrev = 0.88; defPrev = 1.12; promoted = true; }
    const gp = t.gp || 0;
    R[t.id] = { att: ((t.gf || 0) + K * media * attPrev) / (gp + K) / media, def: ((t.ga || 0) + K * media * defPrev) / (gp + K) / media, promoted, gp };
  }
  return { R, media };
}
// Versión ligera (solo tablas de posiciones): la usan las copas para tener el rating de cada liga de origen
const leagueLight = (path) => memo('light' + path, 36e5, async () => {
  const teams = await leagueTeams(path); if (!teams.length) return null;
  const season = (await getJ(`${BASE(path)}/scoreboard`))?.leagues?.[0]?.season?.year;
  const prev = season ? await leagueTeams(path, season - 1) : [];
  return soccerRatings(teams, prev);
});
// Liga de origen del equipo (API "core" de ESPN: la de equipos de site.api no permite CORS)
const teamLeague = (path, id) => memo('tl' + id, 864e5, async () => {
  const j = await getJ(`https://sports.core.api.espn.com/v2/sports/soccer/leagues/${path.split('/')[1]}/teams/${id}`);
  return j?.defaultLeague?.$ref?.match(/leagues\/([^/?]+)/)?.[1] || null;
});
// Fuerza relativa de cada liga (goles que vale un equipo medio de esa liga frente a uno medio de la Premier),
// calibrada a grandes rasgos con el coeficiente UEFA
export const LEAGUE_STR = {
  'eng.1': 1, 'esp.1': 0.95, 'ita.1': 0.92, 'ger.1': 0.92, 'fra.1': 0.85, 'por.1': 0.76, 'ned.1': 0.75, 'bel.1': 0.7,
  'tur.1': 0.68, 'cze.1': 0.63, 'gre.1': 0.63, 'aut.1': 0.62, 'sui.1': 0.62, 'sco.1': 0.6, 'den.1': 0.6, 'nor.1': 0.58,
  'pol.1': 0.57, 'isr.1': 0.55, 'cro.1': 0.56, 'srb.1': 0.56, 'ukr.1': 0.56, 'swe.1': 0.55, 'cyp.1': 0.54, 'rus.1': 0.58,
  'hun.1': 0.52, 'rou.1': 0.52, 'bul.1': 0.5, 'slo.1': 0.5, 'svk.1': 0.5, 'aze.1': 0.5, 'kaz.1': 0.48,
  'eng.2': 0.72, 'esp.2': 0.62, 'ita.2': 0.6, 'ger.2': 0.66, 'fra.2': 0.58,
  // Sudamérica (Libertadores): en un cruce entre dos ligas solo importa la proporción entre ambas
  'bra.1': 0.72, 'arg.1': 0.66, 'col.1': 0.56, 'uru.1': 0.54, 'ecu.1': 0.55, 'par.1': 0.52, 'chi.1': 0.52,
  'per.1': 0.47, 'bol.1': 0.45, 'ven.1': 0.43, 'mex.1': 0.64, 'usa.1': 0.6,
};
const CUP_STR_DEFAULT = 0.5, CUP_SELF_STR = 0.8; // 0,8 = nivel medio de un equipo de copa frente a la Premier
// Parámetros del modelo de copas (exportados para poder recalibrarlos con partidos ya jugados)
// goals = ajuste de goles en fase de grupos/liga · goalsKO = en eliminatorias · blend = peso del rating en esta copa
export const CUP = {
  uefa: { home: 1.12, away: 0.9, shrink: 0.85, blend: 0, goals: 1, goalsKO: 1, koFlat: 1 },
  // Libertadores: calibrado con los 154 partidos jugados de 2026 (log-loss 1,069 → ~1,01). Las eliminatorias son
  // cerradas (1,8 goles y 36 % de empates por partido), así que se bajan los goles y se acerca a los dos equipos.
  conmebol: { home: 1.12, away: 0.9, shrink: 0.55, blend: 0.5, goals: 0.95, goalsKO: 0.7, koFlat: 0.4 },
};
const isKO = (ev) => !!ev.stage && !/group|league/.test(ev.stage);
async function fitCup(path) { return { kind: 'cup', path, nGames: 0 }; }
async function predictCup(M, ev, ctx) {
  const P = CUP[/conmebol/.test(ev.path) ? 'conmebol' : 'uefa'];
  const CUP_HOME = P.home, CUP_AWAY = P.away, CUP_SHRINK = P.shrink;
  const side = async (id) => {
    const slug = await teamLeague(ev.path, id);
    if (slug && !/uefa|fifa|conmebol/.test(slug)) {
      const L = await leagueLight('soccer/' + slug); const r = L?.R[String(id)];
      if (r) return { slug, media: L.media, r, S: LEAGUE_STR[slug] ?? CUP_STR_DEFAULT };
    }
    // ESPN no tiene su liga (p. ej. Azerbaiyán): rating con sus partidos en esta copa y la anterior
    const C = await leagueLight(ev.path); const r = C?.R[String(id)]; if (!r) return null;
    return { slug: 'copa', media: C.media, r, S: CUP_SELF_STR, self: true };
  };
  const [h, a] = await Promise.all([side(ev.home_id), side(ev.away_id)]);
  if (!h || !a) return null;
  const media = (h.media + a.media) / 2;
  const hf = ev.neutral ? 1 : CUP_HOME, af = ev.neutral ? 1 : CUP_AWAY;
  // ataque efectivo = ataque en su liga × fuerza de la liga; defensa efectiva = defensa en su liga ÷ fuerza
  // (recortado ^0,85: dominar tu liga exagera tu nivel frente a rivales de otras ligas)
  const sh = (x) => Math.pow(x, CUP_SHRINK);
  const rh = { att: sh(h.r.att) * h.S, def: sh(h.r.def) / h.S, gp: h.r.gp, promoted: h.r.promoted };
  const ra = { att: sh(a.r.att) * a.S, def: sh(a.r.def) / a.S, gp: a.r.gp, promoted: a.r.promoted };
  const ab = absences(ctx);
  let lh = media * hf * rh.att * ra.def * ab.h.att * ab.a.def, la = media * af * ra.att * rh.def * ab.a.att * ab.h.def;
  // Mezcla con lo que cada equipo hizo en esta misma copa (contra rivales de otras ligas)
  let cupOnly = null;
  if (P.blend > 0) {
    const C = await leagueLight(ev.path), ch = C?.R[String(ev.home_id)], ca = C?.R[String(ev.away_id)];
    if (ch && ca) {
      const lhC = C.media * hf * ch.att * ca.def, laC = C.media * af * ca.att * ch.def;
      cupOnly = { lh: lhC, la: laC };
      lh = Math.pow(lh, 1 - P.blend) * Math.pow(lhC, P.blend); la = Math.pow(la, 1 - P.blend) * Math.pow(laC, P.blend);
    }
  }
  const gf = isKO(ev) ? P.goalsKO : P.goals;
  lh *= gf; la *= gf;
  // En eliminatorias los partidos son más cerrados: se acerca la proporción entre ambos (misma media geométrica)
  if (isKO(ev) && P.koFlat !== 1) { const g = Math.sqrt(lh * la), q = Math.pow(lh / la, P.koFlat / 2); lh = g * q; la = g / q; }
  const live = liveOf(ev);
  const s = simSoccer(lh, la, live?.minute ?? null, live?.sh, live?.sa);
  const why = { kind: 'soccer', cup: { h: { ...h, raw: h.r }, a: { ...a, raw: a.r }, media, hf, af, cupOnly, blend: cupOnly ? P.blend : 0, goals: gf, ko: isKO(ev), shrink: P.shrink, koFlat: P.koFlat }, homeAvg: media * hf, awayAvg: media * af, media, rh, ra, live, abs: ab };
  const src = (x, ab) => (x.self ? `${ab}: ESPN no tiene su liga → rating con sus partidos en la copa` : `${ab} viene de ${x.slug.toUpperCase()} (fuerza ${x.S.toFixed(2)})`);
  return soccerFinish(ev, ctx, s, lh, la, why, [`Copa: ${src(h, ev.home_abbr)} · ${src(a, ev.away_abbr)}`, ...ab.notes(ev)], 0);
}
async function fitSoccer(path) {
  const teams = await leagueTeams(path);
  const games = await leagueGames(path, teams);
  // Temporada anterior: nivel final de cada equipo (para el rating previo)
  const season = (await getJ(`${BASE(path)}/scoreboard`))?.leagues?.[0]?.season?.year;
  const prev = season ? await leagueTeams(path, season - 1) : [];
  const prevAvg = prev.reduce((s, t) => s + (t.gf || 0), 0) / Math.max(1, prev.reduce((s, t) => s + (t.gp || 0), 0));
  const prevMap = Object.fromEntries(prev.map((t) => [t.id, t]));
  const gpTot = teams.reduce((s, t) => s + (t.gp || 0), 0);
  const media = teams.reduce((s, t) => s + (t.gf || 0), 0) / Math.max(1, gpTot);
  const homeAvg = games.length ? games.reduce((s, g) => s + g.hp, 0) / games.length : media * 1.1;
  const awayAvg = games.length ? games.reduce((s, g) => s + g.ap, 0) / games.length : media * 0.9;
  const K = 15, Pp = 0.8;
  const R = {};
  for (const t of teams) {
    const p = prevMap[t.id];
    let attPrev, defPrev, promoted = false;
    if (p && p.gp && prevAvg) { attPrev = 1 + Pp * ((p.gf / p.gp) / prevAvg - 1); defPrev = 1 + Pp * ((p.ga / p.gp) / prevAvg - 1); }
    else { attPrev = 0.88; defPrev = 1.12; promoted = true; }
    const gp = t.gp || 0;
    R[t.id] = { att: ((t.gf || 0) + K * media * attPrev) / (gp + K) / media, def: ((t.ga || 0) + K * media * defPrev) / (gp + K) / media, promoted, gp };
  }
  return { kind: 'soccer', R, media, homeAvg, awayAvg, nGames: games.length, hasPrev: prev.length > 0, games, teams };
}
function simSoccer(lh, la, minute, scoreH, scoreA) {
  const rem = minute != null ? Math.max(0, (90 - minute) / 90) : 1;
  let H = 0, D = 0, A = 0, O25 = 0, BTTS = 0; const scores = {}; const diffs = new Int16Array(N);
  for (let i = 0; i < N; i++) {
    const gh = (scoreH || 0) + poisson(lh * rem * gamma(100) / 100), ga = (scoreA || 0) + poisson(la * rem * gamma(100) / 100);
    if (gh > ga) H++; else if (gh === ga) D++; else A++;
    if (gh + ga > 2.5) O25++; if (gh > 0 && ga > 0) BTTS++;
    const k = gh + '-' + ga; scores[k] = (scores[k] || 0) + 1; diffs[i] = gh - ga;
  }
  let pH = H / N, pD = D / N, pA = A / N;
  // Tope de favorito 85%: el exceso se reparte entre empate y rival en proporción
  const cap = (fav, o1, o2) => { if (fav <= 0.85) return [fav, o1, o2]; const ex = fav - 0.85, s = o1 + o2 || 1; return [0.85, o1 + ex * o1 / s, o2 + ex * o2 / s]; };
  // (solo antes del partido: en vivo, con marcador y minuto, un 4-1 al 80' sí puede pasar del 85 %)
  if (minute == null) { if (pH > 0.85) [pH, pD, pA] = cap(pH, pD, pA); else if (pA > 0.85) [pA, pD, pH] = cap(pA, pD, pH); }
  const top = Object.entries(scores).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([s, c]) => [s, c / N]);
  // Hándicap asiático equilibrado de medio gol (local)
  let best = null;
  for (let l = -3.5; l <= 3.5; l += 1) { let c = 0; for (let i = 0; i < N; i++) if (diffs[i] + l > 0) c++; const p = c / N; if (!best || Math.abs(p - 0.5) < Math.abs(best.p - 0.5)) best = { line: l, p }; }
  // Distribución completa de marcadores: permite calcular cualquier línea de hándicap o goles
  const dist = Object.fromEntries(Object.entries(scores).map(([s, c]) => [s, c / N]));
  return { pHome: pH, pDraw: pD, pAway: pA, pOver25: O25 / N, pBTTS: BTTS / N, top, ah: best, dist };
}
async function predictSoccer(M, ev, ctx) {
  const rh = M.R[ev.home_id], ra = M.R[ev.away_id]; if (!rh || !ra) return null;
  // goles medios del local/visitante en la liga × 1,04 × ataque propio × defensa rival
  const ab = absences(ctx);
  const lhAdj = M.homeAvg * 1.04 * rh.att * ra.def * ab.h.att * ab.a.def;
  const la = M.awayAvg * 1.04 * ra.att * rh.def * ab.a.att * ab.h.def;
  const live = liveOf(ev);
  const s = simSoccer(lhAdj, la, live?.minute ?? null, live?.sh, live?.sa);
  const why = { kind: 'soccer', homeAvg: M.homeAvg, awayAvg: M.awayAvg, media: M.media, rh, ra, live, abs: ab };
  return soccerFinish(ev, ctx, s, lhAdj, la, why, ab.notes(ev), M.nGames);
}
// Bajas (Sofascore, calculadas en app.js): multiplicadores de ataque propio y de goles encajados
function absences(ctx) {
  const one = (s) => ctx.absence?.(s) || null;
  const h = one('home'), a = one('away');
  const def = { att: 1, def: 1, notes: [] };
  return { h: h || def, a: a || def, known: !!(h && a),
    notes: (ev) => (h && a ? [...h.notes.map((x) => ev.home_abbr + ': ' + x), ...a.notes.map((x) => ev.away_abbr + ': ' + x)] : ['Bajas: cargando o no disponibles (se ajusta al abrir el partido)']) };
}
function soccerFinish(ev, ctx, s, lhAdj, la, why, notes, nGames) {
  const { rh, ra, live } = why;
  const out = { model: why.cup ? 'Fútbol v4 · copas' : why.peru ? 'Liga 1 v1' : 'Fútbol v4', why, ...s, xgHome: lhAdj, xgAway: la, nGames, live: !!live,
    context: [...(rh.promoted ? [ev.home_abbr + ': sin temporada anterior en ESPN → tratado como ascendido (0,88/1,12)'] : []), ...(ra.promoted ? [ev.away_abbr + ': sin temporada anterior en ESPN → tratado como ascendido (0,88/1,12)'] : []), ...notes] };
  const lines = ctx.lines; const fair = (p) => (p ? 1 / p : null);
  out.fair = { home: fair(s.pHome), draw: fair(s.pDraw), away: fair(s.pAway), over: fair(s.pOver25), under: fair(1 - s.pOver25), btts: fair(s.pBTTS), noBtts: fair(1 - s.pBTTS) };
  out.minOdds = Object.fromEntries(Object.entries(out.fair).map(([k, v]) => [k, v ? v * 1.1 : null]));
  const picks = [];
  if (lines.mlHome && lines.mlAway && lines.mlDraw) {
    const [mh, md, ma] = noVig([lines.mlHome, lines.mlDraw, lines.mlAway]);
    out.mktHome = mh; out.mktDraw = md; out.mktAway = ma; out.ppHome = (s.pHome - mh) * 100;
    const maxPP = Math.max(Math.abs(s.pHome - mh), Math.abs(s.pDraw - md), Math.abs(s.pAway - ma)) * 100;
    out.maxPP = maxPP;
    if (maxPP > 10) { out.verdict = 'Revisar'; out.verdictWhy = `El modelo se separa ${maxPP.toFixed(1)} pp de la casa (>10 pp) sin baja o contexto verificado: no se apuesta`; out.picks = []; return out; }
    for (const [side, p, price, mo] of [['home', s.pHome, lines.mlHome, out.minOdds.home], ['draw', s.pDraw, lines.mlDraw, out.minOdds.draw], ['away', s.pAway, lines.mlAway, out.minOdds.away]])
      if (price >= mo) picks.push({ market: 'h2h', side, p, price, obvious: p > 0.7 });
  }
  if (lines.total === 2.5 && lines.overPrice && lines.underPrice) {
    if (lines.overPrice >= out.minOdds.over) picks.push({ market: 'totals', side: 'Over', p: s.pOver25, price: lines.overPrice });
    if (lines.underPrice >= out.minOdds.under) picks.push({ market: 'totals', side: 'Under', p: 1 - s.pOver25, price: lines.underPrice, caution: 'Menos de 2,5: tratar con cautela (sesgo conocido)' });
  }
  out.picks = picks.filter((p) => !p.obvious);
  if (!lines.mlHome) { out.verdict = 'N/D'; out.verdictWhy = 'Sin cuota real verificada de la casa'; }
  else { out.verdict = out.picks.length ? 'Ventaja' : 'No apostar'; out.verdictWhy = out.picks.length ? '' : 'La casa no paga la cuota mínima (justa × 1,10) en ningún mercado'; }
  return out;
}

// Marcador y minuto actuales. En la prórroga, el 1X2 ya está decidido con los goles de los 90 minutos
const liveOf = (ev) => {
  if (ev.state !== 'in') return null;
  const minute = parseInt(ev.clock) || null; let sh = +ev.score?.[1] || 0, sa = +ev.score?.[0] || 0;
  if (minute > 90 && ev.goals?.length) { const n = (id) => ev.goals.filter((g) => !g.so && g.team === String(id) && (parseInt(g.min) || 0) <= 90).length; sh = n(ev.home_id); sa = n(ev.away_id); }
  return { minute, sh, sa };
};
// ---------- Copas nacionales (Copa del Rey, DFB-Pokal, Coppa Italia): el mismo modelo para las tres ----------
// Calibrado con los 318 partidos de 2025-26 y 2026-27 con algún equipo de 1.ª o 2.ª (log-loss 1,025 → 0,815; resultado a los 90').
// Fuerza por división frente a la primera: 2.ª 0,65 · 3.ª o menos 0,35 en las primeras rondas y 0,55 después
// (los modestos que siguen vivos son mejores que los eliminados al principio)
const DOM_CUPS = { 'soccer/esp.copa_del_rey': ['esp.1', 'esp.2'], 'soccer/ger.dfb_pokal': ['ger.1', 'ger.2'], 'soccer/ita.coppa_italia': ['ita.1', 'ita.2'] };
export const DOM = { home: 1.2, away: 0.9, media: 1.3, goals: 0.95, S: [1, 0.65], low: 0.35, lowLate: 0.55 };
async function predictDomCup(M, ev, ctx) {
  const [l1, l2] = await Promise.all(DOM_CUPS[ev.path].map((s) => leagueLight('soccer/' + s)));
  if (!l1 || !l2) return null;
  const early = /qualifying|preliminary|first-round/.test(ev.stage || '');
  const side = (id) => {
    for (const [i, L] of [l1, l2].entries()) { const r = L.R[String(id)]; if (r) return { slug: DOM_CUPS[ev.path][i], media: L.media, r, S: DOM.S[i] }; }
    return { slug: '3.ª o inferior', media: DOM.media, r: { att: 1, def: 1, gp: 0 }, S: early ? DOM.low : DOM.lowLate, self: true };
  };
  const h = side(ev.home_id), a = side(ev.away_id), hf = ev.neutral ? 1 : DOM.home, af = ev.neutral ? 1 : DOM.away;
  const rh = { att: h.r.att * h.S, def: h.r.def / h.S, gp: h.r.gp, promoted: h.r.promoted }, ra = { att: a.r.att * a.S, def: a.r.def / a.S, gp: a.r.gp, promoted: a.r.promoted };
  const ab = absences(ctx);
  const lh = Math.min(6, DOM.media * DOM.goals * hf * rh.att * ra.def * ab.h.att * ab.a.def), la = Math.min(6, DOM.media * DOM.goals * af * ra.att * rh.def * ab.a.att * ab.h.def);
  const live = liveOf(ev), s = simSoccer(lh, la, live?.minute ?? null, live?.sh, live?.sa);
  const why = { kind: 'soccer', cup: { dom: true, h: { ...h, raw: h.r }, a: { ...a, raw: a.r }, media: DOM.media, hf, af, cupOnly: null, blend: 0, goals: DOM.goals, ko: true, shrink: 1, koFlat: 1 }, homeAvg: DOM.media * hf, awayAvg: DOM.media * af, media: DOM.media, rh, ra, live, abs: ab };
  const src = (x, t) => `${t}: ${x.self ? x.slug + ' (sin tabla en ESPN)' : x.slug.toUpperCase()} · fuerza ${x.S.toFixed(2)}`;
  return soccerFinish(ev, ctx, s, lh, la, why, [`Copa: ${src(h, ev.home_abbr)} · ${src(a, ev.away_abbr)}. Resultado a los 90 minutos`, ...ab.notes(ev)], 0);
}
// ---------- Liga 1 Perú ----------
// Ataque y defensa con todos los partidos de 2 años (pesan la mitad cada 365 días; 8 partidos "ficticios" a la media).
// Ajustado con 2025 y validado con los 307 de 2026 (que el ajuste no vio): log-loss 1,029 (frecuencias) → 0,988
export const PERU = { hl: 365, K: 8 };
async function fitPeru(path) {
  const y = new Date().getFullYear();
  const pages = await Promise.all([y - 2, y - 1, y].map((yy) => getJ(`${BASE(path)}/scoreboard?dates=${yy}&limit=1000`)));
  const games = [], pend = [], seen = new Set(), now = Date.now();
  for (const e of pages.flatMap((p) => p?.events || [])) {
    if (seen.has(e.id)) continue; seen.add(e.id);
    const c = e.competitions[0], h = c.competitors.find((x) => x.homeAway === 'home'), a = c.competitors.find((x) => x.homeAway === 'away');
    const g = { id: e.id, date: new Date(e.date).getTime(), home: String(h.team.id), away: String(a.team.id), hp: +h.score, ap: +a.score, stage: e.season?.slug || '', hn: h.team.shortDisplayName || h.team.displayName, an: a.team.shortDisplayName || a.team.displayName };
    if (e.status.type.state === 'post') { if (/FULL_TIME|FINAL_PEN/.test(e.status.type.name)) games.push(g); } // sin aplazados
    else if (/semifinal/.test(g.stage)) pend.push({ ...g, aggH: +(h.aggregateScore ?? 0) || 0, aggA: +(a.aggregateScore ?? 0) || 0, leg: c.leg?.value || 1 });
  }
  games.sort((x, z) => x.date - z.date); pend.sort((x, z) => z.leg - x.leg);
  const gs = games.filter((g) => g.date > now - 730 * DAY); if (!gs.length) return null;
  const W = gs.map((g) => Math.pow(0.5, (now - g.date) / DAY / PERU.hl)), sw = W.reduce((s, w) => s + w, 0);
  const mh = gs.reduce((s, g, i) => s + W[i] * g.hp, 0) / sw, ma = gs.reduce((s, g, i) => s + W[i] * g.ap, 0) / sw;
  const R = {}; for (const g of gs) for (const t of [g.home, g.away]) (R[t] ||= { att: 1, def: 1, gp: 0 }).gp++;
  const k = PERU.K * (mh + ma) / 2;
  for (let it = 0; it < 12; it++) {
    const x = {}; for (const t in R) x[t] = { af: 0, ae: 0, df: 0, de: 0 };
    gs.forEach((g, i) => {
      const H = R[g.home], A = R[g.away], w = W[i];
      x[g.home].af += w * g.hp; x[g.home].ae += w * mh * A.def; x[g.away].df += w * g.hp; x[g.away].de += w * mh * H.att;
      x[g.away].af += w * g.ap; x[g.away].ae += w * ma * H.def; x[g.home].df += w * g.ap; x[g.home].de += w * ma * A.att;
    });
    for (const t in R) { R[t].att = (x[t].af + k) / (x[t].ae + k); R[t].def = (x[t].df + k) / (x[t].de + k); }
  }
  return { kind: 'peru', R, mh, ma, games, pend, nGames: gs.length };
}
// Mezcla de simulaciones (rival por definir): cada escenario pesa lo probable que es
function mixSims(list) {
  const o = { pHome: 0, pDraw: 0, pAway: 0, pOver25: 0, pBTTS: 0, dist: {} };
  for (const [w, s] of list) { for (const f of ['pHome', 'pDraw', 'pAway', 'pOver25', 'pBTTS']) o[f] += w * s[f]; for (const [m, p] of Object.entries(s.dist)) o.dist[m] = (o.dist[m] || 0) + w * p; }
  o.top = Object.entries(o.dist).sort((x, y) => y[1] - x[1]).slice(0, 3);
  for (let l = -3.5; l <= 3.5; l += 1) { let p = 0; for (const [m, q] of Object.entries(o.dist)) { const [h, a] = m.split('-').map(Number); if (h - a + l > 0) p += q; } if (!o.ah || Math.abs(p - 0.5) < Math.abs(o.ah.p - 0.5)) o.ah = { line: l, p }; }
  return o;
}
async function predictPeru(M, ev, ctx) {
  if (!M) return null;
  const lam = (hid, aid) => { const H = M.R[hid], A = M.R[aid]; return H && A ? [M.mh * H.att * A.def, M.ma * A.att * H.def] : null; };
  // Final con rival por definir: los dos semifinalistas que quedan, pesados por su probabilidad de pasar
  const opts = (id) => {
    if (M.R[id]) return [[1, id, '']];
    const g = M.pend[0], l = g && lam(g.home, g.away); if (!l) return null;
    const s = simSoccer(l[0], l[1]); let p = 0;
    for (const [m, q] of Object.entries(s.dist)) { const [h, a] = m.split('-').map(Number), d = g.aggH + h - g.aggA - a; p += d > 0 ? q : d === 0 ? q / 2 : 0; } // global igualado: 50/50
    return [[p, g.home, g.hn], [1 - p, g.away, g.an]];
  };
  const oh = opts(String(ev.home_id)), oa = opts(String(ev.away_id)); if (!oh || !oa) return null;
  const ab = absences(ctx), live = liveOf(ev), parts = [];
  for (const [w1, h] of oh) for (const [w2, a] of oa) {
    if (h === a) continue;
    const l = lam(h, a); if (!l) return null;
    const lh = l[0] * ab.h.att * ab.a.def, la = l[1] * ab.a.att * ab.h.def;
    parts.push([w1 * w2, simSoccer(lh, la, live?.minute ?? null, live?.sh, live?.sa), lh, la, h, a]);
  }
  const tw = parts.reduce((s, p) => s + p[0], 0); if (!tw) return null;
  parts.forEach((p) => { p[0] /= tw; });
  const s = parts.length === 1 ? parts[0][1] : mixSims(parts);
  const avg = (f) => parts.reduce((t, p) => t + p[0] * f(p), 0);
  const lh = avg((p) => p[2]), la = avg((p) => p[3]);
  const rOf = (i) => ({ att: avg((p) => M.R[p[i]].att), def: avg((p) => M.R[p[i]].def), gp: Math.round(avg((p) => M.R[p[i]].gp)) });
  const tbd = [...oh, ...oa].filter((o) => o[2]);
  const why = { kind: 'soccer', peru: true, homeAvg: M.mh, awayAvg: M.ma, media: (M.mh + M.ma) / 2, rh: rOf(4), ra: rOf(5), live, abs: ab };
  const notes = [...(tbd.length ? [`Rival por definir: ${tbd.map((o) => `${o[2]} ${Math.round(o[0] * 100)} %`).join(' · ')} de llegar (la probabilidad mezcla los dos escenarios)`] : []), ...ab.notes(ev)];
  return soccerFinish(ev, ctx, s, lh, la, why, notes, M.nGames);
}
// ---------- NBA: cuartos y carrera a X ----------
// Simula el partido posesión a posesión (25 por equipo y cuarto). Calibrado con 1.527 partidos (reparto por cuarto y desviaciones)
// y comprobado con 330 jugada a jugada: carrera a X, modelo → real: 37→34 %, 46→46 %, 55→55 %, 63→62 %
const NBA_Q = { margin: [0.297, 0.295, 0.233, 0.175], total: [0.2542, 0.2508, 0.2544, 0.2406], back: [0, 0.122, 0.075, 0.14], poss: 25 };
export const RACE_Q = [10, 15, 20, 25], RACE_FULL = Array.from({ length: 19 }, (_, i) => 10 + 5 * i);
export function simQuarters(margin, total, n = 16000) {
  const ppp = 0.03 + 0.68 + 0.42, nP = NBA_Q.poss, race = (xs) => Object.fromEntries(xs.map((x) => [x, { home: 0, away: 0, none: 0 }]));
  const out = { n, q: [0, 1, 2, 3].map(() => ({ w: { home: 0, draw: 0, away: 0 }, home: new Int32Array(120), away: new Int32Array(120), all: new Int32Array(240), race: race(RACE_Q) })), race: race(RACE_FULL) };
  for (let i = 0; i < n; i++) {
    const mg = margin + 5.9 * randn(); // incertidumbre del propio modelo (14 de azar del partido → 15,08 en total)
    let H = 0, A = 0, lead = 0, fi = 0, first = Math.random() < 0.5;
    for (let q = 0; q < 4; q++) {
      const m = NBA_Q.margin[q] * mg - NBA_Q.back[q] * lead, t = NBA_Q.total[q] * total, Q = out.q[q];
      const ph = Math.max(0.2, (t + m) / 2 / nP / ppp), pa = Math.max(0.2, (t - m) / 2 / nP / ppp);
      let h = 0, a = 0, qi = 0;
      for (let k = 0; k < nP * 2; k++) {
        const home = (k % 2 === 0) === first, u = Math.random() / (home ? ph : pa);
        const pt = u < 0.03 ? 1 : u < 0.37 ? 2 : u < 0.51 ? 3 : 0; if (!pt) continue;
        if (home) h += pt; else a += pt;
        const v = home ? h : a, V = home ? H + h : A + a, sd = home ? 'home' : 'away';
        while (qi < RACE_Q.length && v >= RACE_Q[qi]) Q.race[RACE_Q[qi++]][sd]++;
        while (fi < RACE_FULL.length && V >= RACE_FULL[fi]) out.race[RACE_FULL[fi++]][sd]++;
      }
      while (qi < RACE_Q.length) Q.race[RACE_Q[qi++]].none++;
      Q.w[h > a ? 'home' : h < a ? 'away' : 'draw']++; Q.home[h]++; Q.away[a]++; Q.all[h + a]++;
      H += h; A += a; lead += h - a - NBA_Q.margin[q] * mg; first = !first;
    }
    while (fi < RACE_FULL.length) out.race[RACE_FULL[fi++]].none++;
  }
  return out;
}

// ---------- API pública ----------
export function modelFor(path) {
  if (path === 'basketball/nba') return { fit: () => memo('fit' + path, 6e5, () => fitNBA(path)), predict: predictNBA, name: 'NBA v2.5' };
  if (path === 'football/nfl') return { fit: () => memo('fit' + path, 6e5, () => fitNFL(path)), predict: predictNFL, name: 'NFL ridge' };
  if (SOCCER_OK.includes(path)) return { fit: () => memo('fit' + path, 6e5, () => fitSoccer(path)), predict: predictSoccer, name: 'Fútbol v4' };
  if (/uefa\.|conmebol\./.test(path)) return { fit: () => fitCup(path), predict: predictCup, name: 'Fútbol v4 · copas' };
  if (DOM_CUPS[path]) return { fit: async () => ({ kind: 'cup' }), predict: predictDomCup, name: 'Fútbol v4 · copas' };
  if (path === 'soccer/per.1') return { fit: () => memo('fit' + path, 6e5, () => fitPeru(path)), predict: predictPeru, name: 'Liga 1 v1' };
  return null;
}
export const pendingReason = (path) => (/uefa/.test(path) ? 'Copas europeas: capa del modelo pendiente (necesita los ratings de todas las ligas de origen) → N/D' : /per\.1/.test(path) ? 'Liga 1 Perú: modelo por diferencia de gol pendiente → N/D' : 'Modelo no disponible para esta competición → N/D');
export async function summaryFor(path, id) { return memo('sum' + id, 6e5, () => getJ(`${BASE(path)}/summary?event=${id}`)); }

// Registro de predicciones (log-loss y Brier contra el mercado)
const REG = 'rushtop:registro';
// Probabilidades 1X2 que el modelo registró antes de empezar el partido ([local, empate, visitante]) o null
export function preLogged(id) {
  try { return JSON.parse(localStorage.getItem(REG) || '{}')[id]?.p || null; } catch { return null; }
}
export function logPrediction(ev, pred) {
  try {
    const r = JSON.parse(localStorage.getItem(REG) || '{}');
    if (ev.state !== 'pre' || !pred) return;
    r[ev.id] = { v: pred.model, path: ev.path, date: ev.commence_time, game: ev.path?.startsWith('soccer') ? ev.home_abbr + ' vs ' + ev.away_abbr : ev.away_abbr + ' @ ' + ev.home_abbr, home: ev.home_id, away: ev.away_id, p: [pred.pHome, pred.pDraw, pred.pAway], mkt: [pred.mktHome ?? null, pred.mktDraw ?? null, pred.mktAway ?? null], margin: pred.margin ?? null, total: pred.total ?? null, saved: r[ev.id]?.saved || Date.now(), result: r[ev.id]?.result || null };
    localStorage.setItem(REG, JSON.stringify(r));
  } catch {}
}
export function settleResults(games) {
  try {
    const r = JSON.parse(localStorage.getItem(REG) || '{}'); let ch = false;
    for (const g of games) if (r[g.id] && !r[g.id].result) { r[g.id].result = [g.hp, g.ap]; ch = true; }
    if (ch) localStorage.setItem(REG, JSON.stringify(r));
  } catch {}
}
export function registryStats() {
  let r = {}; try { r = JSON.parse(localStorage.getItem(REG) || '{}'); } catch {}
  const rows = Object.values(r); const done = rows.filter((x) => x.result);
  const m = { n: rows.length, settled: done.length, model: { ll: 0, br: 0 }, mkt: { ll: 0, br: 0, n: 0 } };
  for (const x of done) {
    const [hp, ap] = x.result; const o = hp > ap ? 0 : hp === ap ? 1 : 2;
    const p = x.p.map((v) => v ?? 0); const s = p.reduce((a, b) => a + b, 0) || 1; const pn = p.map((v) => v / s);
    m.model.ll += -Math.log(Math.max(1e-6, pn[o])); m.model.br += pn.reduce((t, v, i) => t + (v - (i === o ? 1 : 0)) ** 2, 0);
    if (x.mkt[0] != null) { const q = x.mkt.map((v) => v ?? 0); m.mkt.ll += -Math.log(Math.max(1e-6, q[o])); m.mkt.br += q.reduce((t, v, i) => t + (v - (i === o ? 1 : 0)) ** 2, 0); m.mkt.n++; }
  }
  if (done.length) { m.model.ll /= done.length; m.model.br /= done.length; }
  if (m.mkt.n) { m.mkt.ll /= m.mkt.n; m.mkt.br /= m.mkt.n; }
  return { ...m, rows };
}
