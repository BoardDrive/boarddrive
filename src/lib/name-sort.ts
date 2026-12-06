// Sort key for "Firstname [Middle...] Lastname" → "Lastname".
// Used to alphabetize board-member rosters by last name in motion-vote
// and roll-call grids. Heuristic: the last whitespace-separated token.
// Known edge cases (rare, fix by editing the name in user management):
//   - Suffixes: "John Smith Jr." → "Jr." (treats suffix as last name)
//   - Multi-word last names: "Marc Van Buren" → "Buren" (drops "Van")
// Single-word names fall through to themselves.
export function lastNameKey(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const tokens = trimmed.split(/\s+/);
  return tokens[tokens.length - 1];
}

// Split "Firstname [Middle...] Lastname" into { first, last } for two-column
// display in roster grids. Single-word names land entirely in `last` (treated
// as the surname for sorting/display purposes — roll calls are read by last
// name, so a one-token "Madonna" goes to that column).
export function splitName(name: string): { first: string; last: string } {
  const trimmed = name.trim();
  if (!trimmed) return { first: "", last: "" };
  const tokens = trimmed.split(/\s+/);
  if (tokens.length === 1) return { first: "", last: tokens[0] };
  return {
    first: tokens.slice(0, -1).join(" "),
    last: tokens[tokens.length - 1],
  };
}
