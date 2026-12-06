CREATE TABLE "minutes_google_docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"location" varchar(16) NOT NULL,
	"drive_file_id" varchar(255) NOT NULL,
	"web_view_link" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "minutes_google_docs_meeting_id_user_id_location_unique" UNIQUE("meeting_id","user_id","location")
);
--> statement-breakpoint
ALTER TABLE "minutes_google_docs" ADD CONSTRAINT "minutes_google_docs_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "minutes_google_docs" ADD CONSTRAINT "minutes_google_docs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "minutes_google_docs_meeting_idx" ON "minutes_google_docs" USING btree ("meeting_id");