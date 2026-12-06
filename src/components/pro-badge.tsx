import { Badge } from "@/components/ui/badge";

/**
 * Marks a capability the district's plan does not carry. There is one paid
 * plan (docs/addon-pricing.md §0), so the badge names the way out rather than
 * a tier.
 */
export function ProBadge() {
  return (
    <Badge className="rounded-full border-transparent bg-gradient-to-br from-amber-500 to-amber-600 px-[0.45rem] py-[0.1rem] text-[0.75rem] font-bold uppercase tracking-[0.07em] leading-[1.4] text-white">
      Upgrade
    </Badge>
  );
}
