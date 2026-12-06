"use client";

import { useId, useMemo, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { searchSettings, type SettingsSearchResult } from "@/lib/settings-search";
import type { SettingsPanelId } from "@/lib/settings-modal-context";

interface Props {
  /** Panels this session can actually open — results outside it are dropped. */
  visiblePanels: ReadonlySet<SettingsPanelId>;
  /** Chosen result: open its panel and scroll to its anchor. */
  onSelect: (result: SettingsSearchResult) => void;
  /** `dark` for the modal's left rail, `light` for the mobile strip. */
  variant?: "dark" | "light";
  className?: string;
}

/**
 * Search across every setting, not just the panel names.
 *
 * Sits at the top of the settings sidebar. Results replace nothing — they open
 * below the box — so an empty query leaves the nav exactly as it was.
 */
export default function SettingsSearchBox({
  visiblePanels,
  onSelect,
  variant = "dark",
  className,
}: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const dark = variant === "dark";

  const results = useMemo(
    () => searchSettings(query, { visiblePanels }),
    [query, visiblePanels]
  );

  const choose = (result: SettingsSearchResult | undefined) => {
    if (!result) return;
    onSelect(result);
    setQuery("");
    inputRef.current?.blur();
  };

  return (
    <div className={cn("relative", className)}>
      <div className="relative">
        <Search
          className={cn(
            "pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2",
            dark ? "text-white/40" : "text-[var(--text-light)]"
          )}
          strokeWidth={2}
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          aria-label="Search settings"
          placeholder="Search settings…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((i) => Math.min(i + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((i) => Math.max(i - 1, 0));
            } else if (e.key === "Enter") {
              if (results.length > 0) {
                e.preventDefault();
                choose(results[active]);
              }
            } else if (e.key === "Escape" && query) {
              // Clear the search rather than closing the whole modal.
              e.preventDefault();
              e.stopPropagation();
              setQuery("");
            }
          }}
          className={cn(
            "w-full rounded-lg py-2 pl-8 pr-7 outline-none transition-colors",
            dark
              ? "bg-white/8 text-white placeholder:text-white/40 focus:bg-white/12"
              : "border bg-[var(--surface)] text-[var(--text)] placeholder:text-[var(--text-light)]"
          )}
          style={{
            fontSize: "0.875rem",
            ...(dark ? {} : { borderColor: "var(--border)" }),
          }}
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
            className={cn(
              "absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded",
              dark ? "text-white/50 hover:text-white" : "text-[var(--text-light)] hover:text-[var(--text)]"
            )}
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>

      {query.trim() && (
        <ul
          id={listId}
          role="listbox"
          className={cn(
            "mt-1.5 space-y-0.5 overflow-y-auto rounded-lg",
            dark ? "" : "border p-1 shadow-lg absolute left-0 right-0 z-30",
            !dark && "bg-[var(--card)]"
          )}
          style={{
            maxHeight: "min(22rem, 50vh)",
            ...(dark ? {} : { borderColor: "var(--border)" }),
          }}
        >
          {results.length === 0 ? (
            <li
              className={cn("px-2 py-2", dark ? "text-white/45" : "text-[var(--text-muted)]")}
              style={{ fontSize: "0.8125rem" }}
            >
              No settings match “{query.trim()}”.
            </li>
          ) : (
            results.map((result, i) => (
              <li key={result.id} role="option" aria-selected={i === active}>
                <button
                  type="button"
                  // Fires before the input's blur, so the click isn't lost.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(result)}
                  className={cn(
                    "w-full rounded-md px-2 py-1.5 text-left transition-colors",
                    dark
                      ? i === active
                        ? "bg-white/15 text-white"
                        : "text-white/70 hover:bg-white/10"
                      : i === active
                        ? "bg-black/[0.05] text-[var(--text)]"
                        : "text-[var(--text)] hover:bg-black/[0.04]"
                  )}
                >
                  <span className="block font-medium" style={{ fontSize: "0.8125rem" }}>
                    {result.label}
                  </span>
                  <span
                    className={cn("block truncate", dark ? "text-white/40" : "text-[var(--text-muted)]")}
                    style={{ fontSize: "0.6875rem" }}
                  >
                    {result.section}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}
