CREATE TABLE IF NOT EXISTS "meeting_recordings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"audio_storage_key" varchar(1024),
	"audio_drive_file_id" varchar(256),
	"audio_mime_type" varchar(128),
	"audio_expires_at" timestamp,
	"youtube_url" varchar(512),
	"created_by" uuid,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DO $$ BEGIN
	ALTER TABLE "meeting_recordings" ADD CONSTRAINT "meeting_recordings_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "meeting_recordings_meeting_idx" ON "meeting_recordings" USING btree ("meeting_id","created_at");
