/**
 * Which build this is. `false` in this repository, which runs the hosted
 * multi-district service; the public self-hosted release is exported with this
 * set to `true` by scripts/public-export/export.mjs.
 *
 * It only changes defaults that a district installing its own copy would
 * otherwise have to type into the Deploy button's form (today: single-project
 * mode, src/lib/db/single-project.ts). Each can still be set explicitly in
 * the environment, which always wins.
 */
export const SELF_HOSTED_RELEASE = true;
