ALTER TYPE "public"."job_type" ADD VALUE 'AGENDA_ITEM_REVIEW';--> statement-breakpoint
-- Legacy rows (shipped before the dual-model change) hold a plain HTML
-- string, not JSON — a bare cast would error on every one of them. Wrap
-- anything that doesn't already look like a JSON object/array into the new
-- {modelA, modelB} shape instead of losing it.
ALTER TABLE "agenda_item_reviews" ALTER COLUMN "content" SET DATA TYPE jsonb USING (
  CASE
    WHEN content ~ '^\s*[\{\[]' THEN content::jsonb
    ELSE jsonb_build_object(
      'modelA', jsonb_build_object('model', NULL, 'text', content),
      'modelB', NULL
    )
  END
);--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "agenda_item_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_agenda_item_id_agenda_items_id_fk" FOREIGN KEY ("agenda_item_id") REFERENCES "public"."agenda_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_agenda_item_idx" ON "jobs" USING btree ("agenda_item_id");