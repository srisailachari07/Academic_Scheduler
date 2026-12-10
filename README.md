# UniSched v5 — Academic Timetable Planner

Plans college timetables **one week at a time**:

- **Any class timing** — your own periods, breaks, working days, half days and make-up days. Save several timing patterns; each semester picks one, and you type the university name on the semester.
- **Academic calendar** — holidays, internal exams, events and hackathons: one date or a range, all or some sections, whole day or chosen periods. Weeks are calculated from the semester start and end dates.
- **Weekly generator** — before a week is generated, UniSched asks which days are holidays (calendar holidays are ticked for you; exams and events are kept free automatically).
- **Day re-planner** — someone is on leave today, or a surprise event? Re-plan just that day: earlier days stay as they are, later days change only if needed. Email that day's schedule to the instructors teaching it.
- **Every session gets done** — sessions that cannot fit are **carried over to the next week** as make-up sessions. Nothing is silently dropped. You can also add a make-up day (e.g. Saturday) or place them by hand.
- **Lecture → practice order** — every practice comes right after a lecture of the same subject, never two practices in a row (2L+2P = L P L P; 2L+1P = L P L or L L P; 3L+1P = L L P L, L L L P or L P L L). L lectures and P practices give C(L,P) allowed orders; the Subjects form lists them and the generator picks the one that fits best.
- **Who teaches** — per subject: one instructor for everything, split by sections (each instructor takes lecture + practice of their sections), or lecture by an instructor with practice by mentors.
- **No double-booking** — nobody is in two sections at once, including across semesters/batches on the same day; nothing is placed on someone's leave day.
- **Staggered breaks and lunch** — sections can have their own timing (e.g. S1–3 lunch 12:40–1:40, S4–6 lunch 1:30–2:30). Instructors are checked by real clock time, so nobody is booked in two sections at overlapping times.
- **Rotating fixed slots** — e.g. sports for 2 sections per week: S1+S2, then S3+S4, then S5+S6, repeating. Sections not playing get normal classes in that slot.
- **Load warnings** — the Subjects page flags anyone teaching the daily maximum every day (no room to catch up after a holiday).
- **Rules you control** — each rule is Strict (never broken), Flexible (broken only if needed to fit every session) or Preferred.
- **Hand edits are checked** — click to move/swap/pin a session; the server re-checks every rule. Undo is available.
- **Email schedules** — each instructor gets only their own schedule and total periods (week or single day) by email (Brevo/Resend/SMTP), optionally WhatsApp (Twilio). Preview before sending. Instructors do not need logins.
- **Excel** — import instructors and subjects from a template; export each week (one sheet per section + instructor sheet).

## Run on your computer

```bash
npm install
cp .env.example .env        # then set ADMIN_PASS (and the rest if you need them)
npm start                   # http://localhost:3000
```

Data is saved in a SQLite database, `data/unisched.db` (built into Node 22 — nothing extra to install). A copy is saved every day in `data/backups` (last 14 kept), and **Settings → Download backup** gives you a JSON copy.

### Bring over your old data (v1)

```bash
npm run migrate -- path/to/old/state.json path/to/old/instructors.json
```

This creates `data/db.json` with your college timing, semester, sections, fixed slots and instructors.
Lab/practice subjects are merged into their theory subject (BTNX222 → BTNX221, MATH_2P → BTNX212, …) — check the Subjects page after migrating.
Old instructor passwords are **not** copied — instructors no longer need logins; they receive their schedule by email.

Upgrading from an older version: on first start, `data/db.json` is imported into SQLite automatically and renamed to `db.json.imported`.

## Updating to a new version (Windows)

1. Download the new `UniSched_*.zip` (it can stay in your Downloads folder).
2. Stop the server (Ctrl+C in its window).
3. Double-click `update.bat` in the project folder.

It replaces all program files (old files are removed), keeps `data\` and `.env`, backs up the database first, installs new packages and deletes the downloaded zip.

## Deploy on Oracle Cloud (Always Free)

1. Create an Always Free Ubuntu VM, add ingress rules for TCP 80 and 443 in its security list, and SSH in.
2. `git clone https://github.com/<you>/Academic_Scheduler.git unisched && cd unisched`
3. `bash scripts/oracle-setup.sh` (or `bash scripts/oracle-setup.sh yourname.duckdns.org` for HTTPS)
4. Later updates: push to GitHub, then on the server `bash scripts/oracle-update.sh`.

The database lives in `~/unisched-data/unisched.db` on the server, with daily copies in `~/unisched-data/backups`.

## Free hosting: Render + Turso

Render's free plan wipes its disk on every restart, so on Render the data is kept in **Turso** (free hosted SQLite, no card).
When `TURSO_DATABASE_URL` is set the app uses Turso; without it, it uses `data/unisched.db` as before.

1. Turso: create a database and copy its URL (`libsql://...turso.io`) and a token.
2. On your PC, put both in `.env` and run `npm run turso:import` once to copy your data up (your local file is not changed). Then comment them out again so your PC keeps its own file.
3. Render: New → Blueprint → pick the GitHub repo (it reads `render.yaml`) and fill in the asked values.
4. Optional: a free pinger (e.g. cron-job.org) opening `https://<app>.onrender.com/api/health` every 10 minutes keeps it awake.

Limits of the free plan: sleeps after 15 min without visits (~1 min to wake), small CPU (generation is slower — `ENGINE_TIME_MS=20000` is set), SMTP blocked (use Brevo).

## Where to run it (SQLite needs a disk that is kept)

| Option | Cost | Notes |
|---|---|---|
| Your computer / a college PC | Free | Simplest. Others on the same Wi-Fi/LAN open `http://<that-PC's-IP>:3000`. The PC must be on. |
| Oracle Cloud "Always Free" VM | Free | A small Linux server that stays on, with its own disk. Needs some setup (Node, a domain or IP). |
| Railway (with a volume) | ~US$5/month | Easy deploy from GitHub; add a Volume and set `DB_FILE` to a path on it. |
| Render free + Turso | Free | See above. Sleeps when idle. |
| Render (Starter + disk) | ~US$7/month + disk | No sleep; add a disk at `/var/data`, set `DB_FILE=/var/data/unisched.db`, and remove the Turso values. |
| A VPS (Hostinger, DigitalOcean, AWS Lightsail) | ~₹400–800/month | Full control; run with `npm start` behind a process manager (pm2). |

Whatever you choose, keep the `data` folder (or the `DB_FILE` path) on persistent storage and download a backup now and then.

Locked out? Set `ADMIN_RESET=1` and a new `ADMIN_PASS`, restart once, then remove `ADMIN_RESET`.

## How to use

The left menu is in the order you set things up:

1. **Class Timings** — periods, breaks (tick "counts as rest" for lunch), working / make-up / off days, half days.
2. **Semesters & Sections** — university name, class timing, start/end dates (weeks are calculated), sections, academic calendar.
3. **Instructors & Mentors** — role, email/phone, leave days.
4. **Subjects** — colour, lectures and practice per week, practice block length, who teaches.
5. **Rules & Fixed Slots** — scheduling rules and fixed slots (quiz, sports, library, mentoring…).
6. **Timetable** — pick a week → answer the holiday question → generate. Review by section / by day / by instructor / all sections; edit, re-plan a day, export, print.
7. **Publish & Export** — preview each instructor's email, send the week (or one day), and track delivery.

## Project layout

```
server.js                 API + security (only /public is served)
src/engine.js             scheduling engine (week-based, simulated annealing)
src/schedule-service.js   week generation, carry-over, cross-semester checks, emails
src/store.js              SQLite storage, daily backups (writes finish before the API answers)
src/auth.js               hashed passwords (scrypt), signed tokens, rate limiting
src/notify.js             email (Brevo / Resend / SMTP) and WhatsApp (Twilio)
src/excel.js              Excel export, import template, import parser
src/validate.js           input checks for every saved object
public/                   web app (plain HTML/CSS/JS modules, no build step)
scripts/migrate-v1.js     convert old data
test/                     engine tests (npm test)
```

## Tests

```bash
npm test
```

Runs the engine on the real NIAT semester (normal week, holiday week, make-up day, carry-over week), checks that two batches sharing instructors never clash, tests four universities with different timings, staggered breaks with sports rotation over 4 weeks, and 6 sections with 2L+2P / 2L+1P / 3L+1P subjects, split and mentor assignments, an internal exam, a hackathon and a day re-plan.
