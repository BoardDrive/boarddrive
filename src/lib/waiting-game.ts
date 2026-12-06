/**
 * 2048, as pure functions.
 *
 * **Tiles have identity.** The obvious model for this game is a flat array of
 * numbers, and that is what this module used to be — but a number in an array
 * cannot slide, because nothing connects the 4 in one cell to the 4 that was
 * in the cell beside it a moment ago. Rendering that model can only make tiles
 * disappear and reappear in their new places. So a tile is an object with a
 * stable `id`, and a move rewrites positions rather than contents: React keeps
 * the same DOM node for a tile across a move, and CSS animates it from where
 * it was to where it now is.
 *
 * A `Board` of plain numbers still exists, derived from the tiles by
 * `boardFrom`, because the questions that do not care about identity — is the
 * game over, what is the highest tile — are much easier to ask of it.
 *
 * Ids and randomness are both injected rather than reached for, so a test can
 * pin a spawn's cell, value, and id instead of asserting around Math.random.
 */

export const BOARD_SIZE = 4;
export const CELL_COUNT = BOARD_SIZE * BOARD_SIZE;

/** The tile that ends the game in the traditional win — reachable, not required. */
export const WIN_TILE = 2048;

/** Positions are a flat 0..15 index in row-major order. */
export type Board = number[];
export type Direction = "left" | "right" | "up" | "down";

/** `() => number` in [0, 1), i.e. the shape of `Math.random`. */
export type Rng = () => number;

/** Hands out the stable ids that make sliding possible. */
export type IdSource = () => number;

export type Tile = {
  /** Stable for the life of the tile. Survives every move the tile makes. */
  id: number;
  value: number;
  /** Flat board position, 0..15. */
  index: number;
  /**
   * This tile was created by a merge on the last move. The renderer holds its
   * arrival back until the tiles feeding the merge have finished sliding in.
   */
  merged?: boolean;
  /**
   * This tile was consumed by a merge on the last move. It keeps its identity
   * and takes the merge cell as its destination, so it slides in and is seen
   * arriving rather than vanishing where it stood. Dropped on the next move.
   */
  removing?: boolean;
  /** Freshly spawned by the last move, so the renderer can animate it in. */
  spawned?: boolean;
};

export type MoveResult = {
  tiles: Tile[];
  /** Points scored by this move: the sum of every tile created by a merge. */
  gained: number;
  /** False when the move changed nothing — no spawn, no score, no turn used. */
  moved: boolean;
};

/** An id source counting up from a starting point. */
export function createIdSource(start = 1): IdSource {
  let next = start;
  return () => next++;
}

/**
 * An id source that cannot collide with anything already on the board.
 *
 * Ids need only be unique among the tiles rendered at once, and every tile a
 * move produces either carries an id already present or is minted above the
 * highest one — so starting past the current maximum is enough, and the
 * caller needs no counter of its own to carry between moves.
 */
export function idSourceFor(tiles: Tile[]): IdSource {
  return createIdSource(tiles.reduce((max, tile) => Math.max(max, tile.id), 0) + 1);
}

/**
 * The plain-number view of a position. Tiles being removed are excluded: they
 * are duplicates sitting in a merge cell, so counting them would report a
 * fuller board than the player has.
 */
export function boardFrom(tiles: Tile[]): Board {
  const board = new Array<number>(CELL_COUNT).fill(0);
  for (const tile of tiles) if (!tile.removing) board[tile.index] = tile.value;
  return board;
}

/** Drop the previous move's consumed tiles and clear its per-move flags. */
export function settle(tiles: Tile[]): Tile[] {
  return tiles
    .filter((tile) => !tile.removing)
    .map(({ id, value, index }) => ({ id, value, index }));
}

/**
 * The indices of one line, ordered so that position 0 is the cell nearest the
 * wall the tiles are travelling toward. That ordering is what lets a single
 * collapse routine serve all four directions.
 */
function lineIndices(dir: Direction, n: number): number[] {
  const forward: number[] = [];
  for (let i = 0; i < BOARD_SIZE; i++) {
    // Rows for horizontal moves, columns for vertical ones.
    forward.push(dir === "left" || dir === "right" ? n * BOARD_SIZE + i : i * BOARD_SIZE + n);
  }
  return dir === "right" || dir === "down" ? forward.reverse() : forward;
}

/**
 * Collapse one line of tiles toward `indices[0]`, merging equal neighbours.
 *
 * A tile merges at most once per move — the classic rule that stops `2,2,4`
 * cascading into a single 8. Consuming two entries on a merge is what enforces
 * it.
 *
 * A merge produces three tiles, not one: both originals, marked `removing` and
 * pointed at the destination cell so they can be seen sliding into it, plus
 * the new doubled tile that replaces them there.
 */
export function collapseTileLine(
  line: Tile[],
  indices: number[],
  nextId: IdSource,
): { tiles: Tile[]; gained: number } {
  const out: Tile[] = [];
  let gained = 0;
  let slot = 0;

  for (let i = 0; i < line.length; i++) {
    const tile = line[i];
    const partner = line[i + 1];
    const destination = indices[slot];

    if (partner && partner.value === tile.value) {
      const value = tile.value * 2;
      out.push({ ...tile, index: destination, removing: true });
      out.push({ ...partner, index: destination, removing: true });
      out.push({ id: nextId(), value, index: destination, merged: true });
      gained += value;
      i++; // Skip the partner: it has been consumed by this merge.
    } else {
      out.push({ ...tile, index: destination });
    }
    slot++;
  }

  return { tiles: out, gained };
}

/**
 * Apply one move. Returns new tiles — the input is never mutated, so the
 * caller can hold the previous set for a comparison.
 *
 * Expects settled input: call `settle` first to clear the last move's consumed
 * tiles, or they will be collapsed a second time.
 */
export function moveTiles(tiles: Tile[], dir: Direction, nextId: IdSource): MoveResult {
  const byIndex = new Map<number, Tile>();
  for (const tile of tiles) byIndex.set(tile.index, tile);

  const next: Tile[] = [];
  let gained = 0;

  for (let n = 0; n < BOARD_SIZE; n++) {
    const indices = lineIndices(dir, n);
    const line = indices.map((i) => byIndex.get(i)).filter((t): t is Tile => t !== undefined);
    const result = collapseTileLine(line, indices, nextId);
    next.push(...result.tiles);
    gained += result.gained;
  }

  // Moved if any tile that existed before now sits somewhere else. Every merge
  // shifts at least one of its two tiles, so this catches merges too.
  const destinations = new Map<number, number>();
  for (const tile of next) destinations.set(tile.id, tile.index);
  const moved = tiles.some((tile) => destinations.get(tile.id) !== tile.index);

  return { tiles: next, gained, moved };
}

export function emptyCells(board: Board): number[] {
  const cells: number[] = [];
  for (let i = 0; i < board.length; i++) if (board[i] === 0) cells.push(i);
  return cells;
}

/**
 * Drop one tile into a random empty cell — 90% a 2, 10% a 4, the standard
 * distribution. A full board is returned untouched rather than throwing:
 * `moveTiles` already refuses to spawn when nothing shifted, and a full board
 * with no legal move is game over, which `isGameOver` reports separately.
 */
export function spawnTile(tiles: Tile[], nextId: IdSource, rng: Rng = Math.random): Tile[] {
  const cells = emptyCells(boardFrom(tiles));
  if (cells.length === 0) return tiles;

  const index = cells[Math.floor(rng() * cells.length)];
  return [...tiles, { id: nextId(), value: rng() < 0.9 ? 2 : 4, index, spawned: true }];
}

export function newGame(nextId: IdSource, rng: Rng = Math.random): Tile[] {
  return spawnTile(spawnTile([], nextId, rng), nextId, rng);
}

/** True when no direction would change the board — no empties, no equal neighbours. */
export function isGameOver(board: Board): boolean {
  if (emptyCells(board).length > 0) return false;

  for (let row = 0; row < BOARD_SIZE; row++) {
    for (let col = 0; col < BOARD_SIZE; col++) {
      const value = board[row * BOARD_SIZE + col];
      if (col + 1 < BOARD_SIZE && board[row * BOARD_SIZE + col + 1] === value) return false;
      if (row + 1 < BOARD_SIZE && board[(row + 1) * BOARD_SIZE + col] === value) return false;
    }
  }
  return true;
}

export function highestTile(board: Board): number {
  return board.reduce((max, v) => (v > max ? v : max), 0);
}

/** Row and column of a flat index, for placing a tile on screen. */
export function positionOf(index: number): { row: number; col: number } {
  return { row: Math.floor(index / BOARD_SIZE), col: index % BOARD_SIZE };
}
