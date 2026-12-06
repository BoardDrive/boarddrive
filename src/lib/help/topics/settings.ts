import type { HelpTopic } from "@/lib/help/types";

const EDITORS = ["PLATFORM_ADMIN", "SUPERUSER", "ADMIN", "STAFF"] as const;
const SUPERUSERS = ["PLATFORM_ADMIN", "SUPERUSER"] as const;

/**
 * Settings — audit areas G, H, I, J.
 *
 * Where an existing HelpTooltip already says something well, this reuses its
 * phrasing rather than inventing a second wording for the same field. The
 * tooltip answers "what is this box"; the topic answers "why would I touch it,
 * and what breaks if I get it wrong".
 *
 * Note the AI credential pages are platformAdminOnly in the nav
 * (nav-bar.tsx:132), so a tenant superuser cannot reach them — those topics are
 * scoped accordingly and a superuser-facing topic explains the split.
 */
export const SETTINGS_TOPICS: HelpTopic[] = [
  {
    id: "settings-overview",
    title: "Where settings live and who can change them",
    keywords: ["settings", "configuration", "admin", "where do i change", "can't find settings"],
    phrasings: [
      "I cannot see a settings link in the sidebar",
      "where do I configure the district",
      "who is allowed to change how this works",
      "what can be customised",
    ],
    roles: [...EDITORS],
    href: "/admin/settings/meeting",
    tour: { tourId: "dashboard", target: "nav-sidebar" },
    body: `Settings are **Superuser-only**. Admins and Staff don't see the Settings section in the sidebar at all — if it isn't there, that's your role rather than a fault.

For Superusers there are several pages:

**Meeting** — district name, defaults, branding, file storage.
**Meeting Tools** — path to publish, public agenda visibility, and motion tools.
**Minutes Tools** — minutes editor layout, speakers, defaults, and AI minutes tools.
**Templates** — standard agenda structures per meeting type.
**Users** — who has access and at what level.
**AI Tools** — which AI features are on, and who can send attachments to AI.
**AI Prompts** — how the AI writes for your district.
**Google** — sign-in and Drive connections.

Most districts set Meeting and Templates once, then only revisit Users. Google sign-in is optional. Drive is also optional — new districts keep files in hosted storage until a superuser connects Drive and chooses to move them.`,
  },
  {
    id: "district-defaults",
    title: "District name, default location and time",
    keywords: ["district name", "default location", "default time", "prefill", "header", "venue"],
    phrasings: [
      "our meetings always start at 7pm",
      "stop typing the same address on every meeting",
      "the district name on the pdf is wrong",
      "set the usual boardroom as the venue",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/meeting",
    tour: { tourId: "settings", target: "settings-district-info" },
    body: `District-wide defaults pre-filled when creating new meetings, under Settings → Meeting.

**District name** is displayed in the page header and on PDF agendas, so it should read as you'd want it to appear on a public document — the full legal district name rather than an abbreviation.

**Default location** is pre-filled as the venue on new meetings and appears on PDF agendas. Set it to wherever you usually meet; it's editable per meeting for the exceptions.

**Default meeting time** works the same way and shows on the public agenda.

These only affect meetings created *after* you change them. Existing meetings keep what they were created with — changing the default location doesn't move meetings already on the calendar.`,
  },
  {
    id: "branding",
    title: "Logo and colours",
    keywords: ["logo", "branding", "colors", "colours", "customise", "district logo", "theme"],
    phrasings: [
      "put our district logo in the app",
      "change the colours to our school colours",
      "the logo looks squashed",
      "match the pdf to our letterhead",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/meeting",
    tour: { tourId: "settings", target: "settings-branding" },
    body: `Upload your district logo, shown throughout the app and on PDF agendas, under Settings → Meeting → Branding.

The logo appears in the sidebar and is resized to 256×256, so a square or near-square image works best. A wide banner logo will look cramped. PNG or JPG.

Two colours are configurable: a dark colour for the sidebar and an accent used for highlights. They apply across the app and to generated PDFs.

Worth checking the agenda PDF after changing either — a light accent that reads well on screen can be hard to see in print, and the PDF is the version most of the public sees.`,
  },
  {
    id: "tools-availability",
    title: "Choosing which tools your district sees",
    keywords: ["tools", "hide feature", "show", "menu", "availability", "declutter", "toggle"],
    phrasings: [
      "the tools menu has options we never use",
      "an option I was told about is missing from the menu",
      "hide features from the meeting editor",
      "simplify the app for a new secretary",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/meeting-tools",
    tour: { tourId: "meeting-tools", target: "settings-tools-availability" },
    body: `Settings → Meeting Tools → **Meeting Tools Availability** controls which tools appear in the meeting editor's Tools menu.

The switches here cover the steps some districts don't use, such as Move to Review and Motion Tracking. Minutes editor layout and AI minutes tools live under Settings → Minutes Tools. Other AI features — AI Quality Review, Podcast Briefing and the rest — each have their own switch under Settings → AI Tools.

Taking and drafting minutes, the minutes Word export, the board packet, agenda search and private sections are part of every district and have no switch.

New districts start with the meeting tools on and the AI tools off, apart from AI Quality Review, so nothing is sent to an AI model until someone decides it should be.

Turning something off hides the menu item; it doesn't delete anything already created.

Use it to keep the menu honest. A Tools menu offering ten things your district has never used makes the two you rely on harder to find, and makes training a new secretary slower than it needs to be.`,
  },
  {
    id: "templates-overview",
    title: "Templates: building and applying a standard agenda",
    guide: "templates",
    keywords: [
      "template",
      "standard agenda",
      "structure",
      "reuse",
      "every meeting",
      "boilerplate",
      "apply",
      "prefill",
    ],
    phrasings: [
      "stop rebuilding the same agenda every month",
      "save our standard agenda structure",
      "set up the sections we always use",
      "put our usual structure onto this meeting",
      "use a saved agenda layout",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/templates",
    tour: { tourId: "settings-templates", target: "templates-editor" },
    body: `A template is a saved agenda structure — the sections your district uses every time, in order, optionally with standing items already in place.

Settings → Templates. Create one per meeting type you run regularly: a full template for regular meetings, a shorter one for committee meetings.

Templates change what a *new* meeting starts with. Editing a template never alters meetings already created. Which template a new meeting gets is decided by the binding — see "Which template a new meeting uses".

You can also apply a template to a meeting that already exists, but it *adds* its sections and items rather than replacing what's there. On a freshly-created meeting that's what you want; on an agenda you've already built it leaves you reconciling duplicates by hand.

This is the single biggest time-saver in the app for a board secretary. A district with a good regular-meeting template creates next month's agenda in about a minute and starts from a structure that's already correct, rather than rebuilding Call to Order and Adjournment every time.`,
  },
  {
    id: "templates-bind",
    title: "Which template a new meeting uses",
    keywords: [
      "bind",
      "meeting type",
      "automatic",
      "which template",
      "manual pick",
      "default template",
      "catch all",
      "fallback",
    ],
    phrasings: [
      "make regular meetings start from our full agenda automatically",
      "a new meeting came up empty when I expected sections",
      "which template gets used and when",
      "one template for anything without its own",
      "a special meeting started from the wrong structure",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/templates",
    tour: { tourId: "settings-templates", target: "templates-editor" },
    body: `Two settings on a template decide when it's used, both on Settings → Templates.

**Bound to a meeting type.** Bind your full agenda to "Regular Meeting" and every new regular meeting starts from it with no decision to make. Leave it on **Manual pick only** to keep the template on the shelf for a meeting you build deliberately — a reorganisation meeting, say. One template per meeting type; binding a second to the same type replaces the first.

**Catch-all default.** Mark one template as the default and it's used for any meeting type with no binding of its own. Only one template per district can hold this. If you'd rather unusual types started empty, leave no default set — a Notice of Quorum starting from a full regular-meeting agenda is more to delete than to add.

If a new meeting comes up empty when you expected structure, the type you picked has nothing bound to it and there's no default. Check the binding rather than rebuilding the agenda by hand.`,
  },
  {
    id: "drive-folder",
    title: "Where attachments are stored",
    keywords: ["drive folder", "storage", "root folder", "where are files", "google drive", "share"],
    phrasings: [
      "where do our uploaded files actually live",
      "move our documents into google drive",
      "point the app at our shared drive folder",
      "do we need google drive to upload at all",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/meeting",
    tour: { tourId: "settings", target: "settings-google-drive" },
    body: `New districts store agenda attachments and approved minutes in **private hosted storage** — Google Drive is not required to upload anything.

Connecting Drive points *new* uploads at your Shared Drive. It does not move what's already there: existing hosted files stay readable where they are until a superuser runs **Move existing files to Google Drive** from Settings → Meeting → File Storage. The reverse move exists too, and copies rather than moves — nothing is deleted from Drive.

Once writes point at Drive, the app creates a subfolder per meeting underneath your root folder, named for the meeting and prefixed "Draft -" until it's published. Don't move or rename those folders in Drive by hand; the app tracks them by ID.

One exception: Policy Library manuals are always kept in hosted storage regardless of this setting, so the Library keeps working for a district with no Drive.

To connect Drive in the first place, see "Setting up Google Drive for the first time" — the folder, the sharing, and the test write are all one flow.`,
  },
  {
    id: "drive-setup-wizard",
    title: "Setting up Google Drive for the first time",
    keywords: ["drive setup", "wizard", "first time", "configure drive", "connect google", "not configured"],
    phrasings: [
      "connect google drive for the first time",
      "drive says not configured",
      "the upload fails with a quota error",
      "what address do I share the folder with",
    ],
    roles: [...SUPERUSERS],
    // Settings → Meeting → File Storage, not Settings → Google: both pages can
    // store the folder id, but the picker and the setup steps (share address,
    // test write) only run from the File Storage panel.
    href: "/admin/settings/meeting",
    tour: { tourId: "settings", target: "settings-google-drive" },
    body: `Create a folder in your district's Shared Drive first — call it **Agendas** — then click **Choose folder in Google Drive** on Settings → Meeting → File Storage and select it. That folder becomes the one BoardDrive uses; nothing new is created inside it. The app then shares it with your district's service account, saves it, and uploads a test file to confirm write access.

Pick a folder inside a **Shared Drive**, not one in My Drive. Service accounts have no storage of their own, so uploads into My Drive fail with a quota error; the app checks this and tells you before you get that far.

Before any of that, add the **share address** shown on that page to the Shared Drive as a **Content Manager** (with the copy button). It's specific to your district — often a group email like **yourdistrict@share.boarddrive.com**, not a generic shared address.

No Google sign-in, or the picker isn't available? Use **Or use a folder you already have** and paste its ID or the full Drive URL — the ID is the part after \`/folders/\`, and it's extracted automatically. The app verifies it exactly the same way.

Until Drive is configured, districts still upload to hosted storage. The Drive picker stays hidden until Drive is connected **and** the district stores files in Drive. If your staff report they can't attach files, check Settings → Meeting Tools → File uploads first.`,
  },
  {
    id: "google-signin",
    title: "Letting people sign in with Google",
    keywords: ["google sign in", "oauth", "sso", "login with google", "client id"],
    phrasings: [
      "let staff log in with their school google account",
      "set up single sign on",
      "where do the client id and secret go",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/google",
    tour: { tourId: "settings-google", target: "settings-google-oauth" },
    body: `Enables Google sign-in. Create OAuth 2.0 credentials in Google Cloud Console under **APIs & Services → Credentials**, then paste the Client ID and Client Secret into Settings → Google.

The Client ID ends in \`.apps.googleusercontent.com\`. The secret is paired with it and should never be shared or posted.

This is optional. Without it, people sign in using a one-time link that a Superuser sends from Settings → Users. Google sign-in is mainly a convenience for staff who already live in a district Google account.

Turning it on doesn't disable admin-sent sign-in links — both routes work side by side, and a user can use whichever they prefer.`,
  },
  {
    id: "drive-picker-key",
    title: "Enabling the Google Drive file picker",
    keywords: ["picker", "api key", "attach from drive", "picker not working", "app id"],
    phrasings: [
      "the attach from drive button is missing",
      "the drive picker opens then errors",
      "pick a file that is already in drive",
    ],
    roles: [...SUPERUSERS],
    href: "/admin/settings/google",
    tour: { tourId: "settings-google", target: "settings-google-picker" },
    body: `The picker lets staff attach a file that already lives in Drive without downloading it first. It needs two values beyond the service account, both on Settings → Google.

**Picker API key** — a browser-restricted API key, restricted to the Drive Picker API in Google Cloud.

**App ID** — the numeric project ID from your Google Cloud dashboard, required so the picker shows your district's branding rather than an unnamed app.

If the picker button is missing, one of these is unset. If it opens but errors, the key restriction is usually the cause — a key restricted to the wrong API fails silently at exactly this point.`,
  },
  {
    id: "ai-provider-config",
    title: "AI provider, credentials, and models",
    keywords: ["provider", "api key", "model", "anthropic", "openai", "gemini", "vertex", "model lite"],
    phrasings: [
      "switch the model used across every district",
      "where does the platform api key go",
      "set a cheaper model for short tasks",
    ],
    roles: ["PLATFORM_ADMIN"],
    href: "/admin/settings/ai",
    tour: { tourId: "ai-tools", target: "settings-ai" },
    body: `The AI provider used for all AI features: minutes, summaries, writing assistance, and agenda generation. Set on Settings → AI, platform-wide rather than per tenant.

**API key** authorises every AI request across all districts. Treat it accordingly.

Two model overrides, both optional — leave blank to use the provider's defaults:

**Model** is used for longer tasks like full meeting summaries, minutes, and detailed generation. Pick the most capable model your provider offers.

**Model (lite)** is used for short, frequent tasks like writing-review suggestions and quick edits, where a cheaper or smaller model is fine.

Changing the provider changes behaviour for every district at once. Verify a summary and a minutes draft after switching before considering it done.`,
  },
];
