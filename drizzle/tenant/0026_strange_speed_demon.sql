CREATE TYPE "public"."transcript_source" AS ENUM('youtube', 'audio-drive', 'transcript');--> statement-breakpoint
CREATE TABLE "meeting_transcripts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"meeting_id" uuid NOT NULL,
	"job_id" uuid,
	"source" "transcript_source" NOT NULL,
	"duration_seconds" integer,
	"segments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"text_chars" integer DEFAULT 0 NOT NULL,
	"storage_key" varchar(1024),
	"storage_provider" varchar(32),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meeting_transcripts" ADD CONSTRAINT "meeting_transcripts_meeting_id_meetings_id_fk" FOREIGN KEY ("meeting_id") REFERENCES "public"."meetings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meeting_transcripts" ADD CONSTRAINT "meeting_transcripts_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meeting_transcripts_meeting_idx" ON "meeting_transcripts" USING btree ("meeting_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "meeting_transcripts_job_idx" ON "meeting_transcripts" USING btree ("job_id");