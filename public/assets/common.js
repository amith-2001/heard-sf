/* Heard SF shared data, theme and Firebase wiring (no build step). */
(() => {
const HS = window.HS = {};

/* ---------- theme ---------- */
HS.setTheme = t => {
  document.documentElement.dataset.theme = t;
  try { localStorage.setItem('hs.theme', t); } catch (e) {}
  document.querySelectorAll('[data-theme-btn]').forEach(b => b.setAttribute('aria-pressed', b.dataset.themeBtn === t));
  document.dispatchEvent(new CustomEvent('hs:theme', { detail: t }));
};
try { const t = localStorage.getItem('hs.theme'); if (t) document.documentElement.dataset.theme = t; } catch (e) {}
document.addEventListener('click', e => { const b = e.target.closest('[data-theme-btn]'); if (b) HS.setTheme(b.dataset.themeBtn); });
document.addEventListener('DOMContentLoaded', () => HS.setTheme(document.documentElement.dataset.theme || 'fog'));

HS.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
HS.ago = ms => { const s = Math.max(0, (Date.now() - ms) / 1000); return s < 60 ? 'just now' : s < 3600 ? Math.round(s / 60) + ' min ago' : s < 86400 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' d ago'; };

/* ---------- city constants ---------- */
HS.POP = 79500; // ~equal population per district after 2022 redistricting
HS.DIST = {
  1: 'Richmond', 2: 'Marina · Pacific Heights', 3: 'North Beach · Chinatown · FiDi', 4: 'Sunset',
  5: 'Haight · Western Addition · Tenderloin', 6: 'SoMa · Mission Bay · Treasure Island', 7: 'West of Twin Peaks',
  8: 'Castro · Noe Valley', 9: 'Mission · Bernal · Portola', 10: 'Bayview · Potrero · Visitacion Valley',
  11: 'Excelsior · Outer Mission · Ingleside'
};
HS.short = d => HS.DIST[d].split(' · ')[0];
HS.GAP = new Set([4, 11]); // low 311 volume and many limited-English households
HS.CONCERNS = [
  { k: 'housing', n: 'Housing & rent', v: '--s1' }, { k: 'health', n: 'Healthcare costs', v: '--s2' },
  { k: 'jobs', n: 'Jobs & skills', v: '--s3' }, { k: 'cost', n: 'Cost of living', v: '--s4' },
  { k: 'safety', n: 'Safety', v: '--s5' }, { k: 'streets', n: 'Streets & cleanliness', v: '--s6' },
  { k: 'transit', n: 'Transit', v: '--s7' }, { k: 'mental', n: 'Mental health & addiction', v: '--s8' }
];
HS.GROUPS = [
  { k: 'seniors', n: 'Seniors', a: 'SE' }, { k: 'renters', n: 'Renters', a: 'RE' },
  { k: 'families', n: 'Families with kids', a: 'FA' }, { k: 'immig', n: 'Immigrants & English learners', a: 'IM' },
  { k: 'workers', n: 'Service & gig workers', a: 'WO' }, { k: 'smallbiz', n: 'Small business owners', a: 'SB' },
  { k: 'youth', n: 'Youth, 16–24', a: 'YO' }, { k: 'unhoused', n: 'Unhoused neighbors', a: 'UN' }
];
HS.concern = k => HS.CONCERNS.find(c => c.k === k) || HS.CONCERNS[0];
HS.group = k => HS.GROUPS.find(g => g.k === k) || HS.GROUPS[1];

/* ---------- sample baseline (clearly labeled in the UI) ---------- */
const GW = {
  seniors: { health: 1, transit: .7, cost: .7, safety: .6, housing: .5, streets: .4, mental: .3, jobs: .1 },
  renters: { housing: 1, cost: .8, safety: .4, transit: .5, streets: .4, health: .4, jobs: .4, mental: .3 },
  families: { cost: 1, housing: .8, safety: .7, health: .6, transit: .4, streets: .5, jobs: .4, mental: .3 },
  immig: { jobs: .9, cost: .9, housing: .8, health: .8, safety: .5, transit: .4, streets: .3, mental: .3 },
  workers: { jobs: 1, cost: .9, housing: .8, transit: .7, health: .6, safety: .4, streets: .3, mental: .4 },
  smallbiz: { safety: 1, streets: .9, cost: .7, jobs: .5, housing: .3, transit: .4, health: .4, mental: .5 },
  youth: { jobs: .9, housing: .7, transit: .7, mental: .7, cost: .6, safety: .5, streets: .3, health: .3 },
  unhoused: { housing: 1, mental: 1, health: .8, safety: .7, streets: .5, jobs: .4, cost: .4, transit: .2 }
};
const DM = {
  housing: { 5: 1.2, 6: 1.2, 9: 1.3, 10: 1.1, 3: 1.1 }, streets: { 6: 1.3, 5: 1.2, 9: 1.3, 3: 1.1 },
  safety: { 3: 1.2, 5: 1.2, 6: 1.3, 10: 1.2 }, mental: { 5: 1.4, 6: 1.5, 9: 1.1 },
  jobs: { 10: 1.3, 11: 1.2, 4: 1.1 }, cost: { 11: 1.2, 10: 1.2, 4: 1.15, 9: 1.1 },
  transit: { 4: 1.2, 7: 1.2, 11: 1.2, 1: 1.1 }, health: { 4: 1.2, 11: 1.2, 10: 1.15, 1: 1.1 }
};
HS.topConcernOf = g => Object.entries(GW[g]).sort((a, b) => b[1] - a[1])[0][0];
function rnd(a, b, c) { let h = 2166136261; for (const ch of a + '|' + b + '|' + c) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return ((h >>> 0) % 1000) / 1000; }
HS.baseline = (g, d, c, r311) => {
  const base = (GW[g][c] || .2) * ((DM[c] && DM[c][d]) || 1);
  const v = Math.min(1, base * (.72 + .5 * rnd(g, d, c)));
  const vol = (r311 && r311[d] ? r311[d] : 6000) / 11092;
  const n = Math.round((4 + 46 * vol) * (.5 + rnd(d, c, g)) * ((GW[g][c] || .2) + .2));
  return { v, n };
};

/* ---------- snapshot of real city data (used until Firestore answers) ---------- */
HS.SNAPSHOT = {
  updated: '2026-12-15T03:00:00Z',
  r311: { 1: 3870, 2: 5352, 3: 9170, 4: 2751, 5: 9903, 6: 10935, 7: 3446, 8: 6578, 9: 11092, 10: 5857, 11: 4345 },
  total311: 73770, latest311: '2026-12-14T23:50:58',
  top311: [['Street and Sidewalk Cleaning', 27186], ['Parking Enforcement', 15221], ['General Request', 5361], ['Graffiti Public', 3793], ['Blocked Street and Sidewalk', 3552], ['Encampment', 3288]],
  evictions: [['Financial District/South Beach', 250], ['Tenderloin', 202], ['Mission', 175], ['South of Market', 110], ['Nob Hill', 61], ['Bayview Hunters Point', 60]],
  agenda: { body: 'Board of Supervisors', date: '12/8/2026', count: 61, items: [
    { file: '261104', title: 'Administrative Code - Evictions Due to Nuisance', type: 'Ordinance', summary: 'Raise the threshold for evicting tenants over nuisance and extend the window to sue over wrongful eviction to three years.' },
    { file: '261117', title: 'Agreement Amendment - Westside Community Mental Health Center Inc. - Not to Exceed $17,525,883', type: 'Resolution', summary: 'Outpatient mental health services with a focus on the African American community.' },
    { file: '261121', title: 'Agreement Amendment - The Regents of the University of California - Opiate Treatment Outpatient Program Services - Not to Exceed $43,781,617', type: 'Resolution', summary: 'Opioid treatment program extended through 2029.' },
    { file: '261210', title: 'Grant Agreement - Larkin Street Youth Services - Bridge Transitional Housing - Not to Exceed $15,206,400', type: 'Resolution', summary: 'Transitional housing and services for young people, 2027–2032.' },
    { file: '261211', title: 'Grant Agreement Amendment - Brilliant Corners - Flexible Housing Subsidy Pool - Not to Exceed $28,831,105', type: 'Resolution', summary: 'Flexible housing subsidy pool.' },
    { file: '261269', title: 'Accept and Expend Grant - Crankstart Foundation - Permitting Reform - $6,500,000', type: 'Resolution', summary: 'Grant to speed up permitting.' }
  ] }
};
/* agenda files the simulator has a model for */
HS.SIM_FILES = ['261104', '261117', '261121', '261210', '261211', '261269'];

/* ---------- Firebase (compat SDK, config served by Firebase Hosting) ---------- */
HS.db = null;
HS.ready = (async () => {
  try {
    if (!window.firebase) throw new Error('Firebase SDK did not load');
    const res = await fetch('/__/firebase/init.json');
    if (!res.ok) throw new Error('No Firebase config at this address');
    firebase.initializeApp(await res.json());
    HS.db = firebase.firestore();
    return true;
  } catch (e) { console.warn('[HeardSF] running on the built-in snapshot:', e.message); return false; }
})();
})();
