-- The four targeted-review switches (legal, contract, teaching & learning,
-- board questions) became one, aiTargetedReviewEnabled. A district that had
-- any of the four on keeps targeted reviews on; one that had none on (or
-- never set them) gets no row and reads the registry default, off. The old
-- rows are left in place, unread, rather than deleted.
INSERT INTO "settings" ("key", "value")
SELECT 'aiTargetedReviewEnabled', 'true'
WHERE EXISTS (
  SELECT 1 FROM "settings" AS s
  WHERE s."key" IN (
      'aiLegalReviewEnabled',
      'aiContractReviewEnabled',
      'aiLearningReviewEnabled',
      'aiBoardQuestionsEnabled'
    )
    AND s."value" = 'true'
)
ON CONFLICT ("key") DO NOTHING;
