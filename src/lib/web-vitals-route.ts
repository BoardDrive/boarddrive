import { normalizeAppPath } from "@/lib/route-skeleton";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The route a web-vitals sample is filed under: the district slug stripped and
 * every record id replaced by a placeholder, so `/lhs/meetings/<uuid>` and
 * `/other/meetings/<uuid>` both land on `/meetings/[id]`. Keeps the event's
 * cardinality low and puts no meeting or item id into analytics. A bare
 * `/{slug}` stays as it is: one segment cannot be told apart from an unslugged
 * `/dashboard`, and Speed Insights files it under its own name too.
 */
export function webVitalsRoute(pathname: string): string {
  const path = normalizeAppPath(pathname);
  if (path === "/") return "/";
  return (
    "/" +
    path
      .split("/")
      .filter(Boolean)
      .map((segment, i, all) => {
        if (all[i - 1] === "items") return "[itemId]";
        if (all[i - 1] === "meetings" || UUID.test(segment)) return "[id]";
        return segment;
      })
      .join("/")
  );
}
