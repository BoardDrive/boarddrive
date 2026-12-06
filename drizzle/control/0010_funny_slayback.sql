CREATE TABLE IF NOT EXISTS "help_article_overrides" (
	"topic_id" varchar(200) PRIMARY KEY NOT NULL,
	"title_override" text,
	"body_override" text,
	"video_storage_key" text,
	"video_file_name" varchar(255),
	"video_content_type" varchar(100),
	"video_size_bytes" integer,
	"updated_by_email" varchar(255),
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
