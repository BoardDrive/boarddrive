import { describe, expect, it } from "vitest";
import {
  boardFrom,
  collapseTileLine,
  createIdSource,
  emptyCells,
  highestTile,
  isGameOver,
  moveTiles,
  newGame,
  positionOf,
  settle,
  spawnTile,
  type Board,
  type Direction,
  type Rng,
  type Tile,
} from "./waiting-game";

/**
 * Two families of rule are worth pinning here.
 *
 * The game rules a hand-rolled 2048 gets wrong: a tile merging twice in one
 * move, a merge resolving from the wrong end of the line, a no-op move still
 * costing a turn, and "board full" mistaken for "game over" while a merge is
 * still available.
 *
 * And the identity rules the sliding animation rests on: a tile that moves
 * keeps its id, and a merge leaves both consumed tiles pointed at the cell
 * they merged into. Break either and tiles teleport instead of sliding, which
 * is a rendering bug with its cause down here.
 */

/** Build a board of plain numbers from four rows, so fixtures read like the grid. */
function boardOf(rows: number[][]): Board {
  return rows.flat();
}

/** Lay tiles out from a grid of values, giving each a predictable id. */
function tilesOf(rows: number[][]): Tile[] {
  const tiles: Tile[] = [];
  rows.flat().forEach((value, index) => {
    if (value !== 0) tiles.push({ id: index + 1, value, index });
  });
  return tiles;
}

/** An rng that walks a fixed script, so a spawn is a value not a coin flip. */
function scriptedRng(values: number[]): Rng {
  let i = 0;
  return () => values[i++ % values.length];
}

/** The surviving tiles — what the player sees once the move settles. */
function living(tiles: Tile[]): Tile[] {
  return tiles.filter((t) => !t.removing);
}

describe("collapseTileLine", () => {
  const indices = [0, 1, 2, 3];

  it("compacts toward the first slot without merging unequal tiles", () => {
    const line = [
      { id: 1, value: 2, index: 1 },
      { id: 2, value: 4, index: 3 },
    ];
    const result = collapseTileLine(line, indices, createIdSource());
    expect(result.gained).toBe(0);
    expect(result.tiles.map((t) => [t.id, t.index])).toEqual([
      [1, 0],
      [2, 1],
    ]);
  });

  it("keeps each tile's id when it slides", () => {
    const line = [{ id: 42, value: 8, index: 3 }];
    const [tile] = collapseTileLine(line, indices, createIdSource()).tiles;
    expect(tile.id).toBe(42);
    expect(tile.index).toBe(0);
  });

  it("marks both merged tiles as removing and points them at the merge cell", () => {
    const line = [
      { id: 1, value: 2, index: 0 },
      { id: 2, value: 2, index: 1 },
    ];
    const result = collapseTileLine(line, indices, createIdSource(100));

    expect(result.gained).toBe(4);
    // Both originals survive the transform, aimed at slot 0 so they can be
    // seen sliding into it, plus the new tile that replaces them there.
    expect(result.tiles).toEqual([
      { id: 1, value: 2, index: 0, removing: true },
      { id: 2, value: 2, index: 0, removing: true },
      { id: 100, value: 4, index: 0, merged: true },
    ]);
  });

  it("merges each tile at most once per move", () => {
    // The classic bug: 2,2,4 cascading into a single 8 instead of stopping at 4,4.
    const line = [
      { id: 1, value: 2, index: 0 },
      { id: 2, value: 2, index: 1 },
      { id: 3, value: 4, index: 2 },
    ];
    const result = collapseTileLine(line, indices, createIdSource(100));
    expect(living(result.tiles).map((t) => [t.value, t.index])).toEqual([
      [4, 0],
      [4, 1],
    ]);
    expect(result.gained).toBe(4);
  });

  it("resolves two independent pairs in one move", () => {
    const line = [
      { id: 1, value: 2, index: 0 },
      { id: 2, value: 2, index: 1 },
      { id: 3, value: 2, index: 2 },
      { id: 4, value: 2, index: 3 },
    ];
    const result = collapseTileLine(line, indices, createIdSource(100));
    expect(living(result.tiles).map((t) => [t.value, t.index])).toEqual([
      [4, 0],
      [4, 1],
    ]);
    expect(result.gained).toBe(8);
  });

  it("merges the leading pair when three tiles match", () => {
    const line = [
      { id: 1, value: 2, index: 0 },
      { id: 2, value: 2, index: 1 },
      { id: 3, value: 2, index: 2 },
    ];
    const result = collapseTileLine(line, indices, createIdSource(100));
    expect(living(result.tiles).map((t) => [t.value, t.index])).toEqual([
      [4, 0],
      [2, 1],
    ]);
  });
});

describe("moveTiles", () => {
  const ids = () => createIdSource(1000);

  it("does not mutate the tiles it was given", () => {
    const tiles = tilesOf([
      [2, 2, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const snapshot = JSON.parse(JSON.stringify(tiles));
    moveTiles(tiles, "left", ids());
    expect(tiles).toEqual(snapshot);
  });

  it("reports moved=false when nothing shifts, so no turn is spent", () => {
    const tiles = tilesOf([
      [2, 4, 8, 16],
      [4, 8, 16, 32],
      [8, 16, 32, 64],
      [16, 32, 64, 128],
    ]);
    const result = moveTiles(tiles, "left", ids());
    expect(result.moved).toBe(false);
    expect(result.gained).toBe(0);
  });

  it("carries every tile's id across a slide", () => {
    const tiles = tilesOf([
      [0, 0, 0, 2],
      [0, 0, 0, 4],
      [0, 0, 0, 8],
      [0, 0, 0, 16],
    ]);
    const before = tiles.map((t) => t.id).sort();
    const result = moveTiles(tiles, "left", ids());
    expect(result.moved).toBe(true);
    // Same tiles, new column — this is exactly what makes the slide animate.
    expect(result.tiles.map((t) => t.id).sort()).toEqual(before);
    expect(result.tiles.every((t) => positionOf(t.index).col === 0)).toBe(true);
  });

  it("merges from the far wall when moving right", () => {
    // Moving right, the rightmost pair merges — so 2,2,2 becomes 2,4 not 4,2.
    const tiles = tilesOf([
      [2, 2, 2, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const result = moveTiles(tiles, "right", ids());
    expect(boardFrom(result.tiles).slice(0, 4)).toEqual([0, 0, 2, 4]);
  });

  it("collapses columns upward", () => {
    const tiles = tilesOf([
      [2, 0, 0, 0],
      [2, 0, 0, 0],
      [4, 0, 0, 0],
      [4, 0, 0, 0],
    ]);
    const result = moveTiles(tiles, "up", ids());
    const board = boardFrom(result.tiles);
    expect([0, 1, 2, 3].map((r) => board[r * 4])).toEqual([4, 8, 0, 0]);
    expect(result.gained).toBe(12);
  });

  it("collapses columns downward, merging at the bottom wall", () => {
    const tiles = tilesOf([
      [2, 0, 0, 0],
      [2, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    const result = moveTiles(tiles, "down", ids());
    const board = boardFrom(result.tiles);
    expect([0, 1, 2, 3].map((r) => board[r * 4])).toEqual([0, 0, 0, 4]);
  });

  it("sums the score across every line moved", () => {
    const tiles = tilesOf([
      [2, 2, 0, 0],
      [4, 4, 0, 0],
      [8, 8, 0, 0],
      [0, 0, 0, 0],
    ]);
    expect(moveTiles(tiles, "left", ids()).gained).toBe(4 + 8 + 16);
  });

  it("gives every tile a distinct id after repeated merges", () => {
    const nextId = createIdSource(1000);
    let tiles = tilesOf([
      [2, 2, 0, 0],
      [2, 2, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    for (const dir of ["left", "up", "left", "up"] as Direction[]) {
      tiles = settle(moveTiles(settle(tiles), dir, nextId).tiles);
    }
    const ids2 = tiles.map((t) => t.id);
    expect(new Set(ids2).size).toBe(ids2.length);
  });
});

describe("settle", () => {
  it("drops consumed tiles and clears per-move flags", () => {
    const tiles: Tile[] = [
      { id: 1, value: 2, index: 0, removing: true },
      { id: 2, value: 2, index: 0, removing: true },
      { id: 3, value: 4, index: 0, merged: true },
      { id: 4, value: 2, index: 5, spawned: true },
    ];
    expect(settle(tiles)).toEqual([
      { id: 3, value: 4, index: 0 },
      { id: 4, value: 2, index: 5 },
    ]);
  });
});

describe("boardFrom", () => {
  it("ignores removing tiles so a merge cell is not double counted", () => {
    const board = boardFrom([
      { id: 1, value: 2, index: 0, removing: true },
      { id: 2, value: 2, index: 0, removing: true },
      { id: 3, value: 4, index: 0, merged: true },
    ]);
    expect(board[0]).toBe(4);
    expect(emptyCells(board)).toHaveLength(15);
  });
});

describe("spawnTile", () => {
  it("places a 2 in the only empty cell when the roll is under 0.9", () => {
    const tiles = tilesOf([
      [2, 2, 2, 2],
      [2, 0, 2, 2],
      [2, 2, 2, 2],
      [2, 2, 2, 2],
    ]);
    // First value picks the cell (one candidate), second picks the tile value.
    const next = spawnTile(tiles, createIdSource(99), scriptedRng([0, 0.5]));
    const spawned = next[next.length - 1];
    expect(spawned).toEqual({ id: 99, value: 2, index: 5, spawned: true });
  });

  it("places a 4 when the roll is 0.9 or over", () => {
    const tiles = tilesOf([
      [2, 2, 2, 2],
      [2, 0, 2, 2],
      [2, 2, 2, 2],
      [2, 2, 2, 2],
    ]);
    const next = spawnTile(tiles, createIdSource(99), scriptedRng([0, 0.95]));
    expect(next[next.length - 1].value).toBe(4);
  });

  it("returns a full board untouched rather than throwing", () => {
    const tiles = tilesOf([
      [2, 2, 2, 2],
      [2, 2, 2, 2],
      [2, 2, 2, 2],
      [2, 2, 2, 2],
    ]);
    expect(spawnTile(tiles, createIdSource(), scriptedRng([0, 0]))).toEqual(tiles);
  });

  it("does not mutate the tiles it was given", () => {
    const tiles = tilesOf([
      [2, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
    spawnTile(tiles, createIdSource(), scriptedRng([0, 0]));
    expect(tiles).toHaveLength(1);
  });
});

describe("newGame", () => {
  it("opens with exactly two tiles, distinctly identified", () => {
    const tiles = newGame(createIdSource(), scriptedRng([0.1, 0.2, 0.3, 0.4]));
    expect(tiles).toHaveLength(2);
    expect(new Set(tiles.map((t) => t.id)).size).toBe(2);
  });
});

describe("positionOf", () => {
  it("maps a flat index to its row and column", () => {
    expect(positionOf(0)).toEqual({ row: 0, col: 0 });
    expect(positionOf(6)).toEqual({ row: 1, col: 2 });
    expect(positionOf(15)).toEqual({ row: 3, col: 3 });
  });
});

describe("isGameOver", () => {
  it("is false while an empty cell remains", () => {
    expect(isGameOver(new Array(16).fill(0))).toBe(false);
  });

  it("is false on a full board that still has a merge available", () => {
    // Full, but the last two cells match — the state most often misread as a loss.
    const board = boardOf([
      [2, 4, 8, 16],
      [4, 8, 16, 32],
      [8, 16, 32, 64],
      [16, 32, 64, 64],
    ]);
    expect(isGameOver(board)).toBe(false);
  });

  it("is false when the only merge is vertical", () => {
    const board = boardOf([
      [2, 4, 8, 16],
      [4, 8, 16, 32],
      [8, 16, 32, 64],
      [8, 32, 64, 128],
    ]);
    expect(isGameOver(board)).toBe(false);
  });

  it("is true when the board is full and no neighbours match", () => {
    const board = boardOf([
      [2, 4, 8, 16],
      [4, 8, 16, 32],
      [8, 16, 32, 64],
      [16, 32, 64, 128],
    ]);
    expect(isGameOver(board)).toBe(true);
  });
});

describe("highestTile", () => {
  it("reports the largest tile on the board", () => {
    expect(
      highestTile(
        boardOf([
          [2, 4, 0, 0],
          [0, 512, 0, 0],
          [0, 0, 0, 0],
          [0, 0, 0, 8],
        ]),
      ),
    ).toBe(512);
  });

  it("is 0 for an empty board", () => {
    expect(highestTile(new Array(16).fill(0))).toBe(0);
  });
});

describe("a full game", () => {
  /**
   * Plays to game over on a seeded sequence. The unit tests above check each
   * rule in isolation; this checks that the loop the component runs — settle,
   * move, spawn, test for game over — terminates, never corrupts a tile, and
   * never lets two tiles claim the same cell. A duplicated id or a stale
   * removing tile would show up on screen as a tile stuck under another.
   */
  it("terminates with a valid board and no duplicate ids or cells", () => {
    // Mulberry32: a small deterministic PRNG, so a failure is reproducible.
    let seed = 0x9e3779b9;
    const rng: Rng = () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const nextId = createIdSource();
    const directions: Direction[] = ["left", "right", "up", "down"];
    let tiles = newGame(nextId, rng);
    let score = 0;
    let turns = 0;

    while (!isGameOver(boardFrom(tiles))) {
      // A 4x4 game cannot legitimately run this long, so the cap is itself
      // the failure.
      expect(turns).toBeLessThan(20_000);

      const dir = directions[Math.floor(rng() * directions.length)];
      const result = moveTiles(settle(tiles), dir, nextId);
      if (!result.moved) continue;

      score += result.gained;
      tiles = spawnTile(settle(result.tiles), nextId, rng);
      turns++;

      const ids = tiles.map((t) => t.id);
      expect(new Set(ids).size).toBe(ids.length);

      const cells = tiles.map((t) => t.index);
      expect(new Set(cells).size).toBe(cells.length);

      for (const tile of tiles) {
        // Every tile is a power of two of at least 2 — a merge that wrote a
        // sum instead of a double would break this.
        expect(Number.isInteger(Math.log2(tile.value)) && tile.value >= 2).toBe(true);
        expect(tile.index).toBeGreaterThanOrEqual(0);
        expect(tile.index).toBeLessThan(16);
      }
    }

    expect(turns).toBeGreaterThan(0);
    expect(score).toBeGreaterThan(0);
    expect(emptyCells(boardFrom(tiles))).toHaveLength(0);
    expect(highestTile(boardFrom(tiles))).toBeGreaterThanOrEqual(8);
  });
});
