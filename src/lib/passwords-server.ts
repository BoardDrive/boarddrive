import bcrypt from "bcryptjs";

/** Same cost as sign-in (`BCRYPT_COST` in auth.ts) and the members route. */
const BCRYPT_COST = 12;

export function hashNewPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

export function passwordMatches(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}
