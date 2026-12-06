ALTER TABLE "minutes_files" ALTER COLUMN "drive_file_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "storage_key" varchar(1024);--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "storage_provider" varchar(32);--> statement-breakpoint
ALTER TABLE "minutes_files" ADD COLUMN "storage_key" varchar(1024);--> statement-breakpoint
ALTER TABLE "minutes_files" ADD COLUMN "storage_provider" varchar(32);--> statement-breakpoint
INSERT INTO "settings" ("key", "value")
SELECT 'fileWritesTo',
  CASE
    WHEN EXISTS (
      SELECT 1 FROM "settings" AS s
      WHERE s."key" = 'driveRootFolderId'
        AND s."value" IS NOT NULL
        AND btrim(s."value") <> ''
    ) THEN 'drive'
    ELSE 'hosted'
  END
WHERE NOT EXISTS (
  SELECT 1 FROM "settings" AS existing WHERE existing."key" = 'fileWritesTo'
);