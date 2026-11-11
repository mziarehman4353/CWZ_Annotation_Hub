# Annotation Hub

A small research-annotation MVP with project-specific guidebooks, independent labeling, access codes, batch imports, progress metrics, and lead adjudication.

## Run locally

Requires Node.js 18 or newer. From this folder, run:

```powershell
npm start
```

Open http://localhost:3000. The first run creates `data.json` with a sample project and records.

Sample access codes:

- Lead: `HUB-LEAD-73Q`
- Annotator: `HUB-MAYA-4KP`
- Annotator: `HUB-LEO-9RM`

Use a separate browser session or sign out to try another role. The lead can edit the guidebook and labels, create projects, issue annotator codes, import records, and adjudicate disagreements. Annotators label one record at a time; they cannot see each other's choices. The lead queue opens only after every project annotator submits. Agreement rate is exact label match across fully reviewed records.

## Importing records

As the lead, open **Team & data**. Upload a CSV (the first column is used) or paste one record per line. A 1,000-record batch is supported.

## Deploy with Vercel and Supabase

The hosted version keeps the UI on Vercel and stores project data in Supabase Postgres. Invite codes are random, shown once, and stored as SHA-256 hashes. The Supabase service-role key is used only by the Vercel API function; it is never sent to the browser. Direct anonymous database access is disabled by the schema's row-level security policies.

1. Create a Supabase project and open **SQL Editor**. Run [`supabase/schema.sql`](supabase/schema.sql) once.
2. Create a private GitHub repository and upload this project. Keep `data.json`, `.env` files, and service keys out of Git; `.gitignore` already excludes them.
3. Import the repository in Vercel. Set these environment variables for Production:
	- `SUPABASE_URL`: the Supabase project URL.
	- `SUPABASE_SERVICE_ROLE_KEY`: the server-side service-role key from Supabase API settings. Never use this as a browser/anon key or commit it.
	- `SETUP_KEY`: a temporary, strong random string used once to create the first project.
4. Deploy. The first-visit screen asks for `SETUP_KEY`, project name, labels, and guidebook. Save the one-time lead access code when it is displayed.
5. After the first project is created, remove `SETUP_KEY` from Vercel and redeploy. The API also refuses bootstrap once any project exists.

Generate a setup key locally with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

GitHub is the source repository, not the live host. Vercel's GitHub connection automatically redeploys after pushes. Use private repositories and do not put participant-identifying data in GitHub. Free-plan limits and terms can change; Supabase free projects may pause when inactive, so this is not a guaranteed-uptime production service. Confirm your institution's requirements before using research participant data. For formal research, consider adding immutable decision history, CSV export, backups, and a study-appropriate agreement statistic before data collection.

## Local development

`npm start` runs the original sample workflow at http://localhost:3000 using `data.json`. The local-only server lives in `scripts/local-server.js` so Vercel does not package it as a serverless function. `data.json` is ignored by Git, and local demo access codes are not enabled in the hosted API.
