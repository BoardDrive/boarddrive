ALTER TABLE "meetings" ADD COLUMN "public_record_agenda_drive_id" text;--> statement-breakpoint
ALTER TABLE "minutes_files" ADD COLUMN "public_record_drive_id" varchar(255);