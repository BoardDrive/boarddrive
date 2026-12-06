-- When a user's password was last set or reset. Sessions that began earlier
-- are refused, so a password change signs that person out everywhere.
-- Nullable: null means never changed since this column existed.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "password_changed_at" timestamp;
