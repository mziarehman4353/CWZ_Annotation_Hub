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

As the lead, open **Team & data**. Upload a CSV, preview its columns, select the text to annotate and an optional unique ID column or paste one record per line. A 1,000-record batch is supported.

## Deploy with Vercel and Supabase

The hosted version keeps the UI on Vercel and stores project data in Supabase Postgres. Access codes are random, emailed once, and stored as SHA-256 hashes. The Supabase service-role key is used only by the Vercel API function; it is never sent to the browser. Direct anonymous database access is disabled by the schema's row-level security policies.

1. Create a Supabase project and open **SQL Editor**. Run [`supabase/schema.sql`](supabase/schema.sql). For an existing installation, run it again after updates; the schema uses additive/idempotent changes.
2. Create a private GitHub repository and upload this project. Keep `data.json`, `.env` files, and service keys out of Git; `.gitignore` already excludes them.
3. Import the repository in Vercel. Set these environment variables for Production and Preview:
	- `SUPABASE_URL`: the Supabase project URL.
	- `SUPABASE_SERVICE_ROLE_KEY`: the server-side service-role key from Supabase API settings. Never use this as a browser/anon key or commit it.
	- `SETUP_KEY`: a temporary, strong random string used once to create the first project.
    - `ADMIN_PASSWORD`: a strong, unique password for the **Admin Login** button.
    - `ADMIN_EMAIL`: `mziarehman4353@gmail.com` for activity notices.
    - `RESEND_API_KEY` and `EMAIL_FROM`: required for access-code emails and notifications. Use a Resend API key and a verified sender address/domain. Without these, email invites are disabled.
4. Deploy. The first-visit screen asks for `SETUP_KEY`, project name, labels, and guidebook. Save the one-time lead access code when it is displayed.
5. After the first project is created, remove `SETUP_KEY` from Vercel and redeploy. The API also refuses bootstrap once any project exists.

Global admins can create projects, assign project managers, and revoke members. A project manager can edit only their project, invite annotators, manage records, and adjudicate. Annotators can download a CSV with `record_id` and `label` columns, work offline, then upload it; imported labels are matched by stable record ID. CSV dataset imports show a preview and require choosing the text column, with an optional ID column. Project managers can upload a PDF or DOCX guidebook (up to 2 MB); its text is extracted for the in-app guide, and the original file can be downloaded.

Generate a setup key locally with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

GitHub is the source repository, not the live host. Vercel's GitHub connection automatically redeploys after pushes. Use private repositories and do not put participant-identifying data in GitHub. Free-plan limits and terms can change; Supabase free projects may pause when inactive, so this is not a guaranteed-uptime production service. Confirm your institution's requirements before using research participant data. For formal research, consider adding immutable decision history, CSV export, backups, and a study-appropriate agreement statistic before data collection.

## Local development

`npm start` runs the same API as the hosted application at http://localhost:3000. Copy `.env.example` to `.env` and set `ADMIN_PASSWORD`. With Supabase configured it uses your database; otherwise it uses local `data.json` and migrates existing demo data. A fresh local store starts empty; use Admin Login to create your first project. Existing sample codes work only if their sample members are already in your local data. The local-only server lives in `scripts/local-server.js` so Vercel does not package it as a serverless function. `data.json` is ignored by Git, and local demo access codes are not enabled in the hosted API.

The dashboard shows per-label submission and final-decision counts, exact agreement, and Fleiss' kappa for fully reviewed records with at least two active annotators. These are agreement metrics, not accuracy against a gold standard. Offline CSV uploads accept `record_id,label`; valid rows are saved and invalid/blank rows are reported as skipped. Duplicate record IDs reject the upload before changes. Legacy Word `.doc` and scanned PDFs without text require conversion to DOCX or a searchable PDF first. Email invitations require a configured provider in local and hosted environments.

## Send through Gmail without a custom domain

The app also supports Gmail SMTP on Vercel. Set these Production environment variables and redeploy:

- `EMAIL_PROVIDER=gmail`
- `GMAIL_USER=mziarehman4353@gmail.com`
- `GMAIL_APP_PASSWORD`: a Google App Password for that account (not its regular password).

Enable Google 2-Step Verification, then create the app password at https://myaccount.google.com/apppasswords. Save it only in Vercel or your local ignored `.env`; never commit or share it. Some accounts do not offer app passwords. Gmail sending limits and connection restrictions still apply. The Gmail sender is always `GMAIL_USER`; existing Resend settings are ignored while Gmail is selected. Set `EMAIL_PROVIDER=resend` to switch back. Invitations and administrator notifications use the selected provider. Code deployment alone does not activate Gmail: the environment variables must be saved and redeployed.


## Dataset management and revisions

For an existing installation, run `supabase/migrations/20261112_dataset_labels.sql` in the Supabase SQL Editor before deploying this version. For a new installation, run `supabase/schema.sql`. The migration adds datasets and clears old adjudication when annotations change. Local storage upgrades automatically.

Administrators can edit/restore/delete members, edit/delete records, clear datasets, and delete projects from Team & data. Project managers can edit/delete records and clear their own dataset. Destructive controls ask for confirmation. Team & data includes a dataset name and label choices before CSV or pasted imports, with a Positive, Neutral, Negative preset. Each upload has its own labels; annotators and adjudicators see those choices for its records. Admins and managers can rename datasets, edit their labels, and delete an individual dataset. Used labels cannot be removed. Existing records keep the project labels from Guidebook.

Annotators can use the record selector to revisit any item and change its decision. Submitting advances immediately using records already loaded in memory. Decisions save sequentially in the background so repeated revisions cannot arrive out of order. The pending queue survives refresh in the same tab, displays save failures with Retry saving, and warns before closing with unsaved decisions. Sign-out and offline imports/exports wait until pending decisions are saved. No database migration is needed for this speed improvement.


To apply the update manually:

1. Open your existing project at https://supabase.com/dashboard.
2. Select **SQL Editor**, then **New query**.
3. Paste the complete contents of `supabase/migrations/20261112_dataset_labels.sql` and click **Run**.
4. After it succeeds, deploy this repository to Vercel. The schema update alone does not deploy the application code.
5. Open **Team & data**, name your dataset, choose its labels, then import the CSV or pasted records.
