"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  BOARD_SIZE,
  WIN_TILE,
  boardFrom,
  createIdSource,
  idSourceFor,
  highestTile,
  isGameOver,
  moveTiles,
  newGame,
  positionOf,
  settle,
  spawnTile,
  type Direction,
  type IdSource,
  type Tile,
} from "@/lib/waiting-game";

const BEST_SCORE_KEY = "bd-waiting-game-best";

/* ── Best score, as an external store ──────────────────────────────────────
 *
 * The best score lives in localStorage, and localStorage is an external
 * store: a component reads it by subscribing, not by copying it into state
 * in a mount effect. Following `src/lib/font-size.ts` here buys the same two
 * things it does — no `react-hooks/set-state-in-effect` violation, and no
 * hydration mismatch, since the server snapshot is a plain 0 and the stored
 * value arrives on the client's first commit.
 *
 * Storage can throw outright (Safari private browsing, blocked site data),
 * so every access is guarded and a failure degrades to "no best score" rather
 * than taking the game down.
 */

let cachedBest: number | null = null;
const bestListeners = new Set<() => void>();

function notifyBest(): void {
  cachedBest = null;
  for (const listener of bestListeners) listener();
}

function subscribeBest(onChange: () => void): () => void {
  bestListeners.add(onChange);
  // `storage` fires only in other tabs, which is why writeBest notifies
  // directly too. A null key means the whole store was cleared.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === BEST_SCORE_KEY) notifyBest();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    bestListeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Cached: React may call a snapshot many times per render. */
function getBestSnapshot(): number {
  if (cachedBest === null) {
    try {
      const stored = Number(window.localStorage.getItem(BEST_SCORE_KEY));
      cachedBest = Number.isFinite(stored) && stored > 0 ? stored : 0;
    } catch {
      cachedBest = 0;
    }
  }
  return cachedBest;
}

function getBestServerSnapshot(): number {
  return 0;
}

function writeBest(score: number): void {
  try {
    window.localStorage.setItem(BEST_SCORE_KEY, String(score));
  } catch {
    // Non-fatal: the run's own score still shows, it just will not persist.
  }
  notifyBest();
}

/** Minimum travel, in px, before a touch drag counts as a swipe rather than a tap. */
const SWIPE_THRESHOLD = 24;

/**
 * How long a tile takes to slide, in ms. Shared with the CSS (`--wg-slide`)
 * so the arrival animations can wait exactly this long: a merged or spawned
 * tile that appears while its neighbours are still travelling reads as a tile
 * materialising out of nowhere, which is the thing the slide was added to fix.
 *
 * Kept short on purpose. The board is played at arrow-key speed, and anything
 * slower than this stops feeling like response and starts feeling like lag.
 */
const SLIDE_MS = 110;

/** The gap between cells. Sizes and positions every tile, so it lives in one place. */
const CELL_GAP = "0.5rem";

const KEY_TO_DIRECTION: Record<string, Direction> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
  a: "left",
  d: "right",
  w: "up",
  s: "down",
  A: "left",
  D: "right",
  W: "up",
  S: "down",
};

/**
 * Tile colours ride the product's own primary ramp rather than 2048's beige,
 * so a board sitting in the review panel reads as part of the app. The ramp
 * darkens as the value climbs, which is also the progress cue — text flips to
 * white at the point the background stops carrying dark text at contrast.
 */
const TILE_STYLE: Record<number, { bg: string; fg: string }> = {
  2: { bg: "var(--primary-50)", fg: "var(--text-muted)" },
  4: { bg: "var(--primary-100)", fg: "var(--text-muted)" },
  8: { bg: "var(--primary-200)", fg: "var(--primary-900)" },
  16: { bg: "var(--primary-300)", fg: "var(--primary-900)" },
  32: { bg: "var(--primary-500)", fg: "#ffffff" },
  64: { bg: "var(--primary-600)", fg: "#ffffff" },
  128: { bg: "var(--primary-700)", fg: "#ffffff" },
  256: { bg: "var(--primary-800)", fg: "#ffffff" },
  512: { bg: "var(--primary-900)", fg: "#ffffff" },
  1024: { bg: "var(--accent-500)", fg: "#ffffff" },
  2048: { bg: "var(--accent-600)", fg: "#ffffff" },
};

const BEYOND_WIN_STYLE = { bg: "var(--primary-950)", fg: "#ffffff" };

function tileStyle(value: number) {
  return TILE_STYLE[value] ?? BEYOND_WIN_STYLE;
}

/** Digits crowd a ~90px tile past four, so the type steps down with the count. */
function tileFontClass(value: number): string {
  const digits = String(value).length;
  if (digits >= 5) return "text-base";
  if (digits === 4) return "text-lg";
  return "text-2xl";
}

type GameState = {
  /**
   * Every tile on screen, including the ones a merge just consumed. Those are
   * kept for one move so they can be seen sliding into the cell they merged
   * in; `settle` drops them at the start of the next move.
   */
  tiles: Tile[];
  score: number;
  over: boolean;
  /** Latched once 2048 appears, so the note is shown and play continues. */
  reachedWin: boolean;
};

function freshGame(nextId: IdSource): GameState {
  return { tiles: newGame(nextId), score: 0, over: false, reachedWin: false };
}

export type WaitingGameProps = {
  /** True once the review this game was covering for has finished. */
  reviewReady: boolean;
  /** Sentence describing what landed, e.g. "Review is ready — 3 findings." */
  readyMessage?: string;
  /** Leave the game and show the panel's own content again. */
  onExit: () => void;
};

/**
 * 2048, played inside the quality review panel while a review runs.
 *
 * Two properties make it the right game for this slot, and both are worth
 * preserving in any change here: there is no clock, so nothing is lost by
 * walking away mid-game, and there is no round to finish, so the review
 * landing never interrupts anything. When the review finishes the game does
 * not close itself — it offers the exit and lets the player decide.
 *
 * All the rules live in `@/lib/waiting-game`; this component holds the state
 * and draws it.
 */
export default function WaitingGame2048({ reviewReady, readyMessage, onExit }: WaitingGameProps) {
  const [state, setState] = useState<GameState>(() => freshGame(createIdSource()));
  const best = useSyncExternalStore(subscribeBest, getBestSnapshot, getBestServerSnapshot);
  const [readyDismissed, setReadyDismissed] = useState(false);
  const boardRef = useRef<HTMLDivElement>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  /**
   * Mirrors `state` synchronously. Arrow keys autorepeat faster than React
   * commits, so a handler reading the rendered `state` would compute two moves
   * from the same board and drop one. The ref is written in the same tick as
   * the dispatch, so every keypress builds on the previous one.
   */
  const stateRef = useRef(state);

  const apply = useCallback((next: GameState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  // Take focus on open so the arrow keys work without a click first. The
  // player reached this by pressing a button in this panel, so focus is
  // already here; this only moves it onto the board.
  useEffect(() => {
    boardRef.current?.focus();
  }, []);

  const play = useCallback(
    (dir: Direction) => {
      const current = stateRef.current;
      if (current.over) return;

      // Clear the previous move's consumed tiles before computing this one,
      // or they would be collapsed a second time. Doing it here rather than
      // on a timer means no timeout can race a fast player: the tiles simply
      // live until the move that replaces them.
      const settled = settle(current.tiles);
      // Ids are derived from what is on the board rather than carried in a
      // counter, so nothing has to survive between moves.
      const nextId = idSourceFor(settled);
      const result = moveTiles(settled, dir, nextId);
      // A move that changes nothing is not a turn: no spawn, no score, no
      // game-over check. Otherwise a board with one blocked direction would
      // fill itself up as the player pressed against the wall.
      if (!result.moved) return;

      const tiles = spawnTile(result.tiles, nextId);
      const board = boardFrom(tiles);
      const score = current.score + result.gained;
      if (score > getBestSnapshot()) writeBest(score);

      apply({
        tiles,
        score,
        over: isGameOver(board),
        reachedWin: current.reachedWin || highestTile(board) >= WIN_TILE,
      });
    },
    [apply],
  );

  const restart = useCallback(() => {
    apply(freshGame(createIdSource()));
    boardRef.current?.focus();
  }, [apply]);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const dir = KEY_TO_DIRECTION[event.key];
      if (!dir) return;
      // Arrow keys would otherwise scroll the panel body under the board.
      event.preventDefault();
      play(dir);
    },
    [play],
  );

  const handleTouchStart = useCallback((event: React.TouchEvent<HTMLDivElement>) => {
    const touch = event.touches[0];
    touchStart.current = touch ? { x: touch.clientX, y: touch.clientY } : null;
  }, []);

  const handleTouchEnd = useCallback(
    (event: React.TouchEvent<HTMLDivElement>) => {
      const start = touchStart.current;
      touchStart.current = null;
      const touch = event.changedTouches[0];
      if (!start || !touch) return;

      const dx = touch.clientX - start.x;
      const dy = touch.clientY - start.y;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_THRESHOLD) return;

      play(
        Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up",
      );
    },
    [play],
  );

  const showReadyBanner = reviewReady && !readyDismissed;

  return (
    <div className="flex flex-col gap-3">
      {/* Ready banner — the review landing offers the exit, it does not take
          it. Dismissing leaves the compact "See results" in the header, so
          there is always a one-click way out of the game. */}
      {showReadyBanner && (
        <div className="fade-in-rise rounded-lg border-l-4 border-success bg-success-bg px-3 py-2.5">
          <p className="text-sm font-medium text-success">
            {readyMessage ?? "Your review is ready."}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={onExit}>
              See results
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setReadyDismissed(true)}>
              Keep playing
            </Button>
          </div>
        </div>
      )}

      <div className="flex items-center gap-2">
        <div className="flex min-w-0 flex-1 gap-2">
          <ScoreChip label="Score" value={state.score} />
          <ScoreChip label="Best" value={best} />
        </div>
        {/* One exit at a time. While the banner is up it carries both
            choices, so a header button here would repeat "See results" twice
            on screen — and twice to a screen reader. Once the banner is
            dismissed this becomes the standing way out. */}
        {reviewReady ? (
          readyDismissed && (
            <Button size="sm" onClick={onExit}>
              See results
            </Button>
          )
        ) : (
          <Button size="sm" variant="ghost" onClick={onExit}>
            Stop playing
          </Button>
        )}
      </div>

      <div className="relative">
        {/* The board is two layers. Underneath, sixteen static cells that
            never change — the empty-slot grid. Above them, one absolutely
            positioned tile per live tile, placed by transform. That split is
            what lets a tile slide: it keeps its DOM node across a move and
            only its transform changes, where a grid of value-carrying cells
            could only blank one cell and fill another. */}
        <div
          ref={boardRef}
          role="application"
          aria-label="2048 — join matching tiles using the arrow keys"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onTouchStart={handleTouchStart}
          onTouchEnd={handleTouchEnd}
          className={cn(
            "relative touch-none rounded-xl bg-surface-warm p-2 outline-none",
            "focus-visible:ring-[3px] focus-visible:ring-primary-400",
          )}
          style={{ "--wg-gap": CELL_GAP, "--wg-slide": `${SLIDE_MS}ms` } as React.CSSProperties}
        >
          <div
            className="grid gap-[var(--wg-gap)]"
            style={{ gridTemplateColumns: `repeat(${BOARD_SIZE}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: BOARD_SIZE * BOARD_SIZE }, (_, i) => (
              <div key={i} className="aspect-square rounded-lg bg-surface-highest/60" />
            ))}
          </div>

          {/* Overlays the grid exactly: the parent's padding is the same
              value as this inset, so a tile's 100% is one cell. */}
          <div className="pointer-events-none absolute inset-2">
            {state.tiles.map((tile) => {
              const { row, col } = positionOf(tile.index);
              const style = tileStyle(tile.value);
              return (
                <div
                  key={tile.id}
                  className={cn(
                    "wg-tile absolute left-0 top-0 flex items-center justify-center",
                    "rounded-lg font-semibold tabular-nums",
                    tileFontClass(tile.value),
                    tile.merged && "wg-tile-merged",
                    tile.spawned && "wg-tile-new",
                  )}
                  style={{
                    background: style.bg,
                    color: style.fg,
                    // The individual `translate` property, not `transform`:
                    // that leaves `scale` free for the arrival pop, so a
                    // merged tile can grow without overwriting what places
                    // it. Percentages resolve against the tile's own box,
                    // which is exactly one cell — so one step is a cell plus
                    // a gap, and nothing has to be measured in JS.
                    translate: `calc(${col} * (100% + var(--wg-gap))) calc(${row} * (100% + var(--wg-gap)))`,
                    // A consumed tile sits under the merged tile replacing
                    // it, so it vanishes behind it rather than beside it.
                    zIndex: tile.removing ? 1 : 2,
                  }}
                  // A consumed tile is a duplicate of the merged tile above
                  // it, so it is visual only — reading it out would announce
                  // the same cell twice.
                  aria-hidden={tile.removing ? true : undefined}
                >
                  {tile.value}
                </div>
              );
            })}
          </div>
        </div>

        {state.over && (
          // A solid card over a lightly dimmed board, rather than a veil
          // across the whole thing: at the opacity that made the message
          // legible, the tiles behind it read as a smudge instead of as the
          // board the player just finished.
          <div className="absolute inset-0 flex items-center justify-center rounded-xl bg-card/45">
            <div className="flex flex-col items-center gap-3 rounded-xl border border-border-light bg-card px-6 py-5 shadow-[var(--shadow-lg)]">
              <p className="text-base font-semibold text-primary-900">No moves left</p>
              <p className="text-sm text-text-muted">You scored {state.score.toLocaleString()}.</p>
              <Button size="sm" onClick={restart}>
                Play again
              </Button>
            </div>
          </div>
        )}
      </div>

      {state.reachedWin && !state.over && (
        <p className="text-center text-sm font-medium text-accent-600">
          You made {WIN_TILE.toLocaleString()}. Keep going for a bigger tile.
        </p>
      )}

      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-text-light">Arrow keys or swipe to join matching tiles.</p>
        <Button size="sm" variant="ghost" onClick={restart}>
          New game
        </Button>
      </div>
    </div>
  );
}

function ScoreChip({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-surface px-2.5 py-1.5 text-center">
      <div className="text-[0.625rem] font-semibold uppercase tracking-[0.06em] text-text-light">
        {label}
      </div>
      <div className="text-sm font-semibold tabular-nums text-primary-900">
        {value.toLocaleString()}
      </div>
    </div>
  );
}
