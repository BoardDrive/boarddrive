# Install BoardDrive for your district (Vercel + Neon)

About 20 minutes. You need a Vercel account and a GitHub account. The
database (Neon) is added through Vercel, and so are email (Resend) and a web
address if you add them later, so there is one sign-up and one bill.

Use an account that belongs to the district (for example a shared IT address),
not a personal one: the site, its data and its web address will live there.

Your district's database **and** its uploaded files are in one Neon project.
Restoring that project brings both back together.

> **Email is optional.** Steps 1 to 4 give you a working site where everyone
> signs in with a password. Add email (Step 5) and Google sign-in (Step 6)
> whenever you like, now or months later.

**Before you start,** have whoever reviews your district's vendor contracts
read [Privacy and contracts](#privacy-and-contracts) at the end of this guide.

---

## Step 1. Click the button

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FBoardDrive%2Fboarddrive&project-name=boarddrive&repository-name=boarddrive&env=AUTH_SECRET%2CTENANT_DB_CRED_KEY%2CPLATFORM_ADMIN_EMAIL%2CPLATFORM_ADMIN_PASSWORD&envDescription=Open+the+link+below%3A+it+makes+the+first+two+values+for+you.+Then+your+email+and+a+setup+password+you+choose.&envLink=https%3A%2F%2Fboarddrive.github.io%2Fboarddrive%2Finstall%2F&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22neon%22%2C%22productSlug%22%3A%22neon%22%2C%22protocol%22%3A%22storage%22%7D%5D)

Vercel asks you to:

1. **Sign in** (or create an account). A district should use a **Pro** team:
   Vercel's free Hobby plan is for personal, non-commercial use.
2. **Create a Git repository** — Vercel copies BoardDrive into your GitHub
   account. Keep it private.
3. **Add Neon.** Accept the Neon integration and create a database. Pick a
   region close to you **from this list**, or file uploads will not work later:
   - US East (N. Virginia) or US East (Ohio)
   - Europe (Frankfurt)
   - Asia Pacific (Singapore)

## Step 2. Fill in four values

Vercel shows four boxes. Open **[Get your install values](https://boarddrive.github.io/boarddrive/install/)**
(also linked under the boxes). It makes the first two for you, in your own
browser, with a **Copy** button for each.

| Box | What goes in it |
|---|---|
| `AUTH_SECRET` | Copy it from the page. You don't need to save it: if it is ever lost, make a new one and redeploy, and everyone just signs in again. |
| `TENANT_DB_CRED_KEY` | Copy it from the page, and **save it in your password manager**: BoardDrive encrypts its database connection and file-storage keys with it, and if it is lost the install cannot be recovered without a restore. |
| `PLATFORM_ADMIN_EMAIL` | Your email address. |
| `PLATFORM_ADMIN_PASSWORD` | A setup password you choose, 12 characters or more. You type it once in Step 3, and again whenever you open the installation's own settings. Keep it in your password manager. |

Click **Deploy**. The first build takes about five minutes.

## Step 3. Create your district

Open your new site (Vercel shows its address, ending in `.vercel.app`). It
opens on **Set up BoardDrive**:

1. **Setup password** — the `PLATFORM_ADMIN_PASSWORD` from Step 2.
2. **District name**, **your name** and **your email** — the same address
   you gave as `PLATFORM_ADMIN_EMAIL`. That match is what puts **Platform
   Admin** in your account menu (Steps 4 to 6). If you plan to turn on Google
   sign-in, make both your district Google account's address.
3. **A password of your own** for signing in to BoardDrive.

Click **Create my district** (about a minute), then **Go to sign-in**. You are
the district's superuser. The setup page closes for good once it is done.

You will find an example meeting on the dashboard to look around with.

## Step 4. Check file uploads

Uploads are stored in your Neon project's file storage. Neon's Vercel
integration gives BoardDrive a storage key when you add the database, and
BoardDrive sets the storage up on its own the first time someone opens an
agenda or Settings. Nothing to do: open **Settings → Files** and check that it
says where new files go.

If it says **File uploads aren't set up yet** instead:

- With a **Set up file storage** button, click it.
- With a box for a Neon API key: in Vercel open **Storage → your Neon database
  → Open in Neon**, then in Neon **Account settings → API keys → Create**.
  Paste the key and click **Set up file storage**. BoardDrive finds your
  project with it.

If it says your region has no object storage, your Neon project is in a region
outside the list in Step 1. You can still use Google Drive for files.

## Step 5. Turn on email (optional, any time)

**You can stop here.** Without email, BoardDrive works fully: people sign in
with a password ([Adding people](#adding-people) shows how), and agendas,
publishing, minutes and PDFs all work. What email adds:

- **sign-in links**, so board members don't need a password;
- **Notify Board**, which emails the board when an agenda is ready;
- **emailing minutes** from the app.

Until email is set up, those three don't work (Notify Board says email isn't
configured); nothing else is affected.

Mail has to come from an address on a domain you own, and the domain has to be
verified. Pick one way:

### A. Everything in Vercel (no one else's help needed)

1. **Add Resend.** In Vercel, open **Marketplace**, find **Resend** and click
   **Install**. Choose the **Free** plan: 3,000 emails a month, up to 100 a
   day, no card needed. That covers sign-in links and minutes for a board; Pro
   is $20 a month if you ever need more. When it asks which projects to
   connect, pick your BoardDrive project. That adds `RESEND_API_KEY` to it.
   Then **Deployments → Redeploy** so the site picks the key up.
2. **Get a web address.** In Vercel, **Domains → Buy**, for example
   `lincolnboard.org` (about $10–20 a year, on the same bill). `.gov` and
   `.k12.xx.us` names cannot be bought here; use B, or a separate name just
   for BoardDrive.
3. **Point it at BoardDrive.** Open the BoardDrive project → **Settings →
   Domains → Add** and pick the new domain. Vercel sets up the address and its
   certificate.
4. **Verify it for email.** In Resend (from Vercel: **Integrations → Resend →
   Manage**), open **Domains → Add domain**, enter the domain, and choose **Auto
   configure**. Resend writes its records into Vercel's DNS for you; it usually
   verifies within a few minutes. (If Auto configure is not offered, copy each
   record into the domain's DNS page in Vercel. Enter only the part of the
   name before your domain; Vercel adds the rest. Then click **Verify DNS
   Records** in Resend.)
That's it: once the domain is verified (give it a couple of minutes),
BoardDrive sends as `BoardDrive <boarddrive@lincolnboard.org>` on its own.
To use a different sender, set **From address** under account menu →
**Platform Admin → Settings → Email**.

A brand-new domain has no sending history, so for the first week or two ask
board members to check their spam folder and mark the first message "not spam".

### B. Your Google Workspace

Mail comes from your real district address, and nothing new is bought.
Account menu → **Platform Admin → Settings → Email**: choose **SMTP** and
follow the Google Workspace box on that page (about 10 minutes).

### Then

Send yourself a sign-in link from the login page (**Email me a sign-in link**)
to confirm a real message arrives. That button appears on the login page as
soon as email works; a district can turn it off in the **Access** section of Settings (search Settings for "sign-in").

## Step 6. Google sign-in (optional)

Account menu → **Platform Admin → Settings**: the step-by-step box walks
through creating the Google client (about 10 minutes) and shows the exact
address to paste. If you added your own domain in Step 5, open the site at
that address before you start, so the address it shows is the one people use.

Once Google sign-in or email works, you can switch passwords off by adding
`PASSWORD_LOGIN_ENABLED=false` in Vercel and redeploying.

## Turning on AI (optional, any time)

BoardDrive's AI tools (file descriptions, item summaries, Minute Maker and the
rest) call models through Vercel's AI Gateway, which asks each model vendor not
to keep or train on what it sends. They are **off** until the deployment has a
way in to the gateway. Pick **one**, in BoardDrive as the platform admin under
**Platform Admin → Settings → AI & Integrations → LLM Provider**:

- **Use this Vercel project's connection** (switch on, Save): no key to
  manage. Usage is billed to the Vercel team that owns the project; new teams
  get a small free monthly credit, and AI stops when it runs out until you add
  credit under **AI Gateway** in Vercel.
- **API Key**: paste a key from **AI Gateway → API Keys** in Vercel, if you
  would rather use a key (for example one from another Vercel team). A key
  wins over the switch when both are set.

Click **Test AI** on the same card to check it. (The same choices can be made
as Vercel environment variables instead, `AI_GATEWAY_USE_OIDC=true` or
`AI_GATEWAY_API_KEY`, followed by a redeploy.) Until one is in place,
**Settings → AI Tools** in your district says AI isn't set up and shows no
switches; afterwards the district's own **Artificial intelligence features**
switch decides whether the district uses it.

Decide this as part of the privacy review below: once AI is on, uploaded files
are read to describe and name them unless you change that in **Settings → AI
Tools**.

## Adding people

Each person needs a way in:

- **Before email or Google is set up: a password.** In BoardDrive, **Settings
  → Users → Add User**: enter their name, email and role, and type a starting
  password (12 characters or more). Give it to them in person or by phone,
  not by email. The first time they sign in, BoardDrive asks them to choose
  their own.
- **Forgotten password:** on their row in **Settings → Users**, click
  **Password** and set a new starting one. That signs them out everywhere, and
  they choose their own again at the next sign-in. Anyone can change their own
  from the account menu → **Change password**.
- **Once email or Google sign-in works:** add people without a password. They
  sign in with an emailed link or their Google account.

Superusers set passwords for everyone except other superusers. A superuser
who forgets theirs needs another way in: an emailed link (Step 5) or Google
sign-in (Step 6). Worth setting one up before you have two superusers.

## Updating

BoardDrive keeps itself up to date with an **Update BoardDrive** action in
your GitHub copy. The Deploy button can't create that action for you (GitHub
does not let Vercel add workflow files), so add it once after installing:

1. Sign in to BoardDrive as a superuser. The dashboard shows **Turn on
   automatic updates**.
2. Click **Add the updater on GitHub**. GitHub opens with the file already
   filled in. Click **Commit changes**, then **Commit changes** again in the
   box that opens.
3. Back in BoardDrive, click **It's added**.

(Without the button: on GitHub, open your repository → **Add file → Create new
file**, name it `.github/workflows/update-boarddrive.yml`, paste in
[the file from BoardDrive's repository](https://github.com/BoardDrive/boarddrive/blob/main/.github/workflows/update-boarddrive.yml),
and commit.)

From then on:

- It runs on its own every Monday morning.
- To update now: open your repository on GitHub → **Actions** →
  **Update BoardDrive** → **Run workflow**. When a newer release is out,
  superusers also see **A newer version of BoardDrive is available** on the
  dashboard, with a button that opens that page.

It replaces your copy's files with the release and pushes one commit. Vercel
deploys it and updates the database during the build, usually within five
minutes. Your Vercel settings (environment variables, domain) are not touched,
but changes you made to the code yourself are replaced.

To stop automatic updates and update only by hand, open the workflow file
(`.github/workflows/update-boarddrive.yml`) and delete the two `schedule:`
lines.


## Backups

Neon keeps a restore window on every project (point-in-time restore). Its
length depends on your Neon plan — check **Neon → your project → Settings →
Instant restore**. A restore rolls the database and the uploaded files back
together.

## Privacy and contracts

Your district, not BoardDrive's makers, holds the accounts. Vercel runs the
site, Neon stores the database and uploaded files, and Resend sends email (if
you chose it). No one else runs BoardDrive for you, and nothing is sent to us.
That means your district's agreements are with those three companies.

Most of what a board publishes is public record. The sensitive part is
narrower: closed-session items, personnel matters and student discipline.
Records about a student are education records under FERPA, so the companies
that store them need a contract that keeps the district in control.

**Documents to review** (each company publishes them; ask if you can't find
one, and use the current versions):

- Vercel: the Data Processing Addendum, which covers **Pro and Enterprise**
  teams (one more reason to use a Pro team), the subprocessor list on its
  Trust Center, and the SOC 2 Type 2 report, downloadable from your team
  settings.
- Neon (owned by Databricks): the Data Processing Addendum, the product terms
  for Neon, the subprocessor list (Neon's and Databricks'), and its SOC 2 and
  ISO 27001 reports from the Neon Trust Center.
- Resend: its Data Processing Addendum and subprocessor list. Mail sent
  through Google Workspace (Step 5B) is covered by your existing Google
  agreement instead.

**Questions worth asking each company in writing:**

1. Will you sign our state's standard student data privacy agreement (for
   example the National Data Privacy Agreement from the Student Data Privacy
   Consortium)?
2. How quickly will you notify us of a security incident? Contracts often say
   "without undue delay"; student-data agreements usually ask for a fixed
   window such as 72 hours.
3. Is our data ever used to train AI models or improve your products?
4. How will you tell us about a new subprocessor, and how long do we have to
   object?

**Things in your control:**

- Pick a US region for Neon in Step 1. Your data stays in that region.
- Neon's restore window is days, not years. It is a backup, not your records
  archive: keep approved minutes and other records under your retention
  schedule, for example by keeping the published PDFs.
- The AI tools are off until you turn them on (see **Turning on AI** below).
  Once you do, check **Settings → AI Tools**: some, such as file descriptions,
  are on by default.
  Personal information is redacted before anything is sent, and most tools
  leave closed-session content out; a few superuser-only review tools can
  include it. Decide which to use as part of this review.

This section is a starting point for your district's own review, not legal
advice.

## If something goes wrong

| What you see | Why |
|---|---|
| The build fails mentioning `TENANT_DB_CRED_KEY` | It is missing or was pasted incompletely. Copy it again from the install values page (or your password manager) and redeploy. |
| "That is not the setup password" | It must match `PLATFORM_ADMIN_PASSWORD` exactly. After changing it in Vercel, redeploy. |
| "Sign-in is not configured" on the login page | `PASSWORD_LOGIN_ENABLED` is set to `false` and neither email nor Google sign-in is working yet. |
| No **Email me a sign-in link** button | Email is not working yet: check the From address in Platform Admin → Settings → Email, and that its domain shows Verified in Resend. |
| Sign-in emails land in spam | Normal for a new domain at first. Have recipients mark one as "not spam". |
| The site shows "not found" instead of the setup page | `DEFAULT_TENANT_SLUG` is set to something other than the address you are visiting. Remove it, or visit `/<that value>`. |
