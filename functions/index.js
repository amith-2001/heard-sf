/* Heard SF Cloud Functions: intake agent, group agents, city data refresh. */
const { onDocumentCreated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onRequest } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const admin = require('firebase-admin');

admin.initializeApp();
const db = admin.firestore();
const FV = admin.firestore.FieldValue;
setGlobalOptions({ region: 'us-central1', maxInstances: 5, timeoutSeconds: 300, memory: '512MiB' });

const RUNWARE = 'https://api.runware.ai/v1/messages';
const FAST = 'anthropic:claude@haiku-5.5';   // intake triage + simulator voices: fast and cheap
const SMART = 'anthropic:claude@sonnet-5.5'; // hourly group briefs: better synthesis
const CONCERNS = ['housing', 'health', 'jobs', 'cost', 'safety', 'streets', 'transit', 'mental'];
const CONCERN_NAMES = { housing: 'Housing & rent', health: 'Healthcare costs', jobs: 'Jobs & skills', cost: 'Cost of living', safety: 'Safety', streets: 'Streets & cleanliness', transit: 'Transit', mental: 'Mental health & addiction' };
const GROUPS = { seniors: 'Seniors', renters: 'Renters', families: 'Families with kids', immig: 'Immigrants & English learners', workers: 'Service & gig workers', smallbiz: 'Small business owners', youth: 'Youth, 16-24', unhoused: 'Unhoused neighbors' };
const GROUP_QUERY = {
  seniors: 'San Francisco seniors Medicare cost', renters: 'San Francisco rent increase eviction', families: 'San Francisco childcare cost family',
  immig: 'San Francisco immigrant families', workers: 'San Francisco service workers wages', smallbiz: 'San Francisco small business closing',
  youth: 'San Francisco young adults jobs housing', unhoused: 'San Francisco homeless shelter housing'
};

/* ---------- helpers ---------- */
async function claude(system, user, maxTokens = 700, model = FAST) {
  const r = await fetch(RUNWARE, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RUNWARE_API_KEY}`, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages: [{ role: 'user', content: user }] })
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Runware ' + r.status + ': ' + JSON.stringify(j).slice(0, 300));
  const text = (j.content || []).map(c => c.text || '').join('');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < 0) throw new Error('No JSON in model reply: ' + text.slice(0, 200));
  return JSON.parse(text.slice(a, b + 1));
}

async function glasserReddit(query) {
  const r = await fetch('https://api.glasser.ai/v1/solutions/gtm/social_research', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.GLASSER_API_KEY}`, 'content-type': 'application/json', 'Idempotency-Key': 'hs-' + Date.now() + '-' + Math.random().toString(36).slice(2) },
    body: JSON.stringify({ platform: 'reddit', mode: 'search', query })
  });
  const j = await r.json();
  if (!r.ok) throw new Error('Glasser ' + r.status + ': ' + JSON.stringify(j).slice(0, 300));
  return ((j.output && j.output.items) || []).slice(0, 8).map(i => ({ title: (i.title || '').slice(0, 160), url: i.url, likes: i.likes || 0, text: (i.text || '').slice(0, 400), at: i.published_at || null }));
}

const setAgent = (g, data) => db.doc('agents/' + g).set({ ...data, touched: Date.now() }, { merge: true });

/* ---------- 1. intake agent: every new resident report ---------- */
async function processSubmission(id, s) {
  const group = GROUPS[s.group] ? s.group : 'renters';
  const district = Number.isInteger(s.district) && s.district >= 0 && s.district <= 11 ? s.district : 0;
  await setAgent(group, { status: `reading a new report${district ? ' from D' + district : ''}`, busy: true });
  let out;
  try {
    out = await claude(
      'You triage resident reports for a San Francisco civic listening tool. Reply with JSON only.',
      `Resident report (may be in any language):\n"""${String(s.text).slice(0, 2000)}"""\nSelf-described group: ${GROUPS[group]}. District: ${district || 'unknown'}.\n\nReturn JSON: {"concern": one of ${JSON.stringify(CONCERNS)}, "language": name of the language it was written in, "quote": a faithful first-person English rendering in at most 35 words with every name, address, phone number and other identifying detail removed, "urgency": 1-5, "publishable": false only if it is spam, abuse, or not about life in the city}`,
      400);
  } catch (e) {
    console.error('triage failed', e.message);
    out = { concern: 'cost', language: 'Unknown', quote: String(s.text).slice(0, 200), urgency: 2, publishable: false };
  }
  const concern = CONCERNS.includes(out.concern) ? out.concern : 'cost';
  const isPublic = !!out.publishable && s.consent !== false;
  await db.doc('voices/' + id).set({
    quote: isPublic ? String(out.quote || '').slice(0, 300) : null, lang: out.language || 'English', original: out.language && !/english/i.test(out.language) && isPublic ? String(s.text).slice(0, 240) : null,
    concern, group, district: district || null, kind: s.kind === 'idea' ? 'idea' : 'concern', urgency: Number(out.urgency) || 2,
    ts: Date.now(), sample: !!s.sample, public: isPublic
  });
  if (district) await db.doc('stats/matrix').set({ cells: { [`${group}|${district}|${concern}`]: FV.increment(1) }, total: FV.increment(1) }, { merge: true });
  else await db.doc('stats/matrix').set({ total: FV.increment(1) }, { merge: true });
  await setAgent(group, { status: 'listening for new reports', busy: false, reports: FV.increment(1) });
}
exports.onSubmission = onDocumentCreated('submissions/{id}', ev => processSubmission(ev.params.id, ev.data.data()));

/* ---------- 2. group agents: hourly briefs ---------- */
async function runGroupAgent(g, { withGlasser }) {
  await setAgent(g, { status: 'reading recent reports', busy: true });
  const vs = await db.collection('voices').where('group', '==', g).orderBy('ts', 'desc').limit(40).get();
  const all = vs.docs.map(d => d.data()), voices = all.filter(v => v.quote);
  let web = (await db.doc('agents/' + g).get()).get('web') || [];
  if (withGlasser) {
    await setAgent(g, { status: 'pulling Reddit threads via Glasser', busy: true });
    try { web = await glasserReddit(GROUP_QUERY[g]); } catch (e) { console.error('glasser', g, e.message); }
  }
  await setAgent(g, { status: 'writing a brief with Claude via Runware', busy: true });
  const counts = {}; all.forEach(v => { counts[v.concern] = (counts[v.concern] || 0) + 1; });
  const brief = await claude(
    `You are the ${GROUPS[g]} agent for Heard SF, a civic listening tool for San Francisco's Board of Supervisors. You speak for this group faithfully: use only the reports and posts given, never invent facts or numbers. Reply with JSON only.`,
    `Resident reports from ${GROUPS[g]} (newest first):\n${voices.map(v => `- D${v.district || '?'} [${v.concern}] ${v.quote}`).join('\n') || '(none yet)'}\n\nCounts by concern: ${JSON.stringify(counts)}\n\nRecent public Reddit posts found for this group:\n${web.map(w => `- ${w.title} (${w.likes} upvotes)`).join('\n') || '(none)'}\n\nReturn JSON: {"headline": at most 12 words, the single most important thing the Board should hear from this group, "summary": at most 55 words, "topConcerns": [up to 3 of {"concern": one of ${JSON.stringify(CONCERNS)}, "note": at most 18 words}], "quietDistricts": district numbers (1-11) with few or no reports from this group, "outreach": at most 25 words on how to hear from the people missing from these reports}`,
    700, SMART);
  await setAgent(g, {
    headline: String(brief.headline || '').slice(0, 140), summary: String(brief.summary || '').slice(0, 500),
    topConcerns: (brief.topConcerns || []).filter(t => CONCERNS.includes(t.concern)).slice(0, 3).map(t => ({ concern: t.concern, note: String(t.note || '').slice(0, 160) })),
    quiet: (brief.quietDistricts || []).filter(n => n >= 1 && n <= 11).slice(0, 6), outreach: String(brief.outreach || '').slice(0, 240),
    web: web.slice(0, 5).map(w => ({ title: w.title, url: w.url, likes: w.likes })), updated: Date.now(), status: 'listening for new reports', busy: false
  });
}
async function runAgents() {
  const meta = await db.doc('stats/meta').get();
  const lastGlasser = meta.get('lastGlasser') || 0, withGlasser = Date.now() - lastGlasser > 6 * 3600e3; // paid data: at most every 6 hours
  for (const g of Object.keys(GROUPS)) {
    try { await runGroupAgent(g, { withGlasser }); } catch (e) { console.error('agent', g, e.message); await setAgent(g, { status: 'listening for new reports', busy: false }); }
  }
  if (withGlasser) await db.doc('stats/meta').set({ lastGlasser: Date.now() }, { merge: true });
}
exports.groupAgents = onSchedule({ schedule: 'every 60 minutes', timeoutSeconds: 540 }, runAgents);

/* ---------- 3. city data: 311, evictions, Board of Supervisors agenda ---------- */
const clean = s => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
async function socrata(id, q) { const r = await fetch(`https://data.sfgov.org/resource/${id}.json?${q}`); if (!r.ok) throw new Error('DataSF ' + r.status); return r.json(); }
async function refreshCity() {
  const since = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 19), year = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 19);
  const out = { updated: new Date().toISOString() };
  try {
    const byD = await socrata('vw6y-z8j6', `$select=supervisor_district,count(*)%20as%20n&$where=requested_datetime>'${since}'&$group=supervisor_district`);
    out.r311 = {}; let total = 0;
    byD.forEach(r => { total += +r.n; const d = parseInt(r.supervisor_district, 10); if (d >= 1 && d <= 11) out.r311[d] = +r.n; });
    out.total311 = total;
    const latest = await socrata('vw6y-z8j6', `$select=max(requested_datetime)%20as%20t&$where=requested_datetime>'${since}'`); out.latest311 = latest[0] && latest[0].t;
    const top = await socrata('vw6y-z8j6', `$select=service_name,count(*)%20as%20n&$where=requested_datetime>'${since}'&$group=service_name&$order=n%20DESC&$limit=8`);
    out.top311 = top.map(r => [r.service_name, +r.n]);
  } catch (e) { console.error('311', e.message); }
  try {
    const ev = await socrata('5cei-gny5', `$select=neighborhood,count(*)%20as%20n&$where=file_date>'${year}'&$group=neighborhood&$order=n%20DESC&$limit=8`);
    out.evictions = ev.filter(r => r.neighborhood).map(r => [r.neighborhood, +r.n]);
  } catch (e) { console.error('evictions', e.message); }
  try {
    const cal = await (await fetch('https://sfgov.legistar.com/Calendar.aspx')).text();
    const rows = [...cal.matchAll(/<tr[^>]*class="rg(?:Alt)?Row"[^>]*>([\s\S]*?)<\/tr>/g)];
    let meeting = null;
    for (const m of rows) {
      const cells = [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => c[1]);
      const body = clean(cells[0] || ''), date = clean(cells[1] || ''), link = (m[1].match(/href="(MeetingDetail\.aspx\?ID=\d+&amp;GUID=[^"]+)"/) || [])[1];
      if (body === 'Board of Supervisors' && link) { meeting = { body, date, link: link.replace(/&amp;/g, '&') }; break; }
    }
    if (meeting) {
      const page = await (await fetch('https://sfgov.legistar.com/' + meeting.link)).text();
      const items = [...page.matchAll(/<tr[^>]*class="rg(?:Alt)?Row"[^>]*>([\s\S]*?)<\/tr>/g)].map(m => [...m[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(c => clean(c[1])))
        .filter(c => /^\d{6}$/.test(c[0] || '')).map(c => ({ file: c[0], title: (c[2] || '').slice(0, 220), type: c[3] || '', section: c[4] || '', summary: (c[5] || '').slice(0, 400) }));
      if (items.length) out.agenda = { body: meeting.body, date: meeting.date, count: items.length, items: items.slice(0, 40), url: 'https://sfgov.legistar.com/' + meeting.link };
    }
  } catch (e) { console.error('legistar', e.message); }
  await db.doc('city/summary').set(out, { merge: true });
  return out;
}
exports.cityData = onSchedule('every 30 minutes', refreshCity);

/* ---------- 4. admin trigger + seed (protected by ADMIN_KEY) ---------- */
const SEED = [
  [4, 'seniors', 'concern', '我的诊所不再接受我的保险。下一家要坐两趟公交车，我站不了那么久。'],
  [11, 'families', 'concern', 'Childcare costs more than our rent. One of us may have to stop working.'],
  [9, 'renters', 'concern', 'Our building just got sold. Twelve units, mostly families. Nobody will tell us what happens next.'],
  [10, 'workers', 'idea', 'Run electrician and solar training at night so people working day shifts can actually go.'],
  [6, 'unhoused', 'concern', 'Waited nine days for a detox bed. I left before one opened.'],
  [3, 'smallbiz', 'concern', '这个月我们街区有两家店被撬，保险费又涨了。'],
  [11, 'immig', 'concern', 'Hay moho en el cuarto de mi hijo. No sé a quién llamar y tengo miedo de decirle al dueño.'],
  [1, 'youth', 'concern', 'The bus is full by the time it reaches my stop. I am late to school twice a week.'],
  [7, 'seniors', 'concern', 'Since my bus route changed I cannot get to the pharmacy without a ride.'],
  [8, 'workers', 'concern', 'Teacher, nine years in this district. Now I commute two hours a day because I cannot afford to live here.'],
  [4, 'smallbiz', 'concern', '店铺租金又涨了，Irving街上走路的人越来越少。我可能明年就要关门。'],
  [5, 'renters', 'concern', 'Needles on the sidewalk outside the school again this morning.'],
  [10, 'families', 'idea', 'Open the school gyms on weekends for kids. There is nowhere safe for them to play.'],
  [9, 'immig', 'concern', 'Trabajo dos empleos y todavía no alcanza para la renta y la comida.'],
  [6, 'youth', 'concern', 'Aged out of foster care last year. Couch surfing while trying to finish community college.'],
  [5, 'seniors', 'concern', 'My insulation is gone and PG&E bills doubled. I keep the heat off and wear a coat inside.'],
  [11, 'workers', 'concern', 'Gig apps cut what they pay per delivery again. I drive more hours for less money.'],
  [2, 'smallbiz', 'idea', 'Let restaurants keep the parklets without a new fee every year. They saved us during the pandemic.'],
  [4, 'immig', 'concern', 'Mahirap makakuha ng appointment sa doktor na nagsasalita ng Tagalog para sa nanay ko.'],
  [3, 'unhoused', 'concern', 'The shelter waitlist told me three weeks. It is raining every night.']
];
exports.admin = onRequest({ timeoutSeconds: 540 }, async (req, res) => {
  if (!process.env.ADMIN_KEY || req.query.key !== process.env.ADMIN_KEY) { res.status(403).send('forbidden'); return; }
  const what = String(req.query.what || 'city'), log = [];
  if (what === 'seed' || what === 'all') {
    for (const [district, group, kind, text] of SEED) await db.collection('submissions').add({ text, group, district, kind, consent: true, sample: true, ts: FV.serverTimestamp() });
    log.push('seeded ' + SEED.length + ' sample reports');
  }
  if (what === 'city' || what === 'all') { const c = await refreshCity(); log.push('city: 311=' + c.total311 + ' agenda=' + (c.agenda ? c.agenda.count : 0)); }
  if (what === 'agents' || what === 'all') { await runAgents(); log.push('agents done'); }
  res.json({ ok: true, log });
});

/* ---------- 5. simulator voices: residents explain their two futures ---------- */
exports.simVoices = onRequest({ maxInstances: 3, timeoutSeconds: 60 }, async (req, res) => {
  if (req.method !== 'POST') { res.status(405).send('POST only'); return; }
  const b = req.body || {}, people = Array.isArray(b.people) ? b.people.slice(0, 3) : [];
  if (!people.length || typeof b.proposal !== 'string') { res.status(400).json({ error: 'bad request' }); return; }
  try {
    const out = await claude(
      'You write short first-person quotes for simulated San Francisco residents in a council decision simulator. Each quote must follow only the facts given for that person. Plain, specific, human; no names, no statistics, no politics. Reply with JSON only.',
      `Council proposal: ${b.proposal.slice(0, 300)}\nFor each simulated resident below, write what they would say comparing the future where the proposal passes with the future where it is rejected (at most 32 words each).\n${people.map((p, i) => `${i + 1}. ${String(p.who).slice(0, 120)}. If passed: ${String(p.yes).slice(0, 200)}. If rejected: ${String(p.no).slice(0, 200)}.`).join('\n')}\n\nReturn JSON: {"quotes": [one string per resident, in order]}`,
      500);
    res.json({ quotes: (out.quotes || []).slice(0, people.length).map(q => String(q).slice(0, 260)), model: FAST });
  } catch (e) { console.error('simVoices', e.message); res.status(502).json({ error: 'model unavailable' }); }
});
