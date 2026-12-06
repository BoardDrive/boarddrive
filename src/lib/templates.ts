import { getTenantDb, type TenantDatabase } from "./db/tenant-db";
import { templates, templateSections, templateItems } from "./db/schema";
import { and, asc, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type {
  CreateTemplateInput,
  MeetingType,
  RecommendedActionType,
  Template,
  TemplateUpdate,
} from "./types";

/**
 * List all templates for the given tenant, fully hydrated with sections and
 * items. Ordered by (isDefault desc, sortOrder asc, name asc) so the catch-
 * all default surfaces first.
 */
export async function listTemplates(): Promise<Template[]> {
  const db = await getTenantDb();
  const rows = await db.query.templates.findMany({
    orderBy: [desc(templates.isDefault), asc(templates.sortOrder), asc(templates.name)],
    with: {
      sections: {
        orderBy: [asc(templateSections.sortOrder)],
        with: {
          items: { orderBy: [asc(templateItems.sortOrder)] },
        },
      },
    },
  });
  return rows.map(toTemplate);
}

export async function getTemplate(id: string): Promise<Template | null> {
  const db = await getTenantDb();
  const row = await db.query.templates.findFirst({
    where: eq(templates.id, id),
    with: {
      sections: {
        orderBy: [asc(templateSections.sortOrder)],
        with: {
          items: { orderBy: [asc(templateItems.sortOrder)] },
        },
      },
    },
  });
  return row ? toTemplate(row) : null;
}

/**
 * Resolve the template to apply when creating a meeting of `type`.
 * Priority: type-bound default → tenant default → first template by sortOrder.
 * Returns null when the tenant has no templates at all.
 */
export async function resolveTemplateForType(
  type: MeetingType
): Promise<Template | null> {
  const all = await listTemplates();
  if (all.length === 0) return null;
  const typeBound = all.find((t) => t.meetingType === type);
  if (typeBound) return typeBound;
  const fallback = all.find((t) => t.isDefault);
  return fallback ?? all[0];
}

export async function createTemplate(
  input: CreateTemplateInput,
  createdBy: string | null
): Promise<Template> {
  const db = await getTenantDb();
  // If isDefault is being set, clear it on every other template for this tenant.
  if (input.isDefault) await clearDefaultFlag(db);

  const [row] = await db
    .insert(templates)
    .values({
      name: input.name,
      meetingType: input.meetingType ?? null,
      isDefault: input.isDefault ?? false,
      createdBy,
    })
    .returning();

  // Optionally copy sections/items from a source template (used by the "+ New"
  // button to clone the current default as a starting point).
  if (input.sourceTemplateId) {
    const source = await getTemplate(input.sourceTemplateId);
    if (source) {
      for (const section of source.sections) {
        const [newSection] = await db
          .insert(templateSections)
          .values({
            templateId: row.id,
            title: section.title,
            description: section.description ?? "",
            motion: section.motion ?? "",
            sortOrder: section.sortOrder,
            isPrivate: section.isPrivate,
          })
          .returning();
        if (section.items.length > 0) {
          await db.insert(templateItems).values(
            section.items.map((item) => ({
              sectionId: newSection.id,
              title: item.title,
              description: item.description,
              recommendedAction: item.recommendedAction,
              recommendedActionType: item.recommendedActionType ?? "MOTION",
              sortOrder: item.sortOrder,
              isPrivate: item.isPrivate,
            }))
          );
        }
      }
    }
  }

  const created = await getTemplate(row.id);
  if (!created) throw new Error("Failed to load template after create");
  return created;
}

/**
 * A template payload the server will not act on. Distinct from a thrown Error
 * so the route can answer 400 rather than letting it surface as a 500.
 */
export class TemplateValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemplateValidationError";
  }
}

/**
 * Check that every id in the payload belongs to the template being edited.
 *
 * `updateTemplate` treats a section or item carrying an `id` as "update this
 * row", and those ids arrive from the browser. Nothing tied them to the
 * template in the URL, so `PUT /api/templates/A` with a section id belonging to
 * template B rewrote B's title, body, motion, order and privacy — and an item
 * id was looser still, reaching any template item in the district. A superuser
 * editing one template could silently corrupt another, and the only sign would
 * be the other template changing on its own.
 *
 * Ids are checked against the template's own graph, which the caller has
 * already read. The nesting is checked too: an item may only be updated through
 * the section it actually sits in.
 */
export function assertOwnedIds(existing: Template, patch: TemplateUpdate): void {
  if (!patch.sections) return;

  const ownedItemsBySection = new Map(
    existing.sections.map((s) => [s.id, new Set(s.items.map((i) => i.id))])
  );

  for (const section of patch.sections) {
    if (section.id && !ownedItemsBySection.has(section.id)) {
      throw new TemplateValidationError(
        "A section in this payload does not belong to this template."
      );
    }
    if (!Array.isArray(section.items)) {
      throw new TemplateValidationError("Each section needs an items array.");
    }
    // A new section (no id) owns no rows yet, so any item id under it is
    // necessarily foreign.
    const ownedItems = section.id ? ownedItemsBySection.get(section.id)! : new Set<string>();
    for (const item of section.items) {
      if (item.id && !ownedItems.has(item.id)) {
        throw new TemplateValidationError(
          "An item in this payload does not belong to the section it was sent under."
        );
      }
    }
  }
}

export async function updateTemplate(
  id: string,
  patch: TemplateUpdate
): Promise<Template> {
  const db = await getTenantDb();
  const existing = await getTemplate(id);
  if (!existing) throw new Error("Template not found");

  // Before any write: a payload that reaches outside this template is refused
  // whole, rather than partly applied and partly rejected.
  assertOwnedIds(existing, patch);

  const now = new Date();
  const meta: Partial<typeof templates.$inferInsert> = { updatedAt: now };
  if (patch.name !== undefined) meta.name = patch.name;
  if (patch.meetingType !== undefined) meta.meetingType = patch.meetingType;
  if (patch.sortOrder !== undefined) meta.sortOrder = patch.sortOrder;
  if (patch.isDefault !== undefined) {
    if (patch.isDefault) await clearDefaultFlag(db, id);
    meta.isDefault = patch.isDefault;
  }
  await db
    .update(templates)
    .set(meta)
    .where(eq(templates.id, id));

  if (patch.sections) {
    // Section diff: rows by id stay (and get updated); rows without id are
    // inserts; existing rows whose id is missing in payload are deletes.
    const incomingIds = new Set(
      patch.sections.map((s) => s.id).filter((sid): sid is string => !!sid)
    );
    const toDelete = existing.sections
      .filter((s) => !incomingIds.has(s.id))
      .map((s) => s.id);
    if (toDelete.length > 0) {
      await db
        .delete(templateSections)
        .where(inArray(templateSections.id, toDelete));
    }

    for (let i = 0; i < patch.sections.length; i++) {
      const sectionInput = patch.sections[i];
      let sectionId: string;
      if (sectionInput.id) {
        sectionId = sectionInput.id;
        await db
          .update(templateSections)
          .set({
            title: sectionInput.title,
            description: sectionInput.description ?? "",
            motion: sectionInput.motion ?? "",
            sortOrder: i,
            isPrivate: sectionInput.isPrivate,
            updatedAt: now,
          })
          .where(
            and(eq(templateSections.id, sectionId), eq(templateSections.templateId, id))
          );
      } else {
        const [created] = await db
          .insert(templateSections)
          .values({
            templateId: id,
            title: sectionInput.title,
            description: sectionInput.description ?? "",
            motion: sectionInput.motion ?? "",
            sortOrder: i,
            isPrivate: sectionInput.isPrivate,
          })
          .returning();
        sectionId = created.id;
      }

      const existingSection = existing.sections.find((s) => s.id === sectionId);
      const incomingItemIds = new Set(
        sectionInput.items.map((it) => it.id).filter((iid): iid is string => !!iid)
      );
      const itemsToDelete = (existingSection?.items ?? [])
        .filter((it) => !incomingItemIds.has(it.id))
        .map((it) => it.id);
      if (itemsToDelete.length > 0) {
        await db
          .delete(templateItems)
          .where(inArray(templateItems.id, itemsToDelete));
      }

      for (let j = 0; j < sectionInput.items.length; j++) {
        const itemInput = sectionInput.items[j];
        if (itemInput.id) {
          await db
            .update(templateItems)
            .set({
              title: itemInput.title,
              description: itemInput.description,
              recommendedAction: itemInput.recommendedAction,
              recommendedActionType: itemInput.recommendedActionType ?? "MOTION",
              sortOrder: j,
              isPrivate: itemInput.isPrivate,
              updatedAt: now,
            })
            .where(
              and(eq(templateItems.id, itemInput.id), eq(templateItems.sectionId, sectionId))
            );
        } else {
          await db.insert(templateItems).values({
            sectionId,
            title: itemInput.title,
            description: itemInput.description,
            recommendedAction: itemInput.recommendedAction,
            recommendedActionType: itemInput.recommendedActionType ?? "MOTION",
            sortOrder: j,
            isPrivate: itemInput.isPrivate,
          });
        }
      }
    }
  }

  const updated = await getTemplate(id);
  if (!updated) throw new Error("Template disappeared during update");
  return updated;
}

export async function deleteTemplate(id: string): Promise<void> {
  const db = await getTenantDb();
  await db.delete(templates).where(eq(templates.id, id));
}

/**
 * Seed a brand-new tenant with a single "Default" template containing the
 * given section titles (no items). Used by signup, admin tenant create, and
 * the seed script — replaces the legacy `defaultSections` settings row so the
 * apply-template flow finds something to apply on the very first meeting,
 * without waiting for the boot-time backfill in
 * `migrate-templates-from-settings.ts`.
 */
export async function seedDefaultTemplate(
  db: TenantDatabase,
  sectionTitles: string[],
  createdBy: string | null = null
): Promise<void> {
  if (sectionTitles.length === 0) return;
  const [tpl] = await db
    .insert(templates)
    .values({
      name: "Default",
      meetingType: null,
      isDefault: true,
      sortOrder: 0,
      createdBy,
    })
    .returning();
  await db.insert(templateSections).values(
    sectionTitles.map((title, i) => ({
      templateId: tpl.id,
      title,
      description: "",
      motion: "",
      sortOrder: i,
      isPrivate: false,
    }))
  );
}


async function clearDefaultFlag(db: TenantDatabase, exceptId?: string) {
  // ★ is the only thing that decides which template a new meeting gets. A
  // type binding outranks it in resolveTemplateForType, and the templates page
  // no longer shows bindings (drizzle/tenant/0029 folded them into ★), so one
  // surviving here — written by an older build, say — would override the ★ the
  // admin just chose with nothing on screen to explain it. Clear them whenever
  // ★ moves.
  await db
    .update(templates)
    .set({ meetingType: null })
    .where(isNotNull(templates.meetingType));
  await db
    .update(templates)
    .set({ isDefault: false })
    .where(eq(templates.isDefault, true));
  if (exceptId) {
    await db
      .update(templates)
      .set({ isDefault: true })
      .where(eq(templates.id, exceptId));
  }
}

function toTemplate(row: {
  id: string;
  name: string;
  meetingType: MeetingType | null;
  isDefault: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
  sections: Array<{
    id: string;
    templateId: string;
    title: string;
    description: string | null;
    motion: string | null;
    sortOrder: number;
    isPrivate: boolean;
    items: Array<{
      id: string;
      sectionId: string;
      title: string;
      description: string;
      recommendedAction: string;
      recommendedActionType: string;
      sortOrder: number;
      isPrivate: boolean;
    }>;
  }>;
}): Template {
  return {
    id: row.id,
    name: row.name,
    meetingType: row.meetingType,
    isDefault: row.isDefault,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    sections: row.sections.map((s) => ({
      id: s.id,
      templateId: s.templateId,
      title: s.title,
      description: s.description,
      motion: s.motion,
      sortOrder: s.sortOrder,
      isPrivate: s.isPrivate,
      items: s.items.map((i) => ({
        id: i.id,
        sectionId: i.sectionId,
        title: i.title,
        description: i.description,
        recommendedAction: i.recommendedAction,
        recommendedActionType: (i.recommendedActionType as RecommendedActionType) ?? "MOTION",
        sortOrder: i.sortOrder,
        isPrivate: i.isPrivate,
      })),
    })),
  };
}
