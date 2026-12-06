/**
 * Control-database schema (database-per-tenant architecture).
 *
 * The control DB (`DATABASE_URL`) owns only:
 *   - `tenants` — registry (Neon project id + encrypted connection string + fleet state)
 *   - `platformSettings` — global config (OAuth, AI, fleet journal hash, …)
 *
 * All district data lives in per-tenant databases (`./schema.ts`).
 * Legacy shared-schema table shapes used by one-time import scripts live in
 * `scripts/lib/legacy-shared-schema.ts` — not here.
 */
import {
  pgTable,
  text,
  varchar,
  timestamp,
  uuid,
  pgEnum,
  jsonb,
  boolean,
  integer,
  index,
} from "drizzle-orm/pg-core";

export const tenantStatusEnum = pgEnum("tenant_status", [
  "ACTIVE",
  "SUSPENDED",
  "TRIAL",
]);

// Every plan, LITE included, gets its own Neon project — one provisioning
// path, one storage model. Values are never removed from this enum even when
// the product stops offering a plan: the control DB is shared across every
// deploy, and dropping a label breaks any build still holding it. Which plans
// the product actually sells is `planLabels` in src/lib/config.ts.
//
// The four CORE_* values are the add-on bundles (Core base plan, optionally
// with the Public Portal and/or Pro add-ons) — see docs/addon-pricing.md. They
// replace LITE / DEFAULT / PRO, which stay here forever like every value.
export const planEnum = pgEnum("plan", [
  "FREE",
  "LITE",
  "DEFAULT",
  "PRO",
  "ENTERPRISE",
  "CORE",
  "CORE_PORTAL",
  "CORE_PRO",
  "CORE_PORTAL_PRO",
]);

export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  slug: varchar("slug", { length: 100 }).notNull().unique(),
  name: varchar("name", { length: 255 }).notNull(),
  status: tenantStatusEnum("status").notNull().default("ACTIVE"),
  plan: planEnum("plan").notNull().default("DEFAULT"),
  // Database-per-tenant registry: each tenant's data lives in its own Neon
  // project; the control DB only stores how to reach it.
  neonProjectId: varchar("neon_project_id", { length: 100 }),
  // AES-256-GCM ciphertext (src/lib/db/secret-box.ts) — never plaintext, so
  // control-DB backups/branches don't leak every tenant's credentials. The
  // URI is recoverable from the Neon API if TENANT_DB_CRED_KEY is lost.
  connectionStringEncrypted: text("connection_string_encrypted"),
  /**
   * **Legacy.** A pre-pivot LITE district's Google Drive OAuth connection.
   *
   * Nothing reads this any more. LITE districts store content in their own
   * database like every other plan, and Drive is reached through the platform
   * service account (docs/lite-plan.md §3b). The column survives only so a
   * district provisioned before the pivot can still be inspected; the refresh
   * token inside is secret-box encrypted and must never be logged.
   *
   * Safe to drop once no tenant row has a non-null value.
   */
  liteDrive: jsonb("lite_drive"),
  /**
   * **Legacy.** Who could sign in to a pre-pivot LITE district — one EDITOR
   * plus VIEWERs, as JSON, because those districts had no `users` table.
   *
   * Read by exactly one thing now: `scripts/migrate-lite-tenant.ts`, which
   * converts it into real `users` rows (EDITOR → SUPERUSER, viewers → READER).
   * Auth no longer consults it — a LITE district authenticates against its own
   * database like every other plan.
   *
   * Safe to drop once every LITE district has been migrated.
   */
  liteRoster: jsonb("lite_roster"),
  /**
   * This district's own Google service account for Drive, or null to fall back
   * to the platform-wide `googleServiceAccountKey`.
   *
   * The platform account is a member of every district's Shared Drive at once,
   * which is why `driveClaims` below has to exist and why one leaked key is an
   * every-district problem. A per-district account makes cross-tenant reach
   * impossible by construction rather than by remembering a guard.
   *
   * The key JSON inside is encrypted with secret-box, exactly as the tenant
   * connection strings above are. It must never be logged or returned to a
   * client. See src/lib/google/tenant-service-account.ts — the ONLY module that
   * may read or write this column.
   *
   * Drive only. Document AI OCR and Text-to-Speech stay on the platform key:
   * they are Google *Cloud* services billed to our own project and have nothing
   * to do with whose Drive is involved.
   */
  driveServiceAccount: jsonb("drive_service_account"),
  /**
   * Where this district's hosted files live: a bucket in its own Neon project
   * (Neon Object Storage), or null for a district with no hosted storage.
   *
   * Null is a real, supported state, not a half-provisioned one: a district
   * whose Neon region offers no object storage, or a local tenant with no
   * S3-compatible store configured, has none, and its uploads go to Google
   * Drive. The bucket sits in the same project as the district's database so a
   * snapshot restore brings rows and files back together.
   *
   * The S3 secret inside is secret-box encrypted, like `driveServiceAccount`.
   * See src/lib/storage/tenant-storage-config.ts — the ONLY module that may
   * read or write this column.
   */
  hostedStorage: jsonb("hosted_storage"),
  /**
   * The pricing group this district buys through — a county co-op, a regional
   * service agency — or null to pay the platform list price.
   *
   * A column rather than a join table because a district buys through exactly
   * one arrangement: it is the price on their invoice, and there is no second
   * one to fall back to. `ON DELETE SET NULL` so dissolving a group returns its
   * members to list pricing rather than cascading away the districts.
   *
   * Platform-admin writable only. A district must never set the number it is
   * charged, which is why this is a control-DB column and not a tenant setting.
   */
  pricingGroupId: uuid("pricing_group_id").references(() => pricingGroups.id, {
    onDelete: "set null",
  }),
  /**
   * The beta capabilities (`beta: true` in src/lib/features.ts) a platform
   * admin has granted this district, by registry key. A beta not listed here
   * is off for the district whatever its own settings say.
   *
   * Here and not in the tenant's `settings` table for the same reason as
   * `pricingGroupId`: the district must not be able to write it. Written only
   * by PUT /api/admin/tenants/[tenantId]/beta-features.
   */
  betaFeatures: jsonb("beta_features").$type<string[]>().notNull().default([]),
  // SHA256 of the tenant migration journal at last successful migrate.
  schemaHash: varchar("schema_hash", { length: 64 }),
  lastMigratedAt: timestamp("last_migrated_at"),
  lastMigrationError: text("last_migration_error"),
  // Set by import/migrate scripts once a legacy tenant's rows have been
  // copied and verified; doubles as the idempotency/resume marker.
  migrationCompletedAt: timestamp("migration_completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Binds a Google Shared Drive to the tenant that configured it.
 *
 * The service account is platform-wide (`googleServiceAccountKey` is a
 * platform setting), so it is a member of every district's Shared Drive at
 * once. Nothing in Drive itself says which drive belongs to which tenant —
 * without this table a superuser who knows another district's drive ID (they
 * travel in ordinary Drive URLs) could point their own `driveRootFolderId` at
 * it and read/write into that district's files.
 *
 * One Shared Drive belongs to exactly one tenant, hence `driveId` as the PK.
 * Rows are written by the setup wizard's finalize step and by the manual
 * Root Folder field; `scripts/backfill-drive-claims.ts` claims drives that
 * predate this table.
 */
export const driveClaims = pgTable("drive_claims", {
  /** Shared Drive ID (the drive itself, not the root folder inside it). */
  driveId: varchar("drive_id", { length: 255 }).primaryKey(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id, { onDelete: "cascade" }),
  /** Most recent root folder the tenant configured inside that drive. */
  folderId: varchar("folder_id", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * One district per email domain — the index that makes that question
 * answerable at all.
 *
 * Users live in each tenant's OWN database and there is no membership table,
 * so nothing else in the control DB can say whether anyone at `@d901.org`
 * already has an account. Self-serve signup needs that answer before it
 * provisions anything, or one board ends up with two districts at two URLs:
 * the superintendent's trial and the secretary's, neither aware of the other.
 *
 * `domain` is the PRIMARY KEY, and that is the whole concurrency story — two
 * simultaneous signups from one district cannot both insert.
 *
 * A row has two states:
 *   - `tenantId` NULL — a reservation held while provisioning runs (tens of
 *     seconds). Expires; see DOMAIN_RESERVATION_MS in src/lib/signup/domain.ts.
 *   - `tenantId` set — a real district owns the domain, permanently.
 *
 * Personal-mail domains (gmail.com and friends) are never written here; signup
 * refuses them instead, because claiming one would lock out every district
 * whose secretary used a personal address.
 */
export const tenantDomains = pgTable("tenant_domains", {
  domain: varchar("domain", { length: 253 }).primaryKey(),
  /** Null while a signup holds the domain but has not finished provisioning. */
  tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
  /** The Google-verified address that reserved it — for support, not for auth. */
  reservedByEmail: varchar("reserved_by_email", { length: 255 }),
  reservedAt: timestamp("reserved_at").defaultNow().notNull(),
  claimedAt: timestamp("claimed_at"),
});

/** Platform-wide key/value settings (no tenantId). */
export const platformSettings = pgTable("platform_settings", {
  key: varchar("key", { length: 255 }).primaryKey(),
  value: text("value").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Platform-admin overrides for the hardcoded help corpus (`src/lib/help/`).
 * The corpus itself (keywords, roles, tour wiring) stays code-only; only
 * prose and an optional video are editable without a deploy, and only for
 * topics someone has actually touched — a null override column means "use
 * the code-defined default." There is no separate reset action: saving an
 * empty title or body is what clears the column back to null.
 */
export const helpArticleOverrides = pgTable("help_article_overrides", {
  /** Matches a `HelpTopic.id` literal — not an FK, the topic lives in code. */
  topicId: varchar("topic_id", { length: 200 }).primaryKey(),
  titleOverride: text("title_override"),
  bodyOverride: text("body_override"),
  /** Hosted-storage key under platform/help/{topicId}/... — never tenant-prefixed. */
  videoStorageKey: text("video_storage_key"),
  videoFileName: varchar("video_file_name", { length: 255 }),
  videoContentType: varchar("video_content_type", { length: 100 }),
  videoSizeBytes: integer("video_size_bytes"),
  updatedByEmail: varchar("updated_by_email", { length: 255 }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/* ── Billing ──────────────────────────────────────────────────────────────
 *
 * Billing lives in the control DB because the thing being sold is the tenant
 * row itself: `tenants.plan` is what every capability gate reads, and a
 * district's subscription has to be readable without opening their database
 * (a suspended or un-provisioned district still has an invoice history).
 *
 * Stripe remains the system of record for money. These tables hold only the
 * pointers we need to answer "what is this district on, and what changes
 * next" without a round trip, kept current by the webhook.
 */

export const billingIntervalEnum = pgEnum("billing_interval", ["month", "year"]);

/**
 * A negotiated price list shared by a set of districts — a county co-op, a
 * regional service agency, a state contract.
 *
 * This is a **price**, not a discount, and the difference is the reason the
 * table exists. A discount is a percentage off a number we publish; a co-op
 * agreement is a number somebody signed ("Marion County districts pay $3,000 a
 * year for Default"). Expressing that as 29.41% off $4,250 quotes $3,000.03 and
 * makes every invoice an arithmetic question. The two mechanisms stack — a
 * group member can still be granted a `billing_discounts` row — because "the
 * county rate, and this district also gets their first year half off" is a real
 * arrangement.
 *
 * `annual_cents` is PARTIAL by design: `{"DEFAULT": 300000}` overrides one tier
 * and leaves the rest at the platform list price, so a group priced on the one
 * tier it actually buys does not have to restate the whole ladder. It carries
 * annual prices only — monthly stays derived (`monthlyCentsFromAnnual`), so a
 * group cannot drift the two apart any more than the list price can.
 *
 * Each overridden tier gets its OWN Stripe price, minted by `syncCatalog()`
 * against the shared per-tier product and stored in `stripePriceMap` under a
 * `group:<slug>:` key. That is what makes grandfathering work for free: a
 * subscription references a price id, so re-negotiating a county's rate mints a
 * new price and leaves existing members on the one they signed.
 */
export const pricingGroups = pgTable("pricing_groups", {
  id: uuid("id").defaultRandom().primaryKey(),
  /**
   * Stable short key. It is a SEGMENT of the Stripe price-map key
   * (`group:<slug>:PRO:year`), so it may never contain a colon — see
   * `isPricingGroupSlug()` in lib/billing/plans.ts, which is what enforces it.
   */
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  /** What a platform admin calls it: "Marion County ROE". */
  name: varchar("name", { length: 255 }).notNull(),
  /** Partial `{ PLAN: annualCents }`. A tier absent falls through to list price. */
  annualCents: jsonb("annual_cents").notNull().default({}),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * Email domains that enrol a district into a pricing group automatically when
 * it signs up — so a county co-op is self-serve rather than a list somebody has
 * to remember to apply.
 *
 * `domain` is the PRIMARY KEY, and as in `tenant_domains` above that is the
 * whole correctness story: a domain resolves to exactly one rate, and two
 * groups cannot claim `d901.org` between them and leave the answer to whichever
 * query ran first. There is no cross-group precedence rule to explain because
 * the schema makes the ambiguity unrepresentable.
 *
 * `ON DELETE CASCADE` because a dissolved group's domain list means nothing —
 * unlike `tenants.pricing_group_id`, which sets null so the district survives.
 *
 * Personal-mail domains are never stored here. Claiming gmail.com would put
 * every district that signed up from a personal address onto one county's
 * negotiated rate; `addPricingGroupDomain()` refuses them with the same list
 * signup refuses.
 *
 * A domain added here affects **signups from now on**. It does not move
 * districts that already exist — repricing those is a deliberate act on the
 * Billing page, because a district already subscribed keeps the price its
 * subscription references either way.
 */
export const pricingGroupDomains = pgTable("pricing_group_domains", {
  domain: varchar("domain", { length: 253 }).primaryKey(),
  pricingGroupId: uuid("pricing_group_id")
    .notNull()
    .references(() => pricingGroups.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

/**
 * `ASSIGNED` — a platform admin granted it to one district; it is applied
 *   automatically and the district never types anything.
 * `PROMO_CODE` — a redeemable code, typed at Checkout, not bound to a district.
 */
export const discountKindEnum = pgEnum("discount_kind", ["ASSIGNED", "PROMO_CODE"]);

/** Stripe coupon durations, spelled as Stripe spells them. See lib/billing/plans.ts. */
export const discountDurationEnum = pgEnum("discount_duration", ["forever", "once"]);

/** One row per district that has ever reached the billing page. */
export const tenantBilling = pgTable("tenant_billing", {
  tenantId: uuid("tenant_id")
    .primaryKey()
    .references(() => tenants.id, { onDelete: "cascade" }),
  /** Stripe customer. Created on the district's first checkout, then reused. */
  stripeCustomerId: varchar("stripe_customer_id", { length: 255 }),
  /** The active subscription, or null on LITE (free — no subscription at all). */
  stripeSubscriptionId: varchar("stripe_subscription_id", { length: 255 }),
  /**
   * A Stripe subscription schedule, present only while a downgrade is pending.
   * Downgrades take effect at period end so a district keeps what it paid for;
   * Stripe owns the timing, and releasing this schedule cancels the change.
   */
  stripeScheduleId: varchar("stripe_schedule_id", { length: 255 }),
  interval: billingIntervalEnum("interval"),
  /** Stripe's own subscription status (`active`, `past_due`, `canceled`, …). */
  status: varchar("status", { length: 50 }),
  currentPeriodEnd: timestamp("current_period_end"),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  /* What the subscription switches to at period end, mirrored from the
   * schedule above so the district's billing page can say so without calling
   * Stripe on every render. */
  pendingPlan: planEnum("pending_plan"),
  pendingInterval: billingIntervalEnum("pending_interval"),
  pendingEffectiveAt: timestamp("pending_effective_at"),
  /**
   * Stop the webhook from writing `tenants.plan`.
   *
   * Set when a platform admin pins a district's tier by hand — the usual case
   * being an ENTERPRISE district invoiced outside self-serve, whose plan would
   * otherwise be reset to whatever their old self-serve subscription says the
   * next time Stripe sends an event about it.
   */
  planLocked: boolean("plan_locked").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/**
 * RETIRED — nothing reads or writes this table. Discounts were removed with
 * add-on pricing (docs/addon-pricing.md): a negotiated Core rate through a
 * pricing group is now the only way to pay less than list. The table stays
 * because the control DB is shared across deploys and dropping it would break
 * any older deployment still reading it; drop it in its own two-step change.
 *
 * It recorded the Stripe coupons the platform admin created: an `ASSIGNED` row
 * carried a `tenantId`, a `PROMO_CODE` row a `code`.
 */
export const billingDiscounts = pgTable("billing_discounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  /** Set for ASSIGNED discounts; null for redeemable promo codes. */
  tenantId: uuid("tenant_id").references(() => tenants.id, { onDelete: "cascade" }),
  kind: discountKindEnum("kind").notNull(),
  /** What this discount is for, in the platform admin's words ("2026 pilot"). */
  label: varchar("label", { length: 255 }).notNull(),
  duration: discountDurationEnum("duration").notNull(),
  /** Exactly one of these two is set — see validateDiscountShape(). */
  percentOff: integer("percent_off"),
  amountOffCents: integer("amount_off_cents"),
  /** The customer-facing code, for PROMO_CODE rows only. */
  code: varchar("code", { length: 64 }),
  stripeCouponId: varchar("stripe_coupon_id", { length: 255 }).notNull(),
  stripePromotionCodeId: varchar("stripe_promotion_code_id", { length: 255 }),
  /** Set instead of deleting, so a past discount stays explainable on an invoice. */
  revokedAt: timestamp("revoked_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

/* ── Help-video gift cards ────────────────────────────────────────────────
 *
 * A card earned by watching help videos (src/lib/help/rewards.ts). Control DB
 * because the platform pays for it, and because the yearly cap is per person
 * across districts — a question no single tenant DB can answer.
 *
 * `id` is minted before the row exists: the tenant DB stamps it on the views
 * the card spends first, then this row is inserted with the same id. It is
 * also the `external_id` on the Tremendous order, which is what makes a
 * repeated Send unable to pay twice.
 *
 * `status` is a varchar checked against HELP_VIDEO_REWARD_STATUSES rather than
 * a pgEnum: the control DB is shared by every deploy, and enum changes are
 * what has broken it before.
 */
export const helpVideoRewards = pgTable(
  "help_video_rewards",
  {
    id: uuid("id").primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    /** The member row in that tenant's DB — not an FK, it lives elsewhere. */
    userId: uuid("user_id").notNull(),
    email: varchar("email", { length: 255 }).notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    amountCents: integer("amount_cents").notNull(),
    videosCounted: integer("videos_counted").notNull(),
    status: varchar("status", { length: 20 }).notNull(),
    tremendousOrderId: varchar("tremendous_order_id", { length: 100 }),
    error: text("error"),
    /** The platform admin who sent or declined it. */
    decidedByEmail: varchar("decided_by_email", { length: 255 }),
    decidedAt: timestamp("decided_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => [
    index("help_video_rewards_tenant_user_idx").on(table.tenantId, table.userId),
    index("help_video_rewards_email_idx").on(table.email),
  ]
);

/**
 * One row per tool call the platform review tool made (src/ee/review): who,
 * when, which district, which tool and what it was asked (the SQL, the path,
 * the search). The answer is NOT stored — only whether it succeeded and its
 * size — so this table holds nothing a reviewer could not read for
 * themselves. No foreign key to `tenants`: a district deleted later keeps its
 * history, like `disclosureLog`. Never pruned.
 */
export const platformReviewLog = pgTable(
  "platform_review_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorEmail: varchar("actor_email", { length: 255 }).notNull(),
    tool: varchar("tool", { length: 64 }).notNull(),
    /** The district argument as given (slug or id), when the tool takes one. */
    district: varchar("district", { length: 100 }),
    /** The SQL, path or query, cut to 4,000 characters. */
    input: text("input"),
    ok: boolean("ok").notNull(),
    resultBytes: integer("result_bytes").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [index("platform_review_log_created_idx").on(table.createdAt)]
);
