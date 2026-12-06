-- AI file renaming got its own switch (aiFileRenameEnabled), split from
-- aiFileDescriptionEnabled. Unset means on, so a district that had switched
-- descriptions off would otherwise start having its files read for a new name.
-- Carry the existing choice across; a district that never chose keeps the default.
INSERT INTO "settings" ("key", "value")
SELECT 'aiFileRenameEnabled', "value" FROM "settings" WHERE "key" = 'aiFileDescriptionEnabled'
ON CONFLICT ("key") DO NOTHING;
