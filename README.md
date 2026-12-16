# Heard SF

**A civic listening dashboard for San Francisco's Board of Supervisors.** Residents report concerns and ideas in any language. One AI agent per community reads them in real time and briefs the council. A simulator shows how a council decision would play out for every group before the vote.

Live: **https://project-45016.web.app**

| Page | What it's for |
|---|---|
| [Dashboard](https://project-45016.web.app) | What each community is worried about, district by district, with live city data |
| [Simulator](https://project-45016.web.app/simulator) | Run a council proposal forward five years for 100 to 1,000 simulated residents, passed vs. rejected |
| [Share your voice](https://project-45016.web.app/share) | The resident form: any language, anonymous, live confirmation of how it was heard |

---

## Aim

Help a city council understand its residents as whole people, not as income brackets. People worry about healthcare costs, rent and mortgages, whether their skills will still get them hired, and what the city will look like for their kids. The aim is to give supervisors one place to see those concerns by community and by district. It should make the quiet neighborhoods count as much as the loud ones, and let supervisors test a decision against the people it affects before they vote.

## Problem statement

City councils hear from a narrow slice of their constituents.

- **Public comment and 311 over-represent some residents.** Over the last 30 days, the Mission (D9) filed about four times as many 311 requests as the Sunset (D4), though every district has roughly 80,000 people. Quiet doesn't mean fine: language, work schedules and distrust keep many residents from reporting at all.
- **Feedback arrives as unstructured text, in dozens of languages.** Staff can't read it all, so it gets counted by topic, or not at all.
- **Demographics stop at income.** A council can look up median household income per district. It can't easily see that seniors in the Sunset are worried about clinics leaving, or that service workers in the Excelsior are worried about training they can't attend after their shift.
- **Decisions are debated in the abstract.** "$28.8M for a flexible housing subsidy" is hard to weigh without seeing who it helps, who it misses, and what happens if it's rejected.

Heard SF addresses each of these. It accepts reports in any language and has an agent per life group read them. It puts real city data next to resident voices, flags districts with a *listening gap*, and lets the council simulate a decision before voting.

## How to use it

### Residents
1. Open **Share your voice**.
2. Write a concern or an idea in your own words, in any language.
3. Pick the group that describes you best and, if you like, your district. Untick the box if you don't want to be quoted.
4. Send. The page shows your report being picked up: the agent's English summary, the concern it filed it under, and which community agent took it. It then appears on the dashboard within seconds. Names, addresses and phone numbers are removed before anything is shown.

### Supervisors and council staff
- **Concern chips** (Housing & rent, Healthcare costs, Jobs & skills, …) re-shade the **district map** and the **who-is-worried-about-what grid** (8 life groups × 11 districts). Hover any district or cell for counts.
- **Hatched cells** mean *not enough voices yet*. **Hatched districts** (Sunset, Excelsior) have a listening gap: low report volume relative to need. Treat these as places for outreach, not as places without problems.
- **Group agents**: open any agent to read its latest brief. Each brief has a headline, the top three concerns with reasons, the districts it's not hearing from, an outreach suggestion, and links to the public Reddit threads it read.
- **Voices, as they arrive**: the newest resident reports, translated, with the original text shown underneath.
- **On the agenda**: the latest Board of Supervisors meeting, scraped from Legistar. Items with **Simulate ▶** open the simulator on that proposal.
- **Fog / Daylight**: Fog is the default dark theme. Daylight is high-contrast for projectors in chambers.

### The simulator
1. Pick a proposal (real items from the Dec 8, 2026 agenda).
2. Choose 100 to 1,000 residents and press **Run 5 years**.
3. Both futures use the *same people with the same luck*. The only difference is the vote. Each dot is one person:
   - blue means better off with the yes vote, red means worse off;
   - squares are people who are unhoused;
   - dots that slide to the edge were pushed out of the city.
4. Read **Who gains, who loses** by group, and the three residents whose lives differ most. Claude writes their quotes from the facts of their simulated lives.
5. Hover any dot to follow that person through both futures. Open **Assumptions** to see every number the model uses. They are illustrative and meant to be argued with.

---

## How it works

```
 Resident form ──► Firestore: submissions ──► Cloud Function onSubmission
                                               │  Claude Haiku 5.5 (Runware): language, concern,
                                               │  anonymized English quote, urgency, spam check
                                               ▼
                       Firestore: voices, stats/matrix, agents ──► Dashboard (live onSnapshot)
                                               ▲
 Cloud Function groupAgents (hourly) ──────────┘
   per life group: recent voices + Reddit threads (Glasser, cached 6 h)
   → Claude Sonnet 5.5 (Runware) writes the brief

 Cloud Function cityData (every 30 min) → DataSF 311, DataSF evictions, Legistar agenda → city/summary

 Simulator (in the browser) → /api/simVoices → Claude Haiku 5.5 writes the residents' quotes
```

| Piece | Role |
|---|---|
| **Firebase Hosting** | Serves the three pages (plain HTML/CSS/JS, no build step) |
| **Cloud Firestore** | Real-time store. The browser can only *create* a validated submission; everything else is read-only to the public |
| **Cloud Functions (2nd gen, Node 22)** | The agents and the data refresh. API keys live only here |
| **Runware** | Model inference. `anthropic:claude@haiku-5.5` for intake and simulator voices, `anthropic:claude@sonnet-5.5` for group briefs |
| **Glasser** | Data feed for the agents: public Reddit threads per community via `social_research`, fetched at most every 6 hours to stay within budget |

### Data sources
- **DataSF 311 cases** (`vw6y-z8j6`): requests per supervisor district, last 30 days
- **DataSF eviction notices** (`5cei-gny5`): last 12 months by neighborhood
- **San Francisco Board of Supervisors agendas**: scraped from `sfgov.legistar.com`
- **Supervisor district boundaries, 2022** (`f2zs-jevy`): projected to SVG by `scripts/geo2svg.js`
- **Reddit**, via Glasser: public posts per life group

The group-by-district grid starts from a **sample baseline** so it isn't empty on day one. Cells grow with every real report, and cells containing live reports are marked with a dot. Sample reports loaded by the admin seed are tagged `sample` on the dashboard.

---

## Run your own

Requirements: Node 20+, a Firebase project on the **Blaze** plan (Cloud Functions need it), a Runware API key and a Glasser API key.

```bash
git clone <this repo> && cd heard-sf
npm install -g firebase-tools        # or use npx firebase-tools
firebase login
firebase use --add                   # pick your project

cd functions && npm install && cd ..
cp functions/.env.example functions/.env   # fill in the three values

firebase firestore:databases:create "(default)" --location nam5
firebase apps:create web heard-sf          # gives Hosting its web config
firebase deploy
```

Then load city data, sample reports and the first agent briefs:

```
https://us-central1-<project-id>.cloudfunctions.net/admin?key=<ADMIN_KEY>&what=all
```

`what` can be `city`, `seed`, `agents` or `all`. After that, `cityData` runs every 30 minutes and `groupAgents` every hour.

### Configuration (`functions/.env`, never committed)

| Variable | What it is |
|---|---|
| `RUNWARE_API_KEY` | Runware key for Claude inference |
| `GLASSER_API_KEY` | Glasser key for the Reddit data feed |
| `ADMIN_KEY` | Any long random string; protects the `admin` endpoint |

## Repository layout

```
public/            the website (Firebase Hosting)
  index.html       dashboard
  simulator.html   agent-based decision simulator
  share.html       resident form
  assets/          theme.css, common.js (shared data + Firebase), geo.js (district shapes)
functions/         Cloud Functions: intake agent, group agents, city data, simulator voices, admin
firestore.rules    who can read and write what
scripts/geo2svg.js turns the DataSF district GeoJSON into assets/geo.js
```

## Privacy and safety
- Reports are anonymous. The intake agent strips identifying details before anything is stored for display. If a resident opts out of quoting, only the category, group and district are kept for display.
- The browser can't read raw submissions. Firestore rules allow creating a validated report and nothing else.
- API keys stay in Cloud Functions configuration and are never sent to the browser.
- The simulator is a thinking tool, not a forecast. Every effect size is listed under **Assumptions**.

## Limitations and next steps
- Life groups overlap in real life (a senior renter who is an immigrant). The form asks for one group for now.
- The sample baseline should be replaced by a proper survey seed, for example a Pol.is-style round, before it informs a decision.
- Translation quality is the model's. Spot-check non-English reports with community partners.
- The simulator's effects should be calibrated with the Controller's Office and the Budget and Legislative Analyst.
