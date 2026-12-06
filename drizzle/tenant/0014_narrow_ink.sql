CREATE TYPE "public"."agenda_item_review_kind" AS ENUM('LEGAL', 'LEARNING', 'CONTRACT');--> statement-breakpoint
CREATE TABLE "agenda_item_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agenda_item_id" uuid NOT NULL,
	"kind" "agenda_item_review_kind" NOT NULL,
	"content" text NOT NULL,
	"generated_at" timestamp DEFAULT now() NOT NULL,
	"generated_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "agenda_item_reviews_agenda_item_id_kind_unique" UNIQUE("agenda_item_id","kind")
);
--> statement-breakpoint
ALTER TABLE "agenda_item_reviews" ADD CONSTRAINT "agenda_item_reviews_agenda_item_id_agenda_items_id_fk" FOREIGN KEY ("agenda_item_id") REFERENCES "public"."agenda_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agenda_item_reviews" ADD CONSTRAINT "agenda_item_reviews_generated_by_users_id_fk" FOREIGN KEY ("generated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agenda_item_reviews_agenda_item_id_idx" ON "agenda_item_reviews" USING btree ("agenda_item_id");