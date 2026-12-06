/**
 * Illustrated stand-ins for demo users — no OAuth profile, no uploads.
 * Stable per member id so faces stay the same across refreshes. Offline or
 * blocked CDN: AvatarFallback initials still render.
 */
export function demoAvatarUrl(memberId: string): string {
  const palette = ["b6e3f4", "c0aede", "d1d4f9", "ffd5dc", "ffdfbf"];
  let hash = 0;
  for (let i = 0; i < memberId.length; i++) hash = (hash + memberId.charCodeAt(i)) | 0;
  const backgroundColor = palette[Math.abs(hash) % palette.length];
  return `https://api.dicebear.com/7.x/notionists/svg?seed=${encodeURIComponent(memberId)}&backgroundColor=${backgroundColor}`;
}
