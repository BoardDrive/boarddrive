CREATE TABLE IF NOT EXISTS "public_notice_recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" varchar(320) NOT NULL,
	"name" varchar(200),
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "public_notice_recipients_email_unique" UNIQUE("email")
);
