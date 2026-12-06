-- A template bound to a meeting type ("Auto-apply for") used to beat the ★
-- default when a meeting of that type was created. The create dialog no longer
-- asks for a type — every new meeting is REGULAR — so only a REGULAR binding
-- could still fire, and SPECIAL/COMMITTEE/… bindings were already dead. The
-- templates page drops the control, which would leave a REGULAR binding
-- overriding ★ invisibly. This folds it into ★ instead: the REGULAR-bound
-- template becomes the default and every binding is cleared, so the template
-- a new meeting gets is exactly the one it got before, and ★ is what says so.
--
-- Data only; no column is touched, so code on either side of this deploy
-- (and an instant rollback) reads the same schema. Idempotent: once no
-- binding remains, every statement is a no-op.
--
-- Ordered for the partial unique index on is_default: demote the current ★
-- first, then promote, so two defaults never coexist.
UPDATE "templates" SET "is_default" = false
WHERE "is_default" = true
  AND "meeting_type" IS DISTINCT FROM 'REGULAR'
  AND EXISTS (SELECT 1 FROM "templates" AS t WHERE t."meeting_type" = 'REGULAR');
--> statement-breakpoint
UPDATE "templates" SET "is_default" = true WHERE "meeting_type" = 'REGULAR';
--> statement-breakpoint
UPDATE "templates" SET "meeting_type" = NULL WHERE "meeting_type" IS NOT NULL;
