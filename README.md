# Annotation Hub

A reusable research annotation platform with configurable questions, independent submissions, field-level adjudication and reproducible exports. Existing single-label datasets remain supported.

## Run locally

Use Node.js 22 or later:

    npm.cmd install
    npm.cmd start

Open http://localhost:3000. Without Supabase settings, the app uses the ignored local data.json file. Copy .env.example to .env and set ADMIN_PASSWORD to create/manage projects through Admin Login. Keep environment files, datasets, backups and credentials out of Git.

## Multi-field workflow

1. Create a project and invite the team. New invitations expire after seven days and are accepted once into email/password accounts. Sessions expire after eight hours and sign-out revokes them. One account can join multiple projects. Legacy codes remain compatible.
2. Upload data in **Team & data**. CSV supports column previews; the form builder also imports JSON, JSONL and XLSX with worksheet selection. Map content and optional original ID columns. Source columns remain separate from human answers.
3. In **Dataset setup**, upload a file or select an existing dataset. Choose **Single field** or **Multiple fields**, then select the text column from the detected columns. For multiple fields, enter the number of questions. Each section asks for its output column name, label options and dropdown/radio presentation. Optional instructions and settings are collapsed. The NPC example creates six editable questions; forms support up to 100 fields.
4. Choose practice/pilot/main stage, visible context columns, independent annotators, versioned codebook and resolution policy. Each selected annotator reviews every item in the dataset. Publish the form.
5. Annotators answer all visible required questions and click **Save & Next**. Drafts autosave and survive interruptions in browser storage. Submitted answers lock. Managers can reopen them with an audit reason before adjudication.
6. The backend compares answers separately for each field. Under the default policy, only disagreements, review-required questions and quality flags need adjudication. An independent adjudicator can choose any valid label and must document why. Original answers remain preserved.
7. Review completion, reliability, distributions and verified-reference checks. Sample agreed items for quality review. Freeze once every research item is resolved or explicitly excluded.
8. Download the research ZIP. final_dataset.csv contains only finalized items; field_results.csv retains pending/escalated/excluded outcomes. Original source data and notes are omitted unless explicitly included by a full-export user. User IDs are pseudonymized, though free text may still contain identifiers. Codebooks are available as text and printable HTML.

For 180 items and six questions, each annotator supplies up to 1,080 answers; two annotators supply up to 2,160. Optional/conditional questions may reduce actual counts.

Save & Next validates all mandatory questions together and advances immediately, with durable background saving and a visible Retry control for failures. Previous and the record selector preserve answers. Codebook acknowledgement is requested once per schema version, including after signing back in. Managers/admins can browse the dataset results table in Overview or Team & data, five records per page, with original columns, named annotator answers, submission metadata and system comparison/adjudication columns. Invitations include https://textannotation.vercel.app.

Admin management controls stay visible in Dataset & members; projects also have Delete on the main project list. For versioned research, deletion archives the entity, removes it from active work and preserves its history. Restore is available in Administrator controls or Show deleted projects. Editing published record text creates a new schema version and requires dataset reannotation. The annotator's dataset selector shows the number of configured fields and opens the latest assigned configuration by default; Refresh assignments loads configuration changes.

New annotators are assigned to existing published datasets during onboarding. Existing annotators with no assignments are repaired when they sign in or refresh. Managers can use **Assign existing work** beside a member to add published datasets without creating a new question version or losing prior submissions. Adding a rater expands the required comparison group; items wait for their new independent answers, and decisions that did not cover that group require comparison/review again. Frozen projects do not gain new assignments.

## Permissions and version integrity

Project creation asks for the planned annotator count and an independent adjudicator. Enter names/emails to send invitations immediately, or invite them later. New projects must have the planned number of annotators and a separate adjudicator before a dataset form can be published. Email delivery problems are shown without losing the created project. Existing projects retain their current configuration.

Email/password authentication remains available when a user's project is deleted. Deleted projects are excluded from their project picker; if no accessible project remains, they see a signed-in notice asking the administrator for a project assignment. That restricted account view exposes no research data or project management controls.

Existing accounts can sign in with their usual password to accept a valid new invitation sent to the same email. A previous deleted project does not hide that new invitation. If several active projects/invitations exist, the user chooses which one to enter. First-time users still use the emailed code to create their account. Expired/revoked invitations cannot grant access.

Owners/system admins can assign several roles to a member in the builder's permissions section. Management, annotation, adjudication, quality review, reporting and exports are checked separately on the server. Researchers receive aggregate/final outputs. An annotating owner is blinded on unfinished assignments, including statistics and exports. An annotator cannot adjudicate their own item. System-admin access remains a separate trusted credential.

Changed questions create a new schema version and explicitly require reannotation. Published research source records are immutable. Legacy labeled datasets cannot have new questions silently applied to their existing labels; import a separate dataset/project for the versioned workflow. Keep legacy and versioned datasets in separate projects when freezing research.

Statistics use original locked submissions. Supported measures include raw agreement, Cohen's kappa, Fleiss' kappa, weighted ordinal kappa, nominal Krippendorff's alpha and confusion matrices, with observation counts. Undefined metrics display as not estimable. Accuracy is reported only against independently verified references.

## Deploy with Supabase and Vercel

1. Back up the database. Run the complete [supabase/setup.sql](supabase/setup.sql) in Supabase SQL Editor for new or existing installations **before** deploying this application version. It combines the base schema and additive migrations and is tested for repeated execution.
2. Deploy the repository to Vercel with output directory public and serverless entry api/[action].js.
3. Configure SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, ADMIN_PASSWORD and ADMIN_EMAIL in Vercel. The service-role key stays server-side. Direct anonymous/authenticated database access is denied; project/action checks run in the API.
4. Configure an email provider below. SETUP_KEY is only needed for first-project setup; remove it afterward.
5. Validate invitation acceptance, independent annotation, resume, comparison, adjudication, permissions and ZIP downloads on the hosted app. Test hosted database recovery before real research collection.

SQL updates and application deployments are separate operations. Neither npm start nor npm test updates the hosted service.

| Email provider | Environment settings |
| --- | --- |
| Gmail SMTP | EMAIL_PROVIDER=gmail, GMAIL_USER, GMAIL_APP_PASSWORD (Google App Password) |
| Resend | EMAIL_PROVIDER=resend, RESEND_API_KEY, EMAIL_FROM with an authorized verified sender |

Invitations roll back when delivery fails. PDF/DOCX guidebook uploads remain available; legacy .doc and image-only PDFs require conversion.

## Local encrypted recovery

Set BACKUP_PASSWORD in the shell to a strong recovery password and keep it in a password manager. Stop the server before restoring. Commands create new files and refuse to overwrite an existing destination:

    node scripts/backup.js create data.json backups/study.enc
    node scripts/backup.js verify backups/study.enc
    node scripts/backup.js restore backups/study.enc backups/restored-data.json

Verify recovered data before switching the stopped local server to it; preserve the previous file. These tools cover local JSON storage. Hosted PostgreSQL requires its own backup/recovery procedure.

## Development

    npm.cmd run check
    npm.cmd test
    npm.cmd run build:setup

Tests cover the full six-question UI flow, accounts, multi-role privacy, imports, statistics, ZIP checksums and encrypted recovery. Database tests execute migrations/functions using [PGlite](https://pglite.dev/docs/api). Actual hosted recovery/deployment remains a separate acceptance step.

See [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) for remaining later-release extensions and operational limits.
