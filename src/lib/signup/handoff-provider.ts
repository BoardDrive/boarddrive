/**
 * The Auth.js provider id for the signup handoff. Its own module so the signup
 * wizard can name it without pulling the server half (src/lib/signup/handoff.ts:
 * crypto, the tenant DB) into the client bundle.
 */
export const SIGNUP_HANDOFF_PROVIDER = "signup-handoff";
