import { describe, expect, it, vi } from "vitest";
import type { Template, TemplateUpdate } from "./types";

/**
 * A template edit may only touch its own rows.
 *
 * `updateTemplate` treats a section or item carrying an `id` as "update this
 * row", and those ids come from the browser. Nothing tied them to the template
 * in the URL, so `PUT /api/templates/A` carrying a section id from template B
 * rewrote B's title, body, motion, order and privacy. Item ids were looser
 * still: they were matched on id alone, so one could reach any template item in
 * the district. A superuser editing one template could silently corrupt
 * another, and the only symptom would be the other template changing by itself.
 *
 * The guard is a pure function over the template's own graph, so these run
 * without a database.
 */

vi.mock("./db/tenant-db", () => ({
  getTenantDb: async () => {
    throw new Error("getTenantDb() must not be reached by the ownership guard");
  },
}));

const { assertOwnedIds, TemplateValidationError } = await import("./templates");

/** Template A: the one being edited. */
function templateA(): Template {
  return {
    id: "tpl-a",
    name: "Regular Meeting",
    meetingType: "REGULAR",
    isDefault: true,
    sortOrder: 0,
    sections: [
      {
        id: "sec-a1",
        templateId: "tpl-a",
        title: "1. Call to Order",
        description: "",
        motion: "",
        sortOrder: 0,
        isPrivate: false,
        items: [
          { id: "item-a1", sectionId: "sec-a1", title: "A. Roll Call", description: "", recommendedAction: "", recommendedActionType: "MOTION", sortOrder: 0, isPrivate: false },
        ],
      },
      {
        id: "sec-a2",
        templateId: "tpl-a",
        title: "2. Consent Agenda",
        description: "",
        motion: "",
        sortOrder: 1,
        isPrivate: false,
        items: [],
      },
    ],
  } as unknown as Template;
}

/** A well-formed edit of A's own rows. */
function validPatch(): TemplateUpdate {
  return {
    sections: [
      {
        id: "sec-a1",
        title: "1. Call to Order",
        sortOrder: 0,
        isPrivate: false,
        items: [
          { id: "item-a1", title: "A. Roll Call", description: "", recommendedAction: "", sortOrder: 0, isPrivate: false },
        ],
      },
    ],
  };
}

describe("assertOwnedIds", () => {
  it("accepts an edit that only names this template's own rows", () => {
    expect(() => assertOwnedIds(templateA(), validPatch())).not.toThrow();
  });

  it("accepts a payload with no sections at all (renaming the template)", () => {
    expect(() => assertOwnedIds(templateA(), { name: "New name" })).not.toThrow();
  });

  it("accepts brand-new sections and items, which carry no id", () => {
    expect(() =>
      assertOwnedIds(templateA(), {
        sections: [
          {
            title: "3. New Business",
            sortOrder: 2,
            isPrivate: false,
            items: [
              { title: "A. New item", description: "", recommendedAction: "", sortOrder: 0, isPrivate: false },
            ],
          },
        ],
      })
    ).not.toThrow();
  });

  it("refuses a section belonging to another template", () => {
    const patch = validPatch();
    patch.sections![0].id = "sec-b1"; // a section of template B
    expect(() => assertOwnedIds(templateA(), patch)).toThrow(TemplateValidationError);
  });

  it("refuses an item belonging to another template", () => {
    const patch = validPatch();
    patch.sections![0].items[0].id = "item-b1";
    expect(() => assertOwnedIds(templateA(), patch)).toThrow(TemplateValidationError);
  });

  it("refuses an item of THIS template sent under the wrong section", () => {
    // sec-a2 is ours and item-a1 is ours, but item-a1 lives in sec-a1. Updating
    // it through sec-a2 would quietly move its contents across the template.
    const patch: TemplateUpdate = {
      sections: [
        {
          id: "sec-a2",
          title: "2. Consent Agenda",
          sortOrder: 0,
          isPrivate: false,
          items: [
            { id: "item-a1", title: "Hijacked", description: "", recommendedAction: "", sortOrder: 0, isPrivate: false },
          ],
        },
      ],
    };
    expect(() => assertOwnedIds(templateA(), patch)).toThrow(TemplateValidationError);
  });

  it("refuses an item id under a section that is itself brand new", () => {
    // A section with no id owns no rows yet, so any item id beneath it is
    // necessarily somebody else's.
    const patch: TemplateUpdate = {
      sections: [
        {
          title: "3. New Business",
          sortOrder: 2,
          isPrivate: false,
          items: [
            { id: "item-a1", title: "Moved", description: "", recommendedAction: "", sortOrder: 0, isPrivate: false },
          ],
        },
      ],
    };
    expect(() => assertOwnedIds(templateA(), patch)).toThrow(TemplateValidationError);
  });

  it("refuses a section with no items array, rather than crashing on it", () => {
    const patch = { sections: [{ id: "sec-a1", title: "x", sortOrder: 0, isPrivate: false }] };
    expect(() => assertOwnedIds(templateA(), patch as unknown as TemplateUpdate)).toThrow(
      TemplateValidationError
    );
  });
});
