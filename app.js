// ALTOQ · login con Google (Firebase), cuotas en tiempo real (The Odds API) y detector de valor (EV+).
import { modelFor, pendingReason, summaryFor, logPrediction, preLogged, settleResults, registryStats, simQuarters, RACE_Q } from './model.js?v=48';
const CFG = window.RUSHTOP_CONFIG || {};
const TZ = 'America/Lima';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('rushtop:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('rushtop:' + k, JSON.stringify(v)); } catch {} },
};

const FC_LEAGUES = {
  soccer_epl: 'Premier League', soccer_spain_la_liga: 'LaLiga', soccer_italy_serie_a: 'Serie A',
  soccer_germany_bundesliga: 'Bundesliga', soccer_france_ligue_one: 'Ligue 1', soccer_brazil_campeonato: 'Brasileirão',
  soccer_argentina_primera_division: 'Liga Argentina', soccer_peru_liga1: 'Liga 1 Perú', soccer_uefa_champs_league: 'Champions League', soccer_uefa_europa_league: 'Europa League',
  soccer_uefa_europa_conference_league: 'Conference League', soccer_conmebol_copa_libertadores: 'Copa Libertadores',
  soccer_spain_copa_del_rey: 'Copa del Rey', soccer_germany_dfb_pokal: 'DFB-Pokal', soccer_italy_coppa_italia: 'Copa de Italia',
};
// Ruta equivalente en ESPN (partidos reales, marcadores y cuotas DraftKings sin API key)
const ESPN = {
  basketball_nba: 'basketball/nba', americanfootball_nfl: 'football/nfl',
  soccer_epl: 'soccer/eng.1', soccer_spain_la_liga: 'soccer/esp.1', soccer_italy_serie_a: 'soccer/ita.1',
  soccer_germany_bundesliga: 'soccer/ger.1', soccer_france_ligue_one: 'soccer/fra.1', soccer_brazil_campeonato: 'soccer/bra.1',
  soccer_argentina_primera_division: 'soccer/arg.1', soccer_peru_liga1: 'soccer/per.1', soccer_uefa_champs_league: 'soccer/uefa.champions', soccer_uefa_europa_league: 'soccer/uefa.europa',
  soccer_uefa_europa_conference_league: 'soccer/uefa.europa.conf', soccer_conmebol_copa_libertadores: 'soccer/conmebol.libertadores',
  soccer_spain_copa_del_rey: 'soccer/esp.copa_del_rey', soccer_germany_dfb_pokal: 'soccer/ger.dfb_pokal', soccer_italy_coppa_italia: 'soccer/ita.coppa_italia',
};
const HAS_FIREBASE = !!(CFG.firebase && CFG.firebase.apiKey);
const HAS_ODDS = !!CFG.oddsApiKey;

const S = {
  liga: store.get('liga', 'nba'),
  fc: FC_LEAGUES[store.get('fc', 'all')] ? store.get('fc', 'all') : 'all', // 'all' = todas las ligas y copas
  tab: 'hoy',
  user: null,
  events: [],
  analysis: [],
  updated: null,
  remaining: null,
  live: store.get('live', true),
  fmt: store.get('fmt', 'dec'),
  timer: null,
  error: null,
};
const sportKey = () => ({ nba: 'basketball_nba', nfl: 'americanfootball_nfl', fc: 'soccer' }[S.liga]);
// En fútbol se cargan todas las ligas y copas a la vez; las fichas de arriba solo filtran
const leagueKeys = () => (S.liga === 'fc' ? Object.keys(FC_LEAGUES) : [sportKey()]);
const FC_SHORT = { soccer_epl: 'Premier', soccer_spain_la_liga: 'LaLiga', soccer_italy_serie_a: 'Serie A', soccer_germany_bundesliga: 'Bundesliga', soccer_france_ligue_one: 'Ligue 1', soccer_brazil_campeonato: 'Brasileirão', soccer_argentina_primera_division: 'Argentina', soccer_peru_liga1: 'Liga 1', soccer_uefa_champs_league: 'Champions', soccer_uefa_europa_league: 'Europa League', soccer_uefa_europa_conference_league: 'Conference', soccer_conmebol_copa_libertadores: 'Libertadores', soccer_spain_copa_del_rey: 'Copa del Rey', soccer_germany_dfb_pokal: 'Pokal', soccer_italy_coppa_italia: 'Copa Italia' };
const fcVisible = (a) => S.liga !== 'fc' || S.fc === 'all' || a.ev.sport_key === S.fc;

// ---------- Formato ----------
const fmtOdd = (d) => {
  if (d == null || !isFinite(d)) return 'N/D';
  return d.toFixed(2).replace('.', ','); // siempre decimal: 1,20 · 1,85 · 3,40
};
const pct = (x, n = 1) => (x * 100).toFixed(n) + '%';
const money = (x) => '$' + (Math.round(x * 100) / 100).toLocaleString('es', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
// Todas las horas en hora de Lima (UTC-5)
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
const limaDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: TZ }); // AAAA-MM-DD
const fmtDay = (iso) => {
  const diff = Math.round((new Date(limaDay(iso)) - new Date(limaDay(Date.now()))) / 864e5);
  if (diff === 0) return 'Hoy'; if (diff === 1) return 'Mañana'; if (diff === -1) return 'Ayer';
  return new Date(iso).toLocaleDateString('es-PE', { weekday: 'long', day: 'numeric', month: 'short', timeZone: TZ });
};
const isLive = (ev) => new Date(ev.commence_time) <= new Date();

// ---------- Autenticación ----------
// Cualquiera puede crear una cuenta gratis (correo + contraseña o Google).
// Sin cuenta se entra como invitado con acceso limitado.
// Si config.js no tiene Firebase, funciona un "modo de prueba" local (la cuenta solo vive en este navegador).
const GUEST = { uid: 'guest', name: 'Invitado', email: null, guest: true };
const isGuest = () => !S.user || !!S.user.guest;
let fb = null, authMode = 'signup';
const AUTH_ERR = {
  'auth/email-already-in-use': 'Ese correo ya tiene cuenta. Usa “Entrar”.',
  'auth/invalid-email': 'El correo no es válido.',
  'auth/weak-password': 'La contraseña debe tener al menos 6 caracteres.',
  'auth/invalid-credential': 'Correo o contraseña incorrectos.',
  'auth/wrong-password': 'Correo o contraseña incorrectos.',
  'auth/user-not-found': 'No hay ninguna cuenta con ese correo.',
  'auth/too-many-requests': 'Demasiados intentos. Prueba en unos minutos.',
  'auth/popup-closed-by-user': 'Se cerró la ventana de Google antes de terminar.',
  'auth/unauthorized-domain': 'Este dominio no está autorizado en Firebase (Authentication > Settings > Authorized domains).',
  'auth/operation-not-allowed': 'Activa “Correo/contraseña” y “Google” en Firebase > Authentication > Sign-in method.',
  'auth/network-request-failed': 'Sin conexión. Revisa tu internet.',
};
const authMsg = (e) => AUTH_ERR[e?.code] || e?.message || 'No se pudo completar.';
async function initAuth() {
  $('#localNote').classList.toggle('hidden', HAS_FIREBASE);
  setAuthMode('signup');
  if (!HAS_FIREBASE) { enter(store.get('localUser', null) || GUEST); return; }
  enter(GUEST); // mientras carga Firebase, se ve la app como invitado
  try {
    const appMod = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js');
    const authMod = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js');
    const auth = authMod.getAuth(appMod.initializeApp(CFG.firebase));
    auth.languageCode = 'es';
    fb = { auth, ...authMod };
    authMod.onAuthStateChanged(auth, (u) => enter(u ? { uid: u.uid, name: u.displayName || u.email?.split('@')[0], email: u.email, photo: u.photoURL } : GUEST));
  } catch (e) { showAuthMsg('No se pudo cargar el sistema de cuentas: ' + e.message); }
}
function setAuthMode(m) {
  authMode = m;
  $('#tabLogin').classList.toggle('on', m === 'login'); $('#tabSignup').classList.toggle('on', m === 'signup');
  $('#nameRow').classList.toggle('hidden', m !== 'signup');
  $('#passRow').classList.toggle('hidden', !HAS_FIREBASE);
  $('#resetBtn').classList.toggle('hidden', m !== 'login' || !HAS_FIREBASE);
  $('#aPass').autocomplete = m === 'signup' ? 'new-password' : 'current-password';
  $('#aSubmit').textContent = m === 'signup' ? 'Crear cuenta gratis' : 'Entrar';
  showAuthMsg('');
}
function showAuthMsg(err, ok) {
  $('#loginErr').classList.toggle('hidden', !err); $('#loginErr').textContent = err || '';
  $('#loginOk').classList.toggle('hidden', !ok); $('#loginOk').textContent = ok || '';
}
async function submitAuth(e) {
  e.preventDefault();
  const name = $('#aName').value.trim(), email = $('#aEmail').value.trim(), pass = $('#aPass').value;
  if (authMode === 'signup' && !name) return showAuthMsg('Escribe tu nombre.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showAuthMsg('Escribe un correo válido.');
  if (HAS_FIREBASE && pass.length < 6) return showAuthMsg('La contraseña debe tener al menos 6 caracteres.');
  $('#aSubmit').disabled = true;
  try {
    if (!HAS_FIREBASE) { // modo de prueba local
      const u = { uid: 'local-' + email.toLowerCase(), name: name || email.split('@')[0], email, local: true };
      store.set('localUser', u); enter(u);
    } else if (authMode === 'signup') {
      const cred = await fb.createUserWithEmailAndPassword(fb.auth, email, pass);
      await fb.updateProfile(cred.user, { displayName: name });
      enter({ uid: cred.user.uid, name, email, photo: null });
    } else {
      await fb.signInWithEmailAndPassword(fb.auth, email, pass);
    }
    $('#aPass').value = '';
  } catch (err) { showAuthMsg(authMsg(err)); }
  $('#aSubmit').disabled = false;
}
async function resetPassword() {
  const email = $('#aEmail').value.trim();
  if (!email) return showAuthMsg('Escribe tu correo arriba y vuelve a pulsar.');
  try { await fb.sendPasswordResetEmail(fb.auth, email); showAuthMsg('', 'Te enviamos un correo para cambiar la contraseña.'); }
  catch (err) { showAuthMsg(authMsg(err)); }
}
async function googleLogin() {
  if (!HAS_FIREBASE) return showAuthMsg('El acceso con Google se activa al configurar Firebase en config.js. Mientras tanto crea una cuenta de prueba con tu correo.');
  try { await fb.signInWithPopup(fb.auth, new fb.GoogleAuthProvider()); }
  catch (err) { showAuthMsg(authMsg(err)); }
}
async function logout() {
  if (fb) await fb.signOut(fb.auth);
  store.set('localUser', null);
  enter(GUEST);
}
function showLogin(mode) {
  if (mode) setAuthMode(mode);
  $('#login').classList.remove('hidden');
  $('#app').classList.add('hidden'); $('#tabs').classList.add('hidden');
  window.scrollTo(0, 0);
}
function hideLogin() {
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden'); $('#tabs').classList.remove('hidden');
}
function enter(user) {
  const first = !S.user;
  S.user = user;
  hideLogin();
  const b = $('#accountBtn');
  b.textContent = isGuest() ? 'Crear cuenta' : (user.name || 'Mi cuenta').split(' ')[0];
  b.classList.toggle('in', !isGuest());
  updateSlipCount();
  if (first) { load(); schedule(); } else render();
}
// Tarjeta de "contenido bloqueado" para invitados
function lockCard(what) {
  return `<div class="card lock"><div class="lock-ic">🔒</div><div><b>${esc(what)}</b><p class="mut">Gratis para usuarios registrados. Crea tu cuenta en 20 segundos y desbloquea todo.</p></div>
    <div class="lock-b"><button class="btn google sm" data-act="signup">Crear cuenta gratis</button><button class="linkbtn" data-act="login">Ya tengo cuenta</button></div></div>`;
}

// ---------- Cuotas ----------
async function load() {
  const token = (S.loadToken = (S.loadToken || 0) + 1);
  let events = [], error = null;
  try {
    events = HAS_ODDS ? await fetchOdds() : await fetchEspn();
  } catch (e) { error = e.message; }
  if (token !== S.loadToken) return; // el usuario cambió de liga mientras cargaba
  S.events = events; S.error = error;
  S.analysis = S.events.map(analyzeEvent);
  S.updated = new Date();
  render();
  runModels(token);
}
// Calcula el modelo propio de cada partido (después de pintar, porque necesita bajar toda la temporada)
async function runModels(token) {
  const paths = [...new Set(S.analysis.map((a) => a.ev.path).filter(Boolean))];
  const want = S.liga === 'fc' && S.fc !== 'all' ? ESPN[S.fc] : null;
  paths.sort((x, y) => (y === want) - (x === want)); // primero la liga que estás viendo
  const known = paths.filter((p) => modelFor(p));
  if (!known.length) { S.modelStatus = paths.length === 1 ? pendingReason(paths[0]) : null; render(); return; }
  const errs = [];
  for (const [i, path] of known.entries()) {
    const mdl = modelFor(path);
    S.modelStatus = `Calculando el modelo ${mdl.name}${known.length > 1 ? ` (${i + 1}/${known.length})` : ''}…`; render();
    try {
      const M = await mdl.fit();
      if (token !== S.loadToken) return;
      if (M.games) settleResults(M.games);
      // Primero el día que estás viendo; se repinta cada pocos partidos para no esperar a toda la semana
      const order = S.analysis.filter((a) => a.ev.path === path).sort((x, y) => (dayOf(x.ev) === S.calDay ? 0 : 1) - (dayOf(y.ev) === S.calDay ? 0 : 1) || (x.ev.state === 'post') - (y.ev.state === 'post'));
      let done = 0;
      for (const a of order) {
        if (++done % 6 === 0) render();
        const ev = a.ev;
        const sum = path.startsWith('soccer') ? null : await summaryFor(ev.path, ev.id); // en fútbol el modelo no usa el resumen
        const injuries = (teamId) => (sum?.injuries || []).find((t) => String(t.team?.id) === String(teamId))?.injuries || [];
        const leaders = (teamId) => {
          const t = (sum?.leaders || []).find((x) => String(x.team?.id) === String(teamId));
          const id = (n) => String(t?.leaders?.find((l) => l.name === n)?.leaders?.[0]?.athlete?.id || '');
          return { pass: id('passingYards'), rush: id('rushingYards'), rec: id('receivingYards') };
        };
        try { ev.pred = await mdl.predict(M, ev, { injuries, leaders, lines: ev.lines || {}, absence: (s) => SF.abs[ev.id]?.[s] }); } catch { ev.pred = null; }
        if (token !== S.loadToken) return;
        if (ev.pred) logPrediction(ev, ev.pred);
        // ya empezó: también se calcula como si no hubiera empezado (lo que el modelo daba antes del partido)
        if (ev.state !== 'pre' && !ev.prePred) {
          try { ev.prePred = await mdl.predict(M, { ...ev, state: 'pre', score: null, clock: '', detail: '' }, { injuries, leaders, lines: ev.lines || {}, absence: (s) => SF.abs[ev.id]?.[s] }); } catch {}
        }
      }
    } catch (e) { errs.push(mdl.name + ': ' + e.message); }
  }
  S.modelStatus = errs.length ? 'No se pudo calcular el modelo: ' + errs.join(' · ') : null;
  if (token === S.loadToken) render();
  if (S.liga === 'fc' && token === S.loadToken) queueAbsences(token); // bajas de Sofascore en segundo plano
}async function fetchOdds() {
  const all = await Promise.all(leagueKeys().map(fetchOddsKey));
  return all.flat().sort((a, b) => new Date(a.commence_time) - new Date(b.commence_time));
}
async function fetchOddsKey(key) {
  const u = new URL(`https://api.the-odds-api.com/v4/sports/${key}/odds`);
  u.search = new URLSearchParams({ apiKey: CFG.oddsApiKey, regions: CFG.regions || 'eu', markets: CFG.markets || 'h2h', oddsFormat: 'decimal' });
  const r = await fetch(u);
  S.remaining = r.headers.get('x-requests-remaining');
  if (!r.ok) throw new Error(r.status === 401 ? 'API key inválida o sin créditos' : 'Error ' + r.status + ' al pedir cuotas');
  const data = await r.json();
  return data.sort((a, b) => new Date(a.commence_time) - new Date(b.commence_time));
}
function schedule() {
  clearInterval(S.timer); clearInterval(S.fastTimer);
  if (!S.live) return;
  // Recarga completa (partidos de la semana y modelo) cada 2 min; sin pestaña visible no se pide nada
  S.timer = setInterval(() => { if (!document.hidden) load(); }, Math.max(30, CFG.refreshSeconds || 120) * 1000);
  // Directo: cada 10 s solo el marcador de las ligas que tienen partidos en juego
  S.fastTimer = setInterval(() => { if (!document.hidden) fastLive(); }, LIVE_MS);
}
// Goles del partido (fútbol) desde el marcador de ESPN: quién, minuto y equipo
const goalsOf = (c) => (c?.details || []).filter((d) => d.scoringPlay).map((d) => ({
  team: String(d.team?.id || ''), name: d.athletesInvolved?.[0]?.shortName || d.athletesInvolved?.[0]?.displayName || 'Gol',
  min: d.clock?.displayValue || '', pen: !!d.penaltyKick, og: !!d.ownGoal, so: !!d.shootout,
}));
const LIVE_MS = 10000;
const bust = (u) => u + (u.includes('?') ? '&' : '?') + '_=' + Date.now(); // evita respuestas guardadas por el navegador
// Partidos que están (o deberían estar) en juego ahora
const liveNow = () => S.events.filter((e) => e.path && (e.state === 'in' || (e.state === 'pre' && new Date(e.commence_time) <= new Date())));
async function fastLive() {
  if (S.fastBusy) return;
  const live = liveNow(); if (!live.length) return;
  S.fastBusy = true;
  try {
    const paths = [...new Set(live.map((e) => e.path))];
    const dates = [...new Set([limaDay(Date.now()), nightKey(Date.now())])].map((d) => d.replace(/-/g, ''));
    const pages = await Promise.all(paths.flatMap((p) => dates.map((d) => getJ(bust(`https://site.api.espn.com/apis/site/v2/sports/${p}/scoreboard?dates=${d}`)))));
    let changed = false;
    for (const pg of pages) for (const e of pg?.events || []) {
      const ev = S.events.find((x) => x.id === e.id); if (!ev) continue;
      const c = e.competitions?.[0], home = c?.competitors?.find((x) => x.homeAway === 'home'), away = c?.competitors?.find((x) => x.homeAway === 'away');
      const st = e.status?.type?.state, score = st === 'pre' ? null : [away?.score, home?.score];
      if (st !== ev.state || e.status?.displayClock !== ev.clock || JSON.stringify(score) !== JSON.stringify(ev.score)) {
        if (ev.state === 'pre' && st !== 'pre' && !ev.prePred && ev.pred) ev.prePred = ev.pred; // acaba de empezar
        // Gol (fútbol) o anotación (NFL): se marca para el aviso y el destello. En la NBA no: el marcador cambia a cada rato
        if (ev.score && score && !isHoopEv(ev)) {
          const up = [0, 1].filter((i) => (+score[i] || 0) > (+ev.score[i] || 0));
          if (up.length === 1) scoreFlash(ev, up[0] === 1 ? 'home' : 'away', score);
        }
        Object.assign(ev, { state: st, detail: e.status?.type?.shortDetail, clock: e.status?.displayClock, score, goals: goalsOf(c), qs: ev.qs ? [away, home].map((x) => (x?.linescores || []).map((l) => +l.displayValue || 0)) : null }); changed = true;
      }
    }
    if (changed && !document.activeElement?.matches?.('input, select')) render();
  } finally { S.fastBusy = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && S.user) fastLive(); });
// ---------- Aviso llamativo de gol / anotación ----------
const FLASH = {};
function scoreFlash(ev, side, score) {
  FLASH[ev.id] = { t: Date.now(), side };
  const soc = isSoccerEv(ev), abbr = side === 'home' ? ev.home_abbr : ev.away_abbr, logo = side === 'home' ? ev.home_logo : ev.away_logo;
  const [a, h] = score.map((x) => +x || 0), sc = homeFirst(ev) ? `${ev.home_abbr} ${h}–${a} ${ev.away_abbr}` : `${ev.away_abbr} ${a}–${h} ${ev.home_abbr}`;
  const box = document.querySelector('.goaltoasts') || document.body.appendChild(Object.assign(document.createElement('div'), { className: 'goaltoasts' }));
  const el = document.createElement('div');
  el.className = 'goaltoast';
  el.innerHTML = `${logo ? `<img src="${esc(logo)}" alt="">` : ''}<div><b>${soc ? '⚽ ¡GOL' : '🏈 ¡ANOTA'} de ${esc(abbr)}!</b><span>${esc(sc)}</span></div>`;
  el.addEventListener('click', () => { location.hash = '#p/' + ev.id; el.remove(); });
  box.appendChild(el);
  setTimeout(() => el.classList.add('out'), 6500); setTimeout(() => el.remove(), 7200);
  try { navigator.vibrate?.(120); } catch {}
}
// Tras pintar: el partido con gol reciente destella en la lista, en la cabecera y en el marcador pequeño
function applyFlash() {
  for (const [id, f] of Object.entries(FLASH)) {
    const age = Date.now() - f.t; if (age > 8000) { delete FLASH[id]; continue; }
    document.querySelectorAll(`[data-open="${id}"]`).forEach((e) => e.classList.add('goalrow'));
    if (String(S.detail?.id) === String(id)) document.querySelectorAll('.hero .score, .minisb .msc').forEach((e) => e.classList.add('goalpop'));
  }
}

// ---------- Análisis de valor ----------
// Para cada mercado/línea: quitamos el margen de cada casa (normalizando 1/cuota), promediamos
// la probabilidad justa (con más peso a casas "sharp") y comparamos con la mejor cuota disponible.
// EV = prob_justa × mejor_cuota − 1
function analyzeEvent(ev) {
  const groups = {};
  for (const bk of ev.bookmakers || []) {
    for (const m of bk.markets || []) {
      const parts = {};
      for (const o of m.outcomes) {
        const line = m.key === 'h2h' ? 'ml' : String(Math.abs(o.point ?? 0));
        (parts[line] ||= []).push(o);
      }
      for (const [line, outs] of Object.entries(parts)) {
        if (outs.length < 2) continue;
        const g = (groups[m.key + '|' + line] ||= { market: m.key, line, n: 0, books: {} });
        g.n = Math.max(g.n, outs.length);
        const sum = outs.reduce((s, o) => s + 1 / o.price, 0);
        g.books[bk.key] = { title: bk.title, margin: sum - 1, outs: Object.fromEntries(outs.map((o) => [oid(o, m.key), { o, price: o.price, fair: 1 / o.price / sum }])) };
      }
    }
  }
  const markets = [];
  for (const g of Object.values(groups)) {
    const books = Object.entries(g.books).filter(([, b]) => Object.keys(b.outs).length === g.n);
    const ids = [...new Set(books.flatMap(([, b]) => Object.keys(b.outs)))];
    const outcomes = ids.map((id) => {
      let w = 0, f = 0, best = null, sample = null;
      for (const [key, b] of books) {
        const x = b.outs[id]; if (!x) continue;
        sample = x.o;
        const wt = (CFG.sharpBooks || {})[key] || 1;
        w += wt; f += wt * x.fair;
        if (!best || x.price > best.price) best = { price: x.price, book: b.title, key };
      }
      const fair = w ? f / w : null;
      const enough = books.length >= (CFG.minBooks || 3);
      return { id, label: outLabel(sample, g.market), name: sample.name, point: sample.point, fair, best, ev: enough && fair ? fair * best.price - 1 : null };
    });
    markets.push({ market: g.market, line: g.line, nBooks: books.length, books, outcomes });
  }
  markets.sort((a, b) => (a.market === 'h2h' ? -1 : 1) - (b.market === 'h2h' ? -1 : 1) || b.nBooks - a.nBooks);
  return { ev, markets };
}
const oid = (o, mk) => (mk === 'h2h' ? o.name : o.name + ' ' + o.point);
function outLabel(o, mk) {
  if (mk === 'totals') return (o.name === 'Over' ? 'Más de ' : 'Menos de ') + o.point;
  if (mk === 'spreads') return o.name + ' ' + (o.point > 0 ? '+' : '') + o.point;
  return o.name === 'Draw' ? 'Empate' : o.name;
}
const MKT = { h2h: 'Ganador', totals: 'Total (más/menos)', spreads: 'Hándicap' };
function valueBets() {
  const out = [];
  for (const a of S.analysis) for (const m of a.markets) {
    // Solo la línea más ofrecida de cada mercado (evita líneas alternativas poco líquidas)
    const main = a.markets.find((x) => x.market === m.market);
    if (m !== main) continue;
    for (const o of m.outcomes) if (o.ev != null && o.ev >= (CFG.minEV ?? 0.02) && o.ev < 0.3) out.push({ a, m, o });
  }
  return out.sort((x, y) => y.o.ev - x.o.ev);
}
const kelly = (p, d) => Math.max(0, ((d - 1) * p - (1 - p)) / (d - 1));

// ---------- Boleto ----------
const slipKey = () => 'slip:' + (S.user?.uid || 'anon');
const getSlip = () => store.get(slipKey(), []);
const setSlip = (s) => { store.set(slipKey(), s); updateSlipCount(); };
const updateSlipCount = () => { $('#slipCount').textContent = getSlip().length || ''; };
const bankroll = () => store.get('bank:' + (S.user?.uid || 'anon'), 1000);
function toggleSlip(a, m, o) {
  const id = a.ev.id + '|' + m.market + '|' + o.id;
  let s = getSlip();
  if (s.some((x) => x.id === id)) s = s.filter((x) => x.id !== id);
  else {
    const pModel = modelProb(a.ev, m.market, o);
    const soccer = a.ev.path?.startsWith('soccer');
    void soccer;
    // Sin importe por defecto: lo pones tú al registrar la apuesta
    s.push({ id, game: matchName(a.ev, true), time: a.ev.commence_time, market: MKT[m.market] + (m.market === 'h2h' && isKO(a.ev) ? ' (90 min)' : ''), pick: o.label, price: o.best.price, book: o.best.book, pModel,
      path: a.ev.path, eventId: a.ev.id, mk: m.market, oname: o.name, point: o.point, homeName: a.ev.home_team });
  }
  setSlip(s); render();
}
// Probabilidad del modelo para una selección concreta (o null si el modelo no la cubre)
function modelProb(ev, market, o) {
  const p = ev.pred; if (!p) return null;
  if (market === 'h2h') return o.name === ev.home_team ? p.pHome : o.name === ev.away_team ? p.pAway : p.pDraw;
  if (market === 'totals') { const po = p.pOver ?? (o.point === 2.5 ? p.pOver25 : null); return po == null ? null : o.name === 'Over' ? po : 1 - po; }
  if (market === 'spreads' && p.pCoverHome != null && ev.lines?.spreadHome === (o.name === ev.home_team ? o.point : -o.point)) return o.name === ev.home_team ? p.pCoverHome : 1 - p.pCoverHome;
  return null;
}
const inSlip = (a, m, o) => getSlip().some((x) => x.id === a.ev.id + '|' + m.market + '|' + o.id);

// ---------- Vistas ----------
function render() {
  renderView();
  if (!S.detail) document.querySelectorAll('body > .minisb').forEach((x) => x.remove());
  applyFlash();
}
function renderView() {
  const v = $('#view');
  $('#status').classList.toggle('hidden', !!S.detail);
  document.body.classList.toggle('wide', !S.detail && S.tab === 'hoy');
  if (S.team) { $('#status').classList.add('hidden'); document.body.classList.remove('wide'); v.innerHTML = viewTeam(); return; }
  if (S.detail) { v.innerHTML = viewDetail(); syncMiniBar(); return; }
  renderStatus();
  if (S.error) { v.innerHTML = `<div class="card empty">⚠️ ${esc(S.error)}<br><br><button class="btn ghost sm" data-act="reload">Reintentar</button></div>`; return; }
  if (isGuest() && (S.tab === 'valor' || S.tab === 'boleto')) {
    v.innerHTML = `<h2>${S.tab === 'valor' ? 'Picks del modelo' : 'Mi boleto'}</h2>` + lockCard(S.tab === 'valor' ? 'Los picks del modelo y las alertas de “Revisar”' : 'Tu boleto personal con stakes sugeridos');
    return;
  }
  v.innerHTML = { hoy: viewHoy, props: viewProps, valor: viewValor, boleto: viewBoleto, perfil: viewPerfil }[S.tab]();
  fitSide();
}
// Panel derecho de Partidos: un solo scroll (el de la página). Si es más alto que la pantalla, baja con la página
// hasta que se ve su final y ahí se queda fijo, así no hace falta llegar al final de la lista para verlo entero.
function fitSide() {
  const side = document.querySelector('.lvside'); if (!side) return;
  side.style.top = Math.min(76, window.innerHeight - side.offsetHeight - 96) + 'px';
}
window.addEventListener('resize', fitSide);
document.addEventListener('load', (e) => { if (e.target.closest?.('.lvside')) fitSide(); }, true); // los escudos cambian la altura al cargar
function renderStatus() {
  const fc = '';
  $('#status').innerHTML = `
    <div class="toolbar">
      <span class="pill">Datos ESPN · cuotas ${HAS_ODDS ? 'The Odds API' : 'DraftKings'}</span>
      <label class="pill switch ${S.live ? 'live' : ''}"><input type="checkbox" id="liveChk" ${S.live ? 'checked' : ''} hidden><span class="dot"></span>${S.live ? 'En vivo' : 'Pausado'}</label>
      ${fc}
    </div>
    <div class="toolbar">
      <span>${S.updated ? 'Actualizado ' + S.updated.toLocaleTimeString('es-PE', { timeZone: TZ }) + ' (Lima)' : 'Cargando…'}${S.remaining != null ? ' · ' + S.remaining + ' peticiones' : ''}</span>
      <button class="pill" data-act="reload">↻</button>
    </div>
    ${S.modelStatus ? `<div class="mstatus">${esc(S.modelStatus)}</div>` : ''}`;
}
// Probabilidades a mostrar: las del modelo propio; si no hay modelo, la casa sin margen (rotulado como "Casa")
function probsOf(a) {
  const ev = a.ev, p = ev.pred;
  if (p) return { src: p.model, away: p.pAway, home: p.pHome, draw: p.pDraw };
  const h2h = a.markets.find((m) => m.market === 'h2h'); if (!h2h) return null;
  const f = (n) => h2h.outcomes.find((o) => o.name === n)?.fair;
  return { src: 'Casa sin margen', away: f(ev.away_team), home: f(ev.home_team), draw: f('Draw') ?? null };
}
// En apuestas nunca hay 100 % ni 0 %: las probabilidades se muestran entre "<1 %" y ">99 %"
const pctEs = (x) => (x == null ? '–' : x > 0.99 ? '>99 %' : x < 0.01 ? '<1 %' : Math.round(x * 100) + ' %');
const pct1 = (x) => (x == null ? 'N/D' : x > 0.99 ? '>99 %' : x < 0.01 ? '<1 %' : (x * 100).toFixed(1).replace('.', ',') + ' %');
const num1 = (x) => (x == null ? 'N/D' : x.toFixed(1).replace('.', ','));
const signed = (x) => (x > 0 ? '+' : '') + String(x).replace('.', ',');
// Orden de los equipos: fútbol = local primero (Local vs Visitante); NBA/NFL = visitante @ local
const homeFirst = (ev) => !!ev.path?.startsWith('soccer') || String(ev.sport_key || '').startsWith('soccer');
const ord = (ev, awayX, homeX) => (homeFirst(ev) ? [homeX, awayX] : [awayX, homeX]);
const matchName = (ev, full) => (homeFirst(ev) ? `${full ? ev.home_team : ev.home_abbr} vs ${full ? ev.away_team : ev.away_abbr}` : `${full ? ev.away_team : ev.away_abbr} @ ${full ? ev.home_team : ev.home_abbr}`);
const scoreTxt = (ev) => ord(ev, esc(ev.score?.[0]), esc(ev.score?.[1])).join('–');
function teamBlock(logo, abbr, rec) {
  return `<div class="tb">${logo ? `<img src="${esc(logo)}" alt="" loading="lazy">` : '<div class="nologo"></div>'}<b>${esc(abbr)}</b><span class="mut">${esc(rec?.total || '')}</span></div>`;
}
function centerBlock(ev) {
  if (ev.state === 'in') return `<div class="cb"><span class="tag live">EN VIVO</span><b class="score">${scoreTxt(ev)}</b><span class="mut tiny">${esc(ev.detail)}</span></div>`;
  if (ev.state === 'post') return `<div class="cb"><b class="score">${scoreTxt(ev)}</b><span class="mut tiny">${esc(ev.detail || 'Final')}</span></div>`;
  return `<div class="cb"><b class="time">${fmtTime(ev.commence_time)}</b><span class="mut tiny">hora Lima</span></div>`;
}
function probBar(p, ev) {
  if (!p || p.away == null || p.home == null) return `<div class="pfoot mut tiny" style="justify-content:center">${S.modelStatus && !S.modelStatus.includes('N/D') ? 'Calculando probabilidades…' : 'Probabilidades N/D'}</div>`;
  const tot = p.away + p.home + (p.draw || 0);
  const w = (x) => ((x / tot) * 100).toFixed(1) + '%';
  const fav = p.home >= p.away ? 'home' : 'away';
  const extra = ev.pred?.total != null ? ' · total ' + num1(ev.pred.total) : ev.pred?.xgHome != null ? ` · xG ${ord(ev, num1(ev.pred.xgAway), num1(ev.pred.xgHome)).join('–')}` : '';
  const seg = (side) => `<i class="${fav === side ? 'fav' : ''}" style="width:${w(p[side])}"></i>`;
  const [L, R] = ord(ev, 'away', 'home');
  return `<div class="pbar">${seg(L)}${p.draw ? `<i class="draw" style="width:${w(p.draw)}"></i>` : ''}${seg(R)}</div>
    <div class="pfoot"><span>${pctEs(p[L])}</span><span class="mut">${esc(p.src)}${p.draw ? ' · empate ' + pctEs(p.draw) : ''}${extra}</span><span>${pctEs(p[R])}</span></div>`;
}
// ---------- Partidos: lista por competición (izquierda) y partido destacado + destacados (derecha) ----------
const LG_META = {
  basketball_nba: ['NBA', 'Estados Unidos'], americanfootball_nfl: ['NFL', 'Estados Unidos'],
  soccer_conmebol_copa_libertadores: ['Copa Libertadores', 'Sudamérica'],
  soccer_uefa_champs_league: ['Champions League', 'Europa'], soccer_uefa_europa_league: ['Europa League', 'Europa'], soccer_uefa_europa_conference_league: ['Conference League', 'Europa'],
  soccer_epl: ['Premier League', 'Inglaterra'], soccer_spain_la_liga: ['LaLiga', 'España'], soccer_italy_serie_a: ['Serie A', 'Italia'],
  soccer_germany_bundesliga: ['Bundesliga', 'Alemania'], soccer_france_ligue_one: ['Ligue 1', 'Francia'],
  soccer_brazil_campeonato: ['Brasileirão Série A', 'Brasil'], soccer_argentina_primera_division: ['Liga Profesional', 'Argentina'], soccer_peru_liga1: ['Liga 1', 'Perú'],
  soccer_spain_copa_del_rey: ['Copa del Rey', 'España'], soccer_germany_dfb_pokal: ['DFB-Pokal', 'Alemania'], soccer_italy_coppa_italia: ['Copa de Italia', 'Italia'],
};
const LG_ORDER = Object.keys(LG_META);
// Peso de cada competición para elegir los destacados
const LG_WEIGHT = { soccer_conmebol_copa_libertadores: 14, soccer_uefa_champs_league: 9, americanfootball_nfl: 8, soccer_epl: 8, soccer_spain_la_liga: 8, basketball_nba: 7, soccer_italy_serie_a: 7, soccer_germany_bundesliga: 7, soccer_france_ligue_one: 6, soccer_uefa_europa_league: 6, soccer_brazil_campeonato: 6, soccer_argentina_primera_division: 5, soccer_peru_liga1: 5, soccer_uefa_europa_conference_league: 4, soccer_spain_copa_del_rey: 5, soccer_germany_dfb_pokal: 5, soccer_italy_coppa_italia: 5 };
// Calendario por "noche": un partido de madrugada (antes de las 6:00 Lima) cuenta en la noche del día anterior
const nightKey = (t) => limaDay(new Date(t).getTime() - 6 * 36e5);
const keyDate = (k) => new Date(k + 'T12:00:00-05:00');
const wd = (k, f) => keyDate(k).toLocaleDateString('es-PE', { weekday: f, timeZone: TZ }).replace('.', '');
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const dnum = (k) => +k.slice(8);
const monthOf = (k) => keyDate(k).toLocaleDateString('es-PE', { month: 'long', timeZone: TZ }).toLowerCase();
// Día de cada partido: en fútbol el día de Lima; en NBA/NFL la noche
const dayOf = (ev) => (homeFirst(ev) ? limaDay(ev.commence_time) : nightKey(ev.commence_time));
const todayKey = () => (S.liga === 'fc' ? limaDay(Date.now()) : nightKey(Date.now()));
const addDays = (k, n) => limaDay(keyDate(k).getTime() + n * 864e5);
const dayLabel = (k) => { const d = Math.round((keyDate(k) - keyDate(todayKey())) / 864e5); return d === 0 ? 'Hoy' : d === 1 ? 'Mañana' : d === -1 ? 'Ayer' : `${cap(wd(k, 'short'))} ${dnum(k)} ${monthOf(k).slice(0, 3)}`; };
const DAY_MIN = -60, DAY_MAX = 6, DAY_FAR = 15, FAR_LG = ['soccer_peru_liga1']; // hacia atrás: los días viejos se cargan al llegar a ellos
S.pastDays = new Set();
const mfavKey = () => 'mfavs:' + (S.user?.uid || 'anon');
const getMFavs = () => new Set(store.get(mfavKey(), []));
S.lv = { tab: 'all', filter: '', odds: store.get('lvOdds', false), closed: {}, feat: 0 };
const logoImg = (src, cls = '') => (src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy">` : `<i class="nologo ${cls}"></i>`);
const teamName = (ev, s) => (s === 'home' ? ev.home_team : ev.away_team);
const teamLogo = (ev, s) => (s === 'home' ? ev.home_logo : ev.away_logo);
const liveClock = (ev) => (/^(HT|Halftime)$/i.test(ev.detail || '') ? 'HT' : (homeFirst(ev) ? ev.clock && ev.clock !== "0'" ? ev.clock : ev.detail : ev.detail) || 'En vivo'); // en el descanso: HT

function rowStatus(ev) {
  if (ev.state === 'in') return `<span class="rs live">${esc(liveClock(ev))}</span>`;
  if (ev.state === 'post') return `<span class="rs">${/^(FT|Final)/i.test(ev.detail || '') || !ev.detail ? 'Final' : esc(ev.detail)}</span>`;
  return '<span class="rs">–</span>';
}
// Fila de partido: hora y estado · equipos con la probabilidad del modelo y el marcador · favorito
// Probabilidades de ANTES del partido: las que el modelo registró antes del inicio; si no hay registro,
// el modelo recalculado como si no hubiera empezado
function preP(ev) {
  const l = preLogged(ev.id);
  if (l && l[0] != null) return { home: l[0], draw: l[1], away: l[2] };
  const p = ev.state === 'pre' ? ev.pred : ev.prePred;
  return p ? { home: p.pHome, draw: p.pDraw, away: p.pAway } : null;
}
// Favorita del modelo antes del partido (no cambia durante el juego)
function prePick(ev) {
  const p = preP(ev); if (!p) return null;
  return ['home', 'draw', 'away'].filter((s) => p[s] != null).sort((x, y) => p[y] - p[x])[0];
}
// Pago anticipado: equipos que en algún momento sacaron la ventaja (fútbol 2 goles, NBA +20, NFL +17).
// Una vez alcanzada se cobra pase lo que pase después
function paSides(ev) {
  if (ev.state === 'pre' || !ev.path) return [];
  const out = [], lead = { home: 0, away: 0 };
  const push = (d) => { if (d > 0) lead.home = Math.max(lead.home, d); else lead.away = Math.max(lead.away, -d); };
  if (isSoccerEv(ev)) {
    // ESPN apunta el autogol al equipo que se beneficia
    const sc = { home: 0, away: 0 };
    for (const g of ev.goals || []) { if (g.so || (parseInt(g.min) || 0) > 90) continue; const s = g.team === String(ev.home_id) ? 'home' : g.team === String(ev.away_id) ? 'away' : null; if (!s) continue; sc[s]++; push(sc.home - sc.away); }
    for (const s of ['home', 'away']) if (lead[s] >= 2) out.push(s);
    return out;
  }
  const sum = ev.state === 'in' ? liveSum({ eventId: ev.id, path: ev.path }) : need('sum', ev.id, `${espnBase(ev.path)}/summary?event=${ev.id}`);
  if (!sum) return out;
  for (const p of playsOf(sum)) if (p.homeScore != null && p.awayScore != null) push(p.homeScore - p.awayScore);
  for (const s of ['home', 'away']) if (lead[s] >= earlyOf(ev)) out.push(s);
  return out;
}
function reg90(ev) {
  const hs = +ev.score?.[1] || 0, as = +ev.score?.[0] || 0, g = (ev.goals || []).filter((x) => !x.so);
  if (!isSoccerEv(ev) || !/AET|Pen/i.test(ev.detail || '')) return [hs, as];
  if (g.length !== hs + as) return [0, 0];
  const n = (id) => g.filter((x) => x.team === String(id) && (parseInt(x.min) || 0) <= 90).length;
  return [n(ev.home_id), n(ev.away_id)];
}
function lvRow(a, favs, opt = {}) {
  const ev = a.ev, p = probsOf(a), st = ev.state, L = ev.lines || {};
  const sc = (s) => (st === 'pre' ? '' : esc(ev.score?.[s === 'home' ? 1 : 0] ?? ''));
  const hs = +ev.score?.[1], as = +ev.score?.[0];
  // con prórroga o penales, los 1X2 son empate a los 90' (o el marcador de los goles hasta el 90)
  const r90 = reg90(ev);
  const won = st === 'post' && ev.score ? (hs > as ? 'home' : as > hs ? 'away' : '') : '';
  // Rejilla de 2 filas: escudo · nombre · probabilidades · marcador. Las probabilidades van en una sola columna
  // que ocupa las dos filas, en el mismo orden que los equipos: arriba el de arriba, X (empate) al medio, abajo el de abajo
  // NBA/NFL: parciales de cada cuarto (en claro el equipo que ganó ese cuarto)
  const qv = st !== 'pre' && ev.qs?.[0]?.length ? { away: ev.qs[0], home: ev.qs[1] } : null;
  const qcell = (s) => (qv ? `<span class="lq">${qv[s].map((v, k) => `<b class="${v > (qv[s === 'home' ? 'away' : 'home'][k] ?? 0) ? 'w' : ''}">${v}</b>`).join('')}</span>` : '');
  const team = (s, i) => `<div class="lt ${won && won !== s ? 'lose' : ''} ${won === s ? 'win' : ''}" style="--r:${i + 1}">${logoImg(teamLogo(ev, s))}<span class="ln">${esc(teamName(ev, s))}</span>${qcell(s)}<b class="ls">${sc(s)}</b></div>`;
  // cada probabilidad con su letra: L (local), X (empate), V (visitante). Los números son los de ahora (en vivo);
  // terminado, los de antes del partido. El recuadro marca SIEMPRE la favorita del modelo antes de empezar
  // (verde si acertó, rojo si falló, al terminar)
  const pp = st === 'post' ? preP(ev) || p : p, best = prePick(ev);
  const res = st === 'post' && ev.score && ev.done !== false ? (r90[0] > r90[1] ? 'home' : r90[1] > r90[0] ? 'away' : 'draw') : null;
  // Pago anticipado: el equipo que llegó a la ventaja lleva "PA" y su apuesta cuenta como cobrada aunque luego
  // le remonten; el que ganó de verdad se marca como ganador (✓)
  const pa = paSides(ev);
  const cls = (s) => {
    const c = [];
    if (s === best) c.push('top', res ? (res === s || pa.includes(s) ? 'hit' : 'miss') : pa.includes(s) ? 'hit' : '');
    if (res === s) c.push('won');
    if (pa.includes(s)) c.push('pa');
    return c.join(' ');
  };
  const [t1, t2] = ord(ev, 'away', 'home'), pv = (s) => `<span class="lpx ${cls(s)}" ${pa.includes(s) ? 'title="Pago anticipado cobrado"' : ''}>${pa.includes(s) ? '<em class="pab">PA</em>' : ''}<i>${s === 'home' ? 'L' : s === 'away' ? 'V' : 'X'}</i> ${pp?.[s] != null ? pctEs(pp[s]) : '–'}</span>`;
  const draw = pp ? `<span class="lps">${pv(t1)}${pp.draw != null ? pv('draw') : ''}${pv(t2)}</span>` : '';
  const oddsDef = homeFirst(ev) ? [['1', L.mlHome], ['X', L.mlDraw], ['2', L.mlAway]] : [[ev.away_abbr, L.mlAway], [ev.home_abbr, L.mlHome]];
  const odds = S.lv.odds && st !== 'post' ? `<div class="lodds">${oddsDef.map(([k, v]) => `<span><i>${esc(k)}</i>${v ? fmtOdd(v) : '–'}</span>`).join('')}</div>` : '';
  const top = [opt.league ? `<span class="ltag2">${esc(LG_META[ev.sport_key]?.[0] || '')}</span>` : '', opt.day ? `<span>${esc(dayLabel(dayOf(ev)))}</span>` : ''].join('');
  return `<div class="lrow ${st}" data-open="${esc(ev.id)}"><div class="lti">${top}<span>${fmtTime(ev.commence_time)}</span>${rowStatus(ev)}</div>
    <div class="lteams"><div class="lpair">${ord(ev, 'away', 'home').map(team).join('')}${draw}</div>${odds}</div>
    <button class="lstar ${favs.has(ev.id) ? 'on' : ''}" data-mfav="${esc(ev.id)}" aria-label="Favorito">${favs.has(ev.id) ? '★' : '☆'}</button></div>`;
}
const CHEV = '<svg viewBox="0 0 24 24"><path d="M6 15l6-6 6 6"/></svg>';
function lvGroup(sk, rows, favs, opt) {
  const live = rows.filter((a) => a.ev.state === 'in').length, closed = S.lv.closed[sk];
  const [name, area] = LG_META[sk] || [sk, ''];
  return `<div class="lgroup"><button class="lghead" data-lgtoggle="${sk}">${logoImg(rows.find((a) => a.ev.league_logo)?.ev.league_logo, 'lglogo')}<div><b>${esc(name)}</b><span class="mut tiny">${esc(area)}</span></div>
    <span class="lgcount">${live ? `<em>${live}</em>/` : ''}${rows.length}</span><span class="lgchev ${closed ? 'closed' : ''}">${CHEV}</span></button>
    ${closed ? '' : rows.map((a) => lvRow(a, favs, opt)).join('')}</div>`;
}
const groupBy = (list) => { const g = {}; for (const a of list) (g[a.ev.sport_key] ||= []).push(a); return LG_ORDER.filter((k) => g[k]).map((k) => [k, g[k]]); };

function viewHoy() {
  const LV = S.lv, all = S.analysis, favs = getMFavs(), today = todayKey();
  const minK = addDays(today, DAY_MIN), maxK = [addDays(today, DAY_MAX), ...all.map((a) => dayOf(a.ev))].sort().pop();
  if (S.calLiga !== S.liga) { S.calLiga = S.liga; S.calDay = null; S.calAuto = true; }
  if (!S.calDay || S.calDay < minK || S.calDay > maxK) S.calDay = today;
  // NBA/NFL: si hoy no hay partidos, se abre el primer día que tenga
  if (S.calAuto && S.updated) { S.calAuto = false; if (!all.some((a) => dayOf(a.ev) === S.calDay)) S.calDay = all.filter((a) => a.ev.state !== 'post').map((a) => dayOf(a.ev)).sort()[0] || today; }
  const k = S.calDay;
  const dayList = all.filter((a) => dayOf(a.ev) === k && fcVisible(a));
  let list = LV.tab === 'fav' ? all.filter((a) => favs.has(a.ev.id)) : dayList;
  const cnt = (st) => list.filter((a) => a.ev.state === st).length;
  const nIn = cnt('in'), nPost = cnt('post'), nPre = cnt('pre');
  if (LV.filter) list = list.filter((a) => a.ev.state === LV.filter);
  const tab = (t, lab) => `<button class="${LV.tab === t ? 'on' : ''}" data-lvtab="${t}">${lab}</button>`;
  const fchip = (f, lab, n) => `<button class="lf ${f === 'in' ? 'live' : ''} ${LV.filter === f ? 'on' : ''}" data-lf="${f}">${lab}${n != null ? ` (${n})` : ''}</button>`;
  const next = addDays(k, 1), crosses = S.liga !== 'fc' && dayList.some((a) => limaDay(a.ev.commence_time) !== k);
  const night = crosses ? `Noche del ${wd(k, 'long')} ${dnum(k)} al ${wd(next, 'long')} ${dnum(next)} de ${monthOf(next)}` : '';
  let body;
  if (LV.tab === 'comps') {
    const keys = LG_ORDER.filter((sk) => all.some((a) => a.ev.sport_key === sk));
    const item = (sk, name, area, logo, n) => `<button class="lcomp ${(S.liga !== 'fc' || S.fc === sk) ? 'on' : ''}" data-lcomp="${sk}">${logoImg(logo, 'lglogo')}<div><b>${esc(name)}</b><span class="mut tiny">${esc(area)}</span></div><span class="lgcount">${n}</span></button>`;
    body = (S.liga === 'fc' ? `<button class="lcomp ${S.fc === 'all' ? 'on' : ''}" data-lcomp="all"><i class="nologo lglogo"></i><div><b>Todas las competiciones</b><span class="mut tiny">${all.filter((a) => dayOf(a.ev) === k).length} partidos este día</span></div></button>` : '')
      + keys.map((sk) => { const rows = all.filter((a) => a.ev.sport_key === sk); return item(sk, ...(LG_META[sk] || [sk, '']), rows.find((a) => a.ev.league_logo)?.ev.league_logo, rows.filter((a) => dayOf(a.ev) === k).length); }).join('')
      || `<div class="lempty mut">${S.updated ? 'Sin competiciones cargadas.' : 'Cargando…'}</div>`;
  } else {
    const groups = groupBy(list);
    body = groups.map(([sk, rows]) => lvGroup(sk, rows, favs, { day: LV.tab === 'fav' })).join('')
      || `<div class="lempty mut">${!S.updated || S.pastBusy ? 'Cargando partidos…' : LV.tab === 'fav' ? 'Toca la ☆ de un partido para guardarlo aquí.' : LV.filter ? 'No hay partidos con este filtro.' : `No hay partidos ${k === today ? 'hoy' : 'este día'}.`}</div>`;
  }
  const filt = S.liga === 'fc' && S.fc !== 'all' && LV.tab !== 'comps' ? `<div class="lnight"><button class="lchip on" data-lcomp="all">${esc(LG_META[S.fc]?.[0] || '')} ✕</button></div>` : '';
  const left = `<div class="card lvmain">
    <div class="lvtabs">${tab('all', 'Todos')}${tab('fav', 'Favoritos')}${tab('comps', 'Competiciones')}
      <div class="lday"><button data-lday="-1" ${k <= minK ? 'disabled' : ''} aria-label="Día anterior">‹</button><b>${esc(dayLabel(k))}</b><button data-lday="1" ${k >= maxK ? 'disabled' : ''} aria-label="Día siguiente">›</button></div></div>
    ${LV.tab === 'comps' ? '' : `<div class="lvbar">${fchip('in', 'En vivo', nIn)}${fchip('post', 'Finalizados', nPost)}${fchip('pre', 'Próximos', nPre)}
      <label class="ltog">Cuotas <button class="tog ${LV.odds ? 'on' : ''}" data-lodds="1" aria-label="Mostrar cuotas"><i></i></button></label></div>`}
    ${night ? `<div class="lnight mut tiny">${esc(cap(night))} · hora Lima</div>` : ''}${filt}
    ${body}</div>`;
  return `<div class="lv"><div class="lvleft">${left}</div><aside class="lvside">${featPanel(favs)}</aside></div>`;
}

// Destacados: en vivo primero, luego las competiciones más importantes, partidos parejos y los más cercanos
function featuredList() {
  const now = Date.now();
  const score = (a) => {
    const ev = a.ev, p = probsOf(a); let s = (LG_WEIGHT[ev.sport_key] || 4) * 10;
    if (ev.state === 'in') s += 60;
    if (p?.home != null && p?.away != null) s += 15 * (1 - Math.abs(p.home - p.away));
    return s - Math.max(0, (new Date(ev.commence_time) - now) / 36e5) * 0.6;
  };
  return S.analysis.filter((a) => a.ev.state !== 'post').map((a) => [a, score(a)]).sort((x, y) => y[1] - x[1]).map((x) => x[0]);
}
function featCard(a) {
  const ev = a.ev, p = probsOf(a), L = ev.lines || {}, soc = homeFirst(ev);
  const big = (s) => `<div class="fteam">${logoImg(teamLogo(ev, s), 'flogo')}<b>${esc(teamName(ev, s))}</b></div>`;
  const mid = ev.state === 'pre'
    ? `<div class="fmid"><b class="ftime">${fmtTime(ev.commence_time)}</b><span class="mut tiny">${esc(fmtDay(ev.commence_time))} · hora Lima</span></div>`
    : `<div class="fmid"><b class="fscore ${ev.state === 'in' ? 'live' : ''}">${ord(ev, esc(ev.score?.[0]), esc(ev.score?.[1])).join(' - ')}</b><span class="${ev.state === 'in' ? 'livec' : 'mut'} tiny">${esc(ev.state === 'in' ? liveClock(ev) : 'Final')}</span></div>`;
  const opts = soc ? ['home', 'draw', 'away'] : ['away', 'home'];
  const fav = prePick(ev) || (p ? opts.reduce((b, s) => ((p[s] ?? -1) > (p[b] ?? -1) ? s : b), opts[0]) : null); // favorita de antes del partido
  const pill = (s) => `<div class="fpill ${fav === s ? 'on' : ''}">${s === 'draw' ? '<i class="x">X</i>' : logoImg(teamLogo(ev, s))}<span><b>${pctEs(p?.[s])}</b><small>${p?.[s] ? 'justa ' + fmtOdd(1 / p[s]) : ''}</small></span></div>`;
  const price = (s) => (s === 'home' ? L.mlHome : s === 'away' ? L.mlAway : L.mlDraw);
  const oddLab = (s) => (s === 'draw' ? 'X' : soc ? (s === 'home' ? '1' : '2') : esc(s === 'home' ? ev.home_abbr : ev.away_abbr));
  const hasOdds = opts.some((s) => price(s));
  return `<div class="card feat">
    <div class="fhead">${logoImg(ev.league_logo, 'lglogo')}<b>${esc(LG_META[ev.sport_key]?.[0] || '')}</b>${ev.stage === 'final' ? '<span class="chip okc">Final</span>' : ''}</div>
    <div class="fmain" data-open="${esc(ev.id)}">${ord(ev, big('away'), big('home')).join(mid)}</div>
    <div class="fbox"><div class="fwh"><b>¿Quién gana?${isKO(ev) ? ' (90 min)' : ''}</b><span class="mut tiny">${esc(p?.src || 'Modelo calculándose…')}</span></div>
      <div class="fpills" style="--n:${opts.length}">${opts.map(pill).join('')}</div></div>
    <div class="fbox"><div class="fwh"><b>Cuotas ${soc ? '1X2' : 'ganador'}</b>${ev.state === 'in' ? '<span class="livec tiny">En vivo</span>' : ''}<span class="mut tiny">${hasOdds ? esc(ev.provider || 'Casa') : 'la casa aún no publica'}</span></div>
      <div class="frow" style="--n:${opts.length}">${opts.map((s) => `<div class="fodd"><i>${oddLab(s)}</i><b>${price(s) ? fmtOdd(price(s)) : '–'}</b></div>`).join('')}</div>
      <button class="flink" data-open="${esc(ev.id)}">Ver partido y más mercados ›</button></div></div>`;
}
function featPanel(favs) {
  const list = featuredList();
  if (!list.length) return `<div class="card lempty mut">${S.updated ? 'No hay partidos próximos para destacar.' : 'Cargando destacados…'}</div>`;
  const n = Math.min(5, list.length), i = ((S.lv.feat % n) + n) % n;
  const dots = Array.from({ length: n }, (_, j) => `<button class="${j === i ? 'on' : ''}" data-featgo="${j}" aria-label="Destacado ${j + 1}"></button>`).join('');
  const more = list.filter((_, j) => j !== i).slice(0, 6);
  return `${featCard(list[i])}
    <div class="fnav"><button data-feat="-1">‹ Anterior</button><div class="dots">${dots}</div><button data-feat="1">Siguiente ›</button></div>
    ${more.length ? `<div class="card hl"><h4>PARTIDOS DESTACADOS</h4>${more.map((a) => lvRow(a, favs, { league: true, day: true })).join('')}</div>` : ''}
    ${topPerformersCard()}`;
}
// Mejores actuaciones individuales del día elegido (partidos en vivo o terminados)
function topPerformers() {
  const k = S.calDay || todayKey(), out = []; let loading = 0;
  const games = S.analysis.filter((a) => dayOf(a.ev) === k && a.ev.state !== 'pre' && fcVisible(a));
  for (const { ev } of games) {
    if (homeFirst(ev)) {
      const sum = need('sum', ev.id, sumUrl(ev.path, ev.id)); if (sum === undefined) { loading++; continue; }
      for (const t of sum?.rosters || []) {
        const side = t.homeAway === 'home' ? 'home' : 'away';
        for (const r of t.roster || []) {
          const v = Object.fromEntries((r.stats || []).map((s) => [s.name, +s.value || 0]));
          const g = v.totalGoals || 0, as = v.goalAssists || 0, sot = v.shotsOnTarget || 0, sv = v.saves || 0;
          const score = g * 4 + as * 3 + sot * 0.7 + sv * 0.5;
          if (score < 2.5) continue;
          const parts = [g ? `${g} gol${g > 1 ? 'es' : ''}` : '', as ? `${as} asist.` : '', sot ? `${sot} a puerta` : '', sv >= 3 ? `${sv} atajadas` : ''].filter(Boolean);
          out.push({ ev, side, pid: r.athlete?.id, name: r.athlete?.displayName, line: parts.join(' · '), score, stat: g ? 'SG' : as ? 'SAST' : sv >= 3 ? 'SV' : 'SOT' });
        }
      }
    } else {
      for (const l of ev.leaders || []) {
        const n = (re) => +((l.line || '').match(re)?.[1] || 0);
        let score, line;
        if (l.cat === 'rating') { const p = n(/(\d+) PTS/), rb = n(/(\d+) REB/), as = n(/(\d+) AST/); score = p + 1.2 * rb + 1.5 * as; line = [p && `${p} pts`, rb && `${rb} reb`, as && `${as} ast`].filter(Boolean).join(' · '); }
        else { const y = n(/(\d+) YDS/), td = n(/(\d+) TD/); score = (l.cat === 'passingYards' ? y / 25 + td * 4 : y / 10 + td * 6) * 1.6; line = `${y} yds ${l.cat === 'passingYards' ? 'de pase' : l.cat === 'rushingYards' ? 'por tierra' : 'de recepción'}${td ? ` · ${td} TD` : ''}`; }
        out.push({ ev, side: l.side, pid: l.pid, name: l.name, line, score, stat: S.liga === 'nba' ? 'PTS' : '' });
      }
    }
  }
  return { list: out.sort((x, y) => y.score - x.score).slice(0, 8), loading, games: games.length };
}
function topPerformersCard() {
  const { list, loading, games } = topPerformers();
  const k = S.calDay || todayKey();
  const body = list.map((x, i) => {
    const ev = x.ev, abbr = x.side === 'home' ? ev.home_abbr : ev.away_abbr, rival = x.side === 'home' ? ev.away_abbr : ev.home_abbr;
    const go = x.pid && x.stat !== '' ? `data-openpl="${esc(ev.id)}|${x.side}|${esc(x.pid)}|${x.stat}"` : `data-open="${esc(ev.id)}"`;
    return `<div class="tp" ${go}><span class="tpn">${i + 1}</span>${logoImg(teamLogo(ev, x.side))}<div><b>${esc(x.name)}</b><span class="mut tiny">${esc(abbr)} vs ${esc(rival)}${ev.state === 'in' ? ' · <span class="livec">en vivo</span>' : ''}</span></div><span class="tpl">${esc(x.line)}</span></div>`;
  }).join('');
  const empty = !games ? `Aún no hay partidos jugados ${k === todayKey() ? 'hoy' : 'este día'}.` : loading ? 'Cargando estadísticas de los partidos…' : 'Sin actuaciones destacadas todavía.';
  return `<div class="card hl"><h4>MEJORES ACTUACIONES · ${esc(dayLabel(k).toUpperCase())}</h4>${body || `<p class="lempty mut">${empty}</p>`}
    ${body ? '<p class="mut tiny tpfoot">Toca un jugador para ver su perfil y agregar sus mercados al boleto.</p>' : ''}</div>`;
}
// Picks: solo los que pasan las reglas de cada modelo (10 pp, umbrales, cuota mínima)
const SIDE_LABEL = (ev, m, side, lines) => {
  if (m === 'h2h') return side === 'home' ? ev.home_team : side === 'away' ? ev.away_team : 'Empate';
  if (m === 'spreads') { const l = side === 'home' ? lines.spreadHome : -lines.spreadHome; return (side === 'home' ? ev.home_abbr : ev.away_abbr) + ' ' + signed(l); }
  if (m === 'totals') return (side === 'Over' ? 'Más de ' : 'Menos de ') + String(lines.total).replace('.', ',');
  return side;
};
function allPicks() {
  const out = [];
  for (const [ai, a] of S.analysis.entries()) {
    const ev = a.ev, pr = ev.pred; if (!pr || ev.state !== 'pre' || !fcVisible(a)) continue;
    for (const pk of pr.picks || []) {
      const mi = a.markets.findIndex((m) => m.market === pk.market);
      const m = a.markets[mi];
      const name = pk.market === 'h2h' ? (pk.side === 'home' ? ev.home_team : pk.side === 'away' ? ev.away_team : 'Draw') : pk.market === 'spreads' ? (pk.side === 'home' ? ev.home_team : ev.away_team) : pk.side;
      const o = m?.outcomes.find((x) => x.name === name);
      const price = pk.price ?? o?.best.price;
      // Nada obvio ni casi imposible (igual que en Props): cuota 1,40-4,00 y el modelo entre 30 % y 75 %
      if (!price || price < PROP_ODDS[0] || price > PROP_ODDS[1] || pk.p < PROP_P[0] || pk.p > PROP_P[1]) continue;
      out.push({ ai, a, mi, o, pk, price, ev_: price ? pk.p * price - 1 : null, label: SIDE_LABEL(ev, pk.market, pk.side, ev.lines) });
    }
  }
  return out.sort((x, y) => (y.ev_ ?? 0) - (x.ev_ ?? 0));
}
function viewValor() {
  const picks = allPicks();
  const isSoccer = S.liga === 'fc';
  const rules = S.liga === 'nba' ? 'NBA v2.5: sin pick si el modelo se separa >10 pp del mercado; ventaja solo si el hándicap difiere ≥3 pts o el total ≥8 pts de la línea de la casa.'
    : S.liga === 'nfl' ? 'NFL: sin pick si se separa >10 pp del mercado; solo es apostable una cuota de la casa que supere la cuota justa del modelo.'
    : 'Fútbol v4: sin pick si se separa >10 pp de la casa; solo si la casa paga la cuota mínima (justa × 1,10). Máximo 1% del banco, sin combinadas, sin favoritos obvios.';
  const head = `<h2>Picks del modelo</h2><p class="mut tiny" style="margin-bottom:12px">${rules} Solo cuotas entre 1,40 y 4,00 con el modelo entre 30 % y 75 %: nada obvio ni casi imposible. La probabilidad mostrada es siempre la del modelo.</p>`;
  const rev = S.analysis.filter((a) => a.ev.pred?.verdict === 'Revisar' && a.ev.state === 'pre');
  const revHtml = rev.length ? `<div class="card" style="margin-top:12px"><h4>REVISAR (&gt;10 pp con la casa)</h4>${rev.map((a) => `<div class="row-link" data-open="${esc(a.ev.id)}"><b>${esc(matchName(a.ev))}</b> <span class="mut tiny">${esc(a.ev.pred.verdictWhy)}</span></div>`).join('')}</div>` : '';
  if (S.modelStatus) return head + `<div class="card empty">${esc(S.modelStatus)}</div>`;
  if (!picks.length) return head + `<div class="card empty">Ahora mismo ningún partido cumple las reglas del modelo. Lo normal es que la mayoría salgan “No apostar”.</div>` + revHtml;
  return head + picks.map(({ ai, a, mi, o, pk, price, ev_, label }) => {
    const stakePct = isSoccer ? Math.min(0.01, kelly(pk.p, price) / 4) : kelly(pk.p, price) / 4;
    const added = o && inSlip(a, a.markets[mi], o);
    return `<div class="card vb">
      <div><div class="pick">${esc(label)} <span class="mut" style="font-weight:600">@ ${price ? fmtOdd(price) : '—'}</span></div>
        <div class="meta"><a class="lnk" data-open="${esc(a.ev.id)}">${esc(matchName(a.ev, true))}</a> · ${MKT[pk.market]} · ${fmtDay(a.ev.commence_time)} ${fmtTime(a.ev.commence_time)}</div></div>
      <div class="ev"><span class="mut tiny">Prob. modelo</span>${pct1(pk.p)}</div>
      <div class="nums"><span>Cuota justa <b>${fmtOdd(1 / pk.p)}</b></span>${isSoccer ? `<span>Cuota mínima <b>${fmtOdd(1.1 / pk.p)}</b></span>` : ''}<span>Valor esperado <b class="${ev_ > 0 ? 'good' : 'bad'}">${ev_ != null ? signed((ev_ * 100).toFixed(1)) + ' %' : 'N/D'}</b></span><span>Stake ${isSoccer ? '(máx. 1%)' : '¼ Kelly'} <b>${pct(stakePct)}</b> (${money(bankroll() * stakePct)})</span>${pk.why ? `<span>${esc(pk.why)}</span>` : ''}${pk.caution ? `<span class="warn">⚠ ${esc(pk.caution)}</span>` : ''}</div>
      ${o ? `<button class="add ${added ? 'in' : ''}" data-add="${ai}|${mi}|${a.markets[mi].outcomes.indexOf(o)}">${added ? '✓ En boleto' : '+ Boleto'}</button>` : ''}
    </div>`;
  }).join('') + revHtml + `<p class="mut tiny" style="margin-top:10px">Análisis probabilístico, no garantía. Apuesta solo lo que puedas perder.</p>`;
}
// ---------- Boleto: combinada o sencillas, y apuestas registradas ----------
const betsKey = () => 'bets:' + (S.user?.uid || 'anon');
const getBets = () => store.get(betsKey(), []);
const setBets = (b) => store.set(betsKey(), b);
const parseOdd = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.')); return isFinite(n) && n > 1 ? n : null; };
const prod = (arr) => arr.reduce((t, x) => t * x, 1);
function viewBoleto() {
  const s = getSlip(), mode = (S.slipMode ||= 'combo');
  const legs = s.map((x, i) => `<div class="leg">
      <div><b>${esc(x.pick)}</b><div class="mut tiny">${esc(x.game)} · ${esc(x.market)}</div>
        <div class="mut tiny">${x.pModel != null ? `modelo ${pctEs(x.pModel)}` : 'sin prob. del modelo'} · ${x.price ? `cuota ${fmtOdd(x.price)}${x.book ? ' (' + esc(x.book) + ')' : ''}` : 'sin cuota'}</div></div>
      <label class="legodd"><span class="mut tiny">Cuota</span><input inputmode="decimal" placeholder="—" value="${x.price ? String(x.price).replace('.', ',') : ''}" data-legodd="${i}"></label>
      ${mode === 'single' || s.length === 1 ? `<label class="legodd"><span class="mut tiny">Importe</span><input inputmode="decimal" placeholder="0" value="${x.stake || ''}" data-legstake="${i}"></label>` : ''}
      <button class="x" data-del="${i}" aria-label="Quitar">×</button></div>`).join('');
  let slipHtml;
  if (!s.length) slipHtml = `<div class="card empty">Tu boleto está vacío. Agrega selecciones desde “Props”, “Picks” o la página de un partido.</div>`;
  else {
    const ps = s.map((x) => x.pModel), allP = ps.every((p) => p != null), p = allP ? prod(ps) : null;
    const odds = s.map((x) => x.price), allO = odds.every((o) => o), combo = allO ? prod(odds) : null;
    const sameGame = new Set(s.map((x) => x.eventId || x.game)).size < s.length;
    const evv = p != null && combo ? p * combo - 1 : null;
    const comboBox = mode === 'combo' && s.length > 1 ? `
      <div class="kpis">
        <div class="card"><span>Probabilidad estimada</span><b>${p != null ? pctEs(p) : '—'}</b></div>
        <div class="card"><span>Cuota justa</span><b>${p ? fmtOdd(1 / p) : '—'}</b></div>
        <div class="card"><span>Cuota combinada</span><b>${combo ? fmtOdd(combo) : '—'}</b></div>
        <div class="card"><span>Valor</span><b class="${evv == null ? 'mut' : evv > 0 ? 'good' : 'bad'}">${evv == null ? (allO ? 'Falta alguna probabilidad' : 'Falta alguna cuota') : signed((evv * 100).toFixed(1)) + ' %'}</b></div>
      </div>
      <p class="mut tiny">Multiplica las probabilidades como si fueran independientes.${sameGame ? ' <b class="warn">Ojo: hay selecciones del mismo partido; suelen estar relacionadas y la probabilidad real puede ser distinta.</b>' : ''}</p>` : '';
    const reg = mode === 'combo' && s.length > 1 ? `
      <div class="card regbox"><h4>¿LA HAS JUGADO? REGÍSTRALA</h4>
        <div class="regrow"><label>Importe<input id="regStake" inputmode="decimal" placeholder="0" value="${S.regStake || ''}"></label>
          <label>Cuota que te dieron<input id="regOdds" inputmode="decimal" placeholder="${combo ? String(combo.toFixed(2)).replace('.', ',') : '—'}" value="${S.regOdds || ''}"></label></div>
        <div class="regfoot"><span class="mut">Cobras <b class="acc">${(() => { const st = parseOdd(S.regStake) || +String(S.regStake || '').replace(',', '.') || 0, od = parseOdd(S.regOdds) || combo; return st && od ? money(st * od) : '–'; })()}</b></span>
          <button class="btn google" data-act="regcombo">Registrar combinada</button></div>
        <p class="mut tiny">Se guarda en «Mis apuestas» y la sigues en directo durante el partido.</p></div>`
      : `<div class="card regbox"><h4>¿LAS HAS JUGADO? REGÍSTRALAS</h4><p class="mut tiny">Pon el importe en cada selección (y la cuota que te dieron) y regístralas como apuestas sencillas.</p>
        <div class="regfoot"><span class="mut">Total apostado <b class="acc">${money(s.reduce((t, x) => t + (+String(x.stake || 0).replace(',', '.') || 0), 0))}</b></span><button class="btn google" data-act="regsingles">Registrar sencillas</button></div></div>`;
    slipHtml = `<div class="card legs">${legs}</div>${comboBox}${reg}
      <div class="slipacts"><button class="linkbtn" data-act="clear">Vaciar boleto</button></div>`;
  }
  const modeSeg = s.length > 1 ? `<div class="seg"><button data-slipmode="combo" class="${mode === 'combo' ? 'on' : ''}">Combinada</button><button data-slipmode="single" class="${mode === 'single' ? 'on' : ''}">Sencillas</button></div>` : '';
  return `<div class="bhead"><div><h2 style="margin:0">Boleto</h2><span class="mut">${s.length} selecci${s.length === 1 ? 'ón' : 'ones'}${s.length > 1 ? ' · ' + (mode === 'combo' ? 'combinada' : 'sencillas') : ''}</span></div>${modeSeg}</div>
    ${slipHtml}${viewBets()}`;
}
// Fecha de la apuesta: si el partido ya empezó o se jugó (apuesta registrada tarde), la del partido; así la banca queda en orden
const betWhen = (legs) => Math.min(Date.now(), ...legs.map((l) => new Date(l.time).getTime()).filter((t) => isFinite(t)));
function registerBet(type) {
  const s = getSlip(); if (!s.length) return;
  const bets = getBets();
  if (type === 'combo') {
    const stake = +String(S.regStake || '').replace(',', '.') || 0;
    const odds = parseOdd(S.regOdds) || (s.every((x) => x.price) ? Math.round(prod(s.map((x) => x.price)) * 100) / 100 : null);
    if (!stake) { alert('Pon el importe que apostaste.'); return; }
    bets.unshift({ id: 'b' + Date.now(), date: betWhen(s), type: 'combo', legs: s, stake, odds });
  } else {
    const legs = s.filter((x) => +String(x.stake || '').replace(',', '.') > 0);
    if (!legs.length) { alert('Pon el importe en al menos una selección.'); return; }
    for (const x of legs) bets.unshift({ id: 'b' + Date.now() + Math.random().toString(36).slice(2, 6), date: betWhen([x]), type: 'single', legs: [x], stake: +String(x.stake).replace(',', '.'), odds: x.price || null });
  }
  setBets(bets); setSlip([]); S.regStake = S.regOdds = ''; render();
}

// Estado en vivo de una selección de partido (ganador, hándicap, total, ambos marcan, 1.er tiempo o estadística)
// ESPN no siempre manda el periodo y el reloj en el resumen: si faltan, salen de los parciales y de la última jugada
const lastPlay = (sum) => playsOf(sum).slice(-1)[0];
const perOf = (sum) => { const c = sum?.header?.competitions?.[0] || {}; return c.status?.period || Math.max(0, ...(c.competitors || []).map((x) => (x.linescores || []).length), lastPlay(sum)?.period?.number || 0); };
const clockOf = (sum) => sum?.header?.competitions?.[0]?.status?.displayClock ?? lastPlay(sum)?.clock?.displayValue;
function gameLegLive(it) {
  if (!it.eventId || !it.path) return null;
  const sum = liveSum(it);
  if (!sum) return sum;
  const comp = sum.header?.competitions?.[0]; const st = comp?.status || {}; let state = st.type?.state || 'pre';
  const cs = comp?.competitors || [];
  const H = cs.find((c) => c.homeAway === 'home'), A = cs.find((c) => c.homeAway === 'away');
  // Aplazado o suspendido: ESPN lo da por cerrado 0-0, pero la apuesta sigue pendiente
  if (state === 'post' && st.type?.completed === false) state = 'pre';
  let hs = +H?.score || 0, as = +A?.score || 0;
  const ls90 = (c) => (c?.linescores || []).map((l) => +l.displayValue || 0);
  // Fútbol con prórroga: los mercados de partido se cierran a los 90 minutos
  if (it.path.startsWith('soccer') && !['stat', 'adv', 'advm'].includes(it.mk) && Math.max(ls90(H).length, ls90(A).length) > 2) { hs = ls90(H)[0] + ls90(H)[1]; as = ls90(A)[0] + ls90(A)[1]; if (state === 'in') state = 'post'; }
  const sel = it.sel || (it.oname === 'Draw' ? 'draw' : it.oname === it.homeName ? 'home' : it.mk === 'totals' ? (it.oname === 'Over' ? 'over' : 'under') : 'away');
  const ou = (v) => (sel === 'over' ? v > it.point : v < it.point);
  let ok = null, extra = '', push = false;
  if (it.mk === 'adv' || it.mk === 'advm') {
    const w = advWinner(it, sum), me = String((sel === 'home' ? H : A)?.team?.id || '');
    ok = w ? w.id === me && (it.mk === 'adv' || w.how === it.sname) : sel === 'home' ? hs > as : as > hs;
    if (w) { state = 'post'; extra = `Pasó ${((w.id === String(H?.team?.id) ? H : A)?.team?.abbreviation) || ''} ${ADV_M[w.how]}`; } else if (state === 'post') { state = 'in'; extra = 'Falta la vuelta'; }
  } else if (Q_MK.includes(it.mk)) { const r = quarterLeg(it, sum, H, A, state); ok = r.ok; extra = r.extra; state = r.state; push = !!r.push; }
  else if (it.mk === 'h2h') ok = sel === 'draw' ? hs === as : sel === 'home' ? hs > as : as > hs;
  else if (it.mk === 'dc') ok = sel === '1x' ? hs >= as : sel === 'x2' ? as >= hs : hs !== as;
  else if (it.mk === 'totals') { ok = ou(hs + as); push = hs + as === it.point; }
  else if (it.mk === 'spreads') { ok = sel === 'home' ? hs + it.point > as : as + it.point > hs; push = sel === 'home' ? hs + it.point === as : as + it.point === hs; }
  else if (it.mk === 'btts') ok = (hs > 0 && as > 0) === (sel === 'yes');
  else if (it.mk === 'teamtotals') { const v = it.team === 'home' ? hs : as; ok = ou(v); push = v === it.point; extra = `${v} ${it.path?.startsWith('soccer') ? (v === 1 ? 'gol' : 'goles') : 'pts'} de ${(it.team === 'home' ? H : A)?.team?.abbreviation || ''}`; }
  else if (it.mk === 'ht1x2' || it.mk === 'httotals' || it.mk === 'htteam') {
    const h1 = +H?.linescores?.[0]?.displayValue || 0, a1 = +A?.linescores?.[0]?.displayValue || 0;
    ok = it.mk === 'htteam' ? ou(it.team === 'home' ? h1 : a1) : it.mk === 'httotals' ? ou(h1 + a1) : sel === 'draw' ? h1 === a1 : sel === 'home' ? h1 > a1 : a1 > h1;
    if (state === 'in' && perOf(sum) >= 2) state = 'post'; // el 1.er tiempo ya terminó
    extra = `1.er tiempo ${h1}-${a1}`;
  } else if (it.mk === 'stat') {
    const t = sum.boxscore?.teams || [];
    const val = (c) => +((t.find((x) => String(x.team?.id) === String(c?.team?.id || c?.id))?.statistics || []).find((s) => s.name === it.sname)?.displayValue) || 0;
    const v = it.team === 'home' ? val(H) : it.team === 'away' ? val(A) : val(H) + val(A);
    ok = ou(v); extra = `${v} ${TSTAT[it.sname]?.short || ''}`;
  }
  const soccer = it.path.startsWith('soccer');
  const score = soccer ? `${H?.team?.abbreviation || ''} ${hs} – ${as} ${A?.team?.abbreviation || ''}` : `${A?.team?.abbreviation || ''} ${as} – ${hs} ${H?.team?.abbreviation || ''}`;
  return { state, detail: st.type?.shortDetail || '', score: extra ? `${extra} · ${score}` : score, ok, push: push && state === 'post', p: push && state === 'post' ? null : state === 'post' ? (ok ? 1 : 0) : state === 'pre' ? it.pModel : null };
}
// Probabilidad en vivo de una apuesta de jugador (misma lógica que el seguimiento)
function propLiveP(it) {
  const L = liveStat(it); if (!L) return { state: L === undefined ? 'loading' : 'na', p: null };
  if (L.state === 'pre') return { state: 'pre', p: it.pModel };
  if (!L.found) return { state: L.state, p: null };
  const cur = L.cur ?? 0;
  let remFrac = L.state === 'post' ? 0 : 1 - L.elapsed;
  if (!it.path.startsWith('soccer') && it.avgMin && L.min != null && L.state !== 'post') remFrac = Math.max(0, Math.min(remFrac * 1.15, (it.avgMin - L.min) / it.avgMin));
  if (it.path.startsWith('soccer') && L.subbedOut) remFrac = 0;
  const lam = Math.max(it.proj * remFrac, 1e-6);
  const k = it.side === 'under' ? Math.ceil(it.line) - 1 - cur : Math.floor(it.line) - cur;
  const cdf = (x) => (x < 0 ? 0 : poissonCdf(x, lam));
  const p = L.state === 'post' ? (it.side === 'under' ? (cur < it.line ? 1 : 0) : (cur > it.line ? 1 : 0)) : it.side === 'under' ? cdf(k) : 1 - cdf(k);
  return { state: L.state, p };
}
function legLiveHtml(it) {
  if (it.pid) return trackBox(it);
  const g = gameLegLive(it);
  if (g === undefined) return `<div class="track mut tiny">Cargando…</div>`;
  if (!g) return '';
  if (g.state === 'pre') return `<div class="track"><span class="mut tiny">Aún no empieza${it.pModel != null ? ` · modelo ${pctEs(it.pModel)}` : ''}</span></div>`;
  const cls = g.push ? 'warn' : g.state === 'post' ? (g.ok ? 'ok' : 'bad') : g.ok ? 'ok' : 'warn';
  const txt = g.push ? 'Devuelta' : g.state === 'post' ? (g.ok ? 'Ganada' : 'Perdida') : g.ok ? 'Va ganando' : 'Va perdiendo';
  return `<div class="track ${cls}"><div class="trow"><span class="chip ${cls === 'ok' ? 'okc' : cls}">${txt}</span><span><b>${esc(g.score)}</b> · ${esc(g.detail)}</span></div></div>`;
}
// Estado de una apuesta registrada. Cuando se decide (ganada/perdida) se guarda en el registro para el perfil.
function betState(b) {
  if (b.result) return { live: b.legs.map(() => ({ state: 'post', p: b.result === 'won' ? 1 : 0 })), lost: b.result === 'lost', won: b.result === 'won', void: b.result === 'void', odds: b.paidOdds ?? b.odds, pNow: null };
  const live = b.legs.map((it) => (it.pid ? propLiveP(it) : (gameLegLive(it) || { state: 'loading', p: null })));
  const lost = live.some((l) => l.state === 'post' && l.p === 0), act = live.filter((l) => !l.push), isVoid = !lost && !act.length, won = act.length > 0 && act.every((l) => l.state === 'post' && l.p === 1);
  const allP = act.length > 0 && act.every((l) => l.p != null), pNow = allP ? prod(act.map((l) => l.p)) : null;
  // cuota que se cobra: se quitan las selecciones devueltas (si se sabe su cuota)
  const odds = b.odds ? live.reduce((o, l, i) => (l.push && b.legs[i].price && live.length > 1 ? o / b.legs[i].price : o), b.odds) : b.odds;
  if (lost || won || isVoid) {
    const all = getBets(), x = all.find((y) => y.id === b.id);
    if (x && !x.result) { x.result = isVoid ? 'void' : won ? 'won' : 'lost'; if (odds !== b.odds) x.paidOdds = odds; x.settled = Date.now(); setBets(all); }
  }
  return { live, lost, won, void: isVoid, odds, pNow };
}
function betStats() {
  const bets = getBets(); let staked = 0, ret = 0, won = 0, lost = 0, pend = 0, pendStake = 0;
  for (const b of bets) {
    const s = betState(b);
    if (s.won) { won++; staked += b.stake; ret += s.odds ? b.stake * s.odds : b.stake; }
    else if (s.lost) { lost++; staked += b.stake; }
    else if (s.void) continue; // devuelta: no suma ni resta
    else { pend++; pendStake += b.stake; }
  }
  return { n: bets.length, won, lost, pend, pendStake, staked, net: ret - staked, roi: staked ? (ret - staked) / staked : null, noOdds: bets.filter((b) => b.result === 'won' && !b.odds).length };
}
// Gráfica de la banca: bankroll inicial + resultado de cada apuesta cerrada, en orden de fecha del partido
function bankChart() {
  const pts = getBets().map((b) => ({ b, s: betState(b) })).filter((x) => x.s.won || x.s.lost).sort((x, y) => x.b.date - y.b.date);
  if (!pts.length) return '';
  let v = bankroll();
  const ser = [{ d: pts[0].b.date, v }];
  for (const { b, s } of pts) { v += s.won ? (s.odds ? b.stake * s.odds : b.stake) - b.stake : -b.stake; ser.push({ d: b.date, v, won: s.won }); }
  const W = 640, Hh = 170, lo = Math.min(...ser.map((p) => p.v)), hi = Math.max(...ser.map((p) => p.v)), pad = (hi - lo) * 0.1 || hi * 0.05 || 1;
  const x = (i) => 8 + (i / Math.max(1, ser.length - 1)) * (W - 16), y = (val) => 8 + (1 - (val - lo + pad) / (hi - lo + 2 * pad)) * (Hh - 16);
  const d = ser.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join(' ');
  const up = v >= bankroll();
  const fd = (t) => new Date(t).toLocaleDateString('es-PE', { day: 'numeric', month: 'short', timeZone: TZ });
  return `<div class="bankc"><div class="bankh"><span class="mut tiny">Banca</span><b class="${up ? 'good' : 'bad'}">${money(v)}</b></div>
    <svg viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" class="bankg"><line x1="0" x2="${W}" y1="${y(bankroll())}" y2="${y(bankroll())}" class="bk0"/>
      <path d="${d} L${x(ser.length - 1)},${Hh} L${x(0)},${Hh} Z" class="bka ${up ? 'up' : 'dn'}"/><path d="${d}" class="bkl ${up ? 'up' : 'dn'}"/></svg>
    <div class="bankf mut tiny"><span>${fd(ser[0].d)}</span><span>${ser.length - 1} apuestas cerradas</span><span>${fd(ser[ser.length - 1].d)}</span></div></div>`;
}
function viewBets() {  const bets = getBets(); if (!bets.length) return '';
  const rows = bets.map((b) => {
    const { live, lost, won, void: isVoid, odds: bOdds, pNow } = betState(b);
    const status = isVoid ? ['', 'Devuelta'] : lost ? ['bad', 'Perdida'] : won ? ['ok', 'Ganada'] : live.some((l) => l.state === 'in') ? ['warn', 'En juego'] : ['', 'Pendiente'];
    const payout = bOdds ? b.stake * bOdds : null;
    const fair = payout && pNow != null && !lost && !won ? payout * pNow : null;
    const advice = fair != null && live.some((l) => l.state === 'in') ? `<div class="tiny">Cash out justo ≈ <b>${money(fair)}</b> (prob. de cobrar ahora ${pct1(pNow)}). Si tu casa ofrece más, conviene cobrar; si ofrece menos, mantener.</div>` : '';
    const amount = lost ? ' −' + money(b.stake) : won && payout ? ' +' + money(payout - b.stake) : '';
    const open = S.betOpen === b.id;
    return `<div class="card bet ${status[0]}">
      <div class="bettop"><div><b>${b.type === 'combo' ? `Combinada · ${b.legs.length}` : esc(b.legs[0].pick)}</b>
        <div class="mut tiny">${new Date(b.date).toLocaleDateString('es-PE', { day: 'numeric', month: 'short', timeZone: TZ })} · ${money(b.stake)}${b.odds ? ` a ${fmtOdd(b.odds)} · cobra ${money(payout)}` : ''}</div></div>
        <span class="chip ${status[0] === 'ok' ? 'okc' : status[0] || ''}">${status[1]}${amount}</span><button class="x" data-delbet="${esc(b.id)}" aria-label="Borrar">×</button></div>
      <div class="blegs">${b.legs.map((it) => { const n = legNow(it); return `<div class="bl"><i class="dot ${n.cls}"></i><span>${esc(it.pick)}${b.type === 'combo' ? ` <span class="mut tiny">· ${esc(it.game)}</span>` : ''}</span><b class="${n.cls}">${esc(n.val)}</b></div>`; }).join('')}</div>
      ${advice}
      <button class="linkbtn acc open-live" data-betopen="${esc(b.id)}">${open ? 'Ocultar el directo ▲' : 'Ver el directo ▼'}</button>
      ${open ? betLiveDetail(b) : ''}
    </div>`;
  }).join('');
  return `<h2 style="margin-top:26px">Mis apuestas</h2><p class="mut tiny">Se actualizan en vivo cada 30 s mientras estás aquí.</p>${rows}`;
}

function viewPerfil() {
  if (isGuest()) return `<h2>Perfil</h2>` + lockCard('Tu perfil, tu bankroll y el registro de predicciones del modelo');
  const u = S.user, r = registryStats(), bs = betStats();
  const f3 = (x) => x.toFixed(3).replace('.', ',');
  return `<h2>Perfil</h2>
    <div class="card profile">${u.photo ? `<img src="${esc(u.photo)}" alt="">` : ''}<div><b>${esc(u.name || 'Invitado')}</b><div class="mut tiny">${esc(u.email || 'Invitado (sin cuenta de Google)')}</div></div></div>
    <div class="card" style="margin-top:10px"><label>Bankroll<br><input id="bankIn" type="number" min="0" value="${bankroll()}" style="margin-top:8px;font:inherit;background:var(--surf2);color:var(--ink);border:1px solid var(--edge);border-radius:8px;padding:8px;width:160px"></label></div>
    <div class="card" style="margin-top:10px"><h4>MIS RESULTADOS</h4>${bankChart()}
      ${bs.n ? `<div class="pnl"><div class="card"><span class="mut tiny">Ganancia neta</span><b class="${bs.net > 0 ? 'good' : bs.net < 0 ? 'bad' : ''}">${bs.net >= 0 ? '+' : '−'}${money(Math.abs(bs.net))}</b></div><div class="card"><span class="mut tiny">ROI</span><b class="${bs.roi > 0 ? 'good' : bs.roi < 0 ? 'bad' : ''}">${bs.roi == null ? '–' : signed((bs.roi * 100).toFixed(1)) + ' %'}</b></div><div class="card"><span class="mut tiny">Ganadas / perdidas</span><b>${bs.won} / ${bs.lost}</b></div><div class="card"><span class="mut tiny">Pendientes</span><b>${bs.pend}</b></div></div>
      <p class="mut tiny">Apostado en apuestas cerradas: ${money(bs.staked)} · en juego o pendiente: ${money(bs.pendStake)}. Bankroll actual: <b>${money(bankroll() + bs.net)}</b> (inicial ${money(bankroll())} ${bs.net >= 0 ? '+' : '−'} ${money(Math.abs(bs.net))}).${bs.noOdds ? ` ${bs.noOdds} ganada(s) sin cuota registrada: cuentan sin ganancia.` : ''}</p>` : '<p class="mut tiny">Aún no registraste apuestas. Regístralas desde el Boleto y aquí verás tus ganancias y pérdidas.</p>'}
    </div>
    <div class="card" style="margin-top:10px"><h4>REGISTRO DE PREDICCIONES DEL MODELO</h4>
      <p class="mut tiny">Se guarda cada predicción antes del partido (en este navegador) y se compara con el resultado.</p>
      <div class="summary"><div class="card"><span class="mut tiny">Guardadas</span><b>${r.n}</b></div><div class="card"><span class="mut tiny">Con resultado</span><b>${r.settled}</b></div><div class="card"><span class="mut tiny">Con cuota</span><b>${r.mkt.n}</b></div></div>
      ${r.settled ? `<table><tr><th></th><th>Log-loss</th><th>Brier</th></tr><tr><td>Modelo</td><td>${f3(r.model.ll)}</td><td>${f3(r.model.br)}</td></tr>${r.mkt.n ? `<tr><td>Mercado</td><td>${f3(r.mkt.ll)}</td><td>${f3(r.mkt.br)}</td></tr>` : ''}</table><p class="mut tiny">Menos es mejor. Con pocos partidos no prueba nada.</p>` : '<p class="mut tiny">Aún no hay partidos terminados en el registro.</p>'}
    </div>
    <button class="btn ghost" data-act="logout" style="margin-top:14px;width:100%">Cerrar sesión</button>`;
}
// ---------- Página del equipo (#e/<liga>/<equipo>) ----------
// Calendario del equipo (jugados y próximos), clasificación con las últimas 5 y evolución de su puesto jornada a jornada
const teamHash = (sk, id) => `#e/${sk}/${id}`;
const scVal = (s) => (s && typeof s === 'object' ? s.displayValue ?? s.value : s);
function tEvents(list) {
  return (list || []).map((e) => {
    const c = e.competitions?.[0] || {}, side = (h) => { const x = (c.competitors || []).find((k) => k.homeAway === h) || {}; return { id: String(x.team?.id || ''), name: x.team?.shortDisplayName || x.team?.displayName || '', abbr: x.team?.abbreviation || '', logo: x.team?.logos?.[0]?.href || x.team?.logo || '', score: scVal(x.score), winner: x.winner }; };
    return { id: String(e.id), date: e.date, state: c.status?.type?.state || e.status?.type?.state || 'pre', detail: c.status?.type?.shortDetail || '', season: e.season?.year, stype: e.season?.type ?? e.seasonType?.id, home: side('home'), away: side('away'), venue: c.venue?.fullName || '', comp: e.league?.abbreviation || e.league?.name || '' };
  });
}
// Temporada completa de la liga (para las últimas 5 y la evolución del puesto)
function seasonEvents(path, year, start, stype) {
  // mes a mes desde el primer partido de la temporada (por año completo ESPN corta en 1000 partidos)
  const months = []; for (let d = new Date(start || Date.now()); d <= new Date(); d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push(`${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`);
  const pages = months.map((mm) => need('season', path + mm, `${espnBase(path)}/scoreboard?dates=${mm}&limit=1000`));
  if (pages.some((p) => p === undefined)) return undefined;
  const seen = new Set();
  return tEvents(pages.flatMap((p) => p?.events || [])).filter((e) => e.season === year && (stype == null || String(e.stype) === String(stype)) && e.state === 'post' && !seen.has(e.id) && seen.add(e.id)).sort((a, b) => new Date(a.date) - new Date(b.date));
}
// Resultado para un equipo: G / E / P
const resFor = (e, id) => { const me = e.home.id === id ? e.home : e.away, op = e.home.id === id ? e.away : e.home; return +me.score > +op.score ? 'W' : +me.score < +op.score ? 'L' : 'D'; };
const RES_ES = { W: 'G', D: 'E', L: 'P' };
// Entrenador actual. NBA/NFL: la plantilla de ESPN. Fútbol: ESPN solo trae la lista histórica, así que se usa
// Wikidata (la base de Wikipedia): «entrenador» del club sin fecha de fin. Se guarda 3 días en este navegador
const COACH = {};
// Fútbol: 1) la ficha de Wikipedia del club (campo «entrenador», en español y si no en inglés), que se actualiza rápido;
// 2) si no, Wikidata (entrenador sin fecha de fin); 3) si no se encuentra el club, búsqueda directa en Wikipedia
const WD = 'https://www.wikidata.org/w/api.php?format=json&origin=*&';
function wikiClean(v) {
  if (!v) return null;
  v = v.replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '').replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/\[\[(?:[^\]|]*\|)?([^\]]+)\]\]/g, '$1').replace(/'''?/g, '').replace(/<[^>]+>/g, '').replace(/\(.*?\)/g, '').trim();
  v = v.split(/\s*[,;]\s*/)[0].trim();
  return v && !/^[-–—?]*$/.test(v) ? v : null;
}
async function wikiInfobox(lang, title, keys) {
  const r = await getJ(`https://${lang}.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&prop=wikitext&section=0&format=json&origin=*&redirects=1`);
  const t = r?.parse?.wikitext?.['*'] || '';
  for (const k of keys) { const m = t.match(new RegExp('\\|\\s*' + k + '\\s*=\\s*([^\\n]*)', 'i')); const v = wikiClean(m?.[1]); if (v) return v; }
  return null;
}
const ES_KEYS = ['entrenador', 'dt', 'director técnico'], EN_KEYS = ['manager', 'head_coach', 'coach', 'headcoach'];
async function soccerCoach(name) {
  const vars = [...new Set([name, name.replace(/\s*\(.*?\)\s*/g, ' ').trim(), name.replace(/[()]/g, '').trim()])];
  let id = null;
  for (const q of vars) {
    for (const lang of ['en', 'es']) {
      const s = await getJ(`${WD}action=wbsearchentities&search=${encodeURIComponent(q)}&language=${lang}&type=item&limit=8`);
      const c = (s?.search || []).find((x) => /football|fútbol|futebol|soccer|club/i.test(x.description || '') && !/women|femen|youth|juvenil|reserve|under-|sub-\d|national|season|temporada/i.test(x.description || ''));
      if (c) { id = c.id; break; }
    }
    if (id) break;
  }
  if (id) {
    const e = (await getJ(`${WD}action=wbgetentities&ids=${id}&props=claims|sitelinks`))?.entities?.[id];
    const es = e?.sitelinks?.eswiki?.title, en = e?.sitelinks?.enwiki?.title;
    let v = (es && (await wikiInfobox('es', es, ES_KEYS))) || (en && (await wikiInfobox('en', en, EN_KEYS)));
    if (v) return v;
    const cl = (e?.claims?.P286 || []).filter((c) => !c.qualifiers?.P582 && c.mainsnak?.datavalue);
    cl.sort((a, b) => String(b.qualifiers?.P580?.[0]?.datavalue?.value?.time || '').localeCompare(String(a.qualifiers?.P580?.[0]?.datavalue?.value?.time || '')));
    const pid = cl[0]?.mainsnak.datavalue.value.id;
    if (pid) { const L = (await getJ(`${WD}action=wbgetentities&ids=${pid}&props=labels&languages=es|en`))?.entities?.[pid]?.labels; v = (L?.es || L?.en)?.value; if (v) return v; }
  }
  const s = await getJ(`https://es.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(vars[1] + ' club de fútbol')}&srlimit=1&format=json&origin=*`);
  const title = s?.query?.search?.[0]?.title;
  return title ? wikiInfobox('es', title, ES_KEYS) : null;
}
function teamCoach(path, id, name) {
  if (!path.startsWith('soccer')) {
    const r = need('roster', id, `${espnBase(path)}/teams/${id}/roster`);
    if (r === undefined) return undefined;
    const c = r?.coach?.[0]; return c ? `${c.firstName || ''} ${c.lastName || ''}`.trim() : null;
  }
  const k = path + id;
  if (k in COACH) return COACH[k];
  try { const c = JSON.parse(localStorage.getItem('coach:' + k) || 'null'); if (c && Date.now() - c.t < 3 * 864e5) return (COACH[k] = c.v); } catch {}
  COACH[k] = undefined;
  (async () => {
    let v = null;
    try { v = await soccerCoach(name); } catch {}
    COACH[k] = v;
    try { localStorage.setItem('coach:' + k, JSON.stringify({ t: Date.now(), v })); } catch {}
    rerenderDetail();
  })();
  return undefined;
}
function viewTeam() {
  // En una copa nacional no hay tabla: si el equipo es de primera, se muestra su liga
  const dom = { soccer_spain_copa_del_rey: 'soccer_spain_la_liga', soccer_germany_dfb_pokal: 'soccer_germany_bundesliga', soccer_italy_coppa_italia: 'soccer_italy_serie_a' }[S.team.sk];
  if (dom) { const t = need('stand', ESPN[dom], `https://site.api.espn.com/apis/v2/sports/${ESPN[dom]}/standings`); if ((t?.children || []).some((g) => (g.standings?.entries || []).some((e) => String(e.team?.id) === S.team.id))) S.team.sk = dom; }
  const { sk, id } = S.team, path = ESPN[sk];
  const top = `<div class="dtop"><button class="icon-btn" data-act="back">‹</button><b>Equipo</b></div>`;
  if (!path) return top + `<div class="card empty">Liga no disponible.</div>`;
  const soccer = path.startsWith('soccer'), base = espnBase(path);
  const sch = need('tsched', path + id, `${base}/teams/${id}/schedule`);
  const fix = soccer ? need('tfix', path + id, `${base}/teams/${id}/schedule?fixture=true`) : null;
  const st = need('stand', path, `https://site.api.espn.com/apis/v2/sports/${path}/standings`);
  if (sch === undefined) return top + `<div class="card empty">Cargando equipo…</div>`;
  if (!sch?.team) return top + `<div class="card empty">Equipo no disponible.</div>`;
  const T = sch.team, seen = new Set();
  const all = tEvents([...(sch.events || []), ...(fix?.events || [])]).filter((e) => !seen.has(e.id) && seen.add(e.id));
  const done = all.filter((e) => e.state === 'post').sort((a, b) => new Date(b.date) - new Date(a.date));
  const next = all.filter((e) => e.state !== 'post').sort((a, b) => new Date(a.date) - new Date(b.date));
  const year = (sch.events || [])[0]?.season?.year;
  const fd = (d) => new Date(d).toLocaleDateString('es-PE', { day: '2-digit', month: '2-digit', year: '2-digit', timeZone: TZ });
  const ft = (d) => new Date(d).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', timeZone: TZ });
  const loaded = (e) => S.analysis.some((a) => String(a.ev.id) === e.id);
  const tLink = (t) => `<button class="tlink" data-team="${sk}|${t.id}">${logoImg(t.logo)}<span>${esc(t.name)}</span></button>`;
  // Fila de partido (en el calendario y en anterior/siguiente)
  const mrowT = (e) => {
    const r = e.state === 'post' ? resFor(e, id) : null;
    return `<div class="tmr ${loaded(e) ? 'click' : ''}" ${loaded(e) ? `data-open="${esc(e.id)}"` : ''}>
      <div class="tmd mut tiny">${fd(e.date)}<br>${e.state === 'post' ? 'Final' : e.state === 'in' ? '<span class="bad">En vivo</span>' : ft(e.date)}</div>
      <div class="tmt">${[e.home, e.away].map((t) => `<div class="${e.state === 'post' && !t.winner && e.home.winner !== e.away.winner ? 'mut' : ''}">${logoImg(t.logo)}<span>${esc(t.name)}</span><b>${e.state === 'pre' ? '' : esc(t.score ?? '')}</b></div>`).join('')}</div>
      ${r ? `<span class="tres ${r}">${RES_ES[r]}</span>` : '<span class="tres"></span>'}</div>`;
  };
  const sum = String(T.standingSummary || '').replace(/^(\d+)(st|nd|rd|th) in /, '$1.º en ');
  const head = `<div class="card thead">${logoImg(T.logo, 'tlogo')}<div class="tinfo"><h2>${esc(T.displayName)}</h2>
      <div class="mut">${esc(LG_META[sk]?.[0] || '')}${sum ? ' · ' + esc(sum) : ''}${T.recordSummary ? ` · ${esc(T.recordSummary)} (${soccer ? 'G-E-P' : 'G-P'})` : ''}</div>
      ${((c) => (c ? `<div class="tcoach"><span class="mut">Entrenador</span> <b>${esc(c)}</b></div>` : c === undefined ? '<div class="mut tiny">Buscando entrenador…</div>' : ''))(teamCoach(path, id, T.displayName))}
      ${next.find((e) => e.home.id === id)?.venue ? `<div class="mut tiny">🏟 ${esc(next.find((e) => e.home.id === id).venue)}</div>` : ''}</div>
    <div class="tpn">${done[0] ? `<div><span class="mut tiny">Último partido</span>${mrowT(done[0])}</div>` : ''}${next[0] ? `<div><span class="mut tiny">Próximo partido</span>${mrowT(next[0])}</div>` : ''}</div></div>`;
  // Calendario: jugados / próximos, de 10 en 10
  const TS = S.team, list = TS.mf === 'next' ? next : done, per = 10, pg = Math.min(TS.pg || 0, Math.max(0, Math.ceil(list.length / per) - 1));
  const cal = `<div class="card tcal"><div class="ihead"><h4>PARTIDOS</h4><div class="tpg"><button data-tpg="-1" ${pg <= 0 ? 'disabled' : ''}>‹</button><button data-tpg="1" ${(pg + 1) * per >= list.length ? 'disabled' : ''}>›</button></div></div>
    <div class="seg wide2"><button data-tmf="done" class="${TS.mf !== 'next' ? 'on' : ''}">Jugados (${done.length})</button><button data-tmf="next" class="${TS.mf === 'next' ? 'on' : ''}">Próximos (${next.length})</button></div>
    ${list.slice(pg * per, pg * per + per).map(mrowT).join('') || '<p class="mut tiny">Sin partidos.</p>'}</div>`;
  // Clasificación y evolución
  const start = (sch.events || []).map((e) => e.date).sort()[0];
  // solo la fase del calendario del equipo (en NBA/NFL, temporada regular: sin pretemporada)
  const stype = soccer ? null : ((sch.events || [])[0]?.season?.type ?? (sch.events || [])[0]?.seasonType?.id);
  const sev = year != null ? seasonEvents(path, year, start, stype) : [];
  const form = (tid) => (sev || []).filter((e) => e.home.id === tid || e.away.id === tid).slice(-5).map((e) => resFor(e, tid));
  const groups = st ? (st.children?.length ? st.children : [st]).map((g) => ({ name: g.name || g.abbreviation || '', entries: g.standings?.entries || [] })) : [];
  const mine = groups.find((g) => g.entries.some((e) => String(e.team?.id) === id)) || groups[0];
  const tabT = TS.tab === 'evo' ? 'evo' : 'tabla';
  let right = '';
  if (tabT === 'tabla') {
    right = !st ? '<p class="mut tiny">Cargando clasificación…</p>' : !groups.some((g) => g.entries.length) ? '<p class="mut tiny">Esta competición no tiene tabla de posiciones.</p>' : groups.map((g) => {
      const rows = g.entries.map((e) => { const s = Object.fromEntries((e.stats || []).map((x) => [x.name, x])); return { e, s, rank: +(s.rank?.value ?? s.playoffSeed?.value ?? 0) }; })
        .sort((a, b) => (soccer ? a.rank - b.rank : (b.s.winPercent?.value ?? 0) - (a.s.winPercent?.value ?? 0)));
      const v = (r, k) => r.s[k]?.displayValue ?? '–';
      return `${groups.length > 1 ? `<h4 class="tgh">${esc(g.name)}</h4>` : ''}<div class="scroll"><table class="stb"><tr><th>#</th><th class="tl">Equipo</th><th>PJ</th><th>G</th>${soccer ? '<th>E</th>' : ''}<th>P</th>${soccer ? '<th>DIF</th><th>GOL</th>' : '<th>%</th><th>DIF</th>'}<th>Últimos 5</th>${soccer ? '<th>PTS</th>' : ''}</tr>
        ${rows.map((r, i) => { const t = r.e.team || {}, me = String(t.id) === id, f = sev ? form(String(t.id)) : [];
          return `<tr class="${me ? 'me' : ''}" style="${r.e.note?.color ? `--zc:${esc(r.e.note.color)}` : ''}"><td class="${r.e.note?.color ? 'zone' : ''}" title="${esc(r.e.note?.description || '')}">${soccer ? r.rank || i + 1 : i + 1}</td>
            <td class="tl"><button class="tlink" data-team="${sk}|${esc(t.id)}">${logoImg(t.logos?.[0]?.href)}<span>${esc(t.shortDisplayName || t.displayName || '')}</span></button></td>
            <td>${soccer ? v(r, 'gamesPlayed') : (+(r.s.wins?.value || 0) + +(r.s.losses?.value || 0))}</td><td>${v(r, 'wins')}</td>${soccer ? `<td>${v(r, 'ties')}</td>` : ''}<td>${v(r, 'losses')}</td>
            ${soccer ? `<td>${v(r, 'pointDifferential')}</td><td>${v(r, 'pointsFor')}:${v(r, 'pointsAgainst')}</td>` : `<td>${v(r, 'winPercent')}</td><td>${v(r, 'differential') !== '–' ? v(r, 'differential') : v(r, 'pointDifferential')}</td>`}
            <td><span class="frm">${f.map((x) => `<i class="${x}">${RES_ES[x]}</i>`).join('')}</span></td>${soccer ? `<td><b>${v(r, 'points')}</b></td>` : ''}</tr>`; }).join('')}</table></div>`;
    }).join('') + `${groups.some((g) => g.entries.some((e) => e.note)) ? `<div class="zleg">${[...new Map(groups.flatMap((g) => g.entries).filter((e) => e.note).map((e) => [e.note.description, e.note.color])).entries()].map(([d, c]) => `<span><i style="background:${esc(c)}"></i>${esc(d)}</span>`).join('')}</div>` : ''}`;
  } else right = sev === undefined ? '<p class="mut tiny">Cargando la temporada…</p>' : posTracker(sev, mine, id, soccer, sk);
  const tabs = `<div class="seg wide2 ttabs"><button data-ttab="tabla" class="${tabT === 'tabla' ? 'on' : ''}">Clasificación</button><button data-ttab="evo" class="${tabT === 'evo' ? 'on' : ''}">Evolución del puesto</button></div>`;
  return top + head + `<div class="tgrid">${cal}<div class="card">${tabs}${right}</div></div>`;
}
// Puesto del equipo después de cada uno de sus partidos (fútbol: puntos, diferencia y goles; NBA/NFL: % de victorias en su grupo)
function posTracker(sev, group, id, soccer, sk) {
  const ids = new Set((group?.entries || []).map((e) => String(e.team?.id)));
  const mineG = sev.filter((e) => e.home.id === id || e.away.id === id);
  if (!mineG.length || !ids.size) return '<p class="mut tiny">Aún no hay partidos jugados esta temporada.</p>';
  const pts = mineG.map((m) => {
    const tb = {}; for (const t of ids) tb[t] = { p: 0, w: 0, l: 0, gd: 0, gf: 0, n: 0 };
    for (const e of sev) {
      if (new Date(e.date) > new Date(m.date)) break;
      for (const [me, op] of [[e.home, e.away], [e.away, e.home]]) {
        const x = tb[me.id]; if (!x) continue;
        const a = +me.score, b = +op.score; x.n++; x.gf += a; x.gd += a - b;
        if (a > b) { x.w++; x.p += 3; } else if (a < b) x.l++; else x.p += 1;
      }
    }
    const key = (t) => (soccer ? [tb[t].p, tb[t].gd, tb[t].gf] : [tb[t].n ? tb[t].w / tb[t].n : 0, tb[t].w]);
    const ord2 = [...ids].sort((a, b) => { const A = key(a), B = key(b); for (let i = 0; i < A.length; i++) if (B[i] !== A[i]) return B[i] - A[i]; return 0; });
    return { pos: ord2.indexOf(id) + 1, m };
  });
  const N = ids.size, n = pts.length, sel = Math.min(Math.max(0, S.team.wk ?? n - 1), n - 1);
  S.team.wk = sel;
  const W = 640, Hh = 220, pl = 30, x = (i) => pl + (n > 1 ? (i / (n - 1)) * (W - pl - 12) : (W - pl) / 2), y = (p) => 10 + ((p - 1) / Math.max(1, N - 1)) * (Hh - 30);
  const ticks = [1, ...[5, 10, 15, 20, 25, 30].filter((t) => t < N), N];
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.pos).toFixed(1)}`).join(' ');
  const s = pts[sel], m = s.m, r = resFor(m, id);
  return `<svg class="ptrk" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Evolución del puesto">
      ${ticks.map((t) => `<line x1="${pl}" x2="${W}" y1="${y(t)}" y2="${y(t)}" class="pg"/><text x="${pl - 6}" y="${y(t) + 4}" class="pt" text-anchor="end">${t}</text>`).join('')}
      <line x1="${x(sel)}" x2="${x(sel)}" y1="6" y2="${Hh - 18}" class="pv"/>
      <path d="${d}" class="pl"/>${pts.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.pos)}" r="${i === sel ? 6 : 3}" class="pd ${resFor(p.m, id)} ${i === sel ? 'on' : ''}" data-twk="${i}"/>`).join('')}
      ${pts.map((p, i) => (n <= 20 || i % Math.ceil(n / 20) === 0 ? `<text x="${x(i)}" y="${Hh - 2}" class="pt" text-anchor="middle">${i + 1}</text>` : '')).join('')}</svg>
    <div class="ptsel"><button data-twkstep="-1" ${sel <= 0 ? 'disabled' : ''}>‹</button><div><b>${soccer ? 'Jornada' : 'Partido'} ${sel + 1}</b> <span class="mut tiny">${new Date(m.date).toLocaleDateString('es-PE', { day: 'numeric', month: 'short', timeZone: TZ })}</span></div><button data-twkstep="1" ${sel >= n - 1 ? 'disabled' : ''}>›</button></div>
    <div class="ptbox ${r}"><span class="mut">Puesto <b>${s.pos}</b> de ${N}</span>
      <div class="ptm">${logoImg(m.home.logo)}<b>${esc(m.home.score)} - ${esc(m.away.score)}</b>${logoImg(m.away.logo)}<span class="tres ${r}">${RES_ES[r]}</span></div></div>
    <p class="mut tiny">${soccer ? 'Puesto en la tabla (puntos, diferencia de goles y goles a favor) después de cada partido del equipo, con los resultados de ESPN.' : `Puesto en ${esc(group?.name || 'su conferencia')} por % de victorias después de cada partido.`} Toca un punto para ver ese partido.</p>`;
}
// ---------- Página del partido ----------
// Datos extra de ESPN (se piden al abrir el partido y se guardan en caché)
const D = { sum: {}, sched: {}, roster: {}, glog: {}, stand: {}, live: {}, xodds: {}, tsched: {}, tfix: {}, season: {}, pbets: {} };
const espnBase = (p) => `https://site.api.espn.com/apis/site/v2/sports/${p}`;
const getJ = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
async function cached(bucket, key, url, maxAge = 6e5) {
  const c = D[bucket][key];
  if (c && (c.v instanceof Promise || Date.now() - c.t < maxAge)) return c.v;
  const p = getJ(url);
  D[bucket][key] = { t: Date.now(), v: p };
  const v = await p; D[bucket][key] = { t: Date.now(), v }; return v;
}
const peek = (bucket, key) => { const c = D[bucket][key]; return c && !(c.v instanceof Promise) ? c.v : undefined; };
// Cuando llegan datos nuevos se vuelve a pintar, agrupando las llegadas (props carga cientos de jugadores)
let rrTimer = null;
const rerenderDetail = () => {
  if (!(S.detail || S.team || S.tab === 'boleto' || S.tab === 'props' || S.tab === 'perfil' || S.tab === 'hoy')) return;
  if (document.activeElement?.matches?.('input, select')) return; // no interrumpir mientras escribes
  clearTimeout(rrTimer); rrTimer = setTimeout(render, 350);
};
// En el boleto, refresca el seguimiento en vivo cada 30 s
setInterval(() => { if (S.user && (S.detail ? liveNow().some((e) => String(e.id) === String(S.detail.id)) : (S.tab === 'boleto' || S.tab === 'perfil') && (getBets().length || getSlip().some((x) => x.pid))) && !document.activeElement?.matches?.('input') && !document.hidden) render(); }, LIVE_MS);
function need(bucket, key, url) { if (peek(bucket, key) === undefined && !(D[bucket][key]?.v instanceof Promise)) cached(bucket, key, url).then(rerenderDetail); return peek(bucket, key); }

const isNBA = (ev) => ev.path === 'basketball/nba';
const scoreVal = (s) => (s && typeof s === 'object' ? +s.value : +s);

// Partidos ya jugados de un equipo, del más antiguo al más reciente
function teamGames(path, teamId) {
  const j = need('sched', path + teamId, `${espnBase(path)}/teams/${teamId}/schedule`);
  if (!j) return j;
  return (j.events || []).filter((e) => e.competitions?.[0]?.status?.type?.completed).map((e) => {
    const c = e.competitions[0];
    const me = c.competitors.find((x) => x.id === String(teamId) || x.team?.id === String(teamId));
    const op = c.competitors.find((x) => x !== me);
    const pf = scoreVal(me?.score), pa = scoreVal(op?.score);
    return { id: e.id, date: e.date, home: me?.homeAway === 'home', opp: op?.team?.abbreviation || op?.team?.shortDisplayName || '?', oppId: op?.team?.id || op?.id, pf, pa, diff: pf - pa, win: pf > pa, lg: e.league?.slug || '', lgn: (e.league?.abbreviation || e.league?.name || '').replace(/^(UEFA|CONMEBOL|Spanish|German|Italian|English|French|Brazilian|Argentine|Peruvian) /i, ''), isLg: e.league?.isTournament === false && !/friendly/.test(e.league?.slug || '') };
  }).filter((g) => isFinite(g.diff)).sort((a, b) => new Date(a.date) - new Date(b.date));
}

function detailHeader(ev) {
  const sub = (r, side) => `${esc(r?.total || '')}${r?.[side] ? ` · ${side === 'home' ? 'casa' : 'fuera'} ${esc(r[side])}` : ''}`;
  const center = ev.state === 'pre'
    ? `<b class="time">${fmtTime(ev.commence_time)}</b><span class="mut">${new Date(ev.commence_time).toLocaleDateString('es-PE', { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ })} · hora Lima</span>`
    : `${ev.state === 'in' ? '<span class="tag live">EN VIVO</span>' : ''}<b class="score">${scoreTxt(ev)}</b><span class="mut">${esc(ev.detail)}</span>`;
  const awayB = `<div class="tb big click" data-team="${ev.sport_key}|${ev.away_id}" title="Ver equipo">${ev.away_logo ? `<img src="${esc(ev.away_logo)}" alt="">` : ''}<b>${esc(ev.away_abbr)}</b><span class="mut">${sub(ev.away_rec, 'road')}</span></div>`;
  const homeB = `<div class="tb big click" data-team="${ev.sport_key}|${ev.home_id}" title="Ver equipo">${ev.home_logo ? `<img src="${esc(ev.home_logo)}" alt="">` : ''}<b>${esc(ev.home_abbr)}</b><span class="mut">${sub(ev.home_rec, 'home')}</span></div>`;
  // Goleadores de cada equipo, con el minuto, al lado del marcador (fútbol)
  const scorers = (side, cls) => {
    const tid = side === 'home' ? ev.home_id : ev.away_id, g = (ev.goals || []).filter((x) => x.team === String(tid));
    return `<div class="hsc ${cls}">${g.map((x) => `<span>${esc(x.name)} <b>${esc(x.min)}</b>${x.pen ? ' <i>(p)</i>' : ''}${x.og ? ' <i>(a.g.)</i>' : ''}</span>`).join('')}</div>`;
  };
  const [sL, sR] = ord(ev, 'away', 'home');
  const goalsOn = isSoccerEv(ev) && ev.state !== 'pre' && (ev.goals || []).length;
  // Marcador pequeño que se queda arriba al bajar (aparece cuando la cabecera grande sale de la pantalla)
  const mini = (side) => { const lg = side === 'home' ? ev.home_logo : ev.away_logo; return `${lg ? `<img src="${esc(lg)}" alt="">` : ''}<b>${esc(side === 'home' ? ev.home_abbr : ev.away_abbr)}</b>`; };
  const miniC = ev.state === 'pre' ? `<span class="mut">${fmtTime(ev.commence_time)}</span>` : `<b class="msc">${scoreTxt(ev)}</b>${ev.state === 'in' ? `<span class="tag live">${esc(ev.clock || 'EN VIVO')}</span>` : '<span class="mut tiny">Final</span>'}`;
  const miniBar = `<div class="minisb" id="minisb"><button class="icon-btn sm" data-act="back">‹</button>${ord(ev, mini('away'), mini('home')).join(`<span class="mc">${miniC}</span>`)}</div>`;
  return `${miniBar}<div class="dtop"><button class="icon-btn" data-act="back">‹</button><b>${esc(matchName(ev))}</b></div>
  <div class="hero ${goalsOn ? 'g5' : ''}">${goalsOn
    ? `${ord(ev, awayB, homeB)[0]}${scorers(sL, 'l')}<div class="cb">${center}</div>${scorers(sR, 'r')}${ord(ev, awayB, homeB)[1]}`
    : ord(ev, awayB, homeB).join(`<div class="cb">${center}</div>`)}</div>
  <div class="seg wide">
    <button data-dtab="partido" class="${S.detail.tab === 'partido' ? 'on' : ''}">Partido</button>
    ${isHoopEv(ev) ? `<button data-dtab="mk" class="${S.detail.tab === 'mk' ? 'on' : ''}">Mercados</button>` : ''}
    ${isSoccerEv(ev) || (isHoopEv(ev) && ev.state !== 'pre') ? `<button data-dtab="stats" class="${S.detail.tab === 'stats' ? 'on' : ''}">Estadísticas</button>` : ''}
    ${isHoopEv(ev) && ev.state !== 'pre' ? `<button data-dtab="box" class="${S.detail.tab === 'box' ? 'on' : ''}">Box score</button>` : ''}
    ${isSoccerEv(ev) ? `<button data-dtab="lineup" class="${S.detail.tab === 'lineup' ? 'on' : ''}">Alineaciones</button>` : ''}
    <button data-dtab="players" class="${S.detail.tab === 'players' ? 'on' : ''}">Jugadores</button>
  </div>`;
}
// Muestra el marcador pequeño cuando la cabecera grande del partido ya no se ve
function syncMiniBar() {
  const hero = document.querySelector('.hero');
  let bar = document.querySelector('#view #minisb');
  // va directo en <body>: dentro de la vista, un contenedor con animación la recortaría
  if (bar) { document.querySelectorAll('body > .minisb').forEach((x) => x.remove()); document.body.appendChild(bar); }
  bar = document.querySelector('body > .minisb');
  if (!bar) return;
  if (!hero || !S.detail) { bar.remove(); return; }
  bar.classList.toggle('on', hero.getBoundingClientRect().bottom < 70);
}
window.addEventListener('scroll', syncMiniBar, { passive: true });

function viewDetail() {
  const ai = S.analysis.findIndex((x) => String(x.ev.id) === String(S.detail.id));
  if (ai < 0) return `<div class="dtop"><button class="icon-btn" data-act="back">‹</button></div><div class="card empty">Este partido ya no está en la lista.</div>`;
  const a = S.analysis[ai], ev = a.ev;
  if (!ev.path) return detailHeader(ev) + `<div class="card empty">El detalle completo usa datos de ESPN.</div>`;
  if (S.detail.player) return isGuest() ? detailHeader(ev) + lockCard('Perfil completo del jugador, línea ajustable y boleto') : playerProfile();
  // Dentro del partido todo usa la predicción de ANTES del partido; las de ahora van en su propia sección
  const aPre = preView(a);
  const hoop = isHoopEv(ev) && ev.state !== 'pre';
  const body = S.detail.tab === 'partido' ? partidoTab(aPre, ai, ev)
    : S.detail.tab === 'mk' ? (isHoopEv(ev) ? hoopMarketsTab(aPre) : partidoTab(aPre, ai, ev))
    : S.detail.tab === 'stats' ? (hoop ? courtStatsTab(ev) : isSoccerEv(ev) ? statsTab(aPre) : partidoTab(aPre, ai, ev))
    : S.detail.tab === 'box' ? (hoop ? boxTab(ev) : partidoTab(aPre, ai, ev))
    : S.detail.tab === 'lineup' ? (isSoccerEv(ev) ? lineupTab(ev) : partidoTab(aPre, ai, ev)) : playersSub(aPre);
  return detailHeader(ev) + body;
}

// ----- Pestaña Jugadores: sub-selección del equipo -----
function playersSub(a) {
  const ev = a.ev;
  if (S.detail.team !== 'home' && S.detail.team !== 'away') S.detail.team = ord(ev, 'away', 'home')[0];
  const b = (side) => { const logo = side === 'home' ? ev.home_logo : ev.away_logo; return `<button data-dteam="${side}" class="${S.detail.team === side ? 'on' : ''}">${logo ? `<img src="${esc(logo)}" alt="">` : ''}Jugadores ${esc(side === 'home' ? ev.home_team : ev.away_team)}</button>`; };
  return `<div class="teamseg">${ord(ev, b('away'), b('home')).join('')}</div>` + playersTab(a, S.detail.team);
}

// ----- Pestaña Partido -----
// El partido ya empezó: misma fila de análisis pero con la predicción de antes de empezar
const preView = (a) => (a.ev.state !== 'pre' && a.ev.prePred ? { ...a, ev: { ...a.ev, pred: a.ev.prePred } } : a);
// Probabilidades en vivo: cómo va el modelo con el marcador y el minuto actuales, frente a las de antes
function liveProbCard(ev) {
  if (ev.state !== 'in' || !ev.pred) return '';
  const now = { home: ev.pred.pHome, draw: ev.pred.pDraw, away: ev.pred.pAway }, pre = preP(ev), pick = prePick(ev);
  const opts = homeFirst(ev) ? ['home', 'draw', 'away'] : ['away', 'home'];
  const lab = (s) => (s === 'draw' ? 'Empate' : s === 'home' ? ev.home_abbr : ev.away_abbr);
  const cell = (s) => {
    const d = pre?.[s] != null && now[s] != null ? Math.round((now[s] - pre[s]) * 100) : null;
    return `<div class="lpc ${s === pick ? 'pick' : ''}"><span class="mut tiny">${esc(lab(s))}${s === pick ? ' · favorita antes' : ''}</span><b>${pctEs(now[s])}</b>
      <span class="tiny ${d > 0 ? 'good' : d < 0 ? 'bad' : 'mut'}">${d == null ? '' : `antes ${pctEs(pre[s])} (${d > 0 ? '+' : ''}${d})`}</span></div>`;
  };
  const xg = '';
  return `<div class="card"><div class="ihead"><h4>PROBABILIDADES EN VIVO</h4><span class="tag live">${esc(liveClock(ev))} · ${scoreTxt(ev)}</span></div>
    <div class="lpcs" style="--n:${opts.length}">${opts.map(cell).join('')}</div>
    <p class="mut tiny">El modelo recalculado con el marcador y el minuto actuales${xg}. Arriba siguen las probabilidades de antes del partido.</p></div>`;
}
// ---------- Comparador de cuotas: todas las casas que publica ESPN para el partido ----------
const fracDec = (s) => { const m = String(s || '').match(/^(\d+)\/(\d+)$/); return m ? Math.round((1 + m[1] / m[2]) * 100) / 100 : null; };
function bookOdds(j) {
  return (j?.items || []).map((x) => {
    const name = x.provider?.name || '', T = x.bettingOdds?.teamOdds || {};
    const dec = (side) => { const o = side === 'draw' ? x.drawOdds : x[side + 'TeamOdds']; const v = o?.odds?.value ?? o?.value; return v ? +v : amToDec(o?.moneyLine ?? o?.current?.moneyLine?.american); };
    const r = { name, home: dec('home'), away: dec('away'), draw: dec('draw'), line: null, over: null, under: null };
    if (T.preMatchGoalLineOver) Object.assign(r, { line: +T.preMatchOverUnderHandicap?.value || null, over: fracDec(T.preMatchGoalLineOver.value), under: fracDec(T.preMatchGoalLineUnder?.value) });
    else if (x.overUnder != null) Object.assign(r, { line: +x.overUnder, over: amToDec(x.overOdds), under: amToDec(x.underOdds) });
    return r;
  }).filter((r) => r.home || r.away);
}
// Cuotas de Betano y casas de Reino Unido: un archivo al día (CFG.oddsData), se pide una vez por sesión
const XO = { t: 0, ev: null, at: 0, busy: false };
function xoddsFor(ev) {
  if (!CFG.oddsData) return [];
  if (!XO.busy && Date.now() - XO.t > 30 * 6e4) {
    XO.busy = true;
    getJ(bust(CFG.oddsData)).then((v) => { XO.ev = v?.events || XO.ev || []; XO.at = v?.at || XO.at; XO.t = Date.now(); XO.busy = false; rerenderDetail(); });
  }
  const t = new Date(ev.commence_time).getTime();
  const m = (XO.ev || []).find((x) => Math.abs(new Date(x.t).getTime() - t) < 3 * 36e5 && ((nameSim(x.home, ev.home_team) >= 0.5 && nameSim(x.away, ev.away_team) >= 0.5) || (nameSim(x.home, ev.away_team) >= 0.5 && nameSim(x.away, ev.home_team) >= 0.5)));
  if (!m) return [];
  const flip = !(nameSim(m.home, ev.home_team) >= 0.5); // en sede neutral pueden venir al revés
  return m.books.map((b) => ({ k: b.k, name: b.n, home: flip ? b.away : b.home, away: flip ? b.home : b.away, draw: b.draw, line: null, over: null, under: null }));
}
function booksCard(ev) {
  if (!ev.path) return '';
  const [sp, lg] = ev.path.split('/');
  const j = need('xodds', ev.id, `https://sports.core.api.espn.com/v2/sports/${sp}/leagues/${lg}/events/${ev.id}/competitions/${ev.id}/odds?limit=50`);
  if (j === undefined) return `<div class="card"><h4>CUOTAS DE LAS CASAS</h4><p class="mut tiny">Cargando cuotas…</p></div>`;
  const uk = xoddsFor(ev); // Betano y casas de Reino Unido (tarea diaria de GitHub)
  // Bet365 de ESPN se actualiza en vivo: con el partido empezado sus cuotas ya no son de antes del partido
  const espn = bookOdds(j).filter((r) => ev.state === 'pre' || !/365/.test(r.name)), betano = uk.filter((b) => /betano/i.test(b.k)), others = uk.filter((b) => !/betano/i.test(b.k));
  const rows = [...betano, ...espn, ...others]; if (!rows.length) return '';
  const nShow = betano.length + espn.length || 3, allBk = S.detail.allBk, shown = allBk ? rows : rows.slice(0, Math.max(nShow, 3));
  const pr = ev.pred, soccer = isSoccerEv(ev);
  const pm = { home: pr?.pHome, away: pr?.pAway, draw: pr?.pDraw };
  const [s1, s2] = ord(ev, 'away', 'home');
  const cols = [[s1, ev[s1 + '_abbr'] || (s1 === 'home' ? '1' : '2')], ...(soccer ? [['draw', 'X']] : []), [s2, ev[s2 + '_abbr']]];
  const lines = [...new Set(rows.map((r) => r.line).filter((v) => v != null))];
  const tot = lines.length === 1 ? lines[0] : null; // más/menos solo si todas las casas usan la misma línea
  const best = Object.fromEntries([...cols.map(([k]) => k), 'over', 'under'].map((k) => [k, Math.max(...shown.map((r) => r[k] || 0))]));
  const cell = (r, k) => {
    const v = r[k]; if (!v) return '<td class="mut">–</td>';
    const val = pm[k] != null && pm[k] * v > 1.02; // la cuota paga más de lo que el modelo cree justo
    return `<td class="${v === best[k] && shown.length > 1 ? 'bk' : ''} ${val ? 'val' : ''}">${fmtOdd(v)}</td>`;
  };
  const fair = pr ? `<tr class="fair"><td>Cuota justa ALTOQ</td>${cols.map(([k]) => `<td>${pm[k] ? fmtOdd(1 / pm[k]) : '–'}</td>`).join('')}${tot != null ? '<td>–</td><td>–</td>' : ''}</tr>` : '';
  return `<div class="card"><h4>CUOTAS DE LAS CASAS</h4><div class="scroll"><table class="mtable bkt"><tr><th></th>${cols.map(([, l]) => `<th>${esc(l)}</th>`).join('')}${tot != null ? `<th>Más ${fmtL(tot)}</th><th>Menos ${fmtL(tot)}</th>` : ''}</tr>
    ${shown.map((r) => `<tr><td><b>${esc(r.name)}</b></td>${cols.map(([k]) => cell(r, k)).join('')}${tot != null ? cell(r, 'over') + cell(r, 'under') : ''}</tr>`).join('')}${fair}</table></div>
    ${rows.length > shown.length || allBk ? `<button class="linkbtn" data-allbk="1">${allBk ? 'Ver menos casas' : `Ver ${rows.length - shown.length} casas más`}</button>` : ''}
    <p class="mut tiny">${rows.length > 1 ? 'Naranja: la mejor cuota de las casas que ves. ' : ''}Verde: la cuota paga más que la cuota justa del modelo (posible valor). DraftKings y Bet365: ESPN${ev.state !== 'pre' ? ' (cuotas de cierre)' : ''}.${uk.length ? ` Betano y las demás: casas de Reino Unido (The Odds API), actualizadas una vez al día (${esc(XO.at ? new Date(XO.at).toLocaleString('es-PE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ }) : '')}); en Betano Perú la cuota puede ser algo distinta.` : ''}</p></div>`;
}
function partidoTab(a, ai, liveEv) {
  const ev = a.ev, live = liveEv ? liveProbCard(liveEv) : '';
  const sum = need('sum', ev.id, `${espnBase(ev.path)}/summary?event=${ev.id}`);
  if (isGuest()) return ganadorSection(a, ai) + live + lockCard('El porqué del %, todas las salidas del modelo, historial, bajas, detalles y otros mercados');
  if (ev.path.startsWith('soccer')) return ganadorSection(a, ai) + live + (liveEv ? momentumCard(liveEv) : '') + booksCard(ev) + historySection(ev) + detailsSection(ev) + soccerBajasSection(ev, sum) + soccerMarketsSection(a);
  return ganadorSection(a, ai) + live + (liveEv ? courtCard(liveEv) : '') + usMarketsCard(a) + booksCard(ev) + historySection(ev) + injuriesSection(ev, sum) + detailsSection(ev);
}

// ---------- Eliminación directa: "gana" es a los 90 minutos; "clasifica" incluye vuelta, prórroga y penales ----------
const isKO = (ev) => isSoccerEv(ev) && /round|final|playoff|knockout|(first|second|third)-stage/.test(ev.stage || '') && !/group|league/.test(ev.stage || '');
// Torneos sin prórroga (directo a penales), según lo visto en 2025 y 2026: Libertadores salvo la final, Copa de Italia salvo la final y Liga 1
const isTitle = (ev) => ev.stage === 'final' || /playoff-finals|---final$/.test(ev.stage || '');
const noET = (ev) => /per\.1/.test(ev.path) || (/conmebol|coppa_italia/.test(ev.path) && ev.stage !== 'final');
// Goles del partido de ida, en el orden [local, visitante] de ESTE partido (solo si es la vuelta)
function firstLeg(ev) {
  if (ev.leg !== 2) return null;
  if (ev.agg0) return ev.agg0;
  if (!ev.agg) return null;
  return ev.state === 'pre' ? ev.agg : [ev.agg[0] - (+ev.score?.[1] || 0), ev.agg[1] - (+ev.score?.[0] || 0)].map((v) => Math.max(0, v));
}
function advDist(ev) {
  const pr = ev.pred; if (!pr?.dist || pr.xgHome == null || !isKO(ev)) return null;
  const fl = firstLeg(ev); if (ev.leg === 2 && !fl) return null;
  const poi = (l) => { const o = [Math.exp(-l)]; for (let k = 1; k < 12; k++) o.push(o[k - 1] * l / k); return o; };
  const grid = (x, y, f) => { const X = poi(x), Y = poi(y); let s = 0; for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) s += X[i] * Y[j] * f(i - j); return s; };
  // en la ida falta la vuelta, con la localía al revés
  const r = pr.why?.homeAvg && pr.why?.awayAvg ? pr.why.homeAvg / pr.why.awayAvg : 1.3;
  const [lh, la] = ev.leg === 1 ? [pr.xgHome / r, pr.xgAway * r] : [pr.xgHome, pr.xgAway];
  // tras el empate: 30 minutos de prórroga (si el torneo la tiene) y, si sigue igual, penales 50/50
  const eH = noET(ev) ? 0 : grid(lh / 3, la / 3, (d) => +(d > 0)), eA = noET(ev) ? 0 : grid(lh / 3, la / 3, (d) => +(d < 0)), pk = (1 - eH - eA) / 2;
  let rH = 0, rA = 0;
  for (const [m, q] of Object.entries(pr.dist)) {
    const [h, a] = m.split('-').map(Number), d = h - a + (fl ? fl[0] - fl[1] : 0);
    rH += q * (ev.leg === 1 ? grid(lh, la, (x) => +(d + x > 0)) : +(d > 0)); rA += q * (ev.leg === 1 ? grid(lh, la, (x) => +(d + x < 0)) : +(d < 0));
  }
  const t = Math.max(0, 1 - rH - rA);
  return { home: { reg: rH, et: t * eH, pen: t * pk }, away: { reg: rA, et: t * eA, pen: t * pk } };
}
const advProb = (ev, sel) => { const d = advDist(ev); return d ? d[sel].reg + d[sel].et + d[sel].pen : null; };
const ADV_M = { reg: 'en tiempo regular', et: 'en tiempo extra', pen: 'en penales' };
function advSection(ev) {
  if (!isKO(ev) || !ev.pred) return '';
  const p = advProb(ev, 'home');
  if (p == null) return '';
  const fl = firstLeg(ev), P = { home: p, away: 1 - p }, fav = p >= 0.5 ? 'home' : 'away';
  const card = (s) => {
    const it = gItem(ev, 'adv', s), on = inSlipSpec(it.spec);
    return `<div class="card gcard ${s === fav ? 'fav' : ''}">${s === fav ? '<span class="badge">Favorito del modelo</span>' : ''}
      <div class="ghead">${teamLogo(ev, s) ? `<img src="${esc(teamLogo(ev, s))}" alt="">` : ''}<b>${esc(s === 'home' ? ev.home_abbr : ev.away_abbr)}</b></div>
      <div class="cmp"><div><span class="mut">${isTitle(ev) ? 'Campeón' : 'Clasifica'}</span><b class="${s === fav ? 'acc' : ''}">${pct1(P[s])}</b></div><div><span class="mut">Cuota justa</span><b>${fmtOdd(1 / P[s])}</b></div><div><span class="mut">Cuota mínima</span><b>${fmtOdd(1.1 / P[s])}</b></div><div><span class="mut">Gana en 90'</span><b>${pct1(s === 'home' ? ev.pred.pHome : ev.pred.pAway)}</b></div></div>
      <div class="gfoot"><span class="tiny mut">Pon la cuota de tu casa en el boleto</span><button class="add ${on ? 'in' : ''}" data-gadd="${esc(it.spec)}">${on ? '✓ Boleto' : '+ Boleto'}</button></div></div>`;
  };
  const title = isTitle(ev);
  const card2 = () => `<div class="card"><h4>${title ? 'CÓMO GANA EL TÍTULO' : 'MÉTODO DE CLASIFICACIÓN'}</h4>${ord(ev, 'away', 'home').map((s) => `<div class="strow"><div class="sthead"><b>${esc(teamName(ev, s))}</b><span class="mut tiny">${title ? 'campeón' : 'clasifica'} ${pct1(P[s])}</span></div>${Object.keys(ADV_M).filter((m) => m !== 'et' || !noET(ev)).map((m) => mrow(gItem(ev, 'advm', s, null, m), cap(ADV_M[m]))).join('')}</div>`).join('')}</div>`;
  const how = ev.leg === 1 ? 'Partido de ida: se simula también la vuelta, con la localía al revés.' : ev.leg === 2 ? `Vuelta: en la ida quedaron ${esc(ev.home_abbr)} ${fl[0]} – ${fl[1]} ${esc(ev.away_abbr)}, y cuenta el global.` : 'Partido único.';
  const methods = card2();
  return `<div class="sec"><h4>${isTitle(ev) ? 'SE LLEVA EL TÍTULO' : 'CLASIFICA'}</h4><span class="mut tiny">incluye ${noET(ev) ? 'penales' : 'prórroga y penales'}</span></div>
    <div class="gcards n2">${ord(ev, card('away'), card('home')).join('')}</div>
    <p class="mut tiny" style="margin:6px 2px 0">${how} Si hay empate, ${noET(ev) ? 'se va directo a penales' : '30 minutos de prórroga con los mismos goles esperados y luego penales'} (penales 50/50).${ev.leg ? ' Tiempo regular = al acabar los 90 minutos de la vuelta.' : ''}</p>
    ${methods}`;
}
// Quién pasó y cómo ({ id, how }). En la ida se mira el partido de vuelta
function advWinner(it, sum, depth = 0) {
  const comp = sum?.header?.competitions?.[0] || {}, cs = comp.competitors || [], type = comp.status?.type || {};
  if (type.state !== 'post' || type.completed === false) return null;
  const id = (c) => String(c.team?.id || c.id), se = (Array.isArray(comp.series) ? comp.series : []).find((x) => x.totalCompetitions === 2);
  if (depth === 0 && se?.leg === 1) {
    const other = (se.events || []).map((e) => String(e.id)).find((x) => x !== String(it.eventId));
    const s2 = other && liveSum({ eventId: other, path: it.path });
    return s2 ? advWinner(it, s2, 1) : null;
  }
  const how = /PEN/.test(type.name || '') || cs.some((c) => c.shootoutScore != null) ? 'pen' : /AET/.test(type.name || '') || Math.max(0, ...cs.map((c) => (c.linescores || []).length)) > 2 ? 'et' : 'reg';
  const w = cs.find((c) => c.advance === true), sw = se && (se.competitors || []).find((c) => c.winner), win = !se && cs.find((c) => c.winner);
  return w ? { id: id(w), how } : sw ? { id: String(sw.id), how } : win ? { id: id(win), how } : null;
}
// Ganador: probabilidad del MODELO frente a lo que dice la cuota de la casa
function ganadorSection(a, ai) {
  const ev = a.ev, pr = ev.pred, mi = a.markets.findIndex((m) => m.market === 'h2h'), h2h = a.markets[mi];
  const hasDraw = pr ? pr.pDraw != null : h2h?.outcomes.some((o) => o.name === 'Draw');
  const [first, last] = ord(ev, ['away', ev.away_team], ['home', ev.home_team]);
  const order = [first, ...(hasDraw ? [['draw', 'Draw']] : []), last];
  const pm = (side) => (pr ? (side === 'home' ? pr.pHome : side === 'away' ? pr.pAway : pr.pDraw) : null);
  const mk = (side) => (pr ? (side === 'home' ? pr.mktHome : side === 'away' ? pr.mktAway : pr.mktDraw) : null);
  const favSide = pr ? order.map(([s]) => s).sort((x, y) => (pm(y) ?? 0) - (pm(x) ?? 0))[0] : null;
  const cards = order.map(([side, name]) => {
    const o = h2h?.outcomes.find((x) => x.name === name);
    const logo = side === 'draw' ? '' : side === 'home' ? ev.home_logo : ev.away_logo;
    const abbr = side === 'draw' ? 'Empate' : side === 'home' ? ev.home_abbr : ev.away_abbr;
    const p = pm(side), implied = o ? 1 / o.best.price : null;
    const novig = mk(side) ?? (o ? o.fair : null);
    const pp = p != null && novig != null ? (p - novig) * 100 : null;
    const ev_ = p != null && o ? p * o.best.price - 1 : null;
    const fairOdd = p ? 1 / p : null;
    const minOdd = pr?.minOdds ? pr.minOdds[side] : null;
    const added = o && inSlip(a, h2h, o);
    return `<div class="card gcard ${side === favSide ? 'fav' : ''}">
      ${side === favSide ? '<span class="badge">Favorito del modelo</span>' : ''}
      <div class="ghead">${logo ? `<img src="${esc(logo)}" alt="">` : ''}<b>${esc(abbr)}</b><span class="odd-big">${o ? fmtOdd(o.best.price) : '—'}</span></div>
      <div class="cmp">
        <div><span class="mut">Modelo</span><b class="${side === favSide ? 'acc' : ''}">${pct1(p)}</b></div>
        <div><span class="mut">Cuota justa</span><b>${fairOdd ? fmtOdd(fairOdd) : 'N/D'}</b></div>
        <div><span class="mut">Casa (1/cuota)</span><b>${pct1(implied)}</b></div>
        <div><span class="mut">Casa sin margen</span><b>${pct1(novig)}</b></div>
        <div><span class="mut">Diferencia</span><b class="${pp == null ? '' : Math.abs(pp) > 10 ? 'warn' : ''}">${pp == null ? 'N/D' : signed(pp.toFixed(1)) + ' pp'}</b></div>
        <div><span class="mut">Valor esperado</span><b class="${ev_ == null ? '' : ev_ > 0 ? 'good' : 'bad'}">${ev_ == null ? 'N/D' : signed((ev_ * 100).toFixed(1)) + ' %'}</b></div>
        ${minOdd ? `<div><span class="mut">Cuota mínima</span><b>${fmtOdd(minOdd)}</b></div>` : ''}
      </div>
      ${o ? `<div class="gfoot"><span class="tiny mut">${esc(ev.provider || 'Casa')}</span><button class="add ${added ? 'in' : ''}" data-add="${ai}|${mi}|${h2h.outcomes.indexOf(o)}">${added ? '✓ Boleto' : '+ Boleto'}</button></div>` : pr ? ((sp) => `<div class="gfoot"><span class="tiny mut">Sin cuota de la casa</span><button class="add ${inSlipSpec(sp) ? 'in' : ''}" data-gadd="${esc(sp)}">${inSlipSpec(sp) ? '✓ Boleto' : '+ Boleto'}</button></div>`)(gSpec(ev, 'h2h', side, '', '', '')) : ''}
    </div>`;
  }).join('');
  const head = pr ? `${esc(pr.model)}${pr.margin != null ? ` · ${esc(pr.margin >= 0 ? ev.home_abbr : ev.away_abbr)} por ${num1(Math.abs(pr.margin))} · ${num1(pr.homePts)}-${num1(pr.awayPts)}` : ''}${pr.xgHome != null ? ` · xG ${num1(pr.xgHome)}-${num1(pr.xgAway)}` : ''}`
    : (S.modelStatus || 'Modelo N/D');
  return `<div class="sec"><h4>GANADOR${isKO(ev) ? ' · 90 MINUTOS' : ''}</h4><span class="mut tiny">${head}</span></div>
    ${verdictBox(ev)}
    <div class="gcards n${order.length}">${cards}</div>
    <p class="mut tiny" style="margin:6px 2px 0">La probabilidad es siempre la del modelo (no se acerca a la cuota). “Casa sin margen” quita la comisión: 1/cuota normalizado. Diferencia = modelo − casa sin margen. Valor esperado = prob. modelo × cuota − 1. Una probabilidad baja sigue siendo baja aunque tenga valor.${isKO(ev) ? ' <b>Eliminación directa:</b> estas tres opciones valen solo por los 90 minutos (más el tiempo añadido), sin prórroga ni penales.' : ''}</p>
    ${dcCard(ev)}
    ${advSection(ev)}
    ${isGuest() ? '' : whyBox(a) + modelBox(a)}`;
}
// "¿Por qué este %?": explica de dónde sale la probabilidad con los números del modelo
function whyBox(a) {
  const ev = a.ev, pr = ev.pred, w = pr?.why; if (!w) return '';
  const H = ev.home_abbr, A = ev.away_abbr;
  const n1 = (x) => num1(Math.abs(x));
  const sg = (x) => (x >= 0 ? '+' : '−') + n1(x);
  // Barras de contribución: cada factor empuja hacia un equipo
  const bars = (rows, unit) => {
    const max = Math.max(0.01, ...rows.map((r) => Math.abs(r.v)));
    return `<div class="contrib">${rows.map((r) => {
      const toHome = r.v >= 0, team = toHome ? H : A, pctW = (Math.abs(r.v) / max) * 50;
      return `<div class="crow"><span class="clab">${esc(r.label)}</span>
        <div class="cbar"><i class="${toHome !== homeFirst(ev) ? 'r' : 'l'}" style="width:${pctW}%"></i></div>
        <span class="cval">${Math.abs(r.v) < 0.05 ? '≈ 0' : `${n1(r.v)} ${unit} a favor de <b>${esc(team)}</b>`}</span></div>`;
    }).join('')}<div class="caxis">${ord(ev, `<span>← ${esc(A)}</span>`, `<span>← ${esc(H)}</span>`).map((s, i) => (i ? s.replace('← ', '').replace('</span>', ' →</span>') : s)).join('')}</div></div>`;
  };
  const fav = pr.pHome >= pr.pAway ? H : A, pFav = Math.max(pr.pHome, pr.pAway);
  let summary = '', rows = [], steps = [];

  if (w.kind === 'nba' || w.kind === 'nfl') {
    const ratingDiff = w.netHome - w.netAway;
    const home = w.kind === 'nba' ? w.hca : w.hfa;
    const inj = w.penA - w.penH; // + favorece al local
    rows = [
      { label: 'Nivel de los equipos', v: ratingDiff },
      { label: 'Localía', v: home },
      { label: 'Bajas', v: inj },
      ...(w.kind === 'nba' && w.b2b ? [{ label: 'Back-to-back visitante', v: 0 }] : []),
    ];
    const names = { 'Nivel de los equipos': 'su mejor nivel en la temporada', Localía: 'la ventaja de jugar en casa', Bajas: 'las bajas del rival' };
    const against = { 'Nivel de los equipos': 'el mejor nivel del rival', Localía: 'la localía del rival', Bajas: 'sus propias bajas' };
    const favHome = pr.pHome >= pr.pAway;
    const pro = rows.filter((r) => (favHome ? r.v : -r.v) > 0.05).sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
    const con = rows.filter((r) => (favHome ? r.v : -r.v) < -0.05).sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
    summary = `<b>${esc(fav)}</b> sale con <b>${pct1(pFav)}</b> sobre todo por ${pro.length ? names[pro[0].label] : '}${con.length ? `, aunque le resta ${against[con[0].label]}` : '}: el modelo espera que gane por <b>${n1(pr.margin)} pts</b>.`;
    const unit = 'pts';
    if (w.kind === 'nba') {
      steps.push(`<b>Nivel (ratings).</b> Con todos los partidos de la temporada, dando más peso a lo reciente (vida media 10 días) y recortando palizas a ±20, ${H} vale <b>${sg(w.netHome)}</b> pts por partido frente a la media y ${A} <b>${sg(w.netAway)}</b>. Ataque: ${H} ${sg(w.attHome)} / ${A} ${sg(w.attAway)} pts anotados; defensa: ${H} ${sg(w.defHome)} / ${A} ${sg(w.defAway)} pts que evita. Diferencia: <b>${sg(ratingDiff)}</b> para ${H}.`);
      steps.push(`<b>Localía.</b> ${H} juega en casa: <b>${sg(w.hca)}</b> pts (estimada con la temporada, partiendo de 2,5).`);
      steps.push(`<b>Bajas.</b> ${H} pierde <b>${n1(w.penH)}</b> pts y ${A} <b>${n1(w.penA)}</b> pts${w.b2b ? ` (incluye ${n1(w.b2b)} pts por back-to-back del visitante)` : ''}. Cada jugador vale según su “tier” × probabilidad de no jugar, y cuenta menos si ya lleva tiempo fuera (el rating ya lo refleja). Dudas y b2b tienen un tope de 4 pts.${[...w.injNotesH.map((x) => H + ': ' + x), ...w.injNotesA.map((x) => A + ': ' + x)].map((x) => `<br><span class="mut tiny">· ${esc(x.replace(/(\d)\.(\d)/g, '$1,$2'))}</span>`).join('')}`);
      steps.push(`<b>De margen a probabilidad.</b> Sumando todo, ${fav} gana por <b>${n1(pr.margin)} pts</b> de media. Los partidos NBA se desvían de lo esperado unos <b>15,08 pts</b>, así que en 50.000 simulaciones ${fav} gana el <b>${pct1(pFav)}</b> (tope 94 %).`);
      steps.push(`<b>Total.</b> Los ratings dan ${num1(w.modelTotal)} pts; la media de la liga de los últimos 10 días es ${num1(w.leagueTot10)}. Mitad y mitad: <b>${num1(pr.total)}</b>.`);
    } else {
      steps.push(`<b>Nivel (ratings).</b> Regresión sobre los puntos de toda la temporada (sin peso extra a lo reciente): ${H} vale <b>${sg(w.netHome)}</b> pts frente a la media y ${A} <b>${sg(w.netAway)}</b>. Diferencia: <b>${sg(ratingDiff)}</b> para ${H}.`);
      steps.push(`<b>Localía.</b> ${w.hfa ? `<b>+${num1(w.hfa)}</b> pts para ${H}.` : 'Sede neutral: 0.'}`);
      steps.push(`<b>Bajas.</b> ${H} −${n1(w.penH)} pts, ${A} −${n1(w.penA)} pts. Solo cuentan Out y Doubtful (al 50 %) de QB titular, WR1, RB1 o TE1.${[...w.injNotesH.map((x) => H + ': ' + x), ...w.injNotesA.map((x) => A + ': ' + x)].map((x) => `<br><span class="mut tiny">· ${esc(x.replace(/(\d)\.(\d)/g, '$1,$2'))}</span>`).join('')}`);
      steps.push(`<b>De margen a probabilidad.</b> Sumando todo, ${fav} gana por <b>${n1(pr.margin)} pts</b> de media. Con ${num1(w.avgGp)} partidos jugados de media, la incertidumbre es σ = √(13,5² + 1000/${num1(w.avgGp)}) = <b>${num1(w.sigma)}</b> pts. En 50.000 partidos simulados drive a drive, ${fav} gana el <b>${pct1(pFav)}</b> (tope 92 %).`);
    }
    if (pr.mktHome != null) {
      const pp = (pr.pHome - pr.mktHome) * 100;
      steps.push(`<b>Frente a la casa.</b> ${esc(ev.provider || 'La casa')} da a ${H} un ${pct1(pr.mktHome)} sin margen: diferencia de <b>${signed(pp.toFixed(1))} pp</b>.${Math.abs(pp) > 10 ? ` Es más de 10 pp, por eso sale “Revisar”. El modelo solo mira puntos: no ve talento de plantilla, rotaciones ni noticias que el mercado sí ve (récord ${H} ${esc(ev.home_rec?.total || '–')}, ${A} ${esc(ev.away_rec?.total || '–')}).` : ''}`);
    }
    return `<div class="card why"><h4>¿POR QUÉ ESTE %?</h4><p class="wsum">${summary}</p>${bars(rows, unit)}<ol class="steps">${steps.map((s) => `<li>${s}</li>`).join('')}</ol></div>`;
  }

  // Fútbol: goles esperados = media de la liga × 1,04 × ataque propio × defensa rival
  const { rh, ra } = w;
  const n2 = (x) => x.toFixed(2).replace('.', ',');
  const ln = Math.log;
  rows = [
    { label: 'Localía (liga)', v: ln(w.homeAvg / w.awayAvg) },
    { label: 'Ataque', v: ln(rh.att / ra.att) },
    { label: 'Defensa', v: ln(ra.def / rh.def) },
  ];
  const favSide = pr.pHome >= pr.pAway ? 'home' : 'away';
  const favName = favSide === 'home' ? H : A, rivName = favSide === 'home' ? A : H;
  const sgn = favSide === 'home' ? 1 : -1;
  const proS = rows.filter((r) => sgn * r.v > 0.01).sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
  const conS = rows.filter((r) => sgn * r.v < -0.01).sort((x, y) => Math.abs(y.v) - Math.abs(x.v));
  const forFav = { 'Localía (liga)': 'jugar en casa', Ataque: 'su mejor ataque', Defensa: 'su defensa más sólida' };
  const forRiv = { 'Localía (liga)': 'jugar de visita', Ataque: `el mejor ataque de ${rivName}`, Defensa: `la mejor defensa de ${rivName}` };
  const reason = (proS.length ? forFav[proS[0].label] : 'muy poco margen') + (conS.length ? `, aunque le resta ${forRiv[conS[0].label]}` : '');
  summary = `<b>${esc(favName)}</b> sale con <b>${pct1(favSide === 'home' ? pr.pHome : pr.pAway)}</b> (empate ${pct1(pr.pDraw)}), sobre todo por ${reason}. Goles esperados: ${H} <b>${num1(pr.xgHome)}</b> – ${A} <b>${num1(pr.xgAway)}</b>.`;
  const rel = (x, what) => `${x.toFixed(2).replace('.', ',')} (${x >= 1 ? '+' : '−'}${Math.round(Math.abs(x - 1) * 100)} % ${what})`;
  if (w.cup) {
    const c = w.cup, L = (x) => x.slug.toUpperCase();
    steps.push(`<b>Liga de origen.</b> En copa no hay una sola tabla, así que cada equipo trae su rating de su propia liga: ${H} de <b>${L(c.h)}</b> (ataque ${n2(c.h.raw.att)}, defensa ${n2(c.h.raw.def)} frente a su liga) y ${A} de <b>${L(c.a)}</b> (ataque ${n2(c.a.raw.att)}, defensa ${n2(c.a.raw.def)}).`);
    steps.push(`<b>Fuerza de cada liga.</b> Ser bueno en una liga débil vale menos: se recorta el rating (^${String(c.shrink ?? 0.85).replace('.', ',')}, porque dominar tu liga exagera tu nivel) y se multiplica el ataque y se divide la defensa por la fuerza de la liga (${c.dom ? 'primera = 1; medida con los partidos de copa ya jugados' : 'Premier = 1, calibrada con el coeficiente UEFA'}): ${L(c.h)} ${n2(c.h.S)}, ${L(c.a)} ${n2(c.a.S)}. Queda ${H} ataque ${n2(rh.att)} / defensa ${n2(rh.def)} y ${A} ${n2(ra.att)} / ${n2(ra.def)}.`);
    steps.push(`<b>Goles esperados.</b> Media de goles de las dos ligas ${n2(c.media)} × localía (${n2(c.hf)} local, ${n2(c.af)} visita) × ataque × defensa rival${c.blend ? `, mezclado al ${Math.round(c.blend * 100)} % con lo que hizo cada uno en esta misma copa (${H} ${n2(c.cupOnly.lh)}, ${A} ${n2(c.cupOnly.la)} goles esperados solo con la copa)` : ''}${c.goals !== 1 ? ` y × ${n2(c.goals)} por el nivel de goles de ${c.ko ? 'las eliminatorias' : 'esta fase'}` : ''}${c.ko && c.koFlat < 1 ? '. Eliminatoria: partidos más cerrados, así que se acerca a los dos equipos' : ''}: ${H} <b>${n2(pr.xgHome)}</b>, ${A} <b>${n2(pr.xgAway)}</b>.`);
  } else if (w.peru) {
    steps.push(`<b>Fuerza de cada equipo.</b> Ataque y defensa con los partidos de los últimos 2 años de la Liga 1 (cada uno pesa la mitad por cada año que pasa). ${H} (${rh.gp} PJ): ataque ${rel(rh.att, 'que la media')}, defensa ${rel(rh.def, 'goles que la media')}. ${A} (${ra.gp} PJ): ataque ${rel(ra.att, 'que la media')}, defensa ${rel(ra.def, 'goles que la media')}. En defensa, menos de 1 es mejor.`);
    steps.push(`<b>Goles esperados.</b> Media del local ${n2(w.homeAvg)} y del visitante ${n2(w.awayAvg)} × ataque × defensa rival: ${H} <b>${n2(pr.xgHome)}</b>, ${A} <b>${n2(pr.xgAway)}</b>. Probado con los 307 partidos de 2026 que el ajuste no vio.`);
    for (const c of (pr.context || []).filter((x) => /Rival por definir/.test(x))) steps.push(`<b>Rival.</b> ${esc(c)}.`);
  } else {
  steps.push(`<b>Fuerza de cada equipo.</b> Ataque y defensa relativos a la media de la liga, con la temporada actual mezclada con 15 partidos “ficticios” a su nivel de la temporada pasada (cuanto más se juega, más pesa lo actual). ${H} (${rh.gp} PJ): ataque ${rel(rh.att, 'que la media')}, defensa ${rel(rh.def, 'goles que la media')}${rh.promoted ? ' · sin temporada anterior: tratado como ascendido' : ''}. ${A} (${ra.gp} PJ): ataque ${rel(ra.att, 'que la media')}, defensa ${rel(ra.def, 'goles que la media')}${ra.promoted ? ' · sin temporada anterior: tratado como ascendido' : ''}. En defensa, menos de 1 es mejor.`);
  steps.push(`<b>Goles esperados.</b> ${H}: ${n2(w.homeAvg)} (media de goles del local en la liga) × 1,04 × ataque ${n2(rh.att)} × defensa rival ${n2(ra.def)} = <b>${n2(pr.xgHome)}</b>. ${A}: ${n2(w.awayAvg)} × 1,04 × ${n2(ra.att)} × ${n2(rh.def)} = <b>${n2(pr.xgAway)}</b>.`);
  }
  if (w.abs?.known) steps.push(`<b>Bajas.</b> Lista de API-Football; cada baja resta según lo titular que es y su parte en los goles del equipo (el reemplazo cubre la mitad). ${H}: ataque ×${n2(w.abs.h.att)}, goles encajados ×${n2(w.abs.h.def)}. ${A}: ataque ×${n2(w.abs.a.att)}, goles encajados ×${n2(w.abs.a.def)}.${[...w.abs.h.notes.map((x) => H + ': ' + x), ...w.abs.a.notes.map((x) => A + ': ' + x)].map((x) => `<br><span class="mut tiny">· ${esc(x)}</span>`).join('')}`);
  steps.push(`<b>De goles a probabilidad.</b> Se juegan 50.000 partidos: los goles de cada equipo salen de una Poisson con una pequeña variación de forma (gamma, ±10 %). ${H} gana el <b>${pct1(pr.pHome)}</b>, empate <b>${pct1(pr.pDraw)}</b>, ${A} <b>${pct1(pr.pAway)}</b>. El empate sube cuando los goles esperados son bajos y parecidos. Tope de favorito: 85 %.${w.live ? ' Partido en juego: solo se simula el tiempo que queda, partiendo del marcador actual.' : ''}`);
  if (pr.mktHome != null) steps.push(`<b>Frente a la casa.</b> Sin margen, la casa da ${H} ${pct1(pr.mktHome)} · X ${pct1(pr.mktDraw)} · ${A} ${pct1(pr.mktAway)}. Mayor diferencia: <b>${num1(pr.maxPP)} pp</b>${pr.maxPP > 10 ? ' (más de 10 pp → “Revisar”: el modelo no ve bajas, alineaciones ni motivación)' : ''}.`);
  return `<div class="card why"><h4>¿POR QUÉ ESTE %?</h4><p class="wsum">${summary}</p>${bars(rows.map((r) => ({ ...r, v: r.v * 100 })), '% más goles')}<ol class="steps">${steps.map((s) => `<li>${s}</li>`).join('')}</ol></div>`;
}

function verdictBox(ev) {
  const pr = ev.pred; if (!pr) return '';
  if (ev.state !== 'pre') return `<div class="verdict nd"><b>Partido ${ev.state === 'in' ? 'en juego' : 'terminado'}</b>${pr.live ? ' · probabilidades re-simuladas con el marcador y el tiempo restante' : ''}</div>`;
  const cls = { Ventaja: 'ok', Revisar: 'rev', 'No apostar': 'no', 'N/D': 'nd' }[pr.verdict] || 'nd';
  const picks = (pr.picks || []).map((pk) => `${SIDE_LABEL(ev, pk.market, pk.side, ev.lines)} (${pct1(pk.p)})`).join(' · ');
  return `<div class="verdict ${cls}"><b>${pr.verdict === 'Revisar' ? 'Revisar (>10 pp)' : esc(pr.verdict)}</b>${picks ? ' · ' + esc(picks) : ''}${pr.verdictWhy ? `<div class="tiny">${esc(pr.verdictWhy)}</div>` : ''}</div>`;
}
// Salidas completas del modelo
function modelBox(a) {
  const ev = a.ev, pr = ev.pred, L = ev.lines || {};
  if (!pr) return '';
  const row = (k, v, extra = '') => `<tr><td>${k}</td><td>${v}</td><td class="mut">${extra}</td></tr>`;
  let rows = '';
  if (pr.xgHome != null) { // fútbol
    const f = pr.fair, mo = pr.minOdds;
    rows += row('1X2', `${ev.home_abbr} ${pct1(pr.pHome)} · X ${pct1(pr.pDraw)} · ${ev.away_abbr} ${pct1(pr.pAway)}`, `justa ${fmtOdd(f.home)} / ${fmtOdd(f.draw)} / ${fmtOdd(f.away)} · mín. ${fmtOdd(mo.home)} / ${fmtOdd(mo.draw)} / ${fmtOdd(mo.away)}`);
    rows += row('Goles esperados', `${ev.home_abbr} ${num1(pr.xgHome)} · ${ev.away_abbr} ${num1(pr.xgAway)}`);
    rows += row('Más / Menos de 2,5', `${pct1(pr.pOver25)} / ${pct1(1 - pr.pOver25)}`, `justa ${fmtOdd(f.over)} / ${fmtOdd(f.under)}${L.total === 2.5 ? ` · casa ${fmtOdd(L.overPrice)} / ${fmtOdd(L.underPrice)}` : ''}`);
    rows += row('Ambos marcan', `Sí ${pct1(pr.pBTTS)} · No ${pct1(1 - pr.pBTTS)}`, `justa ${fmtOdd(f.btts)} / ${fmtOdd(f.noBtts)}`);
    rows += row('Marcadores más probables', pr.top.map(([s, p]) => `${s} (${pct1(p)})`).join(' · '), 'local-visitante');
    rows += row('Hándicap asiático equilibrado', `${ev.home_abbr} ${signed(pr.ah.line)}`, `${pct1(pr.ah.p)} de cubrir`);
    { const sm = statModel(ev), c = sm ? statLambda(sm, 'wonCorners', 'all') : null; rows += row('Córners esperados', c != null ? num1(c) : 'cargando…', 'pestaña Estadísticas'); }
  } else {
    rows += row('Prob. victoria', `${ev.home_abbr} ${pct1(pr.pHome)} · ${ev.away_abbr} ${pct1(pr.pAway)}`, `justa ${fmtOdd(1 / pr.pHome)} / ${fmtOdd(1 / pr.pAway)}${pr.mktHome != null ? ` · casa sin margen ${pct1(pr.mktHome)} / ${pct1(pr.mktAway)}` : ''}`);
    rows += row('Margen esperado (local)', signed(num1(pr.margin)), `σ ${num1(pr.sd)}`);
    rows += row('Hándicap equilibrado', `${ev.home_abbr} ${signed(pr.fairSpread)}`, L.spreadHome != null ? `casa ${ev.home_abbr} ${signed(L.spreadHome)} · P(cubre local) ${pct1(pr.pCoverHome)}` : 'casa N/D');
    rows += row('Total esperado', num1(pr.total), `línea equilibrada ${String(pr.fairTotal).replace('.', ',')}${L.total != null ? ` · casa ${String(L.total).replace('.', ',')} · P(Más) ${pct1(pr.pOver)} · P(Menos) ${pct1(pr.pOver != null ? 1 - pr.pOver : null)}` : ' · casa N/D'}`);
    rows += row('Diferencia con el mercado', pr.ppHome != null ? signed(pr.ppHome.toFixed(1)) + ' pp (local)' : 'N/D', pr.ppHome == null ? 'la casa no publica ganador' : '');
  }
  const ctx = (pr.context || []).length ? `<ul class="dots">${pr.context.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>` : '<p class="mut tiny">Sin bajas que ajustar.</p>';
  return `<div class="card"><h4>MODELO · ${esc(pr.model)}</h4><div class="scroll"><table class="mtable">${rows}</table></div>
    <h4 style="margin-top:12px">CONTEXTO Y AJUSTES</h4>${ctx}
    <p class="mut tiny">${pr.nGames} partidos de la temporada usados · 50.000 simulaciones · hora de Lima. Análisis probabilístico, no garantía.</p></div>`;
}

function historySection(ev) {
  const h = (S.detail.hist ||= { team: 'home', n: 10, side: 'all' });
  const teamId = h.team === 'home' ? ev.home_id : ev.away_id;
  const abbr = h.team === 'home' ? ev.home_abbr : ev.away_abbr;
  const oppId = h.team === 'home' ? ev.away_id : ev.home_id;
  // Fútbol: todas las competiciones del equipo (sin amistosos), como en «Detalles»
  const soccer = isSoccerEv(ev), all0 = teamGames(soccer ? 'soccer/all' : ev.path, teamId), all = all0 && (soccer ? all0.filter((x) => !/friendly/.test(x.lg)) : all0);
  const head = `<div class="card hist"><div class="hhead"><div><h3>Historial de ${esc(abbr)}</h3>`;
  if (all === undefined) return head + `<p class="mut">Cargando…</p></div></div></div>`;
  if (!all) return head + `<p class="mut">No disponible.</p></div></div></div>`;
  let g = all.filter((x) => (h.side === 'all' ? true : h.side === 'home' ? x.home : !x.home));
  if (h.n === 'h2h') g = g.filter((x) => String(x.oppId) === String(oppId));
  else if (h.n !== 'season') g = g.slice(-h.n);
  const w = g.filter((x) => x.win).length;
  const avg = g.length ? g.reduce((s, x) => s + x.diff, 0) / g.length : 0;
  const max = Math.max(1, ...g.map((x) => Math.abs(x.diff)));
  const btn = (k, v, label) => `<button data-hist="${k}:${v}" class="${String(h[k]) === String(v) ? 'on' : ''}">${label}</button>`;
  const bars = g.map((x) => {
    const hgt = (Math.abs(x.diff) / max) * 100;
    const d = new Date(x.date);
    return `<div class="bcol" title="${esc(x.home ? 'vs ' : '@ ')}${esc(x.opp)} · ${x.pf}-${x.pa}${soccer && x.lgn ? ' · ' + esc(x.lgn) : ''}">
      <div class="up">${x.diff > 0 ? `<span>+${x.diff}</span><i class="win" style="height:${hgt}%"></i>` : ''}</div>
      <div class="dn">${x.diff <= 0 ? `<i class="loss" style="height:${hgt}%"></i><span>${x.diff}</span>` : ''}</div>
      <small>${d.getDate()}/${d.getMonth() + 1}<br><b>${x.home ? '' : '@'}${esc(x.opp)}</b>${soccer && x.lgn ? `<em>${esc(x.lgn)}</em>` : ''}</small></div>`;
  }).join('');
  const dr = g.filter((x) => x.diff === 0).length;
  return head + `<span class="mut">${w}-${dr ? dr + '-' : ''}${g.length - w - dr} en este tramo · ${avg > 0 ? '+' : ''}${avg.toFixed(1).replace('.', ',')} de diferencia media</span></div>
      <div class="seg">${ord(ev, btn('team', 'away', ev.away_abbr), btn('team', 'home', ev.home_abbr)).join('')}</div></div>
    <div class="filters"><div class="seg">${btn('n', 5, 'L5')}${btn('n', 10, 'L10')}${btn('n', 20, 'L20')}${btn('n', 'h2h', 'H2H')}${btn('n', 'season', 'Temporada')}</div>
      <div class="seg">${btn('side', 'all', 'Todos')}${btn('side', 'home', 'Casa')}${btn('side', 'away', 'Fuera')}</div></div>
    ${g.length ? `<div class="chart">${bars}</div>` : '<p class="mut" style="padding:20px 0">Sin partidos en este filtro.</p>'}
    <p class="mut tiny">Diferencia de ${isNBA(ev) || ev.path.includes('nfl') ? 'puntos' : 'goles'} de ${esc(abbr)} en cada partido. Por encima de 0 = ganó${soccer ? ', 0 = empató' : ''}. Pasa el ratón por una barra para ver el marcador.${soccer ? ' Cuenta todas las competiciones (liga, copas y Europa), sin amistosos; debajo de cada partido sale cuál.' + (all.some((x) => x.isLg) ? '' : ' ESPN no sigue la liga de este equipo, así que solo aparecen sus partidos de copa.') : ''}</p></div>`;
}

const INJ_ES = { Out: 'Baja', 'Day-To-Day': 'Duda', Questionable: 'Duda', Doubtful: 'Duda', Probable: 'Probable', Suspension: 'Sanción' };
function injuriesSection(ev, sum) {
  if (sum === undefined) return `<div class="card"><h4>BAJAS</h4><p class="mut">Cargando…</p></div>`;
  const teams = sum?.injuries || [];
  if (!teams.length || teams.every((t) => !t.injuries?.length)) return `<div class="card"><h4>BAJAS</h4><p class="mut">ESPN no reporta bajas para este partido.</p></div>`;
  const col = (abbr, list) => {
    let lost = 0;
    const rows = list.map((x) => {
      const st = INJ_ES[x.status] || x.status || '';
      const ppg = isNBA(ev) ? playerAvg(ev.path, x.athlete?.id, 'PTS') : null;
      if (ppg != null) lost += st === 'Baja' ? ppg : st === 'Duda' ? ppg / 2 : 0;
      const d = x.details || {};
      const why = [d.type, d.location && d.location !== d.type ? `(${d.location})` : '', d.returnDate ? `· vuelta aprox. ${new Date(d.returnDate).toLocaleDateString('es', { day: 'numeric', month: 'short' })}` : ''].filter(Boolean).join(' ');
      return `<div class="inj"><b>${esc(x.athlete?.displayName)}</b> <span class="chip ${st === 'Baja' ? 'bad' : 'warn'}">${esc(st)}</span>${ppg != null ? ` <span class="mut">${ppg.toFixed(1).replace('.', ',')} pts/p</span>` : ''}<div class="mut tiny">${esc(why || x.shortComment || '')}</div></div>`;
    }).join('');
    return `<div><div class="ihead"><b>${esc(abbr)}</b>${lost ? `<span class="mut">−${lost.toFixed(1).replace('.', ',')} pts</span>` : ''}</div>${rows}</div>`;
  };
  const by = (id, abbr) => teams.find((t) => String(t.team?.id) === String(id) || t.team?.abbreviation === abbr)?.injuries || [];
  // En NBA, pedimos el promedio de cada lesionado para estimar cuánto pierde cada equipo
  if (isNBA(ev)) for (const t of teams) for (const x of t.injuries || []) if (x.athlete?.id) need('glog', x.athlete.id, glogUrl(ev.path, x.athlete.id));
  return `<div class="card"><div class="ihead"><h4>BAJAS</h4></div><div class="icols">${ord(ev, col(ev.away_abbr, by(ev.away_id, ev.away_abbr)), col(ev.home_abbr, by(ev.home_id, ev.home_abbr))).join('')}</div>
    ${isNBA(ev) ? '<p class="mut tiny">“−pts” = suma de los puntos por partido de las bajas (las dudas cuentan a medias). El modelo de ESPN puede o no tenerlas ya en cuenta.</p>' : ''}</div>`;
}

function detailsSection(ev) {
  // Fútbol: los partidos del equipo en TODAS las competiciones (liga, copas y Europa), sin amistosos
  const soccer = isSoccerEv(ev), start = new Date(ev.commence_time);
  const gamesOf = (id) => { const g = teamGames(soccer ? 'soccer/all' : ev.path, id); return g && g.filter((x) => new Date(x.date) < start && String(x.id) !== String(ev.id) && !/friendly/.test(x.lg)); };
  const H = gamesOf(ev.home_id), A = gamesOf(ev.away_id);
  if (!H || !A) return '';
  // Si ESPN no sigue la liga del equipo (p. ej. uno de tercera en la Copa), no se sabe cuándo jugó por última vez
  const known = (g) => !soccer || g.some((x) => x.isLg && start - new Date(x.date) < 45 * 864e5);
  const sides = [[H, ev.home_abbr], [A, ev.away_abbr]].map(([g, abbr]) => [g, abbr, known(g)]);
  const rest = (g) => { const l = g[g.length - 1]; if (!l) return null; return Math.max(0, Math.floor((new Date(start).setHours(0, 0, 0, 0) - new Date(l.date).setHours(0, 0, 0, 0)) / 864e5) - 1); };
  const streak = (g) => { let n = 0; const last = g[g.length - 1]; if (!last) return null; for (let i = g.length - 1; i >= 0 && Math.sign(g[i].diff) === Math.sign(last.diff); i--) n++; return { n, win: last.win, draw: last.diff === 0 }; };
  const wl = (s) => { const w = s.filter((x) => x.win).length, d = s.filter((x) => x.diff === 0).length; return soccer ? `${w} G, ${d} E, ${s.length - w - d} P` : `${w}-${s.length - w - d}`; };
  const l10 = (g) => { const s = g.slice(-10); return { wl: wl(s), n: s.length, diff: s.reduce((t, x) => t + x.diff, 0) / (s.length || 1), pf: s.reduce((t, x) => t + x.pf, 0) / (s.length || 1), pa: s.reduce((t, x) => t + x.pa, 0) / (s.length || 1) }; };
  const unit = isNBA(ev) || ev.path.includes('nfl') ? 'puntos' : 'goles';
  const items = [];
  const [rH, rA] = sides.map(([g, , ok]) => (ok ? rest(g) : null));
  const rTxt = (r) => (r == null ? 'descanso sin datos' : r === 0 ? 'juega dos días seguidos' : `${r} día${r > 1 ? 's' : ''} de descanso`);
  if (rH != null || rA != null) items.push([rH == null || rA == null || rH === rA ? '' : 'good', `${ev.home_abbr}: ${rTxt(rH)} · ${ev.away_abbr}: ${rTxt(rA)}`, rH > rA ? ev.home_abbr : ev.away_abbr]); // más descanso: a favor de ese equipo
  for (const [g, abbr, ok] of sides) if (!ok) items.push(['', `${abbr}: ESPN no sigue su liga, así que no hay datos de su descanso ni de su racha`]);
  for (const [g, abbr, ok] of sides) {
    const s = ok && streak(g); if (s && s.n >= 3) items.push([s.draw ? '' : s.win ? 'good' : 'bad', `${abbr}: racha de ${s.n} ${s.draw ? 'empates' : s.win ? 'victorias' : 'derrotas'} ${s.draw ? 'seguidos' : 'seguidas'}`, abbr]);
  }
  const recC = (r) => { const [w, a, b] = String(r).split('-').map(Number), l = b == null ? a : b; return w > l ? 'good' : l > w ? 'bad' : ''; };
  if (ev.home_rec?.home) items.push([recC(ev.home_rec.home), `${ev.home_abbr} en casa esta temporada: ${ev.home_rec.home}`, ev.home_abbr]);
  if (ev.away_rec?.road) items.push([recC(ev.away_rec.road), `${ev.away_abbr} fuera esta temporada: ${ev.away_rec.road}`, ev.away_abbr]);
  for (const [g, abbr, ok] of sides) {
    const t = l10(g); if (ok && t.n) items.push([t.diff > 0 ? 'good' : t.diff < 0 ? 'bad' : '', `${abbr} últimos ${t.n}: ${t.wl}, ${t.diff > 0 ? '+' : ''}${t.diff.toFixed(1).replace('.', ',')} de diferencia media, ${t.pf.toFixed(soccer ? 1 : 0).replace('.', ',')} ${unit} a favor y ${t.pa.toFixed(soccer ? 1 : 0).replace('.', ',')} en contra por partido`, abbr]);
  }
  const h2h = H.filter((x) => String(x.oppId) === String(ev.away_id));
  if (h2h.length) { const b = h2h.reduce((t, x) => t + Math.sign(x.diff), 0); items.push([b > 0 ? 'good' : b < 0 ? 'bad' : '', `${ev.home_abbr} contra ${ev.away_abbr} esta temporada: ${wl(h2h)}`, ev.home_abbr]); }
  // bajas: lo que el modelo le resta a cada equipo
  const miss = soccer ? SF.miss[ev.id]?.v : null, ab = SF.abs[ev.id];
  if (miss && !miss.none) for (const [side, abbr] of [['home', ev.home_abbr], ['away', ev.away_abbr]]) {
    const out = (miss[side] || []).filter((x) => x.type !== 'doubtful'), dud = (miss[side] || []).filter((x) => x.type === 'doubtful');
    if (!out.length && !dud.length) { if (!miss.unk?.[side]) items.push(['good', `${abbr}: sin lesionados ni sancionados`, abbr]); continue; }
    const a = ab?.[side], eff = a ? [a.att < 0.995 ? `−${Math.round((1 - a.att) * 100)} % ataque` : '', a.def > 1.005 ? `+${Math.round((a.def - 1) * 100)} % goles encajados` : ''].filter(Boolean).join(', ') : '';
    const names = out.slice(0, 4).map((x) => x.name.split(' ').pop()).join(', ') + (out.length > 4 ? '…' : '');
    items.push([out.length ? 'bad' : '', `${abbr}: ${out.length} baja${out.length === 1 ? '' : 's'}${names ? ' (' + names + ')' : ''}${dud.length ? ` y ${dud.length} duda${dud.length === 1 ? '' : 's'}` : ''}${eff ? ' → ' + eff : ''}`, abbr]);
  }
  return `<div class="card"><h4>DETALLES QUE PUEDEN CAMBIARLO TODO</h4><ul class="dots dcol">${items.map(([c, t, team]) => `<li class="${c}">${c && team ? `<span class="dtag">${c === 'good' ? 'A favor de' : 'En contra de'} ${esc(team)}</span>` : ''}${esc(t)}</li>`).join('')}</ul><p class="mut tiny"><span class="okt">Verde</span> = detalle favorable para ese equipo · <span class="badt">rojo</span> = detalle negativo.</p>${soccer ? '<p class="mut tiny">Cuenta todas las competiciones del equipo (liga, copas y Europa), sin amistosos. G = ganados, E = empatados, P = perdidos.</p>' : ''}</div>`;
}

function marketsSection(a, ai) {
  const ev = a.ev;
  const sp = a.markets.findIndex((m) => m.market === 'spreads'), to = a.markets.findIndex((m) => m.market === 'totals');
  if (sp < 0 && to < 0) return '';
  const cell = (mi, o, title) => {
    const added = inSlip(a, a.markets[mi], o);
    return `<div class="card mk"><span class="mut">${esc(title)}</span><b>${o.point != null ? (o.point > 0 && a.markets[mi].market === 'spreads' ? '+' : '') + String(o.point).replace('.', ',') : ''}</b>
      <div class="mkf"><span>${fmtOdd(o.best.price)} · ${pctEs(1 / o.best.price)}</span><button class="add ${added ? 'in' : ''}" data-add="${ai}|${mi}|${a.markets[mi].outcomes.indexOf(o)}">${added ? '✓' : '+'}</button></div></div>`;
  };
  const cells = [];
  if (sp >= 0) for (const o of a.markets[sp].outcomes) cells.push(cell(sp, o, 'Hándicap · ' + (o.name === ev.home_team ? ev.home_abbr : ev.away_abbr)));
  if (to >= 0) for (const o of a.markets[to].outcomes) cells.push(cell(to, o, o.name === 'Over' ? 'Total · Más de' : 'Total · Menos de'));
  // Puntos esperados por equipo a partir del total y el hándicap de la casa
  let tt = '';
  const hs = sp >= 0 ? a.markets[sp].outcomes.find((o) => o.name === ev.home_team)?.point : null;
  const tot = to >= 0 ? a.markets[to].outcomes[0].point : null;
  if (hs != null && tot != null) {
    const home = (tot - hs) / 2, away = (tot + hs) / 2;
    tt = `<div class="card mk"><span class="mut">Puntos esperados · ${esc(ev.away_abbr)}</span><b>${away.toFixed(1).replace('.', ',')}</b></div><div class="card mk"><span class="mut">Puntos esperados · ${esc(ev.home_abbr)}</span><b>${home.toFixed(1).replace('.', ',')}</b></div>`;
  }
  return `<div class="sec"><h4>OTROS MERCADOS</h4><span class="mut tiny">${esc(ev.provider || '')}</span></div><div class="mks">${cells.join('')}${tt}</div>`;
}

// NBA/NFL: hándicap, total y puntos de cada equipo con línea ajustable (como los goles del fútbol)
function usMarketsCard(a) {
  const ev = a.ev, pr = ev.pred, L = ev.lines || {}, M = mstate();
  if (!pr || pr.margin == null) return `<div class="card"><h4>HÁNDICAP Y PUNTOS</h4><p class="mut tiny">${S.modelStatus ? 'Calculando el modelo…' : 'Modelo no disponible para este partido.'}</p></div>`;
  const ab = (s) => (s === 'home' ? ev.home_abbr : ev.away_abbr), [s1, s2] = ord(ev, 'away', 'home');
  const tot = pr.total, exp = { home: (tot + pr.margin) / 2, away: (tot - pr.margin) / 2 };
  M.usp ??= L.spreadHome ?? (pr.fairSpread != null ? pr.fairSpread : -(Math.round(pr.margin) + 0.5));
  M.ust ??= L.total ?? (pr.fairTotal ?? Math.floor(tot) + 0.5);
  const sp = M.usp, fav = pr.margin >= 0 ? 'home' : 'away';
  const spRows = [s1, s2].map((s) => { const pt = s === 'home' ? sp : -sp; return mrow(gItem(ev, 'spreads', s, pt), `${ab(s)} ${signed(pt)}`); }).join('');
  const team = (s) => {
    const key = 'utt_' + s; M[key] ??= Math.floor(exp[s]) + 0.5;
    return `<div class="strow"><div class="sthead"><b>Puntos de ${esc(ab(s))}</b><span class="mut tiny">esperados ${num1(exp[s])}</span>${stepper(key, M[key], null, 1)}</div>
      ${mrow(gItem(ev, 'teamtotals', 'over', M[key], '', s), 'Más de ' + fmtL(M[key]))}${mrow(gItem(ev, 'teamtotals', 'under', M[key], '', s), 'Menos de ' + fmtL(M[key]))}</div>`;
  };
  return `<div class="card"><h4>HÁNDICAP Y PUNTOS</h4>
    <div class="cbig">${[s1, s2].map((s) => `<div><span class="mut">${esc(ab(s))}</span><b>${num1(exp[s])}</b></div>`).join(`<div><span class="mut">Total</span><b class="acc">${num1(tot)}</b></div>`)}</div>
    <div class="strow"><div class="sthead"><b>Hándicap</b><span class="mut tiny">${esc(ab(fav))} gana por ${num1(Math.abs(pr.margin))} esperado</span>${stepper('usp', M.usp, `${ab('home')} ${signed(sp)}`, 1)}</div>${spRows}</div>
    <div class="strow"><div class="sthead"><b>Total del partido</b><span class="mut tiny">puntos esperados ${num1(tot)}</span>${stepper('ust', M.ust, null, 1)}</div>
      ${mrow(gItem(ev, 'totals', 'over', M.ust), 'Más de ' + fmtL(M.ust))}${mrow(gItem(ev, 'totals', 'under', M.ust), 'Menos de ' + fmtL(M.ust))}</div>
    ${[s1, s2].map(team).join('')}
    <p class="mut tiny">Probabilidades del modelo (distribución normal alrededor de los puntos esperados). "Casa" solo aparece si la línea coincide con la de ${esc(ev.provider || 'la casa')}. Mueve cada línea con − / +.</p></div>`;
}
// ----- NBA · pestaña Mercados: cuartos y carrera a X puntos -----
// Una sola simulación por partido (posesión a posesión); se guarda mientras no cambie la predicción
const QSIM = {};
function qSim(ev) {
  const pr = ev.pred; if (!pr || pr.margin == null || pr.total == null || !isHoopEv(ev)) return null;
  const k = `${pr.margin.toFixed(2)}|${pr.total.toFixed(2)}`;
  if (QSIM[ev.id]?.k !== k) QSIM[ev.id] = { k, s: simQuarters(pr.margin, pr.total) };
  return QSIM[ev.id].s;
}
const Q_LAB = { full: 'Todo el partido', q1: '1.er cuarto', q2: '2.º cuarto', q3: '3.er cuarto', q4: '4.º cuarto' };
const Q_MK = ['q1x2', 'qtot', 'race'];
function quarterProb(ev, mk, sel, point, sname, team) {
  const s = qSim(ev); if (!s) return null;
  const Q = s.q[+sname[1] - 1];
  if (mk === 'race') { const r = (sname === 'full' ? s.race : Q.race)[point]; return r ? r[sel] / s.n : null; }
  if (mk === 'q1x2') return Q.w[sel] / s.n;
  const arr = Q[team || 'all']; let win = 0, push = 0;
  arr.forEach((c, v) => { if (v === point) push += c; else if ((sel === 'over') === (v > point)) win += c; });
  return s.n > push ? win / (s.n - push) : null;
}
const qMean = (s, arr) => arr.reduce((t, c, v) => t + c * v, 0) / s.n;
function hoopMarketsTab(a) {
  const ev = a.ev, M = mstate();
  if (isGuest()) return lockCard('Mercados por cuartos y carrera a X puntos');
  const s = qSim(ev);
  if (!s) return `<div class="card empty">${S.modelStatus ? 'Calculando el modelo…' : 'Modelo no disponible para este partido.'}</div>`;
  const ab = (t) => (t === 'home' ? ev.home_abbr : ev.away_abbr), [s1, s2] = ord(ev, 'away', 'home');
  const k = Q_LAB[S.detail.mq] ? S.detail.mq : 'full';
  const seg = `<div class="seg wide qseg"><button data-mq="full" class="${k === 'full' ? 'on' : ''}">Partido</button>${[1, 2, 3, 4].map((q) => `<button data-mq="q${q}" class="${k === 'q' + q ? 'on' : ''}">C${q}</button>`).join('')}</div>`;
  const raceRows = (x) => { const none = gItem(ev, 'race', 'none', x, k); return [s1, s2].map((t) => mrow(gItem(ev, 'race', t, x, k), `${esc(ab(t))} llega primero a ${x}`)).join('') + (none.p > 0.005 ? mrow(none, `Ninguno llega a ${x}`) : ''); };
  let body;
  if (k === 'full') {
    M.raceF = Math.min(100, Math.max(10, Math.round((M.raceF ?? 20) / 5) * 5));
    body = `<div class="card"><h4>CARRERA A X PUNTOS · PARTIDO</h4><div class="strow"><div class="sthead"><b>Primero en llegar a ${M.raceF}</b><span class="mut tiny">de 10 a 100, de 5 en 5</span>${stepper('raceF', M.raceF, null, 5)}</div>${raceRows(M.raceF)}</div></div>
      <div class="card"><h4>GANADOR DE CADA CUARTO</h4>${[1, 2, 3, 4].map((q) => `<div class="strow"><div class="sthead"><b>${Q_LAB['q' + q]}</b></div>${mrow(gItem(ev, 'q1x2', s1, null, 'q' + q), ab(s1))}${mrow(gItem(ev, 'q1x2', 'draw', null, 'q' + q), 'Empate')}${mrow(gItem(ev, 'q1x2', s2, null, 'q' + q), ab(s2))}</div>`).join('')}</div>`;
  } else {
    const Q = s.q[+k[1] - 1], ex = { home: qMean(s, Q.home), away: qMean(s, Q.away) }, tot = ex.home + ex.away;
    const line = (t, mean, title) => { const key = `qt_${k}_${t}`; M[key] ??= Math.floor(mean) + 0.5; return `<div class="strow"><div class="sthead"><b>${esc(title)}</b><span class="mut tiny">esperados ${num1(mean)}</span>${stepper(key, M[key], null, 1)}</div>${mrow(gItem(ev, 'qtot', 'over', M[key], k, t), 'Más de ' + fmtL(M[key]))}${mrow(gItem(ev, 'qtot', 'under', M[key], k, t), 'Menos de ' + fmtL(M[key]))}</div>`; };
    body = `<div class="card"><h4>GANADOR · ${Q_LAB[k].toUpperCase()}</h4><div class="strow">${mrow(gItem(ev, 'q1x2', s1, null, k), ab(s1))}${mrow(gItem(ev, 'q1x2', 'draw', null, k), 'Empate')}${mrow(gItem(ev, 'q1x2', s2, null, k), ab(s2))}</div></div>
      <div class="card"><h4>PUNTOS · ${Q_LAB[k].toUpperCase()}</h4><div class="cbig">${[s1, s2].map((t) => `<div><span class="mut">${esc(ab(t))}</span><b>${num1(ex[t])}</b></div>`).join(`<div><span class="mut">Total</span><b class="acc">${num1(tot)}</b></div>`)}</div>
        ${line('all', tot, 'Total del cuarto')}${line(s1, ex[s1], 'Puntos de ' + ab(s1))}${line(s2, ex[s2], 'Puntos de ' + ab(s2))}</div>
      <div class="card"><h4>CARRERA A X PUNTOS · ${Q_LAB[k].toUpperCase()}</h4>${RACE_Q.map((x) => `<div class="strow"><div class="sthead"><b>Primero en llegar a ${x}</b></div>${raceRows(x)}</div>`).join('')}</div>`;
  }
  return `${seg}${body}<p class="mut tiny">Probabilidades de antes del partido: 16.000 partidos simulados posesión a posesión con el margen y el total del modelo. Reparto por cuartos calibrado con 1.527 partidos; la carrera a X, comprobada con 330 partidos jugada a jugada. El ganador del cuarto es a tres opciones (con empate).</p>`;
}
// Resolución de los mercados de cuartos y de la carrera. Devuelve { state, ok, extra }
function quarterLeg(it, sum, H, A, state) {
  const ls = (c, i) => +(c?.linescores?.[i]?.displayValue ?? c?.linescores?.[i]?.value ?? 0) || 0;
  const per = Math.max(H?.linescores?.length || 0, A?.linescores?.length || 0), q = it.sname === 'full' ? 0 : +it.sname[1];
  const over = state === 'post' || (q > 0 && per > q), sel = it.sel, hab = H?.team?.abbreviation || '', aab = A?.team?.abbreviation || '';
  const st = state === 'pre' ? 'pre' : q > 0 && per < q ? 'pre' : over ? 'post' : 'in';
  if (it.mk === 'race') {
    let bh = 0, ba = 0, w = null, h = 0, a = 0;
    for (const p of sum.plays || []) {
      const pn = p.period?.number || 1, ph = +p.homeScore || 0, pa = +p.awayScore || 0;
      if (q && pn < q) { bh = ph; ba = pa; continue; }
      if (q && pn > q) break;
      h = ph - bh; a = pa - ba;
      if (h >= it.point) { w = 'home'; break; } if (a >= it.point) { w = 'away'; break; }
    }
    const done = w || st === 'post';
    return { state: done ? 'post' : st, ok: (w || 'none') === sel || (!done && (sel === 'home' ? h > a : sel === 'away' ? a > h : false)), extra: w ? `${w === 'home' ? hab : aab} llegó primero a ${it.point}` : `carrera a ${it.point}: ${aab} ${a} – ${h} ${hab}` };
  }
  const h = ls(H, q - 1), a = ls(A, q - 1);
  if (it.mk === 'q1x2') return { state: st, ok: sel === 'draw' ? h === a : sel === 'home' ? h > a : a > h, extra: `C${q} ${aab} ${a} – ${h} ${hab}` };
  const v = it.team === 'home' ? h : it.team === 'away' ? a : h + a;
  return { state: st, ok: sel === 'over' ? v > it.point : v < it.point, push: v === it.point, extra: `C${q}: ${v} pts` };
}
// ----- Jugadores (NBA): mercados, proyección del partido y línea ajustable -----
const glogUrl = (path, id) => `https://site.web.api.espn.com/apis/common/v3/sports/${path}/athletes/${id}/gamelog`;
const STATS = {
  PTS: { label: 'Puntos', short: 'PTS', f: (s) => s.points },
  REB: { label: 'Rebotes', short: 'REB', f: (s) => s.reb },
  AST: { label: 'Asistencias', short: 'AST', f: (s) => s.ast },
  '3PM': { label: 'Triples anotados', short: '3PM', f: (s) => s.tpm },
  '3PA': { label: 'Triples intentados', short: '3PA', f: (s) => s.tpa },
  PRA: { label: 'Pts+Reb+Ast', short: 'PRA', f: (s) => s.points + s.reb + s.ast },
  PR: { label: 'Pts+Reb', short: 'PR', f: (s) => s.points + s.reb },
  PA: { label: 'Pts+Ast', short: 'PA', f: (s) => s.points + s.ast },
  RA: { label: 'Reb+Ast', short: 'RA', f: (s) => s.reb + s.ast },
  STL: { label: 'Robos', short: 'ROB', f: (s) => s.stl },
  BLK: { label: 'Tapones', short: 'TAP', f: (s) => s.blk },
  TO: { label: 'Pérdidas', short: 'PER', f: (s) => s.to },
};
const mean = (a) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : null);
function playerAvg(path, id, stat) {
  const g = playerGames(path, id); if (!g || !g.length) return null;
  return mean(g.map((x) => STATS[stat].f(x)));
}
function defTable(path) {
  const j = need('stand', path, `https://site.api.espn.com/apis/v2/sports/${path}/standings`);
  if (!j) return null;
  const rows = [], pfRows = [], gps = [];
  for (const ch of j.children || []) for (const e of ch.standings?.entries || []) {
    const st = Object.fromEntries((e.stats || []).map((s) => [s.name, s.value]));
    const gp = st.gamesPlayed || (st.wins || 0) + (st.losses || 0) + (st.ties || 0); // la NFL no trae partidos jugados
    // NBA trae la media; en fútbol se calcula goles recibidos / partidos
    const pa = st.avgPointsAgainst ?? (gp ? st.pointsAgainst / gp : null);
    const pf = st.avgPointsFor ?? (gp ? st.pointsFor / gp : null);
    if (pa != null) rows.push([String(e.team.id), pa]);
    if (pf != null) pfRows.push([String(e.team.id), pf]);
    gps.push([String(e.team.id), gp || 0]);
  }
  rows.sort((a, b) => b[1] - a[1]); // 1.º = la que más puntos/goles permite (mejor para el "Más")
  const league = mean(rows.map((r) => r[1])), leaguePf = mean(pfRows.map((r) => r[1]));
  return { rank: Object.fromEntries(rows.map(([id], i) => [id, i + 1])), pa: Object.fromEntries(rows), pf: Object.fromEntries(pfRows), gp: Object.fromEntries(gps), league, leaguePf };
}
function defRanks(path) { return defTable(path)?.rank || null; }

// Proyección para ESTE partido:
//  base = 40 % últimos 5 + 35 % últimos 10 + 25 % temporada
//  × rival: puntos que permite el rival frente a la media de la liga, encogido hacia 1 según los partidos que lleva
//    (con 12 partidos de fútbol la media de goles del rival todavía es casi todo ruido)
//  × casa/fuera: su rendimiento como local o visitante frente a su media (efecto a la mitad, si hay ≥3 partidos)
// Método de valor: los partidos contra rivales muy inferiores al de hoy pesan la mitad (inflan los números),
// y el rival entra completo: producción × (lo que concede el rival / media real de la liga)
function projectPlayer(g, stat, oppId, isHome, dt) {
  const vals = g.map((x) => STATS[stat].f(x));
  const str = (id) => { const k = String(id); return dt?.pf?.[k] != null && dt?.pa?.[k] != null ? dt.pf[k] - dt.pa[k] : null; };
  const sOpp = str(oppId), gap = g[0]?.soccer ? 0.8 : 6;
  const w = g.map((x) => { const s = str(x.oppId); return sOpp != null && s != null && s < sOpp - gap ? 0.5 : 1; });
  const wmean = (from) => { let a = 0, b = 0; for (let i = Math.max(0, from); i < vals.length; i++) { a += vals[i] * w[i]; b += w[i]; } return b ? a / b : null; };
  const season = wmean(0), l5 = wmean(vals.length - 5), l10 = wmean(vals.length - 10);
  const base = 0.4 * l5 + 0.35 * l10 + 0.25 * season;
  let fOpp = 1, fHA = 1;
  // fiabilidad de la media del rival: n / (n + K) · K = ruido de un partido² / dispersión real entre equipos²
  const gpO = dt?.gp?.[String(oppId)] || 0, rel = gpO / (gpO + (g[0]?.soccer ? 16 : 9)), shrink = (r) => 1 + rel * (r - 1);
  // Atajadas: dependen de lo que ataca el rival. Faltas y offsides: sin ajuste por rival. Resto: de lo que concede el rival.
  if (stat === 'SV') { if (dt?.pf?.[String(oppId)] && dt.leaguePf) fOpp = shrink(dt.pf[String(oppId)] / dt.leaguePf); }
  else if (!['YC', 'FC', 'FS', 'OFF'].includes(stat) && dt && dt.pa[String(oppId)] && dt.league) fOpp = shrink(dt.pa[String(oppId)] / dt.league);
  const side = g.filter((x) => x.home === isHome).map((x) => STATS[stat].f(x));
  if (side.length >= 3 && season > 0) fHA = 1 + 0.5 * (mean(side) / season - 1);
  const proj = Math.max(0, base * fOpp * fHA);
  const sd = Math.sqrt(mean(vals.map((v) => (v - season) ** 2)) || 0);
  return { proj, base, l5, l10, season, fOpp, fHA, sd, n: vals.length, vals };
}
const suggestLine = (proj) => Math.max(0.5, Math.floor(proj) + 0.5);
// Probabilidad de superar la línea: Poisson para estadísticas pequeñas, Normal para el resto
function poissonCdf(k, l) { let p = Math.exp(-l), s = p; for (let i = 1; i <= k; i++) { p *= l / i; s += p; } return s; }
// Binomial negativa con media m y varianza v (> m): P(X ≤ k)
function nbCdf(k, m, v) { const r = (m * m) / (v - m), q = m / (r + m); let p = Math.pow(1 - q, r), s = p; for (let i = 1; i <= k; i++) { p *= ((i - 1 + r) / i) * q; s += p; } return s; }
function normCdf(z) { const t = 1 / (1 + 0.2316419 * Math.abs(z)); const d = 0.3989423 * Math.exp(-z * z / 2); const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; }
function probOver(pr, line) {
  const { proj, sd } = pr;
  if (proj < 8) { // conteo pequeño: Poisson, o binomial negativa si el jugador varía más de lo que da Poisson
    const k = Math.floor(line), v = (sd || 0) ** 2;
    const cdf = v > proj * 1.05 && proj > 0 ? (j) => nbCdf(j, proj, v) : (j) => poissonCdf(j, proj);
    const pAtMost = cdf(k);
    const pPush = Number.isInteger(line) ? cdf(k) - (k > 0 ? cdf(k - 1) : 0) : 0;
    return { over: 1 - pAtMost, under: pAtMost - pPush, push: pPush };
  }
  const s = Math.max(sd, Math.sqrt(proj), 1);
  const over = 1 - normCdf((line + (Number.isInteger(line) ? 0.5 : 0) - proj) / s);
  const under = normCdf((line - (Number.isInteger(line) ? 0.5 : 0) - proj) / s);
  return { over, under, push: Math.max(0, 1 - over - under) };
}
const fmtL = (x) => String(x).replace('.', ',');
// Fútbol: las líneas de jugador van en enteros. Por dentro siguen en ,5 (más de 2,5) pero se muestran "3 o más" / "Menos de 3"
const halfL = (v) => Math.max(0.5, Math.floor(v) + 0.5);
// Las líneas de jugador van en enteros en todos los deportes: por dentro siguen en ,5 (más de 25,5) pero se muestran
// "26 o más" / "Menos de 26". Las apuestas viejas con línea entera se muestran como antes
const propTxt = (_s, pick, line) => (Number.isInteger(+line) ? `${pick === 'under' ? 'Menos' : 'Más'} de ${fmtL(line)}` : pick === 'under' ? `Menos de ${+line + 0.5}` : `${+line + 0.5} o más`);
const tgtL = (line) => (Number.isInteger(+line) ? fmtL(line) : String(Math.ceil(+line))); // número a alcanzar
const rateAt = (arr, line, side) => (arr.length ? arr.filter((v) => (side === 'under' ? v < line : v > line)).length / arr.length : null);
const rateCls = (r) => (r == null ? '' : r >= 0.6 ? 'good' : r <= 0.4 ? 'bad' : 'warn');

function playersTab(a, side) {
  const ev = a.ev;
  if (isGuest()) return lockCard('Estadísticas de jugadores: proyección del partido, línea ajustable y % de acierto');
  if (ev.path.startsWith('soccer')) return soccerPlayersTab(a, side);
  const nfl = isFootEv(ev);
  if (!isNBA(ev) && !nfl) return `<div class="card empty">Las estadísticas de jugadores están disponibles para NBA, NFL y fútbol.</div>`;
  const teamId = side === 'home' ? ev.home_id : ev.away_id, oppId = side === 'home' ? ev.away_id : ev.home_id;
  const abbr = side === 'home' ? ev.home_abbr : ev.away_abbr, logo = side === 'home' ? ev.home_logo : ev.away_logo;
  const roster = need('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`);
  if (S.detail.stat && (nfl ? !STATS[S.detail.stat]?.nfl : STATS[S.detail.stat]?.soccer || STATS[S.detail.stat]?.nfl)) S.detail.stat = null;
  const stat = (S.detail.stat ||= nfl ? 'PYD' : 'PTS');
  const tabs = statTabs(stat, nfl ? NFL_ORDER : STAT_ORDER);
  if (!roster) return tabs + `<div class="card empty">${roster === null ? 'Plantilla no disponible.' : 'Cargando plantilla…'}</div>`;
  const athletes = rosterList(roster, nfl);
  athletes.forEach((p) => need('glog', p.id, glogUrl(ev.path, p.id)));
  const dt = defTable(ev.path);
  const sum = peek('sum', ev.id);
  const injured = new Map((sum?.injuries || []).flatMap((t) => (t.injuries || []).map((x) => [String(x.athlete?.id), INJ_ES[x.status] || x.status])));
  const loading = athletes.filter((p) => peek('glog', p.id) === undefined).length;
  const rows = athletes.map((p) => {
    const g = playerGames(ev.path, p.id); if (!g || g.length < 3) return null;
    if (nfl ? !(mean(g.map((x) => STATS[stat].f(x))) >= (NFL_MIN[stat] ?? 0.3)) : mean(g.map((x) => x.min)) < 12) return null;
    const pr = projectPlayer(g, stat, oppId, side === 'home', dt);
    const line = halfL(S.detail.lines?.[p.id + '|' + stat] ?? suggestLine(pr.proj));
    const h2h = g.filter((x) => String(x.oppId) === String(oppId)).map((x) => STATS[stat].f(x));
    const vals = pr.vals;
    return { p, pr, line, prob: probOver(pr, line), last: vals.slice(-10), season: rateAt(vals, line), h2h: rateAt(h2h, line), l5: rateAt(vals.slice(-5), line), l10: rateAt(vals.slice(-10), line), l20: rateAt(vals.slice(-20), line), inj: injured.get(String(p.id)) };
  }).filter(Boolean).sort((x, y) => y.pr.proj - x.pr.proj);
  const rk = dt?.rank?.[String(oppId)];
  const cards = rows.map((r) => {
    const mx = Math.max(...r.last, r.line * 1.3);
    return `<div class="card pcard click" data-pl="${esc(side)}/${esc(r.p.id)}">
    <div class="phead"><div class="ph">${face(ev.path, r.p, r.p.id)}${logo ? `<img class="tl" src="${esc(logo)}" alt="">` : ''}</div>
      <div><b>${esc(r.p.displayName)}</b> <span class="mut tiny">${esc(abbr)} · ${esc(posEs(r.p))}</span>${r.inj ? ` <span class="chip ${r.inj === 'Baja' ? 'bad' : 'warn'}">${esc(r.inj)}</span>` : ''}
        <div><span class="acc">${r.line + 0.5} o más</span> ${STATS[stat].label.toLowerCase()} <span class="mut tiny">· proyección ${num1(r.pr.proj)}</span></div></div>
      <div class="pq"><span class="mut tiny">PROB. MÁS</span><b class="${rateCls(r.prob.over)}">${pctEs(r.prob.over)}</b></div><div class="pq"><span class="mut tiny">CUOTA JUSTA</span><b>${fmtOdd(1 / r.prob.over)}</b></div></div>
    <div class="rates">
      <div><span>Temporada</span><b class="${rateCls(r.season)}">${pctEs(r.season)}</b></div>
      <div><span>H2H</span><b class="${rateCls(r.h2h)}">${pctEs(r.h2h)}</b></div>
      <div><span>Def. rival</span><b class="${rk == null ? '' : rk <= 10 ? 'good' : rk >= 21 ? 'bad' : 'warn'}">${rk ? rk + '.º' : '–'}</b></div>
      <div><span>L5</span><b class="${rateCls(r.l5)}">${pctEs(r.l5)}</b></div>
      <div class="sel"><span>L10</span><b class="${rateCls(r.l10)}">${pctEs(r.l10)}</b></div>
      <div><span>L20</span><b class="${rateCls(r.l20)}">${pctEs(r.l20)}</b></div>
    </div>
    <div class="spark">${r.last.map((v) => `<i class="${v > r.line ? 'win' : 'loss'}" style="height:${Math.max(6, (v / mx) * 100)}%" title="${v}"></i>`).join('')}<em style="bottom:${(r.line / mx) * 100}%"></em></div>
    <div class="pmore">Ver perfil, ajustar línea y agregar al boleto ›</div>
  </div>`;
  }).join('');
  return tabs + `<p class="mut tiny" style="margin-bottom:10px">La línea es la <b>proyección ALTOQ para este partido</b> redondeada a medio punto. Toca un jugador para ver su perfil completo, mover la línea y agregarla a tu boleto. % = partidos en los que superó la línea. “Def. rival”: puesto del rival en puntos permitidos (1.º = la peor defensa).${loading ? ` Cargando ${loading} jugadores…` : ''}</p>` + (cards || `<div class="card empty">${loading ? 'Cargando jugadores…' : 'Sin datos de jugadores.'}</div>`);
}

// ----- Perfil del jugador (estilo ficha completa) -----
const STAT_EXTRA = {
  FGM: { label: 'Tiros de campo anotados', short: 'TC', f: (s) => s.fgm },
  FGA: { label: 'Tiros de campo intentados', short: 'TCI', f: (s) => s.fga },
  FTM: { label: 'Tiros libres anotados', short: 'TL', f: (s) => s.ftm },
  FTA: { label: 'Tiros libres intentados', short: 'TLI', f: (s) => s.fta },
};
Object.assign(STATS, STAT_EXTRA);
// Fútbol: jugador de campo = tiros a puerta, tiros, asistencias, faltas y offsides · arquero = atajadas
Object.assign(STATS, {
  SOT: { label: 'Tiros a puerta', short: 'A puerta', f: (s) => s.sot, soccer: true },
  SH: { label: 'Tiros', short: 'Tiros', f: (s) => s.sh, soccer: true },
  SV: { label: 'Atajadas', short: 'Atajadas', f: (s) => s.sv, soccer: true },
  SG: { label: 'Goles', short: 'Goles', f: (s) => s.goals, soccer: true },
  SAST: { label: 'Asistencias', short: 'Asist.', f: (s) => s.assists, soccer: true },
  SGA: { label: 'Gol o asistencia', short: 'G+A', f: (s) => (s.goals || 0) + (s.assists || 0), soccer: true },
  FC: { label: 'Faltas cometidas', short: 'Faltas com.', f: (s) => s.fouls, soccer: true },
  FS: { label: 'Faltas recibidas', short: 'Faltas rec.', f: (s) => s.fs, soccer: true },
  OFF: { label: 'Fueras de juego', short: 'Offsides', f: (s) => s.off, soccer: true },
});
const STAT_ORDER = ['PTS', 'REB', 'AST', '3PM', '3PA', 'PRA', 'PR', 'PA', 'RA', 'FGM', 'FGA', 'FTM', 'FTA', 'STL', 'BLK', 'TO'];
// NFL: pase, carrera y recepción
Object.assign(STATS, {
  PYD: { label: 'Yardas de pase', short: 'Yd pase', f: (s) => s.pyd, nfl: true },
  PCMP: { label: 'Pases completos', short: 'Completos', f: (s) => s.pcmp, nfl: true },
  PATT: { label: 'Pases intentados', short: 'Intentos', f: (s) => s.patt, nfl: true },
  PTD: { label: 'TD de pase', short: 'TD pase', f: (s) => s.ptd, nfl: true },
  INT: { label: 'Intercepciones lanzadas', short: 'INT', f: (s) => s.int, nfl: true },
  RUYD: { label: 'Yardas por tierra', short: 'Yd tierra', f: (s) => s.ryd, nfl: true },
  RUATT: { label: 'Acarreos', short: 'Acarreos', f: (s) => s.ratt, nfl: true },
  REC: { label: 'Recepciones', short: 'Recepciones', f: (s) => s.rec, nfl: true },
  REYD: { label: 'Yardas por recepción', short: 'Yd recep.', f: (s) => s.wyd, nfl: true },
  RRYD: { label: 'Yardas tierra + recepción', short: 'Yd T+R', f: (s) => s.ryd + s.wyd, nfl: true },
  ATD: { label: 'TD anotados (tierra o recepción)', short: 'TD', f: (s) => s.rtd + s.wtd, nfl: true },
});
const NFL_ORDER = ['PYD', 'PCMP', 'PATT', 'PTD', 'INT', 'RUYD', 'RUATT', 'REC', 'REYD', 'RRYD', 'ATD'];
// mínimo de media para que el jugador salga en la lista (así no aparecen, p. ej., receptores en yardas de pase)
const NFL_MIN = { PYD: 60, PCMP: 6, PATT: 10, PTD: 0.3, INT: 0.2, RUYD: 12, RUATT: 4, REC: 1, REYD: 10, RRYD: 15, ATD: 0.15 };
// Plantilla: la NFL la agrupa por unidades (ataque, defensa, especiales); solo interesan QB, RB, WR y TE
const rosterList = (roster, nflOnly) => {
  const all = (roster?.athletes || []).flatMap((x) => (Array.isArray(x.items) ? x.items : [x]));
  return nflOnly ? all.filter((p) => /^(QB|RB|WR|TE|FB)$/.test(p.position?.abbreviation || '')) : all;
};
// Las amarillas NO son mercado: solo un indicador (últimas 5) de lo faltero que es el jugador
const SOC_FIELD = ['SOT', 'SH', 'SG', 'SAST', 'SGA', 'FC', 'FS', 'OFF'], SOC_GK = ['SV'], SOC_ALL = [...SOC_FIELD, 'SV'];
const CHIP = { PRA: 'P+R+A', PR: 'P+R', PA: 'P+A', RA: 'R+A' };
const isGK = (p) => /^(G|GK)$/i.test(p?.position?.abbreviation || '') || /goalkeeper/i.test(p?.position?.name || '');
function statTabs(stat, keys = STAT_ORDER) {
  return `<div class="chips">${keys.map((k) => `<button data-stat="${k}" class="${k === stat ? 'on' : ''}" title="${esc(STATS[k].label)}">${esc(CHIP[k] || STATS[k].short)}</button>`).join('')}</div>`;
}
// Constancia con las amarillas: % de partidos con tarjeta, partidos desde la última y racha
function cardStreak(g) {
  const n = g.length, withY = g.filter((x) => x.yc > 0).length;
  let since = 0; for (let i = n - 1; i >= 0 && !(g[i].yc > 0); i--) since++;
  const lastIdx = g.map((x) => x.yc > 0).lastIndexOf(true);
  return { n, withY, rate: n ? withY / n : null, since: lastIdx < 0 ? null : since, total: g.reduce((t, x) => t + x.yc, 0), red: g.reduce((t, x) => t + (x.rc || 0), 0), last5: g.slice(-5).map((x) => x.yc > 0) };
}
// Gamelog → partidos (con descanso y back-to-back)
function parseGlog(j, soccer, nfl) {
  if (!j) return j;
  const names = j.names || [];
  const st = (j.seasonTypes || []).find((s) => /regular/i.test(s.displayName)) || (j.seasonTypes || [])[0];
  if (!st) return [];
  const pair = (v) => String(v || '0-0').split('-').map((x) => parseInt(x) || 0);
  const out = [];
  for (const c of st.categories || []) if (c.type === 'event') for (const e of c.events || []) {
    const meta = j.events?.[e.eventId]; if (!meta) continue;
    const v = {}; names.forEach((n, i) => (v[n] = e.stats[i]));
    const [tpm, tpa] = pair(v['threePointFieldGoalsMade-threePointFieldGoalsAttempted']);
    const [fgm, fga] = pair(v['fieldGoalsMade-fieldGoalsAttempted']);
    const [ftm, fta] = pair(v['freeThrowsMade-freeThrowsAttempted']);
    const base = { date: meta.gameDate, oppId: meta.opponent?.id, opp: meta.opponent?.abbreviation || '', home: meta.atVs !== '@', result: meta.gameResult, score: meta.score };
    if (nfl) out.push({ ...base, nfl: true, min: null, pcmp: +v.completions || 0, patt: +v.passingAttempts || 0, pyd: +v.passingYards || 0, ptd: +v.passingTouchdowns || 0, int: +v.interceptions || 0,
      ratt: +v.rushingAttempts || 0, ryd: +v.rushingYards || 0, rtd: +v.rushingTouchdowns || 0, rec: +v.receptions || 0, tgt: +v.receivingTargets || 0, wyd: +v.receivingYards || 0, wtd: +v.receivingTouchdowns || 0 });
    else if (soccer) out.push({ ...base, soccer: true, min: null, sh: +v.totalShots || 0, sot: +v.shotsOnTarget || 0, goals: +v.totalGoals || 0, assists: +v.goalAssists || 0,
      yc: +v.yellowCards || 0, rc: +v.redCards || 0, sv: +v.saves || 0, gc: +v.goalsConceded || 0, cs: +v.cleanSheet || 0, fouls: +v.foulsCommitted || 0, fs: +v.foulsSuffered || 0, off: +v.offsides || 0,
      // ESPN lista todos los partidos del equipo: se cuenta como jugado si tuvo alguna acción registrada
      played: ['totalShots', 'shotsOnTarget', 'totalGoals', 'goalAssists', 'yellowCards', 'redCards', 'saves', 'goalsConceded', 'cleanSheet', 'foulsCommitted', 'foulsSuffered', 'offsides'].some((k) => +v[k] > 0) });
    else out.push({ ...base, min: +v.minutes || 0, points: +v.points || 0, reb: +v.totalRebounds || 0, ast: +v.assists || 0, tpm, tpa, fgm, fga, ftm, fta,
      stl: +v.steals || 0, blk: +v.blocks || 0, to: +v.turnovers || 0 });
  }
  // Fútbol: ESPN no da minutos y lista también los partidos en el banquillo (todo en 0). Si el jugador tiene acciones en la
  // mayoría de sus partidos es titular habitual: sus partidos en blanco son reales y cuentan; si no, se descartan
  const regular = soccer && out.length && out.filter((x) => x.played).length >= out.length * 0.6;
  const g = out.filter((x) => (nfl ? true : soccer ? x.played || regular : x.min > 0)).sort((a, b) => new Date(a.date) - new Date(b.date));
  g.forEach((x, i) => { const prev = g[i - 1]; x.rest = prev ? Math.max(0, Math.round((new Date(x.date) - new Date(prev.date)) / 864e5) - 1) : null; x.b2b = x.rest === 0; });
  return g;
}
function playerGames(path, id) { return parseGlog(peek('glog', id), path.startsWith('soccer'), path.startsWith('football')); }
const POS_ES = { Quarterback: 'Quarterback', 'Running Back': 'Corredor', 'Wide Receiver': 'Receptor', 'Tight End': 'Ala cerrada', Fullback: 'Fullback', Forward: 'Delantero', Midfielder: 'Mediocampista', Defender: 'Defensa', Goalkeeper: 'Arquero', Guard: 'Base/escolta', 'Point Guard': 'Base', 'Shooting Guard': 'Escolta', 'Small Forward': 'Alero', 'Power Forward': 'Ala-pívot', Center: 'Pívot', 'Guard-Forward': 'Escolta-alero', 'Forward-Center': 'Ala-pívot', Attacker: 'Delantero' };
const POS_NBA_ES = { G: 'Base/escolta', PG: 'Base', SG: 'Escolta', F: 'Alero', SF: 'Alero', PF: 'Ala-pívot', C: 'Pívot', 'G-F': 'Escolta-alero', 'F-G': 'Alero-escolta', 'F-C': 'Ala-pívot', 'C-F': 'Pívot-ala' };
// En la NBA "Forward" es alero; en fútbol es delantero
const posEs = (p) => {
  const ab = (p?.position?.abbreviation || '').toUpperCase();
  const soccer = S.liga === 'fc'; // todas las vistas pintan la liga elegida
  if (!soccer && POS_NBA_ES[ab]) return POS_NBA_ES[ab];
  return POS_ES[p?.position?.displayName] || POS_ES[p?.position?.name] || p?.position?.displayName || ab || '';
};
const seasonLabel = (j) => { const d = ((j?.seasonTypes || []).find((s) => /regular/i.test(s.displayName)) || (j?.seasonTypes || [])[0])?.displayName || ''; const m = d.match(/(\d{4})-(\d{2})/); return m ? { label: m[1].slice(2) + '-' + m[2], end: 2000 + +m[2] } : null; };
function prevSeasonGames(path, id) {
  const cur = seasonLabel(peek('glog', id)); if (!cur) return { games: undefined };
  const prevEnd = cur.end - 1, key = id + '|' + prevEnd;
  const j = need('glog', key, glogUrl(path, id) + '?season=' + prevEnd);
  return { games: parseGlog(j, path.startsWith('soccer'), path.startsWith('football')), label: String(prevEnd - 1).slice(2) + '-' + String(prevEnd).slice(2), curLabel: cur.label };
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
// Perfil de juego a partir de sus números
function archetype(g) {
  const m = (f) => mean(g.map(f)) || 0;
  const t = [];
  if (m((x) => x.tpa) >= 6) t.push('Tirador de triples');
  if (m((x) => x.ast) >= 6.5) t.push('Organizador');
  if (m((x) => x.reb) >= 9) t.push('Reboteador');
  if (m((x) => x.points) >= 22) t.push('Anotador');
  if (m((x) => x.blk) >= 1.5) t.push('Protector del aro');
  if (m((x) => x.fta) >= 6) t.push('Va mucho a la línea');
  return t.slice(0, 2);
}
// Nota del pick según la probabilidad del modelo
const grade = (p) => (p >= 0.75 ? 'A+' : p >= 0.68 ? 'A' : p >= 0.62 ? 'B+' : p >= 0.56 ? 'B' : p >= 0.5 ? 'C' : 'D');

function playerCtx() {
  const ai = S.analysis.findIndex((x) => String(x.ev.id) === String(S.detail.id)); if (ai < 0) return null;
  const a = S.analysis[ai], ev = a.ev, side = S.detail.pside, pid = S.detail.player;
  const teamId = side === 'home' ? ev.home_id : ev.away_id, oppId = side === 'home' ? ev.away_id : ev.home_id;
  const roster = need('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`);
  need('glog', pid, glogUrl(ev.path, pid));
  const p = rosterList(roster).find((x) => String(x.id) === String(pid));
  const g = playerGames(ev.path, pid);
  const soccer = ev.path.startsWith('soccer');
  const keys = soccer ? (p ? (isGK(p) ? SOC_GK : SOC_FIELD) : SOC_ALL) : ev.path.startsWith('football') ? NFL_ORDER : STAT_ORDER;
  if (!keys.includes(S.detail.stat)) S.detail.stat = keys[0];
  // NFL: si la estadística no va con su posición (p. ej. yardas de pase de un corredor), la primera que sí
  if (ev.path.startsWith('football') && g?.length) {
    const ok = (k) => mean(g.map((x) => STATS[k].f(x))) >= (NFL_MIN[k] ?? 0.3);
    if (!ok(S.detail.stat)) S.detail.stat = keys.find(ok) || S.detail.stat;
  }
  const stat = S.detail.stat;
  const dt = defTable(ev.path);
  const pr = g && g.length ? projectPlayer(g, stat, oppId, side === 'home', dt) : null;
  const key = pid + '|' + stat;
  const sugg = pr ? suggestLine(pr.proj) : null;
  const line0 = S.detail.lines?.[key] ?? sugg, line = line0 != null ? halfL(line0) : line0;
  const pick = S.detail.pick ||= 'over';
  return { a, ai, ev, side, pid, teamId, oppId, roster, p, g, stat, dt, pr, key, sugg, line, pick, soccer, keys };
}
function playerProfile() {
  const c = playerCtx(); if (!c) return `<div class="dtop"><button class="icon-btn" data-act="pback">‹</button></div><div class="card empty">Este partido ya no está en la lista.</div>`;
  const { ev, side, pid, oppId, p, g, stat, dt, pr, line, pick, sugg } = c;
  const abbr = side === 'home' ? ev.home_abbr : ev.away_abbr, logo = side === 'home' ? ev.home_logo : ev.away_logo;
  const oppAbbr = side === 'home' ? ev.away_abbr : ev.home_abbr;
  const sum = peek('sum', ev.id);
  const inj = (sum?.injuries || []).flatMap((t) => t.injuries || []).find((x) => String(x.athlete?.id) === String(pid));
  const name = p?.displayName || inj?.athlete?.displayName || 'Jugador';
  const top = `<div class="dtop"><button class="icon-btn" data-act="pback">‹</button><b>${esc(name)}</b></div>`;
  if (g === undefined) return top + `<div class="card empty">Cargando estadísticas…</div>`;
  if (!g || !g.length) return top + `<div class="card empty">Sin partidos esta temporada.</div>`;
  const pb = probOver(pr, line), pSel = pick === 'over' ? pb.over : pb.under;
  const soccer = c.soccer, cs = soccer ? cardStreak(g) : null;
  const tags = soccer ? [isGK(p) ? 'Arquero' : 'Jugador de campo', ...(mean(g.map((x) => x.sh)) >= 2.5 ? ['Rematador'] : []), ...(cs.rate >= 0.25 ? ['Suele ver amarilla'] : []), ...(isGK(p) && mean(g.map((x) => x.sv)) >= 3.5 ? ['Muy exigido'] : [])].slice(0, 3) : archetype(g);
  const f = STATS[stat].f, lab = STATS[stat].label.toLowerCase();
  const prev = prevSeasonGames(ev.path, pid);

  // Filtros del tramo
  const F = (S.detail.pf ||= { tramo: 'l10', side: 'all', minMin: 0, rest: 'all' });
  const pass = (x) => (F.side === 'all' || (F.side === 'home' ? x.home : !x.home)) && (x.min == null || x.min >= F.minMin) && (soccer || F.rest === 'all' || (F.rest === 'b2b' ? x.b2b : F.rest === '1' ? x.rest === 1 : x.rest >= 2));
  const gf = g.filter(pass), pf = (prev.games || []).filter(pass);
  const sets = {
    l5: gf.slice(-5), l10: gf.slice(-10), l20: gf.slice(-20),
    h2h: [...pf, ...gf].filter((x) => String(x.oppId) === String(oppId)),
    cur: gf, prev: pf,
  };
  const hit = (x) => (pick === 'under' ? f(x) < line : f(x) > line);
  const tile = (k, title) => { const s = sets[k], n = s.length, h = s.filter(hit).length, r = n ? h / n : null; return `<button class="tile ${rateCls(r)} ${F.tramo === k ? 'sel' : ''}" data-tramo="${k}"><span>${title}</span><b>${r == null ? '–' : Math.round(r * 100) + ' %'}</b><small>${h}/${n}</small></button>`; };
  const tramo = sets[F.tramo] || sets.l10;
  const tvals = tramo.map(f), hits = tramo.filter(hit).length;
  const maxV = Math.max(soccer ? 3 : 10, ...tvals, line) * 1.12;
  const H = 210;
  const rk = dt?.rank?.[String(oppId)];
  const price = S.detail.price?.[c.key];
  const evv = price ? pSel * price - 1 : null;
  const added = getSlip().some((x) => x.id === slipPropId(c));
  const prevLabel = prev.label || 'Temp. pasada';
  const curLabel = prev.curLabel || 'Temporada';

  const hero = `<div class="card phero">
    <div class="ph big">${face(ev.path, p, pid, name)}${logo ? `<img class="tl" src="${esc(logo)}" alt="">` : ''}</div>
    <div class="phinfo"><h3>${esc(name)}</h3>
      <div class="mut">${esc(abbr)} · ${esc(posEs(p))} · ${side === 'home' ? 'vs' : '@'} ${esc(oppAbbr)} · ${fmtTime(ev.commence_time)} <span class="tiny">(Lima)</span></div>
      ${tags.length ? `<div class="ptags">${tags.map((t) => `<span>● ${esc(t)}</span>`).join('')}</div>` : ''}
      ${inj ? `<div style="margin-top:6px"><span class="chip ${INJ_ES[inj.status] === 'Baja' ? 'bad' : 'warn'}">${esc(INJ_ES[inj.status] || inj.status)}</span> <span class="mut tiny">${esc([inj.details?.type, inj.details?.location].filter(Boolean).join(' · '))}</span></div>` : ''}</div>
    <div class="grade" title="Nota del pick según la probabilidad del modelo">${grade(pSel)}</div>
  </div>`;

  const controls = `<div class="card pctl">
    <div class="ctlrow">
      <div class="seg side"><button data-pick="over" class="${pick === 'over' ? 'on' : ''}">Más de</button><button data-pick="under" class="${pick === 'under' ? 'on' : ''}">Menos de</button></div>
      <div class="stepper"><button data-line="-1">−</button><input id="lineIn" type="number" step="1" min="1" value="${line + 0.5}"><button data-line="1">+</button></div>
      <label class="oddin"><span class="mut">Cuota</span><input id="priceIn" type="number" step="0.01" min="1.01" placeholder="—" value="${price || ''}"></label>
    </div>
    <div class="pickrow">
      <div><h3 class="pickh">${propTxt(soccer, pick, line)} <small>${esc(lab)}</small></h3>
        <p class="mut">Proyección ALTOQ para hoy: <b style="color:var(--ink)">${num1(pr.proj)}</b>${line !== sugg ? ` · <button class="linkbtn" data-line="reset">Usar la línea sugerida (${propTxt(true, pick, sugg)})</button>` : ' · línea sugerida'}</p></div>
      <button class="btn ${added ? 'ghost' : 'google'} addprop" data-act="propadd">${added ? '✓ En boleto · quitar' : '+ Boleto'}</button>
    </div>
    <div class="pnums">
      <div><span>Prob. del modelo</span><b class="${rateCls(pSel)}">${pct1(pSel)}</b></div>
      <div><span>Cuota justa</span><b>${fmtOdd(1 / pSel)}</b></div>
      <div><span>Mínima recomendada</span><b>${fmtOdd(1.1 / pSel)}</b></div>
      <div><span>Valor esperado</span><b class="${evv == null ? '' : evv > 0 ? 'good' : 'bad'}">${evv == null ? 'pon tu cuota' : signed((evv * 100).toFixed(1)) + ' %'}</b></div>
    </div>
    ${pb.push > 0.005 ? `<p class="mut tiny">Línea entera: ${pct1(pb.push)} de que quede exacto (se devuelve la apuesta).</p>` : ''}
    <div class="tiles">${tile('l5', 'L5')}${tile('l10', 'L10')}${tile('l20', 'L20')}${tile('h2h', 'H2H')}${tile('cur', curLabel)}${tile('prev', prevLabel)}</div>
    ${prev.games === undefined ? '<p class="mut tiny">Cargando la temporada pasada…</p>' : ''}
    <div class="bchart" style="height:${H + 60}px">
      <div class="yax"><span style="bottom:${H + 34}px">${Math.round(maxV / 1.12)}</span><span style="bottom:34px">0</span></div>
      <div class="bars">${tramo.map((x) => { const v = f(x), d = new Date(x.date); return `<div class="bc" title="${esc((x.home ? 'vs ' : '@ ') + x.opp)}${x.min != null ? ` · ${x.min} min` : ''}${x.b2b && x.min != null ? ' · B2B' : ''}"><span style="bottom:${(v / maxV) * H + 36}px">${v}</span><i class="${hit(x) ? 'win' : 'loss'}" style="height:${(v / maxV) * H}px"></i><small>${d.getDate()}/${d.getMonth() + 1}<br><b>${x.home ? '' : '@'}${esc(x.opp)}</b></small></div>`; }).join('') || '<p class="mut" style="padding:40px">Sin partidos con estos filtros.</p>'}
        <div class="lline" style="bottom:${((line + 0.5) / maxV) * H + 34}px"><b>${line + 0.5}</b></div></div>
    </div>
    <div class="legend"><span><i class="win"></i>${pick === 'over' ? 'Llegó a ' + (line + 0.5) : 'Quedó bajo ' + (line + 0.5)}</span><span><i class="loss"></i>No ${pick === 'over' ? 'llegó' : 'quedó bajo'}</span><span><i class="ln"></i>Línea</span></div>
    <p class="mut">${propTxt(soccer, pick, line)} se cumplió en <b class="acc">${hits} de ${tramo.length}</b> partidos de este tramo.</p>
  </div>`;

  const stats = `<div class="card pstats">
    <div><span>Media</span><b>${num1(mean(tvals))}</b></div><div><span>Mediana</span><b>${num1(median(tvals))}</b></div><div><span>Máx.</span><b>${tvals.length ? Math.max(...tvals) : '–'}</b></div>
    <div><span>Def. ${esc(oppAbbr)}</span><b>${rk ? rk + '.º' : '–'}</b></div>
    ${soccer ? `<p class="mut tiny" style="margin:0">Amarillas esta temporada: <b>${cs.total}</b> en ${cs.n} PJ (${pctEs(cs.rate)} de los partidos) · ${cs.since == null ? 'no ha visto ninguna' : cs.since === 0 ? 'vio amarilla en su último partido' : `última hace ${cs.since} PJ`}${cs.red ? ` · ${cs.red} roja(s)` : ''} · últimos 5: <span class="ycd">${ycDots(cs.last5)}</span></p>` : ''}
    <p class="mut tiny">${esc(oppAbbr)} es la ${rk ? rk + '.ª' : 'N/D'} defensa en ${soccer ? 'goles recibidos' : 'puntos permitidos'} (1.ª = la que más concede). ESPN no da la defensa por posición. La proyección ya ajusta por el rival (×${pr.fOpp.toFixed(2).replace('.', ',')}) y por jugar ${side === 'home' ? 'en casa' : 'fuera'} (×${pr.fHA.toFixed(2).replace('.', ',')}). Base: 40 % L5 ${num1(pr.l5)} · 35 % L10 ${num1(pr.l10)} · 25 % temporada ${num1(pr.season)}.</p>
  </div>`;

  const filters = `<div class="card pfil">
    <div class="seg"><button data-pfs="all" class="${F.side === 'all' ? 'on' : ''}">Todos</button><button data-pfs="home" class="${F.side === 'home' ? 'on' : ''}">Casa</button><button data-pfs="away" class="${F.side === 'away' ? 'on' : ''}">Fuera</button></div>
    ${soccer ? '' : `<label class="minf"><span class="mut">Mín. minutos</span><input id="minMin" type="range" min="0" max="40" step="1" value="${F.minMin}"><b>${F.minMin}</b></label>`}
    <label class="minf ${soccer ? 'hidden' : ''}"><span class="mut">Descanso</span><select id="restSel"><option value="all" ${F.rest === 'all' ? 'selected' : ''}>Todos</option><option value="b2b" ${F.rest === 'b2b' ? 'selected' : ''}>B2B (0 días)</option><option value="1" ${F.rest === '1' ? 'selected' : ''}>1 día</option><option value="2" ${F.rest === '2' ? 'selected' : ''}>2+ días</option></select></label>
  </div>`;

  const socRows = () => [...tramo].reverse().map((x) => { const d = new Date(x.date), v = f(x); return `<tr><td>${d.getDate()}/${d.getMonth() + 1}</td><td>${x.home ? 'vs' : '@'} ${esc(x.opp)}</td><td class="${x.result === 'W' ? 'good' : x.result === 'L' ? 'bad' : ''}">${esc(x.result || '')} ${esc(x.score || '')}</td>${isGK(p) ? `<td>${x.sv}</td><td>${x.gc}</td><td>${x.cs ? 'Sí' : 'No'}</td>` : `<td>${x.sh}</td><td>${x.sot}</td><td>${x.goals}</td>`}<td>${x.yc ? '🟨' : ''}${x.rc ? '🟥' : ''}</td><td class="${hit(x) ? 'acc' : ''}"><b>${v}</b></td></tr>`; }).join('');
  if (soccer) {
    const head = isGK(p) ? '<th>Atajadas</th><th>Goles rec.</th><th>Valla inv.</th>' : '<th>Tiros</th><th>A puerta</th><th>Goles</th>';
    const tableS = `<div class="card"><h4>PARTIDOS DEL TRAMO</h4><div class="scroll"><table class="glog"><tr><th>Fecha</th><th>Rival</th><th>Res.</th>${head}<th>Tarj.</th><th>${esc(STATS[stat].short)}</th></tr>${socRows()}</table></div></div>
      <p class="mut tiny" style="text-align:center">Estimaciones a partir de partidos pasados; no garantizan nada. +18 · Juega solo lo que puedas permitirte perder.</p>`;
    return top + hero + statTabs(stat, c.keys) + controls + stats + filters + tableS;
  }
  if (ev.path.startsWith('football')) {
    // NFL: pase, carrera y recepción por partido (sin minutos ni descanso)
    const nRows = [...tramo].reverse().map((x) => { const d = new Date(x.date), v = f(x); return `<tr><td>${d.getDate()}/${d.getMonth() + 1}</td><td>${x.home ? 'vs' : '@'} ${esc(x.opp)}</td><td class="${x.result === 'W' ? 'good' : x.result === 'L' ? 'bad' : ''}">${esc(x.result || '')} ${esc(x.score || '')}</td><td>${x.patt ? `${x.pcmp}/${x.patt}` : '–'}</td><td>${x.patt ? x.pyd : '–'}</td><td>${x.patt ? `${x.ptd}/${x.int}` : '–'}</td><td>${x.ratt ? `${x.ratt}-${x.ryd}` : '–'}</td><td>${x.tgt || x.rec ? `${x.rec}/${x.tgt}` : '–'}</td><td>${x.tgt || x.rec ? x.wyd : '–'}</td><td>${x.rtd + x.wtd || ''}</td><td class="${hit(x) ? 'acc' : ''}"><b>${v}</b></td></tr>`; }).join('');
    const filtersN = `<div class="card pfil"><div class="seg"><button data-pfs="all" class="${F.side === 'all' ? 'on' : ''}">Todos</button><button data-pfs="home" class="${F.side === 'home' ? 'on' : ''}">Casa</button><button data-pfs="away" class="${F.side === 'away' ? 'on' : ''}">Fuera</button></div></div>`;
    const tableN = `<div class="card"><h4>PARTIDOS DEL TRAMO</h4><div class="scroll"><table class="glog"><tr><th>Fecha</th><th>Rival</th><th>Res.</th><th>Pases</th><th>Yd pase</th><th>TD/INT</th><th>Acarreos-yd</th><th>Recep./obj.</th><th>Yd recep.</th><th>TD</th><th>${esc(STATS[stat].short)}</th></tr>${nRows}</table></div></div>
      <p class="mut tiny" style="text-align:center">Estimaciones a partir de partidos pasados; no garantizan nada. +18 · Juega solo lo que puedas permitirte perder.</p>`;
    return top + hero + statTabs(stat, c.keys) + controls + stats + filtersN + tableN;
  }
  const rows = [...tramo].reverse().map((x) => { const d = new Date(x.date), v = f(x); return `<tr><td>${d.getDate()}/${d.getMonth() + 1}${x.b2b ? ' <span class="b2b">B2B</span>' : ''}</td><td>${x.home ? 'vs' : '@'} ${esc(x.opp)}</td><td>${x.min}</td><td>${x.points}</td><td>${x.reb}</td><td>${x.ast}</td><td>${x.tpm}-${x.tpa}</td><td>${x.fgm}-${x.fga}</td><td>${x.ftm}-${x.fta}</td><td>${x.stl}</td><td>${x.blk}</td><td class="${hit(x) ? 'acc' : ''}"><b>${v}</b></td></tr>`; }).join('');
  const table = `<div class="card"><h4>PARTIDOS DEL TRAMO</h4><div class="scroll"><table class="glog"><tr><th>Fecha</th><th>Rival</th><th>MIN</th><th>PTS</th><th>REB</th><th>AST</th><th>3PM-3PA</th><th>TC</th><th>TL</th><th>ROB</th><th>TAP</th><th>${esc(CHIP[stat] || STATS[stat].short)}</th></tr>${rows}</table></div></div>
    <p class="mut tiny" style="text-align:center">Estimaciones a partir de partidos pasados; no garantizan nada. +18 · Juega solo lo que puedas permitirte perder.</p>`;

  return top + hero + statTabs(stat) + controls + stats + filters + table;
}
const slipPropId = (c) => `${c.ev.id}|prop|${c.pid}|${c.stat}|${c.pick}|${c.line}`;
function togglePropSlip() {
  const c = playerCtx(); if (!c || !c.pr) return;
  const id = slipPropId(c);
  let s = getSlip();
  if (s.some((x) => x.id === id)) s = s.filter((x) => x.id !== id);
  else {
    const pb = probOver(c.pr, c.line), p = c.pick === 'over' ? pb.over : pb.under;
    const price = S.detail.price?.[c.key] || null;
    const name = c.p?.displayName || 'Jugador';
    s.push({ id, game: matchName(c.ev, true), time: c.ev.commence_time, market: 'Jugador · ' + STATS[c.stat].label,
      pick: `${name} ${propTxt(c.soccer, c.pick, c.line)} ${STATS[c.stat].label.toLowerCase()}`,
      price: price || Math.round((1 / p) * 100) / 100, book: price ? 'Tu casa' : 'Cuota justa (pon la de tu casa)', pModel: p,
      // Datos para el seguimiento en vivo y el aviso de cash out
      path: c.ev.path, eventId: c.ev.id, pid: c.pid, pname: name, stat: c.stat, line: c.line, side: c.pick, proj: c.pr.proj,
      avgMin: c.soccer ? null : mean(c.g.slice(-10).map((x) => x.min)) });
  }
  setSlip(s); render();
}
function setLine(v) {
  const c = playerCtx(); if (!c) return;
  (S.detail.lines ||= {});
  if (v === 'reset') delete S.detail.lines[c.key];
  else S.detail.lines[c.key] = Math.max(0, Math.round(v * 2) / 2);
}

// ----- Fútbol: jugadores disponibles de la plantilla -----
const headshot = (path, id) => `https://a.espncdn.com/i/headshots/${path.startsWith('soccer') ? 'soccer' : 'nba'}/players/full/${id}.png`;
// Foto del jugador; si ESPN no tiene foto (muy común en fútbol) se muestran sus iniciales
const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
function face(path, p, id, name) {
  const src = p?.headshot?.href || (path.startsWith('soccer') ? null : headshot(path, id));
  const ini = `<span class="ini">${esc(initials(name || p?.displayName))}</span>`;
  return src ? `<img src="${esc(src)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ini',textContent:'${esc(initials(name || p?.displayName))}'}))">` : ini;
}
const ycDots = (arr) => arr.map((y) => `<i class="${y ? 'y' : ''}"></i>`).join('');
function soccerPlayersTab(a, side) {
  const ev = a.ev;
  const teamId = side === 'home' ? ev.home_id : ev.away_id, oppId = side === 'home' ? ev.away_id : ev.home_id;
  const abbr = side === 'home' ? ev.home_abbr : ev.away_abbr, logo = side === 'home' ? ev.home_logo : ev.away_logo;
  if (!S.detail.stat || !STATS[S.detail.stat]?.soccer) S.detail.stat = 'SOT';
  const stat = S.detail.stat;
  const roster = need('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`);
  const tabs = statTabs(stat, SOC_ALL);
  if (!roster) return tabs + `<div class="card empty">${roster === null ? 'Plantilla no disponible.' : 'Cargando plantilla…'}</div>`;
  const athletes = rosterList(roster);
  athletes.forEach((p) => need('glog', p.id, glogUrl(ev.path, p.id)));
  const dt = defTable(ev.path);
  const loading = athletes.filter((p) => peek('glog', p.id) === undefined).length;
  const rows = athletes.map((p) => {
    const gk = isGK(p);
    if ((stat === 'SV') !== gk) return null;
    const g = playerGames(ev.path, p.id); if (!g || g.length < 2) return null;
    const pr = projectPlayer(g, stat, oppId, side === 'home', dt);
    const line = halfL(S.detail.lines?.[p.id + '|' + stat] ?? suggestLine(pr.proj));
    const vals = pr.vals, h2h = g.filter((x) => String(x.oppId) === String(oppId)).map((x) => STATS[stat].f(x));
    return { p, gk, g, pr, line, prob: probOver(pr, line), cs: cardStreak(g), avgSh: mean(g.map((x) => x.sh)), avgSot: mean(g.map((x) => x.sot)), avgSv: mean(g.map((x) => x.sv)),
      season: rateAt(vals, line), h2h: rateAt(h2h, line), l5: rateAt(vals.slice(-5), line), l10: rateAt(vals.slice(-10), line), last: vals.slice(-10) };
  }).filter(Boolean).sort((x, y) => y.pr.proj - x.pr.proj);
  const rk = dt?.rank?.[String(oppId)];
  const card = (r) => {
    const mx = Math.max(...r.last, r.line * 1.3, 1);
    const pos = r.gk ? 'Arquero' : (posEs(r.p) || 'Jugador de campo');
    const kpis = r.gk
      ? `<div><span>Atajadas/partido</span><b>${num1(r.avgSv)}</b></div><div><span>Goles recibidos/p</span><b>${num1(mean(r.g.map((x) => x.gc)))}</b></div>`
      : `<div><span>Tiros a puerta/p</span><b>${num1(r.avgSot)}</b></div><div><span>Tiros/p</span><b>${num1(r.avgSh)}</b></div>${['SOT', 'SH'].includes(stat) ? '' : `<div><span>${esc(STATS[stat].label)}/p</span><b>${num1(r.pr.season)}</b></div>`}`;
    return `<div class="card pcard click" data-pl="${esc(side)}/${esc(r.p.id)}">
    <div class="phead"><div class="ph">${face(ev.path, r.p, r.p.id)}${logo ? `<img class="tl" src="${esc(logo)}" alt="">` : ''}</div>
      <div><b>${esc(r.p.displayName)}</b> <span class="mut tiny">${esc(abbr)} · ${esc(pos)} · ${r.g.length} PJ</span>
        <div><span class="acc">${r.line + 0.5} o más</span> ${STATS[stat].label.toLowerCase()} <span class="mut tiny">· proyección ${num1(r.pr.proj)}</span></div></div>
      <div class="pq"><span class="mut tiny">PROB. MÁS</span><b class="${rateCls(r.prob.over)}">${pctEs(r.prob.over)}</b></div><div class="pq"><span class="mut tiny">CUOTA JUSTA</span><b>${fmtOdd(1 / r.prob.over)}</b></div></div>
    <div class="rates soc">${kpis}
      <div><span>L5 % sobre línea</span><b class="${rateCls(r.l5)}">${pctEs(r.l5)}</b></div>
      <div><span>Últ. 5 amarillas</span><b class="ycd">${ycDots(r.cs.last5)}</b></div>
    </div>
    <div class="spark">${r.last.map((v) => `<i class="${v > r.line ? 'win' : 'loss'}" style="height:${Math.max(6, (v / mx) * 100)}%" title="${v}"></i>`).join('')}<em style="bottom:${(r.line / mx) * 100}%"></em></div>
    <div class="pmore">Ver perfil, ajustar línea y agregar al boleto ›</div>
  </div>`;
  };
  const gks = rows.filter((r) => r.gk), field = rows.filter((r) => !r.gk);
  const section = (title, list) => (list.length ? `<h4 style="margin:14px 2px 8px">${title}</h4>` + list.map(card).join('') : '');
  return tabs + `<p class="mut tiny" style="margin-bottom:10px">Plantilla de ${esc(abbr)} con sus partidos de la temporada. Jugadores de campo: tiros a puerta, tiros, asistencias, faltas cometidas y recibidas, fueras de juego. Arqueros: atajadas. Las amarillas de los últimos 5 partidos son solo un indicador de lo faltero que es. La línea es la proyección ALTOQ para este partido (ajustada por ${stat === 'SV' ? 'lo que ataca' : 'lo que concede'} el rival${rk ? `, ${rk}.º en goles recibidos` : ''}). Toca un jugador para mover la línea y agregarla al boleto.${loading ? ` Cargando ${loading} jugadores…` : ''}</p>`
    + (section(stat === 'SV' ? '' : 'JUGADORES DE CAMPO', stat === 'SV' ? [] : field) + section('ARQUEROS', stat === 'SV' ? gks : [])
      || `<div class="card empty">${loading ? 'Cargando jugadores…' : 'Sin datos de jugadores.'}</div>`);
}

// ----- Fútbol: bajas y sanciones en la pestaña Partido -----
// ---------- Bajas de fútbol: Sofascore (fuente no oficial; ESPN no las publica) ----------
const SOFA = 'https://www.sofascore.com/api/v1';
const SF = { team: store.get('sofaTeams', {}), ev: {}, miss: {}, abs: {}, busy: {} };
const normN = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Si Sofascore rechaza las peticiones de esta web (403), se deja de intentar en esta sesión
const sofaJ = (u) => (SF.blocked ? Promise.resolve(null) : fetch(u).then((r) => { if (r.status === 403) SF.blocked = true; return r.ok ? r.json() : null; }).catch(() => null));
async function sofaCandidates(name) {
  const j = await sofaJ(`${SOFA}/search/teams?q=${encodeURIComponent(name)}`);
  return (j?.results || []).map((r) => r.entity).filter((e) => e && e.sport?.slug === 'football' && e.gender !== 'F' && !e.national && !/\b(II|B|U\d\d|Youth|Reserves?)\b/i.test(e.name)).slice(0, 3).map((e) => e.id);
}
// Partido de Sofascore equivalente: mismo equipo y misma hora (±3 h)
async function sofaEventFor(ev) {
  if (SF.ev[ev.id] !== undefined) return SF.ev[ev.id];
  const ts = new Date(ev.commence_time).getTime() / 1000;
  for (const [side, name, espnId] of [['home', ev.home_team, ev.home_id], ['away', ev.away_team, ev.away_id]]) {
    const ids = SF.team[espnId] ? [SF.team[espnId]] : await sofaCandidates(name);
    for (const id of ids) for (const kind of ev.state === 'pre' ? ['next'] : ['last', 'next']) {
      const j = await sofaJ(`${SOFA}/team/${id}/events/${kind}/0`);
      const e = (j?.events || []).find((x) => Math.abs(x.startTimestamp - ts) < 3 * 3600);
      if (!e) continue;
      SF.team[espnId] = id; store.set('sofaTeams', SF.team);
      const isHome = e.homeTeam?.id === id;
      return (SF.ev[ev.id] = { id: e.id, swap: side === 'home' ? !isHome : isHome });
    }
  }
  return (SF.ev[ev.id] = null);
}
// Lista de bajas del partido (se refresca cada 30 min)
async function sofaMissing(ev) {
  const c = SF.miss[ev.id]; if (c && Date.now() - c.t < 18e5) return c.v;
  const se = await sofaEventFor(ev);
  let v = null;
  if (se) {
    const l = await sofaJ(`${SOFA}/event/${se.id}/lineups`);
    const side = (s) => (l?.[s]?.missingPlayers || []).map((m) => ({ name: m.player?.name, pos: m.player?.position, type: m.type, desc: m.description || '', end: m.expectedEndDate || null }));
    v = l ? { home: side(se.swap ? 'away' : 'home'), away: side(se.swap ? 'home' : 'away'), confirmed: !!l.confirmed } : { none: true };
  }
  if (SF.blocked) v = { none: true, blocked: true };
  SF.miss[ev.id] = { t: Date.now(), v };
  return v;
}
// ---------- Bajas: lista pública de sportsgambler que descarga la tarea de GitHub (CFG.bajasData) ----------
const AF = { day: {} };
const STOPW = new Set(['fc', 'cf', 'sc', 'ac', 'afc', 'club', 'de', 'del', 'la', 'the', 'cd', 'ca', 'sd', 'ud', 'rc', 'fk', 'sk', 'ss', 'as', 'us', 'calcio', 'football', 'futbol']);
const toks = (s) => normN(s).split(' ').filter((t) => t && !STOPW.has(t));
function nameSim(a, b) {
  const A = toks(a), B = toks(b); if (!A.length || !B.length) return 0;
  if (A.join(' ') === B.join(' ')) return 1;
  const hit = A.filter((x) => B.some((y) => x === y || (x.length >= 4 && y.length >= 4 && (x.startsWith(y.slice(0, 4)) || y.startsWith(x.slice(0, 4)))))).length;
  return hit / Math.min(A.length, B.length);
}
// Lista de bajas de todos los equipos (la escribe cada 3 h la tarea de GitHub .github/workflows/bajas.yml en la rama "data")
async function bajasFile() {
  const c = AF.file; if (c && Date.now() - c.t < 12e5) return c.v;
  let v;
  try {
    const r = await fetch(`${CFG.bajasData.replace(/\/$/, '')}/injuries.json?_=${Math.floor(Date.now() / 6e5)}`);
    v = r.ok ? await r.json() : { error: 'nofile' };
  } catch { v = { error: 'red' }; }
  AF.file = { t: Date.now(), v };
  return v;
}
// Equipo de la lista con el nombre más parecido al de ESPN (empate: el que tenga menos palabras de sobra)
// Abreviaturas de la lista → nombre largo, para que coincida con ESPN
const SG_ALIAS = [[/^Man /, "Manchester "], [/Nott\S*m/, "Nottingham"], [/^PSG$/, "Paris Saint-Germain"], [/ LP$/, " La Plata"], [/ OB$/, " Old Boys"], [/ Jrs$/, " Juniors"], [/^Atl\. /, "Atletico "], [/ Utd$/, " United"], [/^Union S-G$/, "Union St Gilloise"]];
const sgName = (k) => SG_ALIAS.reduce((s, [re, to]) => s.replace(re, to), k);
function bajasTeam(teams, name) {
  let best = null;
  for (const k of Object.keys(teams)) {
    const s = nameSim(name, sgName(k)); if (s < 0.75) continue;
    const A = toks(name), B = toks(sgName(k)), j = s * Math.min(A.length, B.length) / Math.max(A.length, B.length);
    if (!best || s > best.s || (s === best.s && j > best.j)) best = { k, s, j };
  }
  return best ? teams[best.k] : null;
}
async function afMissing(ev) {
  const d = await bajasFile();
  if (d?.error) return { none: true, msg: d.error === 'nofile' ? 'La lista de bajas aún no se ha descargado.' : 'No se pudo leer la lista de bajas; se reintenta en unos minutos.' };
  const kick = new Date(ev.commence_time);
  const side = (name) => {
    const list = bajasTeam(d.teams || {}, name);
    if (!list) return null;
    return list.map((x) => {
      const ret = x.ret ? new Date(x.ret + 'T12:00:00') : null;
      const back = ret && ret <= kick; // la fecha prevista de regreso es antes del partido: puede llegar
      return { name: x.name, pos: x.pos === 'GK' ? 'G' : x.pos?.[0] || null, type: back || x.type === 'doubtful' ? 'doubtful' : 'missing', back,
        desc: x.type === 'susp' && !/card|suspen|yellow|red/i.test(x.reason) ? 'Suspension' : x.reason || '', end: x.ret || null, gp: x.gp };
    });
  };
  const home = side(ev.home_team), away = side(ev.away_team);
  if (!home && !away) return { none: true, msg: 'La liga de estos equipos no está en la lista de bajas.' };
  return { home: home || [], away: away || [], unk: { home: !home, away: !away }, confirmed: false, src: 'Sportsgambler', at: d.at };
}
// Fuente de bajas: la lista de la tarea de GitHub si está configurada; si no, Sofascore (solo funciona en local)
async function absMissing(ev) {
  if (!CFG.bajasData) return sofaMissing(ev);
  const c = SF.miss[ev.id]; if (c && Date.now() - c.t < 18e5) return c.v;
  const v = await afMissing(ev);
  SF.miss[ev.id] = { t: Date.now(), v };
  return v;
}
// Para pintar: devuelve lo que haya y, si falta, lo pide y recalcula
function peekMissing(ev) {
  const c = SF.miss[ev.id];
  if ((!c || Date.now() - c.t > 18e5) && !SF.busy[ev.id]) { SF.busy[ev.id] = true; loadAbsences(ev).finally(() => { SF.busy[ev.id] = false; softRender(); }); }
  return c?.v;
}
const BODY_ES = { 'lower leg': 'pierna', 'low back': 'zona lumbar', 'upper back': 'espalda', abdomen: 'abdomen', forearm: 'antebrazo', ankle: 'tobillo', knee: 'rodilla', hamstring: 'isquiotibiales', calf: 'gemelo', thigh: 'muslo', hip: 'cadera', foot: 'pie', groin: 'ingle', back: 'espalda', shoulder: 'hombro', muscle: 'muscular', muscular: 'muscular', leg: 'pierna', head: 'cabeza', achilles: 'tendón de Aquiles', 'cruciate ligament': 'ligamento cruzado', ligament: 'ligamento', toe: 'dedo del pie', hand: 'mano', arm: 'brazo', wrist: 'muñeca', rib: 'costilla', abdominal: 'abdominal', adductor: 'aductor', heel: 'talón', meniscus: 'menisco', concussion: 'conmoción', shin: 'tibia', neck: 'cuello', face: 'cara', chest: 'pecho', elbow: 'codo' };
function descEs(d) {
  const s = String(d || '').trim(); if (!s) return 'Lesión';
  if (/2nd yellow/i.test(s)) return 'Sanción por doble amarilla';
  if (/red card/i.test(s)) return 'Sanción por roja';
  if (/^other$/i.test(s)) return 'Lesión';
  if (/banned by club/i.test(s)) return 'Apartado por el club';
  if (/not registered/i.test(s)) return 'No inscrito en la competición';
  if (/^physical/i.test(s)) return 'Molestias físicas';
  if (/cruciate/i.test(s)) return 'Lesión de ligamento cruzado';
  if (/^(personal|private|family)/i.test(s)) return 'Motivos personales';
  if (/^((lack of|no )?fitness|rest)$/i.test(s)) return 'Falta de ritmo o descanso';
  if (BODY_ES[s.toLowerCase()]) { const b = BODY_ES[s.toLowerCase()]; return 'Lesión' + (/^(muscular|abdominal)$/.test(b) ? ' ' + b : ' de ' + b); }
  if (/yellow/i.test(s)) return 'Sanción por amarillas';
  if (/suspen/i.test(s)) return 'Sanción';
  if (/illness|sick/i.test(s)) return 'Enfermedad';
  if (/knock/i.test(s)) return 'Golpe';
  if (/strain/i.test(s)) return 'Distensión';
  if (/unknown|inactive/i.test(s)) return 'Motivo no publicado';
  const m = s.match(/^(.*?)\s*injury$/i);
  if (m) { const k = m[1].toLowerCase(); return 'Lesión' + (BODY_ES[k] ? (/^(muscular|abdominal)$/.test(BODY_ES[k]) ? ' ' + BODY_ES[k] : ' de ' + BODY_ES[k]) : m[1] ? ' (' + m[1] + ')' : ''); }
  return s;
}
const isSusp = (x) => /card|suspen|yellow/i.test(x.desc);
// Jugador de ESPN con el mismo nombre (completo, o apellido + inicial)
function espnMatch(ath, name) {
  const n = normN(name), parts = n.split(' '), last = parts[parts.length - 1], ini = parts[0]?.[0];
  return ath.find((p) => normN(p.displayName) === n || normN(p.fullName) === n)
    || ath.find((p) => { const q = normN(p.displayName).split(' '); return q[q.length - 1] === last && q[0]?.[0] === ini; })
    || (parts.length === 1 ? ath.find((p) => normN(p.displayName).split(' ').includes(last)) : null);
}
// Cuánto pesa cada baja: según lo titular que es y su aporte de goles/asistencias en la temporada (ESPN)
function absenceFor(ev, side, list) {
  const teamId = side === 'home' ? ev.home_id : ev.away_id;
  const roster = peek('roster', teamId); if (roster === undefined) return undefined;
  const ath = roster?.athletes || [];
  let att = 1, def = 1; const notes = [];
  for (const x of list) {
    const w = x.back ? 0.3 : x.type === 'doubtful' ? 0.5 : x.type === 'bench' ? 0.6 : 1; // suplente hoy: puede entrar
    const p = espnMatch(ath, x.name);
    const tag = `${x.name} (${x.back ? 'puede volver' : x.type === 'doubtful' ? 'duda' : x.type === 'bench' ? 'suplente hoy' : isSusp(x) ? 'sancionado' : 'lesionado'})`;
    if (!p) { notes.push(`${tag}: sin datos de temporada, no ajusta`); continue; }
    const g = playerGames(ev.path, p.id); if (g === undefined) return undefined;
    // partidos del equipo = su récord (G-E-P) en esta competición; el gamelog solo trae los que jugó él
    const rec = String((side === 'home' ? ev.home_rec : ev.away_rec)?.total || '').split('-').reduce((s, n) => s + (+n || 0), 0);
    const gp = (g || []).filter((y) => y.played).length, tg = Math.max(rec, g?.length || 0);
    const reg = tg ? gp / tg : 0;
    if (reg < 0.35) { notes.push(`${tag}: jugaba poco (${gp}/${tg}), no ajusta`); continue; }
    const goals = (g || []).reduce((s, y) => s + (y.goals || 0), 0), assists = (g || []).reduce((s, y) => s + (y.assists || 0), 0);
    const inv = Math.min(0.5, (goals + 0.6 * assists) / Math.max(1, tg * 1.5)); // parte de los goles del equipo en la que participa
    const dAtt = w * 0.5 * inv; // el reemplazo cubre la mitad
    const pos = x.pos || p.position?.abbreviation?.[0];
    const dDef = w * reg * (pos === 'G' ? 0.06 : pos === 'D' ? 0.03 : pos === 'M' ? 0.015 : 0);
    att *= 1 - dAtt; def *= 1 + dDef;
    const parts = [dAtt >= 0.005 ? `−${Math.round(dAtt * 100)} % ataque` : '', dDef >= 0.005 ? `+${Math.round(dDef * 100)} % goles encajados` : ''].filter(Boolean);
    notes.push(`${tag}, ${gp}/${tg} PJ, ${goals} G ${assists} A${parts.length ? ' → ' + parts.join(', ') : ''}`);
  }
  return { att: Math.max(0.75, att), def: Math.min(1.15, def), notes: notes.length ? notes : ['sin bajas'] };
}
// Baja todo lo necesario (Sofascore + plantilla y temporada de cada baja en ESPN) y recalcula el modelo
async function loadAbsences(ev) {
  let miss = await absMissing(ev);
  // Tiempo real: a menos de 2 h del inicio se mira si ya hay alineación oficial y qué titulares habituales no salen
  const soon = new Date(ev.commence_time) - Date.now() < 2 * 36e5 && ev.state === 'pre';
  if (soon) {
    await cached('sum', ev.id, sumUrl(ev.path, ev.id), 3e5);
    for (const side of ['home', 'away']) {
      const teamId = side === 'home' ? ev.home_id : ev.away_id;
      await cached('sched', 'soccer/all' + teamId, `${espnBase('soccer/all')}/teams/${teamId}/schedule`);
      const g = (teamGames('soccer/all', teamId) || []).filter((x) => x.lg && !/friendly/.test(x.lg) && new Date(x.date) < new Date(ev.commence_time)).pop();
      if (g) await cached('sum', g.id, sumUrl('soccer/' + g.lg, g.id));
      await cached('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`);
    }
    const bh = benchedRegulars(ev, 'home'), ba = benchedRegulars(ev, 'away');
    if (bh.length || ba.length) {
      const base = miss && !miss.none ? miss : { home: [], away: [] };
      const add = (list, extra) => [...list, ...extra.filter((x) => !list.some((y) => normN(y.name) === normN(x.name)))];
      miss = { ...base, home: add(base.home, bh), away: add(base.away, ba), confirmed: true, none: false, msg: '' };
      SF.miss[ev.id] = { t: Date.now(), v: miss };
    }
  }
  if (!miss || miss.none) return;
  for (const side of ['home', 'away']) {
    const teamId = side === 'home' ? ev.home_id : ev.away_id;
    const roster = await cached('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`);
    for (const x of miss[side]) { const p = espnMatch(roster?.athletes || [], x.name); if (p) await cached('glog', p.id, glogUrl(ev.path, p.id)); }
  }
  const h = absenceFor(ev, 'home', miss.home), a = absenceFor(ev, 'away', miss.away);
  if (!h || !a) return;
  const key = JSON.stringify([h, a]);
  if (SF.abs[ev.id]?.key === key) return;
  SF.abs[ev.id] = { home: h, away: a, key };
  const cur = S.events.find((x) => x.id === ev.id) || ev;
  const mdl = modelFor(cur.path); if (!mdl) return;
  try {
    const M = await mdl.fit();
    const p = await mdl.predict(M, cur, { injuries: () => [], leaders: () => ({}), lines: cur.lines || {}, absence: (s) => SF.abs[cur.id]?.[s] });
    if (p) { cur.pred = p; logPrediction(cur, p); }
  } catch {}
}
// En segundo plano: bajas de los partidos de los próximos 3 días, de uno en uno para no saturar
async function queueAbsences(token) {
  const list = S.analysis.map((a) => a.ev).filter((e) => e.path?.startsWith('soccer') && e.state === 'pre' && new Date(e.commence_time) - Date.now() < 3 * 864e5)
    .sort((x, y) => new Date(x.commence_time) - new Date(y.commence_time));
  for (const ev of list) {
    if (token !== S.loadToken || SF.blocked) return;
    const c = SF.miss[ev.id]; if (c && Date.now() - c.t < 18e5) continue;
    if (SF.busy[ev.id]) continue;
    SF.busy[ev.id] = true;
    try { await loadAbsences(ev); } catch {} finally { SF.busy[ev.id] = false; }
    softRender();
    await sleep(600);
  }
}
let srTimer = null;
const softRender = () => { if (document.activeElement?.matches?.('input, select')) return; clearTimeout(srTimer); srTimer = setTimeout(render, 400); };

// ---------- Alineaciones (fútbol): confirmada de ESPN (~1 h antes) o probable = último once menos las bajas ----------
// Profundidad en la cancha según la posición de ESPN y lado (izquierda −1, centro 0, derecha +1)
const POS_DEPTH = (a) => (a === 'G' ? 0 : /^DM/.test(a) ? 2 : /^(RB|LB|CD|CB|SW|RWB|LWB|D)/.test(a) ? 1 : /^DM/.test(a) ? 2 : /^CM/.test(a) ? 2.4 : /^(RM|LM|M)/.test(a) ? 2.6 : /^AM/.test(a) ? 3 : /^(F|CF|ST|RW|LW)/.test(a) ? 4 : 2.5);
const POS_SIDE = (a) => (/^(LB|LM|LW|LWB)$/.test(a) ? -2 : /^(RB|RM|RW|RWB)$/.test(a) ? 2 : /(^L|-L$)/.test(a) ? -1 : /(^R|-R$)/.test(a) ? 1 : 0); // bandas ±2, interiores ±1
const LINE_OF = (a) => { const d = POS_DEPTH(a); return d === 0 ? 'G' : d <= 1 ? 'D' : d < 4 ? 'M' : 'F'; };
// Once y suplentes de un equipo en el resumen de ESPN de un partido
function lineupOf(sum, teamId) {
  const t = (sum?.rosters || []).find((r) => String(r.team?.id) === String(teamId));
  if (!t?.roster?.length) return null;
  const pl = (r) => ({ id: String(r.athlete?.id || ''), name: r.athlete?.displayName || '', short: r.athlete?.shortName || r.athlete?.displayName || '', jersey: r.jersey || '', pos: r.position?.abbreviation || '', place: +r.formationPlace || 0,
    red: (r.stats || []).some((s) => s.name === 'redCards' && +s.value > 0) });
  const starters = t.roster.filter((r) => r.starter).map(pl), bench = t.roster.filter((r) => !r.starter).map(pl);
  return starters.length === 11 ? { formation: t.formation || '', starters, bench } : null;
}
// Último partido jugado del equipo (cualquier competición, sin amistosos) y su once
function lastXI(teamId, before, lg) {
  const g = (teamGames('soccer/all', teamId) || []).filter((x) => !/friendly/.test(x.lg) && x.lg && new Date(x.date) < before);
  // mejor el último de la misma competición (en copa suelen rotar), si fue hace menos de 30 días
  const same = lg ? g.filter((x) => x.lg === lg).pop() : null;
  const last = same && before - new Date(same.date) < 30 * 864e5 ? same : g[g.length - 1]; if (!last) return g.length === 0 && teamGames('soccer/all', teamId) ? null : undefined;
  const s = need('sum', last.id, sumUrl('soccer/' + last.lg, last.id)); if (s === undefined) return undefined;
  const L = lineupOf(s, teamId);
  return L ? { ...L, from: last } : null;
}
// Probable: el último once, quitando bajas (lesión/sanción) y expulsados de ese partido; entra el suplente de la misma línea
function probableXI(ev, side) {
  const teamId = side === 'home' ? ev.home_id : ev.away_id;
  const L = lastXI(teamId, new Date(ev.commence_time), String(ev.path || "").split("/")[1]); if (!L) return L;
  const miss = (peekMissing(ev)?.[side] || []).filter((x) => x.type !== 'bench' && x.type !== 'doubtful');
  const out = (p) => (p.red ? 'expulsado en el último partido' : miss.some((x) => normN(x.name) === normN(p.name) || espnMatch([{ displayName: p.name }], x.name)) ? 'baja' : '');
  // los suplentes vienen como "SUB": su posición real sale de la plantilla
  const ros = need('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`)?.athletes || [];
  const lineOf = (b) => LINE_OF(b.pos !== 'SUB' ? b.pos : ros.find((a) => String(a.id) === b.id)?.position?.abbreviation || '');
  const used = new Set(), starters = [];
  for (const p of L.starters) {
    const why = out(p);
    if (!why) { starters.push(p); continue; }
    const sub = L.bench.find((b) => !used.has(b.id) && !out(b) && lineOf(b) === LINE_OF(p.pos) && (LINE_OF(p.pos) === 'G') === (lineOf(b) === 'G'))
      || L.bench.find((b) => !used.has(b.id) && !out(b) && lineOf(b) !== 'G' && LINE_OF(p.pos) !== 'G');
    if (sub) used.add(sub.id);
    starters.push(sub ? { ...sub, pos: p.pos, repl: `${p.short} (${why})` } : { ...p, doubt: why });
  }
  return { ...L, starters, bench: L.bench.filter((b) => !used.has(b.id)) };
}
function pitchHtml(L) {
  // líneas según la formación ("4-2-3-1"); si no cuadra, por línea de posición
  const xi = L.starters.slice().sort((a, b) => POS_DEPTH(a.pos) - POS_DEPTH(b.pos) || a.place - b.place);
  const gk = xi.filter((p) => p.pos === 'G'), field = xi.filter((p) => p.pos !== 'G');
  const counts = (L.formation || '').split('-').map(Number).filter((n) => n > 0);
  let rows = [];
  if (counts.reduce((s, n) => s + n, 0) === field.length) { let i = 0; for (const n of counts) { rows.push(field.slice(i, i + n)); i += n; } }
  else rows = ['D', 'M', 'F'].map((k) => field.filter((p) => LINE_OF(p.pos) === k)).filter((r) => r.length);
  rows = [gk, ...rows].map((r) => r.slice().sort((a, b) => POS_SIDE(a.pos) - POS_SIDE(b.pos)));
  const chip = (p) => `<div class="lp ${p.repl ? 'repl' : ''} ${p.doubt ? 'dbt' : ''}" title="${esc(p.name)}${p.repl ? ' · entra por ' + esc(p.repl) : ''}"><span class="lpn">${esc(p.jersey || '·')}</span><span class="lpname">${esc(p.short)}</span>${p.repl ? `<span class="lpr">por ${esc(p.repl.split(' (')[0])}</span>` : ''}</div>`;
  return `<div class="pitch">${rows.slice().reverse().map((r) => `<div class="prow2">${r.map(chip).join('')}</div>`).join('')}</div>`;
}
function lineupTab(ev) {
  const sum = ev.state === 'in' ? liveSum({ eventId: ev.id, path: ev.path }) : need('sum', ev.id, sumUrl(ev.path, ev.id));
  if (sum === undefined) return `<div class="card"><p class="mut">Cargando alineaciones…</p></div>`;
  const card = (side) => {
    const teamId = side === 'home' ? ev.home_id : ev.away_id, abbr = side === 'home' ? ev.home_abbr : ev.away_abbr, logo = side === 'home' ? ev.home_logo : ev.away_logo;
    const conf = lineupOf(sum, teamId);
    const L = conf || probableXI(ev, side);
    const head = `<div class="lhead">${logo ? `<img src="${esc(logo)}" alt="">` : ''}<b>${esc(abbr)}</b>${L?.formation ? `<span class="mut">${esc(L.formation)}</span>` : ''}${conf ? '<span class="chip okc">Confirmada</span>' : L ? '<span class="chip warn">Probable</span>' : ''}</div>`;
    if (L === undefined) return `<div class="card lcard">${head}<p class="mut tiny">Buscando su último once…</p></div>`;
    if (!L) return `<div class="card lcard">${head}<p class="mut tiny">ESPN no tiene el once de su último partido.</p></div>`;
    const note = conf ? 'Alineación oficial publicada por el club (ESPN).'
      : `Último once (${new Date(L.from.date).toLocaleDateString('es-PE', { day: 'numeric', month: 'short' })} vs ${esc(L.from.opp)}${L.from.lgn ? ', ' + esc(L.from.lgn) : ''}) sin las bajas ni los expulsados. La oficial sale ~1 hora antes del partido.`;
    const repl = L.starters.filter((p) => p.repl).map((p) => `<li><b>${esc(p.short)}</b> por ${esc(p.repl)}</li>`).join('');
    const bench = L.bench.filter((b) => b.name).map((b) => esc(b.short)).join(' · ');
    return `<div class="card lcard">${head}${pitchHtml(L)}
      ${repl ? `<ul class="dots tiny">${repl}</ul>` : ''}
      ${bench ? `<p class="tiny"><span class="mut">Suplentes:</span> ${bench}</p>` : ''}
      <p class="mut tiny">${note}</p></div>`;
  };
  const both = ord(ev, card('away'), card('home')).join('');
  return `<div class="lgrid">${both}</div>`;
}
// Tiempo real: con la alineación oficial, los titulares habituales que no salen de inicio cuentan como baja parcial
function benchedRegulars(ev, side) {
  const teamId = side === 'home' ? ev.home_id : ev.away_id;
  const conf = lineupOf(peek('sum', ev.id), teamId); if (!conf) return [];
  const last = lastXI(teamId, new Date(ev.commence_time), String(ev.path || "").split("/")[1]); if (!last) return [];
  const xi = new Set(conf.starters.map((p) => p.id));
  return last.starters.filter((p) => !xi.has(p.id)).map((p) => ({ name: p.name, pos: p.pos?.[0] === 'G' ? 'G' : LINE_OF(p.pos), type: 'bench', desc: 'No es titular hoy (alineación confirmada)', end: null }));
}

function soccerBajasSection(ev, sum) {
  const miss = peekMissing(ev);
  const teamBlock = (side) => {
    const teamId = side === 'home' ? ev.home_id : ev.away_id, abbr = side === 'home' ? ev.home_abbr : ev.away_abbr;
    const roster = need('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`);
    const ath = roster?.athletes || [];
    ath.forEach((p) => need('glog', p.id, glogUrl(ev.path, p.id)));
    const rows = [], listed = new Set();
    const ab = SF.abs[ev.id]?.[side];
    for (const x of miss?.[side] || []) {
      listed.add(normN(x.name));
      const ret = x.end ? new Date(x.end + (x.end.length === 10 ? 'T12:00:00' : '')) : null, days = ret ? Math.ceil((ret - Date.now()) / 864e5) : null;
      const fd = (d) => d.toLocaleDateString('es-PE', { day: 'numeric', month: 'short' });
      const when = x.type === 'bench' ? '' : !ret ? (isSusp(x) ? '' : ' · sin fecha de regreso') : days <= 0 ? ` · ya debería estar de vuelta (fecha prevista: ${fd(ret)})` : ` · vuelve aprox. el ${fd(ret)}: le falta${days === 1 ? '' : 'n'} <b>${days} día${days === 1 ? '' : 's'}</b>${x.back ? ', llega justo para este partido' : ''}`;
      const chip = x.type === 'bench' ? '<span class="chip warn">Suplente hoy</span>' : x.back ? '<span class="chip warn">Puede volver</span>' : x.type === 'doubtful' ? '<span class="chip warn">Duda</span>' : isSusp(x) ? '<span class="chip bad">Sancionado</span>' : '<span class="chip bad">Lesionado</span>';
      const note = ab?.notes.find((n) => n.startsWith(x.name + ' ('));
      rows.push(`<div class="inj"><b>${esc(x.name)}</b> ${chip}<div class="mut tiny">${esc(descEs(x.desc))}${when}${x.gp ? ` · ${x.gp} PJ` : ''}${note && note.includes('→') ? ` · <span class="acc">${esc(note.split('→')[1].trim())}</span>` : ''}</div></div>`);
    }
    // Sanciones probables a partir del historial de tarjetas (si Sofascore no las lista)
    for (const p of ath) {
      if (listed.has(normN(p.displayName))) continue;
      const g = playerGames(ev.path, p.id); if (!g || !g.length) continue;
      const last = g[g.length - 1], cs = cardStreak(g);
      // si el equipo ya jugó 3 o más partidos desde la roja, la sanción se da por cumplida
      const since = last.rc > 0 ? (teamGames('soccer/all', teamId) || []).filter((x) => !/friendly/.test(x.lg) && new Date(x.date) - new Date(last.date) > 432e5 && new Date(x.date) < new Date(ev.commence_time)).length : 0;
      if (last.rc > 0 && since < 3) rows.push(`<div class="inj"><b>${esc(p.displayName)}</b> <span class="chip bad">Roja en su último partido</span><div class="mut tiny">${since ? `Su equipo ya jugó ${since} partido${since > 1 ? 's' : ''} desde entonces: puede haber cumplido la sanción` : 'Probable sanción'} (${new Date(last.date).toLocaleDateString('es-PE', { day: 'numeric', month: 'short' })} vs ${esc(last.opp)}).</div></div>`);
      else if (cs.total >= 4) rows.push(`<div class="inj"><b>${esc(p.displayName)}</b> <span class="chip warn">${cs.total} amarillas</span><div class="mut tiny">Cerca del ciclo de suspensión por acumulación (depende del reglamento de la liga).</div></div>`);
    }
    const src = CFG.bajasData ? 'la lista de bajas' : 'Sofascore';
    const empty = miss === undefined ? 'Buscando bajas…' : miss === null ? `No se encontró el partido en ${src}.` : miss.msg ? miss.msg : miss.unk?.[side] ? 'Su liga no está en la lista de bajas (p. ej. Liga 1 de Perú): solo se ven sanciones por tarjetas y, 2 h antes, la alineación oficial.' : miss.blocked ? 'La fuente de bajas no está disponible desde esta web.' : miss.none ? `${src} aún no publica la lista de este partido.` : 'Sin lesionados ni sancionados reportados.';
    return `<div><div class="ihead"><b>${esc(abbr)}</b>${miss?.[side]?.length ? `<span class="mut tiny">${miss[side].length} baja${miss[side].length === 1 ? '' : 's'}</span>` : ''}</div>${rows.join('') || `<p class="mut tiny">${empty}</p>`}</div>`;
  };
  return `<div class="card"><div class="ihead"><h4>BAJAS, LESIONES Y SANCIONES</h4></div><div class="icols">${ord(ev, teamBlock('away'), teamBlock('home')).join('')}</div>
    <p class="mut tiny">Bajas de ${CFG.bajasData ? 'Sportsgambler (lesiones, dudas y sanciones con fecha prevista de regreso)' : 'Sofascore (fuente no oficial)'}, actualizadas ${CFG.bajasData ? 'solas cada 3 h' + (miss?.at ? ' (última: ' + new Date(miss.at).toLocaleString('es-PE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ')' : '') : 'cada 30 min'}${miss?.confirmed ? ' · alineaciones confirmadas' : ''}. El modelo resta a cada equipo según lo titular que es el jugador y sus goles y asistencias. Las sanciones por tarjetas también salen del historial de cada jugador.</p></div>`;
}
// ----- Boleto: seguimiento en vivo de apuestas de jugador -----
// Estado del partido y la estadística actual del jugador desde el resumen en vivo de ESPN
function liveStat(it) {
  const sum = liveSum(it);
  if (!sum) return sum;
  const st = sum.header?.competitions?.[0]?.status || {};
  const state = st.type?.state || 'pre';
  const out = { state, detail: st.type?.shortDetail || '', period: perOf(sum), clock: clockOf(sum) || '', cur: null, min: null, found: false };
  if (it.path.startsWith('soccer')) {
    for (const t of sum.rosters || []) for (const r of t.roster || []) if (String(r.athlete?.id) === String(it.pid)) {
      out.found = true; out.starter = r.starter; out.subbedOut = r.subbedOut;
      const v = Object.fromEntries((r.stats || []).map((s) => [s.name, +s.value || +s.displayValue || 0]));
      out.box = v;
      out.cur = { SOT: v.shotsOnTarget, SH: v.totalShots, SV: v.saves, YC: v.yellowCards, SG: v.totalGoals, SAST: v.goalAssists, SGA: (+v.totalGoals || 0) + (+v.goalAssists || 0), FC: v.foulsCommitted, FS: v.foulsSuffered, OFF: v.offsides }[it.stat] ?? 0;
    }
    const m = parseInt(out.clock) || (state === 'post' ? 90 : 0);
    out.elapsed = Math.min(1, m / 90);
  } else {
    for (const t of sum.boxscore?.players || []) for (const s of t.statistics || []) {
      const keys = s.keys || [];
      for (const a of s.athletes || []) if (String(a.athlete?.id) === String(it.pid)) {
        out.found = true;
        const v = {}; keys.forEach((k, i) => (v[k] = a.stats?.[i]));
        const pair = (x) => String(x || '0-0').split('-').map((n) => parseInt(n) || 0);
        const [fgm, fga] = pair(v['fieldGoalsMade-fieldGoalsAttempted']), [tpm, tpa] = pair(v['threePointFieldGoalsMade-threePointFieldGoalsAttempted']), [ftm, fta] = pair(v['freeThrowsMade-freeThrowsAttempted']);
        const x = { points: +v.points || 0, reb: +v.rebounds || 0, ast: +v.assists || 0, tpm, tpa, fgm, fga, ftm, fta, stl: +v.steals || 0, blk: +v.blocks || 0, to: +v.turnovers || 0 };
        out.cur = STATS[it.stat].f(x); out.min = parseInt(v.minutes) || 0; out.box = x;
      }
    }
    // Tiempo de juego transcurrido (48 min + prórrogas)
    const [mm, ss] = String(out.clock || '0:00').split(':').map((n) => parseFloat(n) || 0);
    const left = mm + ss / 60, p = out.period || 0;
    const played = state === 'post' ? 48 : p <= 4 ? (p - 1) * 12 + (12 - left) : 48 + (p - 5) * 5 + (5 - left);
    out.elapsed = Math.max(0, Math.min(1, played / 48));
  }
  return out;
}
function trackBox(it) {
  if (!it.pid || !it.path) return '';
  const L = liveStat(it);
  if (L === undefined) return `<div class="track mut tiny">Cargando seguimiento…</div>`;
  if (!L) return '';
  const want = it.side === 'under' ? 'menos de' : 'más de';
  if (L.state === 'pre') return `<div class="track"><span class="mut tiny">Aún no empieza · proyección ${num1(it.proj)} ${STATS[it.stat].label.toLowerCase()} · necesitas ${want} ${fmtL(it.line)}</span></div>`;
  if (!L.found) return `<div class="track"><span class="chip warn">No aparece en el partido</span> <span class="mut tiny">Puede no estar convocado o en el banquillo.</span></div>`;
  const cur = L.cur ?? 0;
  // Lo que le queda: proyección × fracción de partido (o de sus minutos) que falta
  let remFrac = 1 - L.elapsed;
  if (!it.path.startsWith('soccer') && it.avgMin && L.min != null) remFrac = Math.max(0, Math.min(remFrac * 1.15, (it.avgMin - L.min) / it.avgMin));
  if (it.path.startsWith('soccer') && L.subbedOut) remFrac = 0;
  if (L.state === 'post') remFrac = 0;
  const restMean = Math.max(0, it.proj * remFrac);
  const finalProj = cur + restMean;
  const need = it.side === 'under' ? null : Math.max(0, Math.floor(it.line) + 1 - cur);
  let p;
  if (L.state === 'post') p = it.side === 'under' ? (cur < it.line ? 1 : 0) : (cur > it.line ? 1 : 0);
  else {
    const k = it.side === 'under' ? Math.ceil(it.line) - 1 - cur : Math.floor(it.line) - cur; // máximo que puede sumar sin pasar / mínimo que necesita menos uno
    const cdf = (x) => (x < 0 ? 0 : poissonCdf(x, Math.max(restMean, 1e-6)));
    p = it.side === 'under' ? cdf(k) : 1 - cdf(k);
  }
  const done = L.state === 'post';
  const status = done ? (p === 1 ? ['ok', 'Ganada'] : ['bad', 'Perdida']) : p >= 0.65 ? ['ok', 'Va bien · mantén'] : p >= 0.35 ? ['warn', 'Ajustada'] : ['bad', 'En riesgo'];
  const fairCash = +it.stake ? +it.stake * (it.price || 0) * p : null;
  const advice = done ? '' : p >= 0.65 ? 'Mantén la apuesta salvo que el cash out supere el valor justo.' : fairCash == null ? '' : p >= 0.35 ? `Si tu casa ofrece cash out de más de ${money(fairCash)}, conviene tomarlo; si ofrece menos, mantén.` : `Riesgo alto. Un cash out por encima de ${money(fairCash)} te conviene.`;
  const pctDone = Math.min(100, (cur / Math.max(it.line, 0.5)) * 100);
  return `<div class="track ${status[0]}">
    <div class="trow"><span class="chip ${status[0] === 'ok' ? 'okc' : status[0]}">${status[1]}</span>
      <span><b>${cur}</b> ${STATS[it.stat].label.toLowerCase()} · ${esc(propTxt(0, it.side, it.line))} · ${esc(L.detail)}${L.min != null ? ` · ${L.min} min` : ''}</span></div>
    <div class="tbar"><i style="width:${pctDone}%"></i><em style="left:${Math.min(100, (it.line / Math.max(it.line, finalProj, cur) ) * 100)}%"></em></div>
    <div class="mut tiny">${done ? 'Final.' : `Proyección final: <b>${num1(finalProj)}</b>${need != null && need > 0 ? ` · le faltan ${need}` : ''} · prob. de acertar ahora: <b>${pct1(p)}</b>${fairCash != null ? ` · cash out justo ≈ <b>${money(fairCash)}</b>` : ''}`}</div>
    ${advice ? `<div class="tiny" style="margin-top:4px">${advice}</div>` : ''}
  </div>`;
}

// ---------- Pestaña Props: todas las apuestas de jugador de hoy según el deporte ----------
const favKey = () => 'favs:' + (S.user?.uid || 'anon');
const getFavs = () => new Set(store.get(favKey(), []));
const PROP_STATS_NBA = ['PTS', 'REB', 'AST', '3PM', 'PRA', 'PA', 'PR', 'RA'];
const POS_NBA = [['all', 'Todas'], ['G', 'G'], ['F', 'F'], ['C', 'C']];
const POS_SOC = [['all', 'Todas'], ['GK', 'Arq'], ['D', 'Def'], ['M', 'Med'], ['F', 'Del']];
function posGroup(p, soccer) {
  const a = (p?.position?.abbreviation || '').toUpperCase(), n = (p?.position?.name || p?.position?.displayName || '').toLowerCase();
  if (soccer) return isGK(p) ? 'GK' : /defend|back/.test(n) || /^(D|CB|LB|RB)/.test(a) ? 'D' : /mid/.test(n) || /^(M|CM|DM|AM)/.test(a) ? 'M' : 'F';
  return a.includes('C') && !a.includes('G') ? 'C' : a.includes('G') ? 'G' : 'F';
}
// Línea "llamativa": la que deja la probabilidad a favor (55-72 %) con una cuota justa que valga la pena (≈1,40-1,80).
// Nada de 1,10-1,20: esas no sirven para combinadas.
const P_MIN = 0.53, P_MAX = 0.66, P_TARGET = 0.6;
// Líneas mínimas en NBA: nada de props de relleno (Menos de 7,5 P+R de un suplente)
const MIN_LINE = { PTS: 9.5, REB: 3.5, AST: 2.5, '3PM': 1.5, PRA: 14.5, PR: 11.5, PA: 11.5, RA: 5.5 };
function bestLine(pr, soccer, stat) {
  const sides = soccer ? ['over'] : ['over', 'under'];
  let best = null;
  const top = Math.ceil(Math.max(pr.proj * 2, 3)) + 2;
  for (let k = 0; k <= top; k++) {
    const line = k + 0.5;
    for (const side of sides) {
      if (!soccer && line < (MIN_LINE[stat] ?? 1.5)) continue;
      const p = probOver(pr, line)[side];
      if (p < P_MIN || p > P_MAX) continue;
      const d = Math.abs(p - P_TARGET);
      if (!best || d < best.d) best = { line, pick: side, p, d };
    }
  }
  return best;
}
// ---------- Cuotas de jugador de DraftKings (vía ESPN, gratis) para el método de valor ----------
// Más/Menos: vienen en pares, primero "Más" y luego "Menos". Hitos "N+": solo la cara "Más" (= más de N-0,5)
const PB_OU = { 1: 'PTS', 3: 'REB', 2: 'AST', 4: '3PM', 90: 'PRA', 88: 'PR', 87: 'PA', 89: 'RA', 5: 'STL', 6: 'BLK' };
const PB_MS = { 218: 'PTS', 220: 'REB', 219: 'AST', 221: '3PM', 225: 'PRA', 226: 'PA', 222: 'STL', 223: 'BLK' };
const PB_MS_SOC = { 267: 'SOT', 266: 'SH', 219: 'SAST', 268: 'OFF', 269: 'FC', 271: 'SV' };
const PB_GOAL = { 230: 0.5, 39: 1.5, 40: 2.5 }; // marca en cualquier momento, 2+ y 3+ goles
const VAL_EV = 0.10; // margen de seguridad por el error del modelo
const PROP_ODDS = [1.4, 4], PROP_P = [0.3, 0.75]; // sin favoritos obvios ni apuestas casi imposibles
const pbUrl = (ev, page) => { const [s, l] = ev.path.split('/'); return `https://sports.core.api.espn.com/v2/sports/${s}/leagues/${l}/events/${ev.id}/competitions/${ev.id}/odds/100/propBets?limit=1000&page=${page}`; };
// Map idJugador → { stat → [{ line, over, under }] } · undefined mientras carga, null si la casa no tiene props
function propBook(ev) {
  if (ev.state !== 'pre' || !ev.path) return null;
  const p1 = need('pbets', ev.id + '|1', pbUrl(ev, 1));
  if (p1 === undefined) return undefined;
  if (!p1?.items?.length) return null;
  let items = p1.items;
  if ((p1.pageCount || 1) > 1) { const p2 = need('pbets', ev.id + '|2', pbUrl(ev, 2)); if (p2 === undefined) return undefined; items = items.concat(p2?.items || []); }
  const memo = D.pbets[ev.id + '|map']; if (memo?.n === items.length) return memo.v;
  const soc = isSoccerEv(ev), out = new Map();
  const slot = (pid, stat, line) => { const m = out.get(pid) || out.set(pid, {}).get(pid); const l = (m[stat] ||= []); let o = l.find((x) => x.line === line); if (!o) l.push((o = { line })); return o; };
  for (const it of items) {
    // NBA: odds.decimal · fútbol: current.over.decimal (y a veces current.under)
    const pid = (it.athlete?.$ref || '').match(/athletes\/(\d+)/)?.[1], t = +it.type?.id, price = +(it.odds?.decimal?.value ?? it.current?.over?.decimal);
    if (!pid || !(price > 1)) continue;
    const tgt = parseFloat(it.current?.target?.value ?? it.odds?.total?.value);
    const under = +it.current?.under?.decimal || null;
    if (soc && under && (PB_MS_SOC[t] || PB_GOAL[t])) { const o = slot(pid, PB_MS_SOC[t] || 'SG', PB_GOAL[t] ?? tgt - 0.5); o.over = price; o.under = under; continue; }
    if (!soc && PB_OU[t] && isFinite(tgt)) { const o = slot(pid, PB_OU[t], tgt); if (o.ou && o.over) o.under = price; else { o.over = price; o.ou = true; delete o.under; } }
    else if (!soc && PB_MS[t] && isFinite(tgt)) { const o = slot(pid, PB_MS[t], tgt - 0.5); if (!o.ou) o.over = price; }
    else if (soc && PB_MS_SOC[t] && isFinite(tgt)) slot(pid, PB_MS_SOC[t], tgt - 0.5).over = price;
    else if (soc && PB_GOAL[t]) slot(pid, 'SG', PB_GOAL[t]).over = price;
  }
  D.pbets[ev.id + '|map'] = { n: items.length, v: out };
  return out;
}
// La mejor cuota de la casa para un jugador y estadística, según el EV del modelo
function bestOffer(pr, offers, soccer) {
  let best = null;
  for (const o of offers || []) for (const pick of soccer ? ['over'] : ['over', 'under']) {
    // Nada obvio ni casi imposible: cuota 1,40-4,00 y el modelo entre 30 % y 75 %
    const price = o[pick]; if (!price || price < PROP_ODDS[0] || price > PROP_ODDS[1]) continue;
    const pm = probOver(pr, o.line)[pick], ev_ = pm * price - 1;
    if (pm < PROP_P[0] || pm > PROP_P[1]) continue;
    // prob. del mercado sin margen: solo cuando la casa da las dos caras
    const mk = o.over && o.under ? (1 / o[pick]) / (1 / o.over + 1 / o.under) : null;
    // primero las que se pueden comprobar (dos caras y a ≤10 pp del mercado), luego por EV
    const rank = ev_ - (mk == null || pm - mk > 0.10 ? 1 : 0);
    if (!best || rank > best.rank) best = { line: o.line, pick, pm, price, ev_, mk, rank };
  }
  return best;
}
function propsGames() {
  const live = S.analysis.filter((a) => a.ev.state !== 'post' && a.ev.path && fcVisible(a));
  const today = limaDay(Date.now());
  const todays = live.filter((a) => limaDay(a.ev.commence_time) === today);
  if (todays.length) return todays;
  const next = live.map((a) => limaDay(a.ev.commence_time)).sort()[0];
  return live.filter((a) => limaDay(a.ev.commence_time) === next);
}
function viewProps() {
  if (isGuest()) return `<h2>Props</h2>` + lockCard('Las mejores apuestas del día, ordenadas por probabilidad del modelo');
  const soccer = S.liga === 'fc';
  const P = (S.props ||= { view: 'players', tramo: 'l10', stat: 'ALL', game: 'all', pos: 'all', onlyValue: false, favs: false });
  if (S.liga === 'nfl' && P.view === 'players') P.view = 'games';
  const statList = soccer ? SOC_ALL : PROP_STATS_NBA;
  if (P.stat !== 'ALL' && !statList.includes(P.stat)) P.stat = 'ALL';
  const games = propsGames();
  const chip = (k, lab) => `<button data-pstat="${k}" class="${P.stat === k ? 'on' : ''}">${esc(lab)}</button>`;
  const viewSeg = `<div class="seg">${S.liga === 'nfl' ? '' : `<button data-pview="players" class="${P.view === 'players' ? 'on' : ''}">Jugadores</button>`}<button data-pview="games" class="${P.view === 'games' ? 'on' : ''}">Partidos</button></div>`;
  const gameSel = `<select id="pGame"><option value="all">Todos los partidos</option>${games.map((a) => `<option value="${esc(a.ev.id)}" ${P.game === String(a.ev.id) ? 'selected' : ''}>${esc(matchName(a.ev))} · ${fmtTime(a.ev.commence_time)}</option>`).join('')}</select>`;
  if (P.view === 'games') {
    const head = `<div class="phead2"><div><h2 style="margin:0">Props de ${soccer ? 'hoy' : 'esta noche'}</h2><span class="mut">Resultados del partido según el modelo</span></div></div>
      <div class="ptools">${viewSeg}${gameSel}</div>`;
    if (!games.length) return head + `<div class="card empty">No hay partidos próximos en esta liga.</div>`;
    return head + games.filter((a) => P.game === 'all' || String(a.ev.id) === P.game).map(gameMarketsCard).join('')
      + `<p class="mut tiny">Probabilidades del modelo. ★ = la opción con la probabilidad a favor y una cuota que vale la pena (justa ≥ 1,40). Cuota casa = DraftKings vía ESPN cuando existe.</p>`;
  }
  const favs = getFavs();
  const tramoN = { l5: 5, l10: 10, l20: 20, season: 999 }[P.tramo];
  let pending = 0, total = 0;
  const rows = [];
  for (const a of games) {
    const ev = a.ev;
    if (P.game !== 'all' && String(ev.id) !== P.game) continue;
    const dt = defTable(ev.path), book = propBook(ev);
    if (book === undefined) pending++;
    for (const side of ['away', 'home']) {
      const teamId = side === 'home' ? ev.home_id : ev.away_id, oppId = side === 'home' ? ev.away_id : ev.home_id;
      const abbr = side === 'home' ? ev.home_abbr : ev.away_abbr, oppAbbr = side === 'home' ? ev.away_abbr : ev.home_abbr;
      const roster = need('roster', teamId, `${espnBase(ev.path)}/teams/${teamId}/roster`);
      if (!roster) { pending++; continue; }
      for (const p of roster.athletes || []) {
        // sin cuota de la casa no hay valor que medir: ni se descarga su historial
        const offers = book?.get(String(p.id));
        if (!P.noOdds && (book === undefined || !offers)) continue;
        total++;
        need('glog', p.id, glogUrl(ev.path, p.id));
        const g = playerGames(ev.path, p.id);
        if (g === undefined) { pending++; continue; }
        if (!g || g.length < (soccer ? 4 : 5)) continue;
        if (!soccer && mean(g.slice(-10).map((x) => x.min)) < 18) continue;
        const grp = posGroup(p, soccer);
        if (P.pos !== 'all' && grp !== P.pos) continue;
        if (P.favs && !favs.has(String(p.id))) continue;
        const stats = P.stat === 'ALL' ? statList : [P.stat];
        let bestRow = null;
        for (const stat of stats) {
          if (soccer && (stat === 'SV') !== (grp === 'GK')) continue;
          const pr = projectPlayer(g, stat, oppId, side === 'home', dt);
          // Método de valor: se evalúan las líneas que paga la casa; sin cuota, solo la línea del modelo (no es pick)
          const o = bestOffer(pr, offers?.[stat], soccer);
          const b = o || (P.noOdds && !offers ? ((x) => x && { line: x.line, pick: x.pick, pm: x.p, price: null, ev_: null, mk: null })(bestLine(pr, soccer, stat)) : null);
          if (!b) continue;
          const vals = pr.vals, seg = vals.slice(-tramoN);
          const hits = seg.filter((v) => (b.pick === 'over' ? v > b.line : v < b.line)).length;
          const hr = seg.length ? hits / seg.length : null;
          if (hr == null) continue;
          // 3 indicadores (con una sola casa, el de "≥3 casas" queda para que lo compares tú):
          //  EV del modelo ≥ 10 % · el modelo ve más que el mercado sin margen · el historial respalda (acierto ≥ lo que paga la cuota)
          // Sin las dos caras no se puede quitar el margen → no se puede comprobar el valor.
          // Como en los partidos: si el modelo se separa >10 pp del mercado sin margen, le falta algo (rol, minutos, lesión) → Revisar
          const stats_ok = b.price ? hr >= 1 / b.price : false;
          const odd = b.ev_ != null && b.ev_ >= VAL_EV && b.pm - (b.mk ?? 1 / b.price) > 0.10;
          const value = b.ev_ != null && b.ev_ >= VAL_EV && b.mk != null && b.pm > b.mk && !odd && stats_ok;
          if (P.onlyValue && !value) continue;
          const r = { ev, side, p, abbr, oppAbbr, stat, line: b.line, pick: b.pick, pm: b.pm, price: b.price, evv: b.ev_, mk: b.mk, odd, pr, hits, n: seg.length, hr, value, fav: favs.has(String(p.id)), score: (value ? 100 : odd ? -150 :b.price && b.mk == null ? -100 : 0) + Math.min(b.ev_ ?? -1, 5) };
          if (P.stat !== 'ALL') rows.push(r);
          else if (!bestRow || r.score > bestRow.score) bestRow = r;
        }
        if (bestRow) rows.push(bestRow);
      }
    }
  }
  rows.sort((x, y) => y.score - x.score);
  const head = `<div class="phead2"><div><h2 style="margin:0">Props de ${soccer ? 'hoy' : 'esta noche'}</h2><span class="mut">${P.stat === 'ALL' ? 'Una apuesta por jugador' : esc(STATS[P.stat].label)} · solo cuenta como valor si el EV del modelo es ≥ 10 % con la cuota de DraftKings</span></div>
      <div class="seg">${[['l5', 'L5'], ['l10', 'L10'], ['l20', 'L20'], ['season', 'Temporada']].map(([k, l]) => `<button data-ptramo="${k}" class="${P.tramo === k ? 'on' : ''}">${l}</button>`).join('')}</div></div>
    <div class="ptools">${viewSeg}
      <div class="chips inline">${chip('ALL', 'Mejor de cada uno')}${statList.map((k) => chip(k, CHIP[k] || STATS[k].short)).join('')}</div>
    </div>
    <div class="ptools">${gameSel}
      <div class="seg">${(soccer ? POS_SOC : POS_NBA).map(([k, l]) => `<button data-ppos="${k}" class="${P.pos === k ? 'on' : ''}">${l}</button>`).join('')}</div>
      <button class="pill ${P.onlyValue ? 'onp' : ''}" data-ptoggle="onlyValue" title="EV ≥ 10 %, el modelo por encima del mercado sin margen y el historial a favor">Solo valor</button>
      <button class="pill ${P.noOdds ? 'onp' : ''}" data-ptoggle="noOdds" title="Jugadores sin cuota de la casa: solo la línea del modelo, sin valor medible">Sin cuota</button>
      <button class="pill ${P.favs ? 'onp' : ''}" data-ptoggle="favs">★ Favoritas</button>
    </div>`;
  if (!games.length) return head + `<div class="card empty">No hay partidos próximos en esta liga.</div>`;
  const status = pending ? `<p class="mut tiny">Cargando jugadores… (${total - pending}/${total || '…'})</p>` : '';
  const noBook = games.every((a) => propBook(a.ev) === null);
  if (!rows.length) return head + status + `<div class="card empty">${pending ? 'Cargando…' : P.favs ? 'Aún no tienes favoritas: toca ☆ en un jugador.' : noBook && !P.noOdds ? 'DraftKings todavía no publica cuotas de jugadores para estos partidos. Sin cuota no hay valor que medir (toca “Sin cuota” para ver las líneas del modelo).' : P.onlyValue ? 'Ninguna prop pasa la regla de valor ahora mismo (EV ≥ 10 %). Lo normal es que la mayoría no pase.' : 'Ninguna prop cumple estos filtros.'}</div>`;
  const nVal = rows.filter((r) => r.value).length;
  const row = (r) => {
    const lab = (CHIP[r.stat] || STATS[r.stat].short);
    // sin las dos caras el EV no es comprobable: no se muestra
    const evTxt = r.evv == null || r.mk == null ? '—' : signed((r.evv * 100).toFixed(1)).replace('.', ',') + ' %';
    const tag = r.value ? '<span class="chip okc">Valor · compara en 2 casas más</span>' : r.odd ? `<span class="chip warn">Revisar: el modelo se separa ${Math.round((r.pm - (r.mk ?? 1 / r.price)) * 100)} pp de la cuota</span>` : '';
    return `<div class="prow ${r.value ? 'val' : ''}">
      <button class="star ${r.fav ? 'on' : ''}" data-fav="${esc(r.p.id)}" title="Favorita">${r.fav ? '★' : '☆'}</button>
      <div class="ph sm">${face(r.ev.path, r.p, r.p.id)}</div>
      <div class="pinfo" data-openpl="${esc(r.ev.id)}|${r.side}|${esc(r.p.id)}|${r.stat}"><b>${esc(r.p.displayName)}</b><div class="mut tiny">${esc(r.abbr)} · ${esc(posEs(r.p))} · ${r.side === 'home' ? 'vs' : '@'} ${esc(r.oppAbbr)} · ${fmtTime(r.ev.commence_time)}</div></div>
      <div class="pline"><b class="${r.pick === 'over' ? 'acc' : ''}">${propTxt(0, r.pick, r.line)}</b> <span class="mut">${esc(lab)}</span><div class="mut tiny">proy. ${num1(r.pr.proj)} · ${{ l5: 'L5', l10: 'L10', l20: 'L20', season: 'Temp.' }[P.tramo]} ${r.hits}/${r.n}</div>${tag ? `<div>${tag}</div>` : ''}</div>
      <div class="pmet pm-model"><span class="mut tiny">Modelo</span><b class="${rateCls(r.pm)}">${pctEs(r.pm)}</b><span class="mut tiny">justa ${fmtOdd(1 / r.pm)}</span></div>
      <div class="pmet"><span class="mut tiny">DraftKings</span><b>${r.price ? fmtOdd(r.price) : '—'}</b><span class="mut tiny">${r.mk != null ? `mercado ${fmtOdd(1 / r.mk)}` : r.price ? 'solo “o más”' : 'sin cuota'}</span></div>
      <div class="pmet"><span class="mut tiny">EV</span><b class="${r.evv == null ? '' : r.value ? 'good' : r.evv < 0 ? 'bad' : ''}">${evTxt}</b></div>
      <button class="add ${propInSlip(r) ? 'in' : ''}" data-qadd="${esc(r.ev.id)}|${r.side}|${esc(r.p.id)}|${r.stat}|${r.line}|${r.pick}|${r.price || ''}">${propInSlip(r) ? '✓' : '+'}</button>
    </div>`;
  };
  const body = `<div class="card plist">${rows.slice(0, 120).map(row).join('')}</div>`;
  const oneSided = rows.some((r) => r.price) && !rows.some((r) => r.mk != null);
  const sum = rows.some((r) => r.price) ? `<p class="mut tiny" style="margin:0 2px 8px">${nVal ? `<b class="good">${nVal} con valor</b> según el modelo` : 'Ninguna pasa la regla de valor ahora mismo'} · ordenadas por EV.${oneSided ? ' DraftKings solo publica “N o más” en estos partidos: sin la cara “Menos” no se puede quitar el margen, así que aquí no hay valor comprobable; úsalo como referencia y compara en tus casas.' : ''}</p>` : '';
  return head + status + sum + body + `<p class="mut tiny">Método de valor: para cada jugador se miran las líneas que paga DraftKings (vía ESPN) y se queda una sola apuesta, la de mayor EV = prob. del modelo × cuota − 1. Solo se miran cuotas entre 1,40 y 4,00 con el modelo entre 30 % y 75 % (nada obvio ni casi imposible). Es <b>valor</b> si cumple: EV ≥ 10 % (margen por el error del modelo), la casa da Más y Menos (sin las dos caras no se puede quitar el margen), el modelo ve más que el mercado sin margen pero a no más de 10 pp (si se separa más, al modelo le falta algo, como un cambio de rol o de minutos: sale como “Revisar”) y el historial del tramo acierta al menos lo que implica la cuota. La proyección usa la temporada con más peso a lo reciente, local/visita, y lo que concede el rival frente a la media de la liga; los partidos contra rivales muy inferiores pesan la mitad. <b>Falta el 1.er indicador:</b> la página solo tiene una casa gratis; antes de apostar, comprueba la cuota en al menos 2 casas más. Toca un jugador para mover la línea.</p>`;
}
// Tarjeta de un partido con sus mercados de resultado (sin estadísticas de jugadores)
function gameMarketsCard(a) {
  const ev = a.ev, pr = ev.pred;
  const items = gameMarketList(a).filter((x) => !x.decided);
  const cands = items.filter((x) => x.p != null && x.p >= 0.5 && 1 / x.p >= 1.4);
  const star = cands.filter((x) => !x.spec.includes('~dc~')).sort((x, y) => y.p - x.p)[0];
  const rows = items.map((x) => {
    const added = getSlip().some((s) => s.id === x.id);
    return `<div class="gmrow ${x === star ? 'star1' : ''}"><div><span class="mut tiny">${esc(x.market)}</span><b>${x === star ? '★ ' : ''}${esc(x.label)}</b></div>
      <div class="pmet"><span class="mut tiny">Modelo</span><b class="${rateCls(x.p)}">${pctEs(x.p)}</b></div>
      <div class="pmet"><span class="mut tiny">Cuota justa</span><b>${x.p ? fmtOdd(1 / x.p) : '–'}</b></div>
      <div class="pmet"><span class="mut tiny">Casa</span><b>${x.price ? fmtOdd(x.price) : '–'}</b></div>
      <button class="add ${added ? 'in' : ''}" data-gadd="${esc(x.spec)}">${added ? '✓' : '+'}</button></div>`;
  }).join('');
  return `<div class="card plist"><h4 class="click" data-open="${esc(ev.id)}">${esc(matchName(ev, true))} · ${fmtTime(ev.commence_time)} ›</h4>${pr ? rows : '<p class="mut tiny">Modelo calculándose…</p>'}</div>`;
}
const propId = (evId, pid, stat, pick, line) => `${evId}|prop|${pid}|${stat}|${pick}|${line}`;
const propInSlip = (r) => getSlip().some((x) => x.id === propId(r.ev.id, r.p.id, r.stat, r.pick, r.line));
function quickAddProp(spec) {
  const [evId, side, pid, stat, lineS, pick, priceS] = spec.split('|'), line = +lineS, bookPrice = +priceS || null;
  const a = S.analysis.find((x) => String(x.ev.id) === evId); if (!a) return;
  const ev = a.ev, oppId = side === 'home' ? ev.away_id : ev.home_id, teamId = side === 'home' ? ev.home_id : ev.away_id;
  const g = playerGames(ev.path, pid); if (!g) return;
  const p = rosterList(peek('roster', teamId)).find((x) => String(x.id) === pid);
  const pr = projectPlayer(g, stat, oppId, side === 'home', defTable(ev.path));
  const pb = probOver(pr, line), pm = pick === 'over' ? pb.over : pb.under;
  const id = propId(evId, pid, stat, pick, line);
  let s = getSlip();
  if (s.some((x) => x.id === id)) s = s.filter((x) => x.id !== id);
  else s.push({ id, game: matchName(ev, true), time: ev.commence_time, market: 'Jugador · ' + STATS[stat].label,
    pick: `${p?.displayName || 'Jugador'} ${propTxt(0, pick, line)} ${STATS[stat].label.toLowerCase()}`,
    price: bookPrice, book: bookPrice ? 'DraftKings' : '', pModel: pm, path: ev.path, eventId: ev.id, pid, pname: p?.displayName, stat, line, side: pick, proj: pr.proj,
    avgMin: ev.path.startsWith('soccer') ? null : mean(g.slice(-10).map((x) => x.min)) });
  setSlip(s); render();
}

// ---------- Mercados de partido con línea ajustable (hándicap, goles, córners, 1.er tiempo, estadísticas) ----------
const isSoccerEv = (ev) => !!ev.path?.startsWith('soccer');
// Reparte un hándicap/total asiático de cuarto (x,25 / x,75) en dos medias apuestas
const halves = (L) => (Math.abs(L * 4) % 2 === 1 ? [L - 0.25, L + 0.25] : [L]);
// f(h, a, L) > 0 gana, = 0 devuelve, < 0 pierde. Devuelve prob. de ganar, de devolución y la prob. "efectiva" (la que da la cuota justa)
function evalLine(dist, f, L) {
  const hs = halves(L); let W = 0, Lo = 0, Pu = 0;
  for (const l of hs) for (const [k, p] of Object.entries(dist)) {
    const [h, a] = k.split('-').map(Number), v = f(h, a, l);
    if (v > 1e-9) W += p / hs.length; else if (v < -1e-9) Lo += p / hs.length; else Pu += p / hs.length;
  }
  return { win: W, push: Pu, lose: Lo, p: W + Lo > 0 ? W / (W + Lo) : null };
}
function poisPmf(l, max = 10) { const out = []; let p = Math.exp(-l); for (let k = 0; k <= max; k++) { out.push(p); p *= l / (k + 1); } return out; }
function poisDist(lh, la, sh = 0, sa = 0) {
  const H = poisPmf(lh), A = poisPmf(la), d = {};
  H.forEach((ph, i) => A.forEach((pa, j) => { d[`${i + sh}-${j + sa}`] = ph * pa; }));
  return d;
}
const liveMinute = (ev) => (ev.state === 'in' ? parseInt(ev.clock) || 0 : 0);
// Primer tiempo: ≈45 % de los goles esperados se marcan antes del descanso
function htDist(ev) {
  const pr = ev.pred; if (!pr?.xgHome) return null;
  if (ev.state === 'post' || (ev.state === 'in' && liveMinute(ev) >= 45)) return null;
  const rem = ev.state === 'in' ? Math.max(0, (45 - liveMinute(ev)) / 45) : 1;
  const sh = ev.state === 'in' ? +ev.score?.[1] || 0 : 0, sa = ev.state === 'in' ? +ev.score?.[0] || 0 : 0;
  return poisDist(pr.xgHome * 0.45 * rem, pr.xgAway * 0.45 * rem, sh, sa);
}
// Estadísticas de equipo de ESPN (por partido) que se usan para apostar
const TSTAT = {
  wonCorners: { label: 'Córners', short: 'córners', market: true },
  yellowCards: { label: 'Tarjetas amarillas', short: 'amarillas', market: true },
  shotsOnTarget: { label: 'Tiros a puerta', short: 'tiros a puerta', market: true },
  totalShots: { label: 'Tiros', short: 'tiros', market: true },
  foulsCommitted: { label: 'Faltas', short: 'faltas', market: true },
  offsides: { label: 'Fueras de juego', short: 'offsides', market: true },
  saves: { label: 'Atajadas', short: 'atajadas' },
  possessionPct: { label: 'Posesión %', short: '% posesión' },
  totalPasses: { label: 'Pases', short: 'pases' },
  accuratePasses: { label: 'Pases precisos', short: 'pases precisos' },
  totalTackles: { label: 'Entradas (tackles)', short: 'entradas' },
  totalCrosses: { label: 'Centros', short: 'centros' },
  interceptions: { label: 'Intercepciones', short: 'intercepciones' },
};
const sumUrl = (path, id) => `${espnBase(path)}/summary?event=${id}`;
const teamStatsOf = (sum, teamId) => {
  const t = sum?.boxscore?.teams || [], me = t.find((x) => String(x.team?.id) === String(teamId)), op = t.find((x) => x !== me);
  const m = (x) => Object.fromEntries((x?.statistics || []).map((s) => [s.name, parseFloat(s.displayValue)]).filter(([, v]) => isFinite(v)));
  return me && op && (me.statistics || []).length ? { me: m(me), op: m(op) } : null;
};
// Promedios a favor y en contra en sus últimos N partidos de liga
function teamStatAvgs(path, teamId, n = 8) {
  const games = teamGames(path, teamId); if (!games) return games;
  const last = games.slice(-n); let loading = 0;
  const rows = [];
  for (const g of last) { const s = need('sum', g.id, sumUrl(path, g.id)); if (s === undefined) { loading++; continue; } const t = teamStatsOf(s, teamId); if (t) rows.push(t); }
  const avg = (k, w) => { const v = rows.map((r) => r[w][k]).filter((x) => x != null); return v.length ? mean(v) : null; };
  const fr = {}, ag = {};
  for (const k of Object.keys(TSTAT)) { fr[k] = avg(k, 'me'); ag[k] = avg(k, 'op'); }
  return { n: rows.length, total: last.length, loading, for: fr, against: ag };
}
// Esperado en ESTE partido: media entre lo que hace el equipo y lo que concede el rival
function statModel(ev) {
  const H = teamStatAvgs(ev.path, ev.home_id), A = teamStatAvgs(ev.path, ev.away_id);
  if (!H || !A) return H === null || A === null ? null : undefined;
  const ex = (k, side) => { const [m, o] = side === 'home' ? [H, A] : [A, H]; const x = [m.for[k], o.against[k]].filter((v) => v != null); return x.length ? mean(x) : null; };
  return { H, A, ex, loading: H.loading + A.loading };
}
function statLambda(sm, sname, team) {
  const h = sm.ex(sname, 'home'), a = sm.ex(sname, 'away');
  return team === 'home' ? h : team === 'away' ? a : h != null && a != null ? h + a : null;
}
// Probabilidad del modelo para cualquier selección de partido
function gameProb(ev, mk, sel, point, sname, team) {
  const pr = ev.pred; if (!pr) return null;
  if (mk === 'adv') return advProb(ev, sel);
  if (mk === 'advm') return advDist(ev)?.[sel]?.[sname] ?? null;
  if (mk === 'h2h') return sel === 'home' ? pr.pHome : sel === 'away' ? pr.pAway : pr.pDraw;
  if (mk === 'dc') return pr.pDraw == null ? null : sel === '1x' ? pr.pHome + pr.pDraw : sel === 'x2' ? pr.pAway + pr.pDraw : pr.pHome + pr.pAway;
  if (isSoccerEv(ev)) {
    const dist = pr.dist;
    if (mk === 'spreads' && dist) return evalLine(dist, (h, a, l) => (sel === 'home' ? h - a : a - h) + l, point).p;
    if (mk === 'totals' && dist) return evalLine(dist, (h, a, l) => (sel === 'over' ? h + a - l : l - h - a), point).p;
    if (mk === 'btts') return sel === 'yes' ? pr.pBTTS : 1 - pr.pBTTS;
    // goles de un solo equipo: x = goles de ese equipo en cada marcador
    const oneTeam = (d) => evalLine(d, (h, a, l) => { const x = team === 'home' ? h : a; return sel === 'over' ? x - l : l - x; }, point).p;
    if (mk === 'teamtotals' && dist) return oneTeam(dist);
    if (mk === 'htteam') { const d = htDist(ev); return d ? oneTeam(d) : null; }
    if (mk === 'ht1x2' || mk === 'httotals') {
      const d = htDist(ev); if (!d) return null;
      if (mk === 'httotals') return evalLine(d, (h, a, l) => (sel === 'over' ? h + a - l : l - h - a), point).p;
      let s = 0; for (const [k, p] of Object.entries(d)) { const [h, a] = k.split('-').map(Number); if (sel === 'home' ? h > a : sel === 'away' ? a > h : h === a) s += p; } return s;
    }
    if (mk === 'stat') {
      const sm = statModel(ev); if (!sm) return null;
      const lam = statLambda(sm, sname, team); if (lam == null) return null;
      const k = Math.floor(point), pAtMost = poissonCdf(k, lam), pPush = Number.isInteger(point) ? poisPmf(lam, k)[k] : 0;
      const over = 1 - pAtMost, under = pAtMost - pPush;
      return (sel === 'over' ? over : under) / (over + under);
    }
    return null;
  }
  if (Q_MK.includes(mk)) return quarterProb(ev, mk, sel, point, sname, team);
  const sd = pr.sd || 13;
  // Normal con puntos enteros: en línea entera puede haber devolución, y la probabilidad es la de cobrar si no la hay
  const cut = (mu, s, line) => { const e = Number.isInteger(line) ? 0.5 : 0, o = 1 - normCdf((line + e - mu) / s), u = normCdf((line - e - mu) / s); return o / (o + u); };
  if (mk === 'spreads' && pr.margin != null) return sel === 'home' ? cut(pr.margin, sd, -point) : 1 - cut(pr.margin, sd, point);
  // total y puntos de un equipo con cualquier línea: Normal alrededor de lo esperado
  const tsd = pr.totalSD || sd;
  if (mk === 'totals' && pr.total != null) { const o = cut(pr.total, tsd, point); return sel === 'over' ? o : 1 - o; }
  if (mk === 'teamtotals' && pr.total != null && pr.margin != null) {
    const mu = (pr.total + (team === 'home' ? pr.margin : -pr.margin)) / 2, s2 = Math.sqrt(tsd * tsd + sd * sd) / 2;
    const o = cut(mu, s2, point); return sel === 'over' ? o : 1 - o;
  }
  return null;
}
function bookPrice(ev, mk, sel, point) {
  const L = ev.lines || {};
  if (mk === 'h2h') return sel === 'home' ? L.mlHome : sel === 'away' ? L.mlAway : L.mlDraw;
  if (mk === 'spreads' && L.spreadHome != null) { if (sel === 'home' && point === L.spreadHome) return L.spreadHomePrice; if (sel === 'away' && point === -L.spreadHome) return L.spreadAwayPrice; }
  if (mk === 'totals' && point === L.total) return sel === 'over' ? L.overPrice : L.underPrice;
  return null;
}
// ---------- Doble oportunidad: 1X (local o empate), 1o2 (gana cualquiera), X2 (visita o empate); 1 = local ----------
const DC_SEL = ['1x', '12', 'x2'];
const DC_NAME = { '1x': '1X', 12: '1o2', x2: 'X2' };
const dcLabel = (ev, s) => `${DC_NAME[s]} · ${s === '1x' ? `gana ${ev.home_abbr} o empate` : s === 'x2' ? `gana ${ev.away_abbr} o empate` : 'gana cualquiera (sin empate)'}`;
// Cuota equivalente repartiendo la apuesta entre las dos opciones del 1X2 de la casa (no es la cuota de doble oportunidad publicada)
function dcEquiv(ev, s) {
  const L = ev.lines || {}, [a, b] = s === '1x' ? [L.mlHome, L.mlDraw] : s === 'x2' ? [L.mlAway, L.mlDraw] : [L.mlHome, L.mlAway];
  return a > 1 && b > 1 ? 1 / (1 / a + 1 / b) : null;
}
function dcCard(ev) {
  if (!isSoccerEv(ev) || ev.pred?.pDraw == null) return '';
  const cards = DC_SEL.map((s) => {
    const x = gItem(ev, 'dc', s), eq = dcEquiv(ev, s), added = inSlipSpec(x.spec), [code, txt] = x.label.split(' · ');
    return `<div class="card dcc"><div class="dch"><b>${code}</b><span class="mut tiny">${esc(txt)}</span></div>
      ${x.decided ? `<b class="${x.decided === 'won' ? 'good' : 'bad'}">${x.decided === 'won' ? 'Prácticamente cumplida' : 'Prácticamente perdida'}</b>`
    : `<b class="dcp ${rateCls(x.p)}">${pctEs(x.p)}</b><div class="tiny mut">Cuota justa <b>${fmtOdd(1 / x.p)}</b></div><div class="tiny mut">${eq ? `Equivale en la casa <b>${fmtOdd(eq)}</b>` : 'Sin cuota de la casa'}</div>
      <button class="add ${added ? 'in' : ''}" data-gadd="${esc(x.spec)}">${added ? '✓ Boleto' : '+ Boleto'}</button>`}</div>`;
  }).join('');
  return `<div class="sec"><h4>DOBLE OPORTUNIDAD${isKO(ev) ? ' · 90 MINUTOS' : ''}</h4><span class="mut tiny">cubre dos de los tres resultados</span></div>
    <div class="dcg">${cards}</div>
    <p class="mut tiny" style="margin:6px 2px 0">1 = ${esc(ev.home_abbr)} (local), X = empate, 2 = ${esc(ev.away_abbr)} (visita). “Equivale en la casa” se calcula con sus cuotas de 1, X y 2; la de doble oportunidad que publique puede variar. Hay valor solo si te pagan más que la cuota justa.</p>`;
}
function legLabel(ev, mk, sel, point, sname, team) {
  const soc = isSoccerEv(ev), ab = (s) => (s === 'home' ? ev.home_abbr : ev.away_abbr), tm = (s) => (s === 'home' ? ev.home_team : s === 'away' ? ev.away_team : 'Empate');
  const ou = sel === 'over' ? 'Más' : 'Menos';
  if (mk === 'h2h') return tm(sel);
  if (mk === 'dc') return dcLabel(ev, sel);
  if (mk === 'adv') return `${isTitle(ev) ? 'Campeón' : 'Clasifica'}: ${tm(sel)}`;
  if (mk === 'advm') return `${tm(sel)} ${isTitle(ev) ? 'campeón' : 'clasifica'} ${ADV_M[sname]}`;
  if (mk === 'q1x2') return `${Q_LAB[sname]}: ${sel === 'draw' ? 'empate' : 'gana ' + ab(sel)}`;
  if (mk === 'qtot') return `${Q_LAB[sname]}: ${ou} de ${fmtL(point)} puntos${team === 'all' ? '' : ' de ' + ab(team)}`;
  if (mk === 'race') return `${Q_LAB[sname]}: ${sel === 'none' ? 'ninguno llega a' : ab(sel) + ' llega primero a'} ${point}`;
  if (mk === 'spreads') return `${ab(sel)} ${signed(point)}`;
  if (mk === 'totals') return `${ou} de ${fmtL(point)} ${soc ? 'goles' : 'puntos'}`;
  if (mk === 'btts') return `Ambos marcan: ${sel === 'yes' ? 'Sí' : 'No'}`;
  if (mk === 'ht1x2') return `1.er tiempo: ${tm(sel)}`;
  if (mk === 'httotals') return `1.er tiempo: ${ou} de ${fmtL(point)} goles`;
  if (mk === 'teamtotals') return `${ou} de ${fmtL(point)} ${soc ? 'goles' : 'puntos'} de ${ab(team)}`;
  if (mk === 'htteam') return `1.er tiempo: ${ou} de ${fmtL(point)} goles de ${ab(team)}`;
  if (mk === 'stat') return `${ou} de ${fmtL(point)} ${TSTAT[sname].short}${team !== 'all' ? ' de ' + ab(team) : ' (total)'}`;
  return '';
}
const MK_NAME = { h2h: 'Ganador', dc: 'Doble oportunidad', spreads: 'Hándicap', totals: 'Total', btts: 'Ambos marcan', ht1x2: '1.er tiempo', httotals: 'Goles 1.er tiempo', teamtotals: 'Goles de un equipo', htteam: 'Goles de un equipo 1.er tiempo', stat: 'Estadísticas', q1x2: 'Ganador del cuarto', qtot: 'Puntos del cuarto', race: 'Carrera a X puntos', adv: 'Clasifica (con prórroga y penales)', advm: 'Método de clasificación' };
const mkName = (ev, mk) => ((mk === 'h2h' || mk === 'dc') && isKO(ev) ? MK_NAME[mk] + ' (90 min)' : mk === 'teamtotals' && !isSoccerEv(ev) ? 'Puntos de un equipo' : MK_NAME[mk]);
const gSpec = (ev, mk, sel, point = '', sname = '', team = '') => [ev.id, mk, sel, point, sname, team].join('~');
const gId = (spec) => 'g|' + spec;
function specParts(spec) {
  const [evId, mk, sel, pointS, sname, team] = spec.split('~');
  return { evId, mk, sel, point: pointS === '' ? null : +pointS, sname, team };
}
function addGameLeg(spec) {
  const { evId, mk, sel, point, sname, team } = specParts(spec);
  const a0 = S.analysis.find((x) => String(x.ev.id) === evId); if (!a0) return;
  const a = preView(a0), ev = a.ev, id = gId(spec); // misma probabilidad que se ve en la página del partido
  let s = getSlip();
  if (s.some((x) => x.id === id)) s = s.filter((x) => x.id !== id);
  else {
    const price = bookPrice(ev, mk, sel, point);
    s.push({ id, game: matchName(ev, true), time: ev.commence_time, market: mk === 'stat' ? TSTAT[sname].label : mkName(ev, mk), pick: legLabel(ev, mk, sel, point, sname, team),
      price: price || null, book: price ? ev.provider || 'Casa' : '', pModel: gameProb(ev, mk, sel, point, sname, team),
      path: ev.path, eventId: ev.id, mk, sel, point, sname, team, homeName: ev.home_team });
  }
  setSlip(s); render();
}
const inSlipSpec = (spec) => getSlip().some((x) => x.id === gId(spec));
function gItem(ev, mk, sel, point, sname, team) {
  const spec = gSpec(ev, mk, sel, point ?? '', sname || '', team || '');
  // En vivo un mercado puede quedar ya resuelto (p. ej. "ambos marcan" con 5-5): no es apostable y no se muestra como 100 %
  let p = gameProb(ev, mk, sel, point, sname, team), decided = null;
  if (p != null && ev.state === 'in' && (p > 0.995 || p < 0.005)) decided = p > 0.5 ? 'won' : 'lost';
  if (p != null) p = Math.min(0.99, Math.max(0.01, p));
  return { market: mk === 'stat' ? TSTAT[sname].label : mkName(ev, mk), label: legLabel(ev, mk, sel, point, sname, team), p, decided, price: bookPrice(ev, mk, sel, point), spec, id: gId(spec) };
}
// Lista de mercados de resultado para la vista "Partidos" de Props
function gameMarketList(a) {
  const ev = a.ev, pr = ev.pred, L = ev.lines || {}; if (!pr) return [];
  const it = [];
  const [s1, s2] = ord(ev, 'away', 'home');
  it.push(gItem(ev, 'h2h', s1)); if (isSoccerEv(ev)) it.push(gItem(ev, 'h2h', 'draw')); it.push(gItem(ev, 'h2h', s2));
  if (isSoccerEv(ev)) {
    it.push(...DC_SEL.map((s) => gItem(ev, 'dc', s)));
    const sp = L.spreadHome ?? pr.ah?.line ?? -0.5;
    it.push(gItem(ev, 'spreads', 'home', sp), gItem(ev, 'spreads', 'away', -sp));
    const t = L.total ?? 2.5;
    it.push(gItem(ev, 'totals', 'over', t), gItem(ev, 'totals', 'under', t));
    if (t !== 1.5) it.push(gItem(ev, 'totals', 'over', 1.5));
    if (t !== 3.5) it.push(gItem(ev, 'totals', 'under', 3.5));
    it.push(gItem(ev, 'btts', 'yes'), gItem(ev, 'btts', 'no'));
    if (isKO(ev) && advProb(ev, 'home') != null) it.push(gItem(ev, 'adv', 'home'), gItem(ev, 'adv', 'away'));
  } else {
    if (L.spreadHome != null) it.push(gItem(ev, 'spreads', s1, s1 === 'home' ? L.spreadHome : -L.spreadHome), gItem(ev, 'spreads', s2, s2 === 'home' ? L.spreadHome : -L.spreadHome));
    if (L.total != null) it.push(gItem(ev, 'totals', 'over', L.total), gItem(ev, 'totals', 'under', L.total));
  }
  return it;
}
// Fila de mercado: probabilidad del modelo, cuota justa, cuota de la casa y botón al boleto
function mrow(x, lab) {
  const added = inSlipSpec(x.spec);
  if (x.decided) return `<div class="mrow"><span class="ml">${esc(lab || x.label)}</span><b class="${x.decided === 'won' ? 'good' : 'bad'}">${x.decided === 'won' ? 'Ya se cumplió' : 'Ya no puede salir'}</b><span class="mut tiny">mercado cerrado</span><span></span></div>`;
  return `<div class="mrow"><span class="ml">${esc(lab || x.label)}</span><b class="${rateCls(x.p)}">${pctEs(x.p)}</b><span class="mut tiny">justa <b>${x.p ? fmtOdd(1 / x.p) : '–'}</b>${x.price ? ` · casa <b>${fmtOdd(x.price)}</b>` : ''}</span><button class="add ${added ? 'in' : ''}" data-gadd="${esc(x.spec)}">${added ? '✓' : '+'}</button></div>`;
}
const mstate = () => (S.detail.m ||= {});
const stepper = (key, val, txt, step) => `<div class="stepper sm"><button data-mstep="${key}|${-step}">−</button><b>${txt ?? fmtL(val)}</b><button data-mstep="${key}|${step}">+</button></div>`;

// Fútbol · Partido: hándicap y goles con línea ajustable, córners y acceso al 1.er tiempo
function soccerMarketsSection(a) {
  const ev = a.ev, pr = ev.pred, L = ev.lines || {}, M = mstate();
  if (!pr?.dist) return '';
  M.ahSide ||= 'home';
  M.ah ??= L.spreadHome ?? pr.ah?.line ?? -0.5;
  M.goals ??= L.total ?? 2.5;
  const ahLine = M.ahSide === 'home' ? M.ah : -M.ah;
  const ahE = evalLine(pr.dist, (h, a2, l) => (M.ahSide === 'home' ? h - a2 : a2 - h) + l, ahLine);
  const ahItem = gItem(ev, 'spreads', M.ahSide, ahLine);
  const sideBtn = (s) => `<button data-mset="ahSide|${s}" class="${M.ahSide === s ? 'on' : ''}">${esc(s === 'home' ? ev.home_abbr : ev.away_abbr)}</button>`;
  const hand = `<div class="card mk2"><div class="mkh"><span class="mut">Hándicap asiático</span><div class="seg sm">${ord(ev, sideBtn('away'), sideBtn('home')).join('')}</div></div>
    ${stepper('ah', M.ah, `${esc(M.ahSide === 'home' ? ev.home_abbr : ev.away_abbr)} ${signed(ahLine)}`, M.ahSide === 'home' ? 0.25 : -0.25)}
    <div class="mkn"><div><span>Gana</span><b class="${rateCls(ahE.win)}">${pctEs(ahE.win)}</b></div><div><span>Devuelve</span><b>${pctEs(ahE.push)}</b></div><div><span>Cuota justa</span><b class="acc">${ahE.p ? fmtOdd(1 / ahE.p) : '–'}</b></div><div><span>Casa</span><b>${ahItem.price ? fmtOdd(ahItem.price) : '–'}</b></div></div>
    <button class="btn ${inSlipSpec(ahItem.spec) ? 'ghost' : 'google'} sm" data-gadd="${esc(ahItem.spec)}">${inSlipSpec(ahItem.spec) ? '✓ En boleto' : '+ Boleto'}</button></div>`;
  // Ganador del 1.er tiempo (siempre visible, con su probabilidad y botón al boleto)
  const hd = htDist(ev);
  const order = ord(ev, 'away', 'home');
  const ht = `<div class="card mk2"><div class="mkh"><span class="mut">Ganador del 1.er tiempo</span><span class="mut tiny">xG 1T ${num1((pr.xgHome + pr.xgAway) * 0.45)}</span></div>
    ${hd ? [order[0], 'draw', order[1]].map((s) => mrow(gItem(ev, 'ht1x2', s), s === 'draw' ? 'Empate al descanso' : `Gana ${s === 'home' ? ev.home_abbr : ev.away_abbr} al descanso`)).join('') : '<p class="mut tiny">El primer tiempo ya terminó.</p>'}
    <button class="linkbtn" data-dtab="stats">Goles, córners y más estadísticas ›</button></div>`;
  return `<div class="sec"><h4>HÁNDICAP Y 1.ER TIEMPO</h4><span class="mut tiny">mueve la línea con − / +</span></div>
    <div class="mks2">${hand}${ht}</div>
    <p class="mut tiny">Salen de la distribución de marcadores del modelo (50.000 simulaciones). En líneas de cuarto (−0,25, −0,75…) la mitad va a cada línea. Al descanso se asume ≈45 % de los goles esperados. Cuota casa solo si coincide con la línea de ${esc(ev.provider || 'la casa')}.</p>`;
}

// Fútbol · Estadísticas: tarjeta de goles (total, ambos marcan y 1.er tiempo)
function goalsCard(ev) {
  const pr = ev.pred, L = ev.lines || {}, M = mstate();
  if (!pr?.dist) return `<div class="card"><h4>GOLES</h4><p class="mut tiny">${S.modelStatus && !S.modelStatus.includes('N/D') ? 'Calculando el modelo…' : 'Modelo no disponible para este partido.'}</p></div>`;
  M.goals ??= L.total ?? 2.5;
  M.htGoals ??= 0.5;
  const hd = htDist(ev);
  const order = ord(ev, 'away', 'home');
  const abbr = (s) => (s === 'home' ? ev.home_abbr : ev.away_abbr);
  // Goles de un solo equipo (partido completo y 1.er tiempo), cada uno con su línea
  const teamRows = (mk, s, key, def, step, xg) => {
    M[key] ??= def;
    return `<div class="strow"><div class="sthead"><b>${mk === 'htteam' ? '1.er tiempo · ' : ''}Goles de ${esc(abbr(s))}</b><span class="mut tiny">esperados ${num1(xg)}</span>${stepper(key, M[key], null, step)}</div>
      ${mrow(gItem(ev, mk, 'over', M[key], '', s), 'Más de ' + fmtL(M[key]))}${mrow(gItem(ev, mk, 'under', M[key], '', s), 'Menos de ' + fmtL(M[key]))}</div>`;
  };
  const xgOf = (s) => (s === 'home' ? pr.xgHome : pr.xgAway);
  const teamFull = order.map((s) => teamRows('teamtotals', s, 'tg_' + s, Math.floor(xgOf(s)) + 0.5, 0.5, xgOf(s))).join('');
  const teamHt = hd ? order.map((s) => teamRows('htteam', s, 'ht_' + s, 0.5, 1, xgOf(s) * 0.45)).join('') : '';
  return `<div class="card"><h4>GOLES</h4>
    <div class="cbig">${order.map((s) => `<div><span class="mut">${esc(s === 'home' ? ev.home_abbr : ev.away_abbr)}</span><b>${num1(s === 'home' ? pr.xgHome : pr.xgAway)}</b></div>`).join(`<div><span class="mut">Total</span><b class="acc">${num1(pr.xgHome + pr.xgAway)}</b></div>`)}</div>
    <div class="strow"><div class="sthead"><b>Partido</b><span class="mut tiny">goles esperados ${num1(pr.xgHome + pr.xgAway)}</span>${stepper('goals', M.goals, null, 0.5)}</div>
      ${mrow(gItem(ev, 'totals', 'over', M.goals), 'Más de ' + fmtL(M.goals))}${mrow(gItem(ev, 'totals', 'under', M.goals), 'Menos de ' + fmtL(M.goals))}</div>
    ${teamFull}
    <div class="strow"><div class="sthead"><b>Ambos marcan</b></div>${mrow(gItem(ev, 'btts', 'yes'), 'Sí')}${mrow(gItem(ev, 'btts', 'no'), 'No')}</div>
    ${hd ? `<div class="strow"><div class="sthead"><b>1.er tiempo</b><span class="mut tiny">esperados ${num1((pr.xgHome + pr.xgAway) * 0.45)}</span>${stepper('htGoals', M.htGoals, null, 1)}</div>
      ${mrow(gItem(ev, 'httotals', 'over', M.htGoals), 'Más de ' + fmtL(M.htGoals))}${mrow(gItem(ev, 'httotals', 'under', M.htGoals), 'Menos de ' + fmtL(M.htGoals))}</div>${teamHt}` : ''}</div>`;
}
// Fútbol · pestaña Estadísticas: córners primero y luego el resto de mercados de estadísticas
// Estadísticas reales del partido (en vivo o finalizado), equipo contra equipo
const MSTATS = [['possessionPct', 'Posesión', '%'], ['totalShots', 'Tiros'], ['shotsOnTarget', 'Tiros a puerta'], ['blockedShots', 'Tiros bloqueados'],
  ['wonCorners', 'Córners'], ['offsides', 'Fueras de juego'], ['foulsCommitted', 'Faltas'], ['yellowCards', 'Amarillas'], ['redCards', 'Rojas'],
  ['saves', 'Atajadas'], ['totalPasses', 'Pases'], ['passPct', 'Precisión de pase', 'x100'], ['totalCrosses', 'Centros'],
  ['totalTackles', 'Entradas'], ['interceptions', 'Intercepciones'], ['totalClearance', 'Despejes']];
function matchStatsCard(ev) {
  if (ev.state === 'pre') return '';
  const sum = liveSum({ eventId: ev.id, path: ev.path });
  const head = `<div class="ihead"><h4>ESTADÍSTICAS DEL PARTIDO</h4>${ev.state === 'in' ? `<span class="tag live">EN VIVO · ${esc(liveClock(ev))}</span>` : '<span class="mut tiny">Final</span>'}</div>`;
  if (!sum) return `<div class="card">${head}<p class="mut tiny">Cargando estadísticas…</p></div>`;
  const teams = sum.boxscore?.teams || [];
  const of = (s) => { const t = teams.find((x) => String(x.team?.id) === String(s === 'home' ? ev.home_id : ev.away_id)); return Object.fromEntries((t?.statistics || []).map((x) => [x.name, parseFloat(x.displayValue)])); };
  const H = of('home'), A = of('away'), [s1, s2] = ord(ev, 'away', 'home'), V = { home: H, away: A };
  const rows = MSTATS.filter(([k]) => isFinite(H[k]) && isFinite(A[k])).map(([k, lab, u]) => {
    const a = V[s1][k], b = V[s2][k], tot = a + b, f = (v) => (u === 'x100' ? Math.round(v * 100) + ' %' : u === '%' ? Math.round(v) + ' %' : String(Math.round(v * 10) / 10).replace('.', ','));
    const wa = tot ? (a / tot) * 100 : 0, wb = tot ? (b / tot) * 100 : 0;
    return `<div class="msr"><div class="msv"><b class="${a > b ? 'acc' : ''}">${f(a)}</b><span>${esc(lab)}</span><b class="${b > a ? 'acc' : ''}">${f(b)}</b></div>
      <div class="msb"><span><i style="width:${wa}%" class="${a > b ? 'on' : ''}"></i></span><span><i style="width:${wb}%" class="${b > a ? 'on' : ''}"></i></span></div></div>`;
  }).join('');
  const lab = (s) => `<span class="msteam">${logoImg(teamLogo(ev, s))}${esc(s === 'home' ? ev.home_abbr : ev.away_abbr)}</span>`;
  return `<div class="card">${head}${rows ? `<div class="msteams">${lab(s1)}${lab(s2)}</div>${rows}` : '<p class="mut tiny">ESPN aún no publica estadísticas de este partido.</p>'}
    <p class="mut tiny">Datos de ESPN${ev.state === 'in' ? ', se actualizan cada 10 s' : ''}.</p></div>`;
}
// ---------- NBA/NFL dentro del partido: ventaja minuto a minuto, cuartos y mejor jugador de cada equipo ----------
const hexLum = (h) => (h && /^[0-9a-f]{6}$/i.test(h) ? [0, 2, 4].reduce((s, i) => s + parseInt(h.slice(i, i + 2), 16), 0) : 0);
const teamCol = (t, alt) => { const c = [t?.color, t?.alternateColor].find((x) => hexLum(x) > 150); return c ? '#' + c : alt; };
// Pago anticipado: ventaja que lo activa (NBA +20, NFL +17)
const isFootEv = (ev) => !!ev.path?.startsWith('football');
const earlyOf = (ev) => (isFootEv(ev) ? 17 : 20);
// Duración: NBA cuartos de 12 y prórrogas de 5 · NFL cuartos de 15 y prórroga de 10
const perLen = (ev) => (isFootEv(ev) ? [15, 10] : [12, 5]);
function gameT(ev, period, clock) {
  const [q, ot] = perLen(ev), s = String(clock || '0');
  const left = s.includes(':') ? +s.split(':')[0] + (+s.split(':')[1] || 0) / 60 : (parseFloat(s) || 0) / 60;
  return period <= 4 ? (period - 1) * q + (q - left) : 4 * q + (period - 5) * ot + (ot - left);
}
const gameEnd = (ev, per) => { const [q, ot] = perLen(ev); return per <= 4 ? 4 * q : 4 * q + (per - 4) * ot; };
// minuto de juego → "C3 5:23"
function gameClock(ev, t) {
  const [q, ot] = perLen(ev), reg = t < 4 * q, per = reg ? Math.min(4, Math.floor(t / q) + 1) : 5 + Math.floor((t - 4 * q) / ot);
  const left = reg ? per * q - t : 4 * q + (per - 4) * ot - t, s = Math.round(left * 60);
  return `${per <= 4 ? 'C' + per : 'P' + (per - 4)} ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
// Jugada a jugada: NBA en sum.plays; NFL dentro de cada serie ofensiva (drives)
const playsOf = (sum) => sum.plays || [...(sum.drives?.previous || []), ...(sum.drives?.current ? [sum.drives.current] : [])].flatMap((d) => d.plays || []);
// Gráfica: marcador (ventaja) o probabilidad de ganar de ESPN. Arriba = equipo de arriba
function leadChart(sum, ev, sTop, cols, mode) {
  const st = sum.header?.competitions?.[0]?.status || {}, plays = playsOf(sum);
  const tOf = (p) => gameT(ev, p.period?.number || 1, p.clock?.displayValue);
  const per = perOf(sum) || 4, done = st.type?.state === 'post';
  const tNow = done ? gameEnd(ev, per) : gameT(ev, per, clockOf(sum));
  const pts = [[0, 0]];
  if (mode === 'wp') {
    const at = new Map(plays.map((p) => [String(p.id), tOf(p)]));
    for (const w of sum.winprobability || []) {
      const t = at.get(String(w.playId)); if (t == null) continue;
      const h = +w.homeWinPercentage, v = Math.round(((sTop === 'home' ? h : 1 - h) - 0.5) * 200) / 2; // −50…+50
      pts.push([t, v]);
    }
    if (pts.length < 3) return '';
  } else {
    for (const p of plays) {
      if (p.homeScore == null || p.awayScore == null) continue;
      const d = sTop === 'home' ? p.homeScore - p.awayScore : p.awayScore - p.homeScore;
      if (d !== pts[pts.length - 1][1]) pts.push([tOf(p), d]);
    }
    if (pts.length < 2) return '';
  }
  pts.sort((a, b) => a[0] - b[0]);
  pts.push([tNow, pts[pts.length - 1][1]]);
  const EARLY = earlyOf(ev), [q, ot] = perLen(ev);
  const tMax = Math.max(4 * q, tNow), m = mode === 'wp' ? 50 : Math.max(5, Math.ceil(Math.max(...pts.map((p) => Math.abs(p[1]))) / 5) * 5);
  const W = 640, Hh = 170, x = (t) => (t / tMax) * W, y = (v) => Hh / 2 - (v / m) * (Hh / 2 - 4);
  // el marcador va por escalones; la probabilidad, en línea
  let d = `M0,${y(0)}`, prev = 0;
  for (const [t, v] of pts) { d += mode === 'wp' ? ` L${x(t).toFixed(1)},${y(v).toFixed(1)}` : ` L${x(t).toFixed(1)},${y(prev).toFixed(1)} L${x(t).toFixed(1)},${y(v).toFixed(1)}`; prev = v; }
  d += ` L${x(tNow).toFixed(1)},${y(0)} Z`;
  const marks = []; for (let t = q; t < tMax; t += t < 4 * q ? q : ot) marks.push(t);
  const id = 'lc' + ev.id + mode;
  // Pago anticipado: primer momento en que cada equipo llega a la ventaja (en el gráfico del marcador)
  const early = [];
  if (mode !== 'wp') for (const sg of [1, -1]) { const h = pts.find((p) => p[1] * sg >= EARLY); if (h) early.push({ t: h[0], v: h[1], side: sg > 0 ? sTop : sTop === 'home' ? 'away' : 'home' }); }
  const ylab = mode === 'wp' ? ['100 %', '50 %', '100 %'] : [m, 0, m];
  return `<div class="leadw"><div class="leadbox"><svg class="leadc" viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" role="img" aria-label="${mode === 'wp' ? 'Probabilidad de ganar' : 'Ventaja en el marcador'}">
    <defs><clipPath id="${id}a"><rect x="0" y="0" width="${W}" height="${Hh / 2}"/></clipPath><clipPath id="${id}b"><rect x="0" y="${Hh / 2}" width="${W}" height="${Hh / 2}"/></clipPath></defs>
    <rect x="0" y="0" width="${W}" height="${Hh / 2}" fill="${cols[0]}" opacity=".13"/><rect x="0" y="${Hh / 2}" width="${W}" height="${Hh / 2}" fill="${cols[1]}" opacity=".13"/>
    <path d="${d}" fill="${cols[0]}" clip-path="url(#${id}a)"/><path d="${d}" fill="${cols[1]}" clip-path="url(#${id}b)"/>
    ${marks.map((t) => `<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="${Hh}" class="cg"/>`).join('')}
    <line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="ca"/>${mode !== 'wp' && m >= EARLY ? [EARLY, -EARLY].map((v) => `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" class="cbar"/>`).join('') : ''}
    </svg>${early.map((h) => `<i class="eadot" style="left:${(x(h.t) / W) * 100}%;top:${(y(h.v) / Hh) * 100}%" title="Pago anticipado cobrado">PA</i>`).join('')}</div><div class="leady">${ylab.map((l) => `<span>${l}</span>`).join('')}</div></div>
    ${early.map((h) => { const ab = esc(h.side === 'home' ? ev.home_abbr : ev.away_abbr); return `<div class="eanote"><i>PA</i><span><b>Pago anticipado cobrado: ${ab}</b> llegó a +${EARLY} en el ${esc(gameClock(ev, h.t))}. En casas con pago anticipado, la apuesta a ganador de ${ab} ya se paga aunque luego pierda.</span></div>`; }).join('')}`;
}
function courtCard(ev) {
  if (ev.state === 'pre' || isSoccerEv(ev) || !ev.path) return '';
  const sum = liveSum({ eventId: ev.id, path: ev.path });
  if (!sum) return `<div class="card"><h4>EL PARTIDO</h4><p class="mut tiny">Cargando el partido…</p></div>`;
  const comp = sum.header?.competitions?.[0]; if (!comp) return '';
  const cs = comp.competitors || [], C = { home: cs.find((c) => c.homeAway === 'home'), away: cs.find((c) => c.homeAway === 'away') };
  const [s1, s2] = ord(ev, 'away', 'home'), other = (s) => (s === 'home' ? 'away' : 'home');
  const cols = courtCols(sum, ev);
  const done = comp.status?.type?.state === 'post';
  // Gráfico del marcador o de la probabilidad de ganar (ESPN)
  const hasWp = (sum.winprobability || []).length > 2, mode = hasWp && S.detail.gmode === 'wp' ? 'wp' : 'score';
  const chart = leadChart(sum, ev, s1, cols, mode);
  const when = new Date(ev.commence_time).toLocaleString('es-PE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: TZ });
  const ab = (s) => esc(s === 'home' ? ev.home_abbr : ev.away_abbr);
  const key = (s, c) => `<span class="lkey"><i style="background:${c}"></i>${ab(s)}</span>`;
  const gseg = hasWp ? `<div class="seg gseg"><button data-gmode="score" class="${mode === 'score' ? 'on' : ''}">Marcador</button><button data-gmode="wp" class="${mode === 'wp' ? 'on' : ''}">Prob. de ganar</button></div>` : '';
  // Cuartos
  const L = { home: (C.home?.linescores || []).map((l) => +l.displayValue || 0), away: (C.away?.linescores || []).map((l) => +l.displayValue || 0) };
  const n = Math.max(L.home.length, L.away.length);
  const qlab = (i) => (i < 4 ? 'C' + (i + 1) : 'P' + (i - 3));
  const qrow = (s) => `<tr><td>${logoImg(teamLogo(ev, s))}</td>${Array.from({ length: n }, (_, i) => { const v = L[s][i], o = L[other(s)][i]; return `<td class="${v > (o ?? 0) ? 'w' : ''}">${v ?? '–'}</td>`; }).join('')}<td class="t ${+C[s]?.score > +C[other(s)]?.score ? 'w' : ''}">${esc(C[s]?.score ?? '–')}</td></tr>`;
  const quarters = n ? `<table class="qtab"><tr><th></th>${Array.from({ length: n }, (_, i) => `<th>${qlab(i)}</th>`).join('')}<th>T</th></tr>${qrow(s1)}${qrow(s2)}</table>` : '';
  const best = !done ? '' : isHoopEv(ev) ? bestPlayers(sum, ev, s1, s2) : isFootEv(ev) ? bestPassers(sum, ev, s1, s2) : '';
  const note = mode === 'wp' ? `Probabilidad de ganar según ESPN, jugada a jugada: arriba ${ab(s1)}, abajo ${ab(s2)}.`
    : `Ventaja en el marcador a lo largo del partido: arriba cuando gana ${ab(s1)}, abajo cuando gana ${ab(s2)}. Las líneas verdes marcan +${earlyOf(ev)} (pago anticipado).`;
  return `<div class="card"><div class="ihead"><h4>EL PARTIDO</h4>${done ? '<span class="mut tiny">Final</span>' : `<span class="tag live">EN VIVO · ${esc(liveClock(ev))}</span>`}</div>
    ${quarters}${gseg}
    ${chart ? `<div class="lkeys">${key(s1, cols[0])}${key(s2, cols[1])}</div>${chart}<div class="lcfoot mut tiny"><span>${esc(when)}</span><span>${done ? 'Final' : esc(liveClock(ev))}</span></div><p class="mut tiny">${note} Datos de ESPN.</p>` : ''}
    ${best}</div>`;
}
// ---------- Fútbol: momentum del partido (quién ataca más en cada minuto) ----------
// Peso de cada acción de ataque en la narración de ESPN
const MOM_W = { 'shot-on-target': 3, 'shot-hit-woodwork': 3, 'shot-off-target': 2, 'shot-blocked': 1.5, 'corner-awarded': 1.5, offside: 0.5 };
function momentumCard(ev) {
  if (ev.state === 'pre' || !isSoccerEv(ev)) return '';
  const sum = liveSum({ eventId: ev.id, path: ev.path });
  if (!sum) return `<div class="card"><h4>MOMENTUM DEL PARTIDO</h4><p class="mut tiny">Cargando…</p></div>`;
  const com = sum.commentary || []; if (com.length < 5) return '';
  const [s1, s2] = ord(ev, 'away', 'home'), cols = courtCols(sum, ev);
  const sideOf = (n) => (!n ? null : n === ev.home_team || nameSim(n, ev.home_team) >= 0.5 ? 'home' : n === ev.away_team || nameSim(n, ev.away_team) >= 0.5 ? 'away' : null);
  const st = sum.header?.competitions?.[0]?.status || {}, done = st.type?.state === 'post';
  const minOf = (c) => Math.floor((+(c.play?.clock?.value ?? c.time?.value) || 0) / 60);
  const last = Math.max(0, ...com.map(minOf));
  const tNow = done ? Math.max(90, last + 1) : Math.max(1, parseInt(st.displayClock) || last + 1);
  const N = Math.max(90, tNow), raw = { home: new Array(N + 2).fill(0), away: new Array(N + 2).fill(0) };
  for (const c of com) {
    const ty = c.play?.type?.type || '', w = /^goal/.test(ty) ? 5 : MOM_W[ty]; if (!w) continue;
    const s = sideOf(c.play?.team?.displayName); if (!s) continue;
    raw[s][Math.min(N, minOf(c))] += w;
  }
  // suavizado: cada minuto suma lo de los 3 anteriores con menos peso
  const K = [1, 0.6, 0.35, 0.15], vals = [];
  for (let i = 0; i <= Math.min(N, tNow); i++) vals.push(K.reduce((a, k, j) => a + (i - j >= 0 ? k * (raw[s1][i - j] - raw[s2][i - j]) : 0), 0));
  const mx = Math.max(1, ...vals.map(Math.abs));
  const W = 640, Hh = 120, x = (t) => (t / N) * W, y = (v) => Hh / 2 - (v / mx) * (Hh / 2 - 3);
  let d = `M0,${y(0)}`; vals.forEach((v, i) => { d += ` L${x(i + 0.5).toFixed(1)},${y(v).toFixed(1)}`; });
  d += ` L${x(vals.length).toFixed(1)},${y(0)} Z`;
  const id = 'mm' + ev.id;
  // Goles y rojas arriba (equipo de arriba) o abajo
  const icons = (side) => (sum.keyEvents || []).filter((k) => /goal|red-card/.test(k.type?.type || '') && !/disallowed/.test(k.type?.type || '')).map((k) => {
    const own = /own/i.test(k.type?.type || '') || /own goal/i.test(k.text || '');
    let s = String(k.team?.id) === String(ev.home_id) ? 'home' : String(k.team?.id) === String(ev.away_id) ? 'away' : null;
    if (!s || s !== side) return '';
    const m = parseInt(k.clock?.displayValue) || 0, red = /red-card/.test(k.type.type);
    return `<span class="mico ${red ? 'red' : own ? 'og' : ''}" style="left:${(Math.min(m, N) / N) * 100}%" title="${esc((k.type?.text || '') + ' ' + (k.clock?.displayValue || ''))}">${red ? '' : '⚽'}</span>`;
  }).join('');
  // Pago anticipado (fútbol): la primera vez que un equipo saca 2 goles de ventaja
  const sc = { home: 0, away: 0 }, paF = {};
  for (const k of (sum.keyEvents || []).filter((k) => k.scoringPlay && !k.shootout && (parseInt(k.clock?.displayValue) || 0) <= 90)) {
    let s = String(k.team?.id) === String(ev.home_id) ? 'home' : String(k.team?.id) === String(ev.away_id) ? 'away' : null; if (!s) continue;
    sc[s]++;
    const o = s === 'home' ? 'away' : 'home';
    if (sc[s] - sc[o] >= 2 && !paF[s]) paF[s] = { min: k.clock?.displayValue || '', m: parseInt(k.clock?.displayValue) || 0, score: `${sc.home}-${sc.away}` };
  }
  const paIco = (side) => (paF[side] ? `<span class="mico pa" style="left:${(Math.min(paF[side].m, N) / N) * 100}%" title="Pago anticipado cobrado">PA</span>` : '');
  const paNote = ['home', 'away'].filter((s) => paF[s]).map((s) => `<div class="eanote"><i>PA</i><span><b>Pago anticipado cobrado: ${esc(ev[s + '_abbr'])}</b> se puso 2 goles arriba (${esc(paF[s].score)}) en el ${esc(paF[s].min)}. En casas con pago anticipado, la apuesta a ganador de ${esc(ev[s + '_abbr'])} ya se paga aunque luego no gane.</span></div>`).join('');
  const logo = (s) => logoImg(teamLogo(ev, s), 'mlogo');
  return `<div class="card"><div class="ihead"><h4>MOMENTUM DEL PARTIDO</h4>${done ? '<span class="mut tiny">Final</span>' : `<span class="tag live">EN VIVO · ${esc(liveClock(ev))}</span>`}</div>
    <div class="momw"><div class="mlogos">${logo(s1)}${logo(s2)}</div><div>
      <div class="micons">${icons(s1)}${paIco(s1)}</div>
      <svg class="momc" viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" role="img" aria-label="Momentum del partido">
        <defs><clipPath id="${id}a"><rect x="0" y="0" width="${W}" height="${Hh / 2}"/></clipPath><clipPath id="${id}b"><rect x="0" y="${Hh / 2}" width="${W}" height="${Hh / 2}"/></clipPath></defs>
        <rect x="0" y="0" width="${W}" height="${Hh / 2}" fill="${cols[0]}" opacity=".13"/><rect x="0" y="${Hh / 2}" width="${W}" height="${Hh / 2}" fill="${cols[1]}" opacity=".13"/>
        <path d="${d}" fill="${cols[0]}" clip-path="url(#${id}a)"/><path d="${d}" fill="${cols[1]}" clip-path="url(#${id}b)"/>
        <line x1="${x(45)}" x2="${x(45)}" y1="0" y2="${Hh}" class="cg"/><line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="ca"/></svg>
      <div class="micons">${icons(s2)}${paIco(s2)}</div></div></div>${paNote}
    <p class="mut tiny">Quién ataca más en cada momento: tiros (a puerta pesan más), córners, palos y fueras de juego de la narración de ESPN. Arriba ${esc(ev[s1 + '_abbr'])}, abajo ${esc(ev[s2 + '_abbr'])}. ⚽ = gol · ▮ rojo = expulsión · PA = pago anticipado (2 goles de ventaja).</p></div>`;
}
// NFL: mejor pasador de cada equipo al terminar
function bestPassers(sum, ev, s1, s2) {
  const top = {};
  for (const t of sum.boxscore?.players || []) {
    const side = String(t.team?.id) === String(ev.home_id) ? 'home' : String(t.team?.id) === String(ev.away_id) ? 'away' : null;
    const P = t.statistics?.find((x) => x.name === 'passing'); if (!side || !P) continue;
    const k = P.keys || [];
    for (const a of P.athletes || []) {
      const g = (n) => a.stats?.[k.indexOf(n)], yds = +g('passingYards') || 0;
      if (!top[side] || yds > top[side].yds) top[side] = { yds, ca: g('completions/passingAttempts') || '–', td: +g('passingTouchdowns') || 0, int: +g('interceptions') || 0, rtg: +g('QBRating') || 0, name: a.athlete?.shortName || a.athlete?.displayName || '', img: a.athlete?.headshot?.href || '' };
    }
  }
  const A = top[s1], B = top[s2]; if (!A || !B) return '';
  const pl = (p, cls) => `<div class="bpp ${cls}"><div class="bpi">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : ''}</div><b>${esc(p.name)}</b></div>`;
  const row = (l, a, b, low) => `<div class="bpr"><b class="${(low ? a < b : a > b) ? 'acc' : ''}">${a}</b><span>${l}</span><b class="${(low ? b < a : b > a) ? 'acc' : ''}">${b}</b></div>`;
  return `<div class="bph mut tiny">MEJOR PASADOR DE CADA EQUIPO</div><div class="bp">${pl(A, 'l')}<div class="bps">${row('YDS', A.yds, B.yds)}${row('TD', A.td, B.td)}${row('INT', A.int, B.int, 1)}<div class="bpr"><b>${esc(A.ca)}</b><span>PASES</span><b>${esc(B.ca)}</b></div>${row('RTG', A.rtg, B.rtg)}</div>${pl(B, 'r')}</div>`;
}
const isHoopEv = (ev) => !!ev.path?.startsWith('basketball');
// Colores de los dos equipos en el orden de la pantalla (si son muy oscuros, el alternativo)
function courtCols(sum, ev) {
  const cs = sum.header?.competitions?.[0]?.competitors || [], C = (s) => cs.find((c) => c.homeAway === s)?.team;
  const [s1, s2] = ord(ev, 'away', 'home'), cols = [teamCol(C(s1), '#ff7a1a'), teamCol(C(s2), '#6b7cff')];
  if (cols[0] === cols[1]) cols[1] = '#6b7cff';
  return cols;
}
// Valoración del jugador = Game Score de Hollinger; color según lo bueno que fue el partido
const valCls = (v) => (v >= 25 ? 'v5' : v >= 18 ? 'v4' : v >= 10 ? 'v3' : v >= 5 ? 'v2' : 'v1');
// Box score de ESPN → una fila por jugador que jugó
function boxRows(sum, ev) {
  const out = [];
  for (const t of sum.boxscore?.players || []) {
    const side = String(t.team?.id) === String(ev.home_id) ? 'home' : String(t.team?.id) === String(ev.away_id) ? 'away' : null;
    const S0 = t.statistics?.[0]; if (!side || !S0) continue;
    const k = S0.keys || [];
    for (const a of S0.athletes || []) {
      const st = a.stats || []; if (!st.length || a.didNotPlay) continue;
      const g = (name) => st[k.indexOf(name)], n = (name) => +g(name) || 0, pair = (name) => String(g(name) || '0-0').split('-').map((v) => +v || 0);
      const [fgm, fga] = pair('fieldGoalsMade-fieldGoalsAttempted'), [tpm, tpa] = pair('threePointFieldGoalsMade-threePointFieldGoalsAttempted'), [ftm, fta] = pair('freeThrowsMade-freeThrowsAttempted');
      const r = { side, pid: a.athlete?.id, name: a.athlete?.shortName || a.athlete?.displayName || '', pos: a.athlete?.position?.abbreviation || '', num: a.athlete?.jersey || '',
        img: a.athlete?.headshot?.href || '', starter: !!a.starter, min: n('minutes'), pts: n('points'), reb: n('rebounds'), ast: n('assists'), stl: n('steals'), blk: n('blocks'),
        pf: n('fouls'), to: n('turnovers'), oreb: n('offensiveRebounds'), dreb: n('defensiveRebounds'), pm: n('plusMinus'), fgm, fga, tpm, tpa, ftm, fta };
      r.val = r.pts + 0.4 * fgm - 0.7 * fga - 0.4 * (fta - ftm) + 0.7 * r.oreb + 0.3 * r.dreb + r.stl + 0.7 * r.ast + 0.7 * r.blk - 0.4 * r.pf - r.to;
      out.push(r);
    }
  }
  return out;
}
// Mejor jugador de cada equipo al terminar
function bestPlayers(sum, ev, s1, s2) {
  const rows = boxRows(sum, ev), top = (s) => rows.filter((r) => r.side === s).sort((x, y) => y.val - x.val)[0];
  const A = top(s1), B = top(s2); if (!A || !B) return '';
  const pl = (p, cls) => `<div class="bpp ${cls}"><div class="bpi">${p.img ? `<img src="${esc(p.img)}" alt="" loading="lazy">` : ''}<em class="${valCls(p.val)}">${num1(p.val)}</em></div><b>${esc(p.name)}</b></div>`;
  const rws = [['pts', 'PTS'], ['reb', 'REB'], ['ast', 'AST'], ['stl', 'ROB'], ['blk', 'TAP']].map(([k, l]) => `<div class="bpr"><b class="${A[k] > B[k] ? 'acc' : ''}">${A[k]}</b><span>${l}</span><b class="${B[k] > A[k] ? 'acc' : ''}">${B[k]}</b></div>`).join('');
  return `<div class="bph mut tiny">MEJOR JUGADOR DE CADA EQUIPO</div><div class="bp">${pl(A, 'l')}<div class="bps">${rws}</div>${pl(B, 'r')}</div>
    <p class="mut tiny">El número junto a la foto es la valoración del partido (Game Score: puntos, tiros, rebotes, asistencias, robos, tapones, faltas y pérdidas). El resto, en Box score.</p>`;
}
// Zona del tiro en media cancha (ESPN: x 0-50 pies de banda a banda, y = pies desde el aro hacia el medio)
function shotZone(co, three) {
  if (!co || co.x < -5 || co.x > 55 || co.y < -10 || co.y > 60) return null;
  const x = co.x, yb = co.y + 5.25; // desde la línea de fondo
  if (three) return yb < 14 ? (x < 25 ? 'c3l' : 'c3r') : x < 17 ? 'w3l' : x > 33 ? 'w3r' : 'm3';
  if (Math.abs(x - 25) <= 8 && yb < 19) return 'pnt';
  return yb < 14 ? (x < 25 ? 'b2l' : 'b2r') : 'top';
}
// Estadísticas de equipo para todo el partido (per = 0) o un cuarto, sacadas de la jugada a jugada
function courtAgg(sum, ev, per) {
  const plays = sum.plays || [], hid = String(ev.home_id);
  const side = (p) => (String(p.team?.id) === hid ? 'home' : 'away'), oth = (s) => (s === 'home' ? 'away' : 'home');
  const z = () => ({ ftm: 0, fta: 0, p2m: 0, p2a: 0, p3m: 0, p3a: 0, oreb: 0, dreb: 0, ast: 0, to: 0, stl: 0, blk: 0, pf: 0, run: 0, lead: 0, big: 0, zones: {} });
  const A = { home: z(), away: z() };
  let runSide = null, run = 0;
  for (const p of plays) {
    if ((per && p.period?.number !== per) || !p.team?.id) continue;
    const s = side(p), T = p.type?.text || '', X = A[s];
    if (p.shootingPlay) {
      const made = !!p.scoringPlay;
      if (/free throw/i.test(T)) { X.fta++; if (made) X.ftm++; }
      else {
        const three = p.pointsAttempted === 3 || +p.scoreValue === 3;
        if (three) { X.p3a++; if (made) X.p3m++; } else { X.p2a++; if (made) X.p2m++; }
        if (made && p.participants?.[1]) X.ast++;
        if (/block/i.test(p.text || '')) A[oth(s)].blk++;
        const zn = shotZone(p.coordinate, three); if (zn) { const q = (X.zones[zn] ||= [0, 0]); q[1]++; if (made) q[0]++; }
      }
      if (made) { const v = +p.scoreValue || 0; if (s === runSide) run += v; else { runSide = s; run = v; } X.run = Math.max(X.run, run); }
    } else if (/rebound/i.test(T)) { if (p.participants?.length) /^offensive/i.test(T) ? X.oreb++ : X.dreb++; }
    else if (/turnover|traveling/i.test(T)) { X.to++; if (/steal/i.test(p.text || '')) A[oth(s)].stl++; }
    else if (/foul|charge/i.test(T)) X.pf++;
  }
  // Tiempo en ventaja y mayor ventaja
  const range = per ? (per <= 4 ? [(per - 1) * 12, per * 12] : [48 + (per - 5) * 5, 48 + (per - 4) * 5]) : [0, Infinity];
  const ser = [[0, 0]];
  for (const p of plays) if (p.homeScore != null && p.awayScore != null) { const d = p.homeScore - p.awayScore; if (d !== ser[ser.length - 1][1]) ser.push([nbaT(p.period?.number || 1, p.clock?.displayValue), d]); }
  const st = sum.header?.competitions?.[0]?.status || {}, p0 = perOf(sum) || 4;
  const tEnd = st.type?.state === 'post' ? (p0 <= 4 ? 48 : 48 + (p0 - 4) * 5) : nbaT(p0, clockOf(sum));
  for (let i = 0; i < ser.length; i++) {
    const [t, d] = ser[i], t2 = i + 1 < ser.length ? ser[i + 1][0] : tEnd, a = Math.max(t, range[0]), b = Math.min(t2, range[1], tEnd);
    if (b <= a) continue;
    if (d > 0) { A.home.lead += b - a; A.home.big = Math.max(A.home.big, d); } else if (d < 0) { A.away.lead += b - a; A.away.big = Math.max(A.away.big, -d); }
  }
  // Todo el partido: los totales oficiales del box score de ESPN
  if (!per) for (const t of sum.boxscore?.teams || []) {
    const s = String(t.team?.id) === hid ? 'home' : 'away', X = A[s], g = (n) => t.statistics?.find((x) => x.name === n)?.displayValue;
    const pr = (n) => String(g(n) || '').split('-').map((v) => +v);
    const [fgm, fga] = pr('fieldGoalsMade-fieldGoalsAttempted'), [tpm, tpa] = pr('threePointFieldGoalsMade-threePointFieldGoalsAttempted'), [ftm, fta] = pr('freeThrowsMade-freeThrowsAttempted');
    if (isFinite(fga) && isFinite(tpa)) Object.assign(X, { p3m: tpm, p3a: tpa, p2m: fgm - tpm, p2a: fga - tpa });
    if (isFinite(fta)) Object.assign(X, { ftm, fta });
    for (const [k, n] of [['oreb', 'offensiveRebounds'], ['dreb', 'defensiveRebounds'], ['ast', 'assists'], ['stl', 'steals'], ['blk', 'blocks'], ['to', 'turnovers'], ['pf', 'fouls']]) if (isFinite(+g(n)) && g(n) !== undefined) X[k] = +g(n);
  }
  return A;
}
// Media cancha con los tiros de campo por zona (anotados/intentados), más intenso cuanto mejor el %
const ZONES = {
  c3l: ['M0,0 H30 V140 H0 Z', 6, 30, 'start'], c3r: ['M470,0 H500 V140 H470 Z', 494, 30, 'end'],
  b2l: ['M30,0 H170 V140 H30 Z', 100, 75], b2r: ['M330,0 H470 V140 H330 Z', 400, 75], pnt: ['M170,0 H330 V190 H170 Z', 250, 120],
  top: ['M30,140 H170 V190 H330 V140 H470 A237.5,237.5 0 0 1 30,140 Z', 250, 245],
  w3l: ['M0,140 H30 A237.5,237.5 0 0 0 170,276.1 V400 H0 Z', 80, 330], m3: ['M170,276.1 A237.5,237.5 0 0 0 330,276.1 V400 H170 Z', 250, 350],
  w3r: ['M330,276.1 A237.5,237.5 0 0 0 470,140 H500 V400 H330 Z', 420, 330],
};
function shotMap(zones, col) {
  const paths = Object.entries(ZONES).map(([k, [d, tx, ty, an]]) => {
    const [m, a] = zones[k] || [0, 0], op = a ? 0.18 + 0.82 * (m / a) : 0.06;
    return `<path d="${d}" fill="${col}" fill-opacity="${op.toFixed(2)}" class="smz"/>` + (a ? `<text x="${tx}" y="${ty}" class="smt"${an ? ` style="text-anchor:${an}"` : ''}>${m}/${a}</text>` : '');
  }).join('');
  return `<svg class="smap" viewBox="0 0 500 400" role="img" aria-label="Mapa de tiros">${paths}
    <line x1="220" x2="280" y1="40" y2="40" class="sml"/><circle cx="250" cy="52.5" r="7.5" class="sml"/><circle cx="250" cy="190" r="60" class="sml"/>
    <rect x="0.5" y="0.5" width="499" height="399" class="sml"/></svg>`;
}
const mmss = (min) => `${Math.floor(min)}:${String(Math.round((min % 1) * 60) % 60).padStart(2, '0')}`;
function courtStatsTab(ev) {
  const sum = liveSum({ eventId: ev.id, path: ev.path });
  if (!sum) return `<div class="card empty">Cargando estadísticas…</div>`;
  const nPer = Math.max(4, ...(sum.header?.competitions?.[0]?.competitors || []).map((c) => (c.linescores || []).length));
  const per = S.detail.q > 0 && S.detail.q <= nPer ? S.detail.q : 0;
  const X = courtAgg(sum, ev, per), [s1, s2] = ord(ev, 'away', 'home'), cols = courtCols(sum, ev), a = X[s1], b = X[s2];
  const qseg = `<div class="seg wide qseg"><button data-cq="0" class="${!per ? 'on' : ''}">Todo</button>${Array.from({ length: nPer }, (_, i) => `<button data-cq="${i + 1}" class="${per === i + 1 ? 'on' : ''}">${i < 4 ? 'C' + (i + 1) : 'P' + (i - 3)}</button>`).join('')}</div>`;
  const ring = (m, n, c, on) => { const r = 22, L = 2 * Math.PI * r, p = n ? m / n : 0; return `<div class="ring"><svg viewBox="0 0 56 56"><circle cx="28" cy="28" r="${r}" class="rbg"/><circle cx="28" cy="28" r="${r}" class="rfg" stroke="${c}" stroke-opacity="${on ? 1 : 0.4}" stroke-dasharray="${(p * L).toFixed(1)} ${L.toFixed(1)}" transform="rotate(-90 28 28)"/></svg><b>${Math.round(p * 100)}%</b></div>`; };
  const shot = (lab, mk, ak) => {
    const pa = a[ak] ? a[mk] / a[ak] : 0, pb = b[ak] ? b[mk] / b[ak] : 0;
    return `<div class="shr"><span>${a[mk]}/${a[ak]}</span>${ring(a[mk], a[ak], cols[0], pa >= pb)}<b>${lab}</b>${ring(b[mk], b[ak], cols[1], pb >= pa)}<span>${b[mk]}/${b[ak]}</span></div>`;
  };
  for (const o of [a, b]) Object.assign(o, { fgm: o.p2m + o.p3m, fga: o.p2a + o.p3a });
  // Barras: grande (rebotes, asistencias) o fina; en pérdidas y faltas gana el que tiene menos
  const bar = (lab, va, vb, { big, low, fmt = (v) => v } = {}) => {
    const tot = va + vb, wa = tot ? (va / tot) * 100 : 50, wb = tot ? (vb / tot) * 100 : 50;
    const ba = low ? va < vb : va > vb, bb = low ? vb < va : vb > va;
    if (big) return `<div class="cbg"><div class="cbh"><em style="background:${cols[0]}">${fmt(va)}</em><b>${lab}</b><em style="background:${cols[1]}">${fmt(vb)}</em></div><div class="cbb"><i style="width:${wa}%;background:${cols[0]}"></i><i style="width:${wb}%;background:${cols[1]}"></i></div></div>`;
    return `<div class="msr"><div class="msv"><b>${fmt(va)}</b><span>${lab}</span><b>${fmt(vb)}</b></div><div class="msb"><span><i style="width:${wa}%;background:${cols[0]};opacity:${ba ? 1 : 0.4}"></i></span><span><i style="width:${wb}%;background:${cols[1]};opacity:${bb ? 1 : 0.4}"></i></span></div></div>`;
  };
  const lab = (s, c) => `<span class="lkey"><i style="background:${c}"></i>${esc(s === 'home' ? ev.home_abbr : ev.away_abbr)}</span>`;
  const keys = `<div class="msteams">${lab(s1, cols[0])}${lab(s2, cols[1])}</div>`;
  const logo = (s) => logoImg(teamLogo(ev, s), 'smlogo');
  return `${qseg}
    <div class="card">${keys}${shot('Tiros libres', 'ftm', 'fta')}${shot('Dobles', 'p2m', 'p2a')}${shot('Triples', 'p3m', 'p3a')}${shot('Tiros de campo', 'fgm', 'fga')}</div>
    <div class="card">${keys}${bar('Rebotes', a.oreb + a.dreb, b.oreb + b.dreb, { big: 1 })}${bar('Rebotes defensivos', a.dreb, b.dreb)}${bar('Rebotes ofensivos', a.oreb, b.oreb)}
      ${bar('Asistencias', a.ast, b.ast, { big: 1 })}${bar('Pérdidas', a.to, b.to, { low: 1 })}${bar('Robos', a.stl, b.stl)}${bar('Tapones', a.blk, b.blk)}${bar('Faltas', a.pf, b.pf, { low: 1 })}</div>
    <div class="card">${keys}${bar('Máx. puntos seguidos', a.run, b.run)}${bar('Tiempo en ventaja', a.lead, b.lead, { fmt: mmss })}${bar('Mayor ventaja', a.big, b.big)}</div>
    <div class="card"><h4>MAPA DE TIROS</h4><div class="smaps"><div class="smw">${shotMap(a.zones, cols[0])}${logo(s1)}</div><div class="smw">${shotMap(b.zones, cols[1])}${logo(s2)}</div></div>
      <p class="mut tiny">Tiros de campo anotados / intentados por zona (sin tiros libres); más intenso cuanto mejor el porcentaje.</p></div>
    <p class="mut tiny">${per ? 'Cuarto calculado con la jugada a jugada de ESPN.' : 'Totales del box score de ESPN; rachas, ventaja y mapa con la jugada a jugada.'}${ev.state === 'in' ? ' Se actualiza cada 10 s.' : ''}</p>`;
}
// Box score: todos los jugadores, de los dos equipos o de uno, ordenable por columna
const BOXC = [['val', 'VAL'], ['min', 'MIN'], ['pts', 'PTS'], ['reb', 'REB'], ['ast', 'AST'], ['stl', 'ROB'], ['blk', 'TAP'], ['pf', 'FP'], ['to', 'PÉR'],
  ['oreb', 'REB-O'], ['dreb', 'REB-D'], ['fg', 'TC'], ['tp', '3P'], ['ft', 'TL'], ['pm', '+/-']];
function boxTab(ev) {
  const sum = liveSum({ eventId: ev.id, path: ev.path });
  if (!sum) return `<div class="card empty">Cargando el box score…</div>`;
  const bx = ['home', 'away', 'both'].includes(S.detail.bx) ? S.detail.bx : 'both', key = BOXC.some(([k]) => k === S.detail.bxs) ? S.detail.bxs : 'val';
  const sortV = (r) => (key === 'fg' ? r.fgm : key === 'tp' ? r.tpm : key === 'ft' ? r.ftm : r[key]);
  const rows = boxRows(sum, ev).filter((r) => bx === 'both' || r.side === bx).sort((x, y) => sortV(y) - sortV(x) || y.val - x.val);
  const [s1, s2] = ord(ev, 'away', 'home');
  const tb = (v, inner) => `<button data-bx="${v}" class="${bx === v ? 'on' : ''}">${inner}</button>`;
  const seg = `<div class="teamseg bxseg">${tb(s1, logoImg(teamLogo(ev, s1)))}${tb('both', `${logoImg(teamLogo(ev, s1))} + ${logoImg(teamLogo(ev, s2))}`)}${tb(s2, logoImg(teamLogo(ev, s2)))}</div>`;
  const cell = (r, k) => (k === 'val' ? `<td><em class="bxv ${valCls(r.val)}">${num1(r.val)}</em></td>` : k === 'min' ? `<td>${r.min}'</td>` : k === 'fg' ? `<td>${r.fgm}-${r.fga}</td>` : k === 'tp' ? `<td>${r.tpm}-${r.tpa}</td>` : k === 'ft' ? `<td>${r.ftm}-${r.fta}</td>` : k === 'pm' ? `<td>${r.pm > 0 ? '+' : ''}${r.pm}</td>` : `<td>${r[k]}</td>`);
  const tr = (r) => `<tr class="${r.starter ? 'st' : ''}"><td class="bxp"><div class="bxf">${r.img ? `<img src="${esc(r.img)}" alt="" loading="lazy">` : '<i></i>'}${logoImg(teamLogo(ev, r.side), 'bxtl')}</div><div><b>${esc(r.name)}</b><span class="mut tiny">${esc(r.num)} ${esc(r.pos)}</span></div></td>${BOXC.map(([k]) => cell(r, k)).join('')}</tr>`;
  return `${seg}<div class="card"><div class="scroll"><table class="bxt"><tr><th class="bxp">Jugador</th>${BOXC.map(([k, l]) => `<th data-bxs="${k}" class="${k === key ? 'on' : ''}">${l}${k === key ? ' ▾' : ''}</th>`).join('')}</tr>${rows.map(tr).join('')}</table></div>
    <p class="mut tiny">VAL = valoración del partido (Game Score de Hollinger). Toca una columna para ordenar. Línea naranja = titular. Datos de ESPN.</p></div>`;
}
function statsTab(a) {
  const ev = a.ev;
  if (isGuest()) return lockCard('Córners, tarjetas, tiros y más estadísticas del partido');
  const real = matchStatsCard(ev);
  const sm = statModel(ev);
  if (sm === undefined) return real + goalsCard(ev) + `<div class="card empty">Cargando estadísticas de los últimos partidos…</div>`;
  if (!sm) return real + goalsCard(ev) + `<div class="card empty">Estadísticas no disponibles para este partido.</div>`;
  const M = mstate();
  const rowsFor = (sname, team) => {
    const lam = statLambda(sm, sname, team); if (lam == null) return '';
    const key = `st:${sname}:${team}`;
    M[key] ??= Math.floor(lam) + 0.5;
    const t = team === 'all' ? 'Total' : team === 'home' ? ev.home_abbr : ev.away_abbr;
    return `<div class="strow"><div class="sthead"><b>${esc(t)}</b><span class="mut tiny">esperados ${num1(lam)}</span>${stepper(key, M[key], null, 1)}</div>
      ${mrow(gItem(ev, 'stat', 'over', M[key], sname, team), 'Más de ' + fmtL(M[key]))}${mrow(gItem(ev, 'stat', 'under', M[key], sname, team), 'Menos de ' + fmtL(M[key]))}</div>`;
  };
  const cH = statLambda(sm, 'wonCorners', 'home'), cA = statLambda(sm, 'wonCorners', 'away');
  const cornersCard = `<div class="card"><h4>CÓRNERS</h4>
    <div class="cbig">${ord(ev, `<div><span class="mut">${esc(ev.away_abbr)}</span><b>${num1(cA)}</b></div>`, `<div><span class="mut">${esc(ev.home_abbr)}</span><b>${num1(cH)}</b></div>`).join(`<div><span class="mut">Total</span><b class="acc">${num1(cH != null && cA != null ? cH + cA : null)}</b></div>`)}</div>
    ${rowsFor('wonCorners', 'all')}${ord(ev, rowsFor('wonCorners', 'away'), rowsFor('wonCorners', 'home')).join('')}</div>`;
  const others = ['yellowCards', 'shotsOnTarget', 'totalShots', 'foulsCommitted', 'offsides'].map((k) => `<div class="card"><h4>${esc(TSTAT[k].label.toUpperCase())}</h4>${rowsFor(k, 'all')}${ord(ev, rowsFor(k, 'away'), rowsFor(k, 'home')).join('')}</div>`).join('');
  const fmtS = (v, k) => (v == null ? '–' : k === 'possessionPct' ? Math.round(v) + ' %' : num1(v));
  const [T1, T2] = ord(ev, ['away', sm.A, ev.away_abbr], ['home', sm.H, ev.home_abbr]);
  const table = `<div class="card"><h4>PROMEDIOS POR PARTIDO</h4><div class="scroll"><table class="mtable st"><tr><th></th><th colspan="2">${esc(T1[2])}</th><th colspan="2">${esc(T2[2])}</th></tr>
    <tr class="mut tiny"><td></td><td>a favor</td><td>en contra</td><td>a favor</td><td>en contra</td></tr>
    ${Object.entries(TSTAT).map(([k, d]) => `<tr><td>${esc(d.label)}</td><td><b>${fmtS(T1[1].for[k], k)}</b></td><td>${fmtS(T1[1].against[k], k)}</td><td><b>${fmtS(T2[1].for[k], k)}</b></td><td>${fmtS(T2[1].against[k], k)}</td></tr>`).join('')}</table></div>
    <p class="mut tiny">Últimos ${sm.H.n} partidos de ${esc(ev.home_abbr)} y ${sm.A.n} de ${esc(ev.away_abbr)} en esta competición (ESPN).</p></div>`;
  return `${real}${sm.loading ? `<p class="mut tiny">Cargando ${sm.loading} partidos…</p>` : ''}${goalsCard(ev)}${cornersCard}${others}${table}
    <p class="mut tiny">Esperado = media entre lo que hace cada equipo y lo que le hacen a su rival. Probabilidad con Poisson; la línea se mueve con − / +. Antes del partido; en directo no se recalcula.</p>`;
}

// ---------- Directo de la apuesta: marcador por periodos y gráfica de la estadística vs lo esperado ----------
// Resumen en vivo: se vuelve a pedir cada 10 s, pero mientras llega se sigue mostrando el último (sin parpadeo)
function liveSum(it) {
  const k = String(it.eventId), c = D.live[k];
  const done = c?.v?.header?.competitions?.[0]?.status?.type?.state === 'post';
  if (!c || (!c.busy && Date.now() - c.t > (done ? 6e5 : LIVE_MS))) {
    const prev = c?.v;
    D.live[k] = { t: c?.t || 0, v: prev, busy: true };
    getJ(bust(`${espnBase(it.path)}/summary?event=${it.eventId}`)).then((v) => { D.live[k] = { t: Date.now(), v: v ?? prev }; rerenderDetail(); });
  }
  return D.live[k].v;
}
const ZERO = { points: 0, reb: 0, ast: 0, tpm: 0, tpa: 0, fgm: 0, fga: 0, ftm: 0, fta: 0, stl: 0, blk: 0, to: 0, sh: 0, sot: 0, sv: 0, yc: 0, goals: 0, assists: 0, fouls: 0, fs: 0, off: 0 };
const nbaT = (period, clock) => {
  const s = String(clock || '0'); const left = s.includes(':') ? +s.split(':')[0] + (+s.split(':')[1] || 0) / 60 : (parseFloat(s) || 0) / 60;
  return period <= 4 ? (period - 1) * 12 + (12 - left) : 48 + (period - 5) * 5 + (5 - left);
};
const pName = (it) => it.pname || String(it.pick || '').split(/ (Más|Menos) de /)[0];
// Serie acumulada de la estadística del jugador a lo largo del partido
function statSeries(sum, it) {
  const soccer = it.path.startsWith('soccer'), pid = String(it.pid), f = STATS[it.stat].f;
  const st = sum.header?.competitions?.[0]?.status || {}, state = st.type?.state;
  const pts = [];
  let tNow;
  if (!soccer) {
    for (const p of sum.plays || []) {
      const ids = (p.participants || []).map((x) => String(x.athlete?.id || ''));
      const type = p.type?.text || '', text = p.text || '', ft = /free throw/i.test(type + ' ' + text);
      const inc = { ...ZERO };
      if (ids[0] === pid) {
        if (p.scoringPlay) { inc.points = +p.scoreValue || 0; if (+p.scoreValue === 3) inc.tpm = 1; if (ft) inc.ftm = 1; else inc.fgm = 1; }
        if (p.shootingPlay) { if (ft) inc.fta = 1; else { inc.fga = 1; if (/three point|3-pt/i.test(text) || +p.scoreValue === 3) inc.tpa = 1; } }
        if (/rebound/i.test(type)) inc.reb = 1;
        if (/turnover/i.test(type)) inc.to = 1;
      }
      if (ids[1] === pid) {
        if (p.scoringPlay && !ft) inc.ast = 1;
        if (/steal/i.test(text)) inc.stl = 1;
        if (/block/i.test(text)) inc.blk = 1;
      }
      const v = f(inc); if (v) pts.push([nbaT(p.period?.number || 1, p.clock?.displayValue), v]);
    }
    tNow = state === 'post' ? Math.max(48, ...pts.map((x) => x[0])) : nbaT(perOf(sum) || 1, clockOf(sum));
    if (state === 'post') { const per = perOf(sum) || 4; tNow = per <= 4 ? 48 : 48 + (per - 4) * 5; }
  } else {
    let name = null;
    for (const t of sum.rosters || []) for (const r of t.roster || []) if (String(r.athlete?.id) === pid) name = r.athlete.displayName;
    name ||= pName(it);
    const isGoal = (ty) => /^goal|penalty---scored/.test(ty);
    for (const c of sum.commentary || []) {
      const p = c.play; if (!p) continue;
      const ty = p.type?.type || '', text = p.text || c.text || '', parts = (p.participants || []).map((x) => x.athlete?.displayName);
      const inc = { ...ZERO }, me = parts[0] === name;
      if (me && (/^shot-/.test(ty) || isGoal(ty)) && !/own goal/i.test(text)) { inc.sh = 1; if (ty === 'shot-on-target' || isGoal(ty)) inc.sot = 1; if (isGoal(ty)) inc.goals = 1; }
      if (isGoal(ty) && parts[1] === name) inc.assists = 1;
      if (ty === 'foul' && me) { if (/^Foul by/i.test(text)) inc.fouls = 1; else if (/wins a free kick/i.test(text)) inc.fs = 1; }
      if (ty === 'offside' && text.includes(name + ' is caught offside')) inc.off = 1;
      if (ty === 'shot-on-target' && new RegExp('saved .* by ' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\(').test(text)) inc.sv = 1;
      if (ty === 'yellow-card' && me) inc.yc = 1;
      const v = f(inc); if (v) pts.push([(+p.clock?.value || +c.time?.value || 0) / 60, v]);
    }
    tNow = state === 'post' ? Math.max(90, ...pts.map((x) => x[0])) : (parseInt(st.displayClock) || 0);
  }
  pts.sort((x, y) => x[0] - y[0]);
  return { pts, tNow, soccer, periods: perOf(sum) };
}
// Gráfica SVG: escalones naranjas (lo que lleva), línea discontinua (la línea de la apuesta), punteada (ritmo esperado)
function liveChart(series, line, proj, cur) {
  const W = 640, Hh = 200, padL = 44, padR = 54, padT = 16, padB = 26;
  const reg = series.soccer ? 90 : 48;
  const tMax = Math.max(reg, series.tNow);
  const yMax = Math.max(line, proj || 0, cur, 1) * 1.15;
  const x = (t) => padL + (t / tMax) * (W - padL - padR), y = (v) => padT + (1 - v / yMax) * (Hh - padT - padB);
  let d = `M${x(0)},${y(0)}`, acc = 0;
  for (const [t, v] of series.pts) { if (t > series.tNow + 0.01) break; d += ` H${x(t).toFixed(1)}`; acc += v; d += ` V${y(acc).toFixed(1)}`; }
  if (acc !== cur && series.tNow > 0) { d += ` H${x(series.tNow).toFixed(1)} V${y(cur).toFixed(1)}`; acc = cur; }
  d += ` H${x(series.tNow).toFixed(1)}`;
  // Marcas de periodo
  const marks = [];
  if (series.soccer) { marks.push([0, 45, '1T'], [45, 90, '2T']); if (tMax > 90) marks.push([90, tMax, '+']); }
  else { for (let i = 0; i < 4; i++) marks.push([i * 12, (i + 1) * 12, 'C' + (i + 1)]); for (let t = 48, k = 1; t < tMax; t += 5, k++) marks.push([t, t + 5, 'P' + k]); }
  const grid = marks.map(([a, b, l]) => `<line x1="${x(b)}" x2="${x(b)}" y1="${padT}" y2="${Hh - padB}" class="cg"/><text x="${(x(a) + x(b)) / 2}" y="${Hh - 6}" class="cl">${l}</text>`).join('');
  const projLine = proj != null ? `<line x1="${x(0)}" y1="${y(0)}" x2="${x(reg)}" y2="${y(proj)}" class="cp"/><text x="${x(reg) - 4}" y="${y(proj) - 6}" class="cl" text-anchor="end">${fmtL(num1(proj))}</text>` : '';
  return `<svg class="lchart" viewBox="0 0 ${W} ${Hh}" preserveAspectRatio="none" role="img" aria-label="Evolución en el partido">
    ${grid}<line x1="${padL}" x2="${W - padR}" y1="${y(0)}" y2="${y(0)}" class="ca"/>
    <text x="${padL - 6}" y="${y(0) + 4}" class="cl" text-anchor="end">0</text>
    <line x1="${padL}" x2="${W - padR}" y1="${y(line)}" y2="${y(line)}" class="cline"/><text x="${padL - 6}" y="${y(line) + 4}" class="cl b" text-anchor="end">${fmtL(line)}</text>
    ${projLine}<path d="${d}" class="cs"/><circle cx="${x(series.tNow)}" cy="${y(acc)}" r="4.5" class="cdot"/>
    <text x="${x(series.tNow) + 8}" y="${y(acc) + 4}" class="cl b">${cur}</text></svg>`;
}
// Marcador con los parciales por periodo
function scoreBoard(sum, path) {
  const comp = sum?.header?.competitions?.[0]; if (!comp) return '';
  const cs = comp.competitors || [], st = comp.status?.type || {};
  const soccer = path.startsWith('soccer');
  const H = cs.find((c) => c.homeAway === 'home'), A = cs.find((c) => c.homeAway === 'away');
  const [L, R] = soccer ? [H, A] : [A, H];
  const n = Math.max(...cs.map((c) => (c.linescores || []).length), 0);
  const lab = (i) => (soccer ? (i === 0 ? '1T' : i === 1 ? '2T' : 'Pr' + (i - 1)) : i < 4 ? i + 1 + '.º' : 'P' + (i - 3));
  const row = (c) => `<tr><td><b>${esc(c?.team?.abbreviation)}</b></td>${Array.from({ length: n }, (_, i) => `<td>${esc(c?.linescores?.[i]?.displayValue ?? '–')}</td>`).join('')}<td><b>${esc(c?.score ?? '–')}</b></td></tr>`;
  const logo = (c) => c?.team?.logos?.[0]?.href || c?.team?.logo || '';
  return `<div class="sboard"><div class="sbt">${logo(L) ? `<img src="${esc(logo(L))}" alt="">` : ''}<b>${esc(L?.team?.abbreviation)}</b></div>
    <div class="sbc"><b class="sbs">${esc(L?.score ?? 0)} – ${esc(R?.score ?? 0)}</b><span class="mut">${esc(st.state === 'pre' ? 'Aún no empieza' : st.shortDetail || '')}</span>
      ${n ? `<table class="sbl"><tr><td></td>${Array.from({ length: n }, (_, i) => `<th>${lab(i)}</th>`).join('')}<th>T</th></tr>${row(L)}${row(R)}</table>` : ''}</div>
    <div class="sbt r"><b>${esc(R?.team?.abbreviation)}</b>${logo(R) ? `<img src="${esc(logo(R))}" alt="">` : ''}</div></div>`;
}
// Tarjeta de un jugador dentro del directo
function liveLegCard(it, sum) {
  const L = liveStat(it), soccer = it.path.startsWith('soccer');
  const name = pName(it);
  const cur = L?.cur ?? 0, done = L?.state === 'post';
  const lp = propLiveP(it).p;
  const st = !L || L.state === 'pre' ? ['', 'Aún no empieza'] : done ? (lp === 1 ? ['ok', 'Acertada'] : ['bad', 'Fallada']) : lp >= 0.65 ? ['ok', 'Va bien'] : lp >= 0.35 ? ['warn', 'Ajustada'] : ['bad', 'En riesgo'];
  const ser = sum && L && L.state !== 'pre' ? statSeries(sum, it) : null;
  const box = L?.box || {};
  const tiles = soccer
    ? [['Goles', box.totalGoals], ['Tiros', box.totalShots], ['A puerta', box.shotsOnTarget], ['Asist.', box.goalAssists], ['Faltas', box.foulsCommitted], ['F. recib.', box.foulsSuffered], ['Offsides', box.offsides], ...(it.stat === 'SV' ? [['Atajadas', box.saves]] : [])]
    : [['MIN', L?.min], ['PTS', box.points], ['REB', box.reb], ['AST', box.ast], ['3PM', box.tpm], ['TC', box.fga != null ? `${box.fgm}-${box.fga}` : null]];
  const want = it.side === 'under' ? 'Menos' : 'Más';
  return `<div class="lcard lc-${st[0]}">
    <div class="lch"><div class="ph">${face(it.path, null, it.pid, name)}</div><div><b>${esc(name)}</b><div class="mut">${esc(propTxt(0, it.side, it.line))} ${esc(STATS[it.stat].label.toLowerCase())}</div></div>
      <div class="lcv"><b class="${st[0]}">${cur}</b><span class="mut"> / ${tgtL(it.line)}</span></div></div>
    <div class="tbar big ${st[0]}"><i style="width:${Math.min(100, (cur / Math.max(it.line * 1.07, cur, 0.5)) * 100)}%"></i><em style="left:${(it.line / Math.max(it.line * 1.07, cur, 0.5)) * 100}%"></em></div>
    <div class="${st[0]} tiny" style="margin:6px 0">${st[1]}${L && !done && L.state === 'in' && lp != null ? ` · prob. de acertar ahora ${pct1(lp)}` : ''}</div>
    ${ser ? liveChart(ser, it.line, it.proj, cur) : ''}
    ${L && L.state !== 'pre' ? `<div class="ltiles">${tiles.map(([k, v]) => `<div><span>${k}</span><b>${v ?? '–'}</b></div>`).join('')}</div>` : ''}
    ${ser ? `<p class="mut tiny">Naranja: lo que lleva · discontinua: tu línea · punteada: ritmo esperado según la proyección (${fmtL(num1(it.proj))}). Si va por encima de la punteada, va mejor de lo esperado.</p>` : ''}
  </div>`;
}
// Directo completo de una apuesta registrada (agrupado por partido)
function betLiveDetail(b) {
  const byEv = new Map();
  for (const it of b.legs) { if (!it.eventId || !it.path) continue; if (!byEv.has(it.eventId)) byEv.set(it.eventId, []); byEv.get(it.eventId).push(it); }
  return [...byEv.values()].map((legs) => {
    const sum = liveSum(legs[0]);
    if (sum === undefined) return `<div class="lbox"><p class="mut tiny">Cargando el directo…</p></div>`;
    if (!sum) return '';
    return `<div class="lbox">${scoreBoard(sum, legs[0].path)}${legs.map((it) => (it.pid ? liveLegCard(it, sum) : `<div class="lcard"><b>${esc(it.pick)}</b>${legLiveHtml(it)}</div>`)).join('')}</div>`;
  }).join('');
}
// Valor actual y estado de cada selección para la lista resumida
function legNow(it) {
  if (it.pid) {
    const L = liveStat(it), lp = propLiveP(it).p;
    const cls = !L || L.state === 'pre' ? 'pend' : L.state === 'post' ? (lp === 1 ? 'ok' : 'bad') : lp >= 0.5 ? 'ok' : 'warn';
    return { cls, val: L && L.state !== 'pre' ? `${L.cur ?? 0} / ${tgtL(it.line)}` : '' };
  }
  const g = gameLegLive(it);
  if (!g || g.state === 'pre') return { cls: 'pend', val: '' };
  return { cls: g.push ? 'warn' : g.state === 'post' ? (g.ok ? 'ok' : 'bad') : g.ok ? 'ok' : 'warn', val: g.score };
}

// ---------- Eventos ----------
document.addEventListener('click', (e) => {
  const t = e.target.closest('button,[data-open],[data-pl],[data-openpl],[data-team],[data-twk]');
  if (!t) return;
  // Página del equipo
  if (t.dataset.team) { e.stopPropagation(); const [sk, id] = t.dataset.team.split('|'); location.hash = teamHash(sk, id); return; }
  if (S.team && t.dataset.tmf) { S.team.mf = t.dataset.tmf; S.team.pg = 0; return render(); }
  if (S.team && t.dataset.tpg) { S.team.pg = Math.max(0, (S.team.pg || 0) + +t.dataset.tpg); return render(); }
  if (S.team && t.dataset.ttab) { S.team.tab = t.dataset.ttab; return render(); }
  if (S.team && t.dataset.twk != null) { S.team.wk = +t.dataset.twk; return render(); }
  if (S.team && t.dataset.twkstep) { S.team.wk = (S.team.wk ?? 0) + +t.dataset.twkstep; return render(); }
  // Lista de partidos
  if (t.dataset.lday) {
    S.calDay = addDays(S.calDay || todayKey(), +t.dataset.lday); if (S.lv.tab === 'fav') S.lv.tab = 'all';
    // más atrás de ayer: se piden los partidos de ese día
    if (S.calDay < addDays(todayKey(), -1) && !S.pastDays.has(S.calDay)) { S.pastDays.add(S.calDay); S.pastBusy = true; load().finally(() => { S.pastBusy = false; render(); }); }
    return render();
  }
  if (t.dataset.lvtab) { S.lv.tab = t.dataset.lvtab; return render(); }
  if (t.dataset.lf) { S.lv.filter = S.lv.filter === t.dataset.lf ? '' : t.dataset.lf; return render(); }
  if (t.dataset.lodds) { S.lv.odds = !S.lv.odds; store.set('lvOdds', S.lv.odds); return render(); }
  if (t.dataset.lgtoggle) { S.lv.closed[t.dataset.lgtoggle] = !S.lv.closed[t.dataset.lgtoggle]; return render(); }
  if (t.dataset.lcomp) { if (S.liga === 'fc') { S.fc = t.dataset.lcomp; store.set('fc', S.fc); } S.lv.tab = 'all'; return render(); }
  if (t.dataset.mfav) { e.stopPropagation(); const f = getMFavs(); f.has(t.dataset.mfav) ? f.delete(t.dataset.mfav) : f.add(t.dataset.mfav); store.set(mfavKey(), [...f]); return render(); }
  if (t.dataset.feat) { S.lv.feat += +t.dataset.feat; return render(); }
  if (t.dataset.featgo) { S.lv.feat = +t.dataset.featgo; return render(); }
  if (t.dataset.fcf) { S.fc = t.dataset.fcf; store.set('fc', S.fc); return render(); }
  if (t.dataset.dteam) { S.detail.team = t.dataset.dteam; return render(); }
  if (t.dataset.mq) { S.detail.mq = t.dataset.mq; return render(); }
  if (t.dataset.cq != null) { S.detail.q = +t.dataset.cq; return render(); }
  if (t.dataset.allbk) { S.detail.allBk = !S.detail.allBk; return render(); }
  if (t.dataset.gmode) { S.detail.gmode = t.dataset.gmode; return render(); }
  if (t.dataset.bx) { S.detail.bx = t.dataset.bx; return render(); }
  if (t.dataset.bxs) { S.detail.bxs = t.dataset.bxs; return render(); }
  // Props
  const P = S.props;
  if (t.dataset.pstat) { P.stat = t.dataset.pstat; return render(); }
  if (t.dataset.ptramo) { P.tramo = t.dataset.ptramo; return render(); }
  if (t.dataset.pview) { P.view = t.dataset.pview; return render(); }
  if (t.dataset.ppos) { P.pos = t.dataset.ppos; return render(); }
  if (t.dataset.ptoggle) { P[t.dataset.ptoggle] = !P[t.dataset.ptoggle]; return render(); }
  if (t.dataset.fav) { const f = getFavs(); f.has(t.dataset.fav) ? f.delete(t.dataset.fav) : f.add(t.dataset.fav); store.set(favKey(), [...f]); return render(); }
  if (t.dataset.qadd) return quickAddProp(t.dataset.qadd);
  // Mercados de partido con línea ajustable
  if (t.dataset.gadd) { e.stopPropagation(); return addGameLeg(t.dataset.gadd); }
  if (t.dataset.mstep) {
    const [k, d] = t.dataset.mstep.split('|'), M = mstate(), q = k === 'ah' ? 4 : 2;
    const min = k === 'ah' ? -10 : k === 'usp' ? -60 : 0.5;
    M[k] = Math.max(min, Math.round(((M[k] ?? 0) + parseFloat(d)) * q) / q);
    return render();
  }
  if (t.dataset.mset) { const [k, v] = t.dataset.mset.split('|'); mstate()[k] = v; return render(); }
  if (t.dataset.betopen) { S.betOpen = S.betOpen === t.dataset.betopen ? null : t.dataset.betopen; return render(); }
  if (t.dataset.openpl) { const [evId, side, pid, stat] = t.dataset.openpl.split('|'); S.pendingStat = stat; location.hash = `#p/${evId}/j/${side}/${pid}`; return; }
  // Perfil del jugador
  if (t.dataset.pl) { location.hash = `#p/${encodeURIComponent(S.detail.id)}/j/${t.dataset.pl}`; return; }
  if (t.dataset.act === 'pback') { if (history.length > 1) history.back(); else location.hash = '#p/' + S.detail.id; return; }
  if (t.dataset.pick) { S.detail.pick = t.dataset.pick; return render(); }
  if (t.dataset.line) { const c = playerCtx(); if (c) setLine(t.dataset.line === 'reset' ? 'reset' : c.line + parseFloat(t.dataset.line)); return render(); }
  if (t.dataset.tramo) { S.detail.pf.tramo = t.dataset.tramo; return render(); }
  if (t.dataset.pfs) { S.detail.pf.side = t.dataset.pfs; return render(); }
  if (t.dataset.act === 'propadd') return togglePropSlip();
  // Boleto
  if (t.dataset.slipmode) { S.slipMode = t.dataset.slipmode; return render(); }
  if (t.dataset.act === 'regcombo') return registerBet('combo');
  if (t.dataset.act === 'regsingles') return registerBet('single');
  if (t.dataset.delbet) { if (confirm('¿Borrar esta apuesta de tu registro?')) { setBets(getBets().filter((b) => b.id !== t.dataset.delbet)); render(); } return; }
  if (t.id === 'googleBtn') return googleLogin();
  if (t.dataset.auth) return setAuthMode(t.dataset.auth);
  if (t.dataset.act === 'account') return isGuest() ? showLogin('signup') : (S.detail && (location.hash = ''), document.querySelector('[data-tab=perfil]').click());
  if (t.dataset.act === 'signup' || t.dataset.act === 'login') return showLogin(t.dataset.act);
  if (t.dataset.act === 'guest') return hideLogin();
  if (t.dataset.act === 'reset') return resetPassword();
  if (t.id === 'themeBtn') { const th = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light'; document.documentElement.dataset.theme = th; return store.set('theme', th); }
  if (t.dataset.liga) {
    S.liga = t.dataset.liga; store.set('liga', S.liga);
    document.querySelectorAll('#leagues button').forEach((b) => b.classList.toggle('on', b === t));
    if (S.user) load(); return;
  }
  if (t.dataset.tab) {
    S.tab = t.dataset.tab;
    document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', b === t));
    if (S.detail || S.team) { location.hash = ''; return; } // sale del partido o del equipo: route() pinta la pestaña
    window.scrollTo(0, 0); return render();
  }
  if (t.dataset.add) {
    e.stopPropagation();
    const [ai, mi, oi] = t.dataset.add.split('|').map(Number);
    const a = S.analysis[ai]; toggleSlip(a, a.markets[mi], a.markets[mi].outcomes[oi]);
    return;
  }
  if (t.dataset.del != null) { const s = getSlip(); s.splice(+t.dataset.del, 1); setSlip(s); return render(); }
  if (t.dataset.open != null) { location.hash = '#p/' + t.dataset.open; return; }
  if (t.dataset.dtab) { S.detail.tab = t.dataset.dtab; return render(); }
  if (t.dataset.hist) { const [k, v] = t.dataset.hist.split(':'); S.detail.hist[k] = isNaN(+v) ? v : +v; return render(); }
  if (t.dataset.stat) { S.detail.stat = t.dataset.stat; return render(); }
  const act = t.dataset.act;
  if (act === 'back') { if (history.length > 1 && location.hash) history.back(); else location.hash = ''; return; }
  if (act === 'reload') load();
  if (act === 'logout') logout();
  if (act === 'clear') { setSlip([]); render(); }
});
$('#authForm').addEventListener('submit', submitAuth);
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'liveChk') { S.live = t.checked; store.set('live', S.live); schedule(); renderStatus(); }
  if (t.id === 'fcSel') { S.fc = t.value; store.set('fc', S.fc); load(); }
  if (t.id === 'bankIn') store.set('bank:' + S.user.uid, +t.value || 0);
  if (t.dataset.stake != null) { const s = getSlip(); s[+t.dataset.stake].stake = +t.value || 0; setSlip(s); render(); }
  if (t.dataset.legodd != null) { const s = getSlip(); s[+t.dataset.legodd].price = parseOdd(t.value); s[+t.dataset.legodd].book = parseOdd(t.value) ? 'tu casa' : ''; setSlip(s); render(); }
  if (t.dataset.legstake != null) { const s = getSlip(); s[+t.dataset.legstake].stake = t.value; setSlip(s); render(); }
  if (t.id === 'pGame') { S.props.game = t.value; render(); }
  if (t.id === 'regStake') { S.regStake = t.value; render(); }
  if (t.id === 'regOdds') { S.regOdds = t.value; render(); }
  if (t.id === 'lineIn') { if (t.value !== '') setLine(+t.value - 0.5); render(); }
  if (t.id === 'priceIn') { const c = playerCtx(); if (c) { (S.detail.price ||= {})[c.key] = +t.value > 1 ? +t.value : undefined; } render(); }
  if (t.id === 'minMin') { S.detail.pf.minMin = +t.value; render(); }
  if (t.id === 'restSel') { S.detail.pf.rest = t.value; render(); }
});
// Mientras se arrastra el filtro de minutos, solo actualiza el número
document.addEventListener('input', (e) => { if (e.target.id === 'minMin') e.target.nextElementSibling.textContent = e.target.value; });

// ---------- Partidos reales vía ESPN (sin API key) ----------
// Partidos de hoy y próximos días, marcadores en vivo y cuotas de DraftKings (solo para comparar).
const amToDec = (s) => {
  if (s == null) return null;
  const t = String(s).trim().toUpperCase();
  if (t === 'EVEN' || t === 'EV') return 2;
  const a = parseFloat(t); if (!isFinite(a) || a === 0) return null;
  return Math.round((a > 0 ? 1 + a / 100 : 1 + 100 / -a) * 100) / 100;
};
const recs = (c) => {
  const r = {}; for (const x of c.records || []) r[x.type] = x.summary; return r; // total, home, road
};
async function fetchEspn() {
  // 7 noches desde hoy (+1 día para los partidos de madrugada de la última). En fútbol, todas las ligas y copas.
  // desde ayer (para ver los finalizados) hasta 7 noches adelante
  const base = Array.from({ length: 9 }, (_, i) => limaDay(Date.now() - 6 * 36e5 + (i - 1) * 864e5));
  // días pasados que el usuario abrió (y el siguiente, por los partidos de madrugada)
  const dates = [...new Set([...base, ...[...S.pastDays].flatMap((k) => [k, addDays(k, 1)])])].map((d) => d.replace(/-/g, ''));
  const far = Array.from({ length: DAY_FAR - 7 }, (_, i) => limaDay(Date.now() - 6 * 36e5 + (i + 8) * 864e5).replace(/-/g, '')); // la final de la Liga 1 está a más de una semana
  const jobs = leagueKeys().flatMap((sk) => (FAR_LG.includes(sk) ? [...dates, ...far] : dates).map((d) => ({ sk, path: ESPN[sk], d })));
  const pages = await Promise.all(jobs.map((j) => fetch(`https://site.api.espn.com/apis/site/v2/sports/${j.path}/scoreboard?dates=${j.d}`).then((r) => (r.ok ? r.json() : { events: [] })).catch(() => ({ events: [] }))));
  const seen = new Set(), raw = [];
  pages.forEach((p, i) => { for (const e of p.events || []) if (!seen.has(e.id)) { seen.add(e.id); raw.push([e, jobs[i].sk, jobs[i].path, p.leagues?.[0]?.logos?.[0]?.href]); } });
  if (!raw.length && pages.every((p) => !p.events)) throw new Error('No se pudo conectar con ESPN');

  return raw.map(([e, sk, path, lgLogo]) => {
    const c = e.competitions[0];
    const home = c.competitors.find((x) => x.homeAway === 'home'), away = c.competitors.find((x) => x.homeAway === 'away');
    const tbd = (n) => (/^TBD/.test(n) ? 'Por definir' : n), H = tbd(home.team.displayName), A = tbd(away.team.displayName);
    const o = (c.odds || [])[0];
    const cur = (x) => x?.close?.odds ?? x?.current?.odds ?? x?.open?.odds;
    const markets = [], lines = {};
    if (o) {
      const mh = amToDec(cur(o.moneyline?.home)), ma = amToDec(cur(o.moneyline?.away)), md = amToDec(o.drawOdds?.moneyLine);
      if (mh && ma) { markets.push({ key: 'h2h', outcomes: [{ name: H, price: mh }, { name: A, price: ma }, ...(md ? [{ name: 'Draw', price: md }] : [])] }); Object.assign(lines, { mlHome: mh, mlAway: ma, mlDraw: md }); }
      const ov = o.total?.over?.close || o.total?.over?.open, un = o.total?.under?.close || o.total?.under?.open;
      const line = parseFloat(String(ov?.line ?? o.overUnder ?? '').replace(/^[ou]/i, ''));
      if (ov && un && isFinite(line) && amToDec(ov.odds) && amToDec(un.odds)) { markets.push({ key: 'totals', outcomes: [{ name: 'Over', point: line, price: amToDec(ov.odds) }, { name: 'Under', point: line, price: amToDec(un.odds) }] }); Object.assign(lines, { total: line, overPrice: amToDec(ov.odds), underPrice: amToDec(un.odds) }); }
      else if (isFinite(+o.overUnder)) lines.total = +o.overUnder;
      const sh = o.pointSpread?.home?.close || o.pointSpread?.home?.open, sa = o.pointSpread?.away?.close || o.pointSpread?.away?.open;
      if (sh && sa && amToDec(sh.odds) && amToDec(sa.odds)) { markets.push({ key: 'spreads', outcomes: [{ name: H, point: parseFloat(sh.line), price: amToDec(sh.odds) }, { name: A, point: parseFloat(sa.line), price: amToDec(sa.odds) }] }); Object.assign(lines, { spreadHome: parseFloat(sh.line), spreadHomePrice: amToDec(sh.odds), spreadAwayPrice: amToDec(sa.odds) }); }
    }
    return {
      id: e.id, sport_key: sk, commence_time: e.date, home_team: H, away_team: A,
      home_logo: home.team.logo, away_logo: away.team.logo,
      path, league_logo: lgLogo, home_id: String(home.team.id), away_id: String(away.team.id),
      // la final de la Libertadores es a partido único en sede neutral (ESPN no siempre lo marca)
      neutral: !!c.neutralSite || e.season?.slug === 'final', stage: e.season?.slug || '',
      // líderes del partido (NBA/NFL); antes de empezar ESPN pone promedios de temporada, por eso solo en vivo o final
      leaders: e.status.type.state === 'pre' ? [] : c.competitors.flatMap((cp) => (cp.leaders || []).filter((l) => ['rating', 'passingYards', 'rushingYards', 'receivingYards'].includes(l.name))
        .map((l) => ({ cat: l.name, side: cp.homeAway, line: l.leaders?.[0]?.displayValue, name: l.leaders?.[0]?.athlete?.displayName, pid: l.leaders?.[0]?.athlete?.id }))),
      home_abbr: (H === 'Por definir' ? 'P/D' : home.team.abbreviation) || H.slice(0, 3).toUpperCase(), away_abbr: (A === 'Por definir' ? 'P/D' : away.team.abbreviation) || A.slice(0, 3).toUpperCase(),
      home_rec: recs(home), away_rec: recs(away),
      total: lines.total ?? null, lines,
      done: e.status.type.completed, state: e.status.type.state, detail: e.status.type.shortDetail, clock: e.status.displayClock,
      score: e.status.type.state === 'pre' ? null : [away.score, home.score],
      pred: S.events.find((x) => x.id === e.id)?.pred, // se mantiene mientras se recalcula
      // predicción de antes del partido: si la última vez seguía sin empezar, esa es la de antes
      prePred: ((o) => o?.prePred || (o?.state === 'pre' ? o.pred : undefined))(S.events.find((x) => x.id === e.id)),
      goals: goalsOf(c),
      // eliminatorias a dos partidos: 1 = ida, 2 = vuelta; global de ESPN y global de antes de empezar
      leg: c.leg?.value && (c.series?.totalCompetitions ?? 2) > 1 ? c.leg.value : null,
      agg: home.aggregateScore != null && away.aggregateScore != null ? [+home.aggregateScore, +away.aggregateScore] : null,
      agg0: ((o) => o?.agg0 || (o?.state === 'pre' ? o.agg : null))(S.events.find((x) => x.id === e.id)),
      // parciales por cuarto (NBA/NFL): [visitante, local]
      qs: path.startsWith('soccer') ? null : [away, home].map((x) => (x.linescores || []).map((l) => +l.displayValue || 0)),
      provider: o?.provider?.name || 'DraftKings',
      bookmakers: markets.length ? [{ key: 'draftkings', title: o?.provider?.name || 'DraftKings', markets }] : [],
    };
  }).sort((a, b) => (a.state === 'post') - (b.state === 'post') || new Date(a.commence_time) - new Date(b.commence_time));
}

// Navegación: #p/<id> abre la página del partido; el botón atrás del navegador vuelve
function route() {
  // #e/<liga>/<equipo>: página del equipo
  const te = location.hash.match(/^#e\/([^/]+)\/([^/]+)$/);
  S.team = te ? (S.team && S.team.sk === te[1] && S.team.id === te[2] ? S.team : { sk: te[1], id: te[2], mf: 'done', pg: 0, tab: 'tabla', wk: null }) : null;
  // #p/<partido>  ·  #p/<partido>/j/<home|away>/<jugador>
  const m =location.hash.match(/^#p\/([^/]+)(?:\/j\/(home|away)\/(.+))?$/);
  if (!m) { S.detail = null; }
  else {
    const id = decodeURIComponent(m[1]), prev = S.detail && S.detail.id === id ? S.detail : null;
    // Al entrar y salir del perfil se conservan mercado, líneas, filtros y pestaña
    const tab0 = m[2] || prev?.tab || 'partido';
    S.detail = { id, tab: tab0 === 'home' || tab0 === 'away' ? 'players' : tab0, team: m[2] || prev?.team || null, hist: prev?.hist || { team: 'home', n: 10, side: 'all' },
      stat: prev?.stat, lines: prev?.lines || {}, m: prev?.m, price: prev?.price || {}, pick: prev?.pick || 'over',
      pf: prev?.pf || { tramo: 'l10', side: 'all', minMin: 0, rest: 'all' }, pside: m[2] || null, player: m[3] || null };
    if (m[3] && prev?.player !== m[3]) S.detail.pf = { tramo: 'l10', side: 'all', minMin: 0, rest: 'all' };
    if (S.pendingStat) { S.detail.stat = S.pendingStat; S.pendingStat = null; } // al abrir un jugador desde Props
  }
  window.scrollTo(0, 0);
  if (S.user) render();
}
window.addEventListener('hashchange', route);

// ---------- Inicio ----------
route();
document.querySelectorAll('#leagues button').forEach((b) => b.classList.toggle('on', b.dataset.liga === S.liga));
initAuth();
