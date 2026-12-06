/**
 * Match agenda entries to the blocks of an AI Minute Maker run.
 *
 * A run is written from the same meeting, but its items carry the model's
 * wording rather than the agenda's ids, so binding the two is ID first and a
 * fuzzy title fallback after — exact title, then containment, then an 80%
 * token overlap, each tier preferring the candidate nearest in document order
 * and never claiming a block twice.
 *
 * Pure, and shared: both minutes editors need the same answer, and a second
 * matcher would put a different AI block beside the same item depending on
 * which layout a district was trialling.
 */
import { splitTitle } from "@/lib/agenda-titles";
import type { AiAgendaItem, AiBlockLabel, AiMinuteMakerData } from "@/components/ai-minute-maker-output";

/** Agenda shape the matcher needs — titles, ids, and privacy for the deck. */
type BindableItem = { id: string; title: string; isPrivate?: boolean };
type BindableSection = {
  id: string;
  title: string;
  isPrivate?: boolean;
  items: BindableItem[];
};

export interface AiBindings {
  /** entity key ("item:<id>" / "section:<id>") → AI document block index */
  blockIndex: Map<string, number>;
  /** the reverse, for clicking an AI block back to its entry */
  entityByBlock: Map<number, string>;
}

export function buildAiBindings(
  aiNotes: AiMinuteMakerData | null,
  sections: BindableSection[]
): AiBindings {
  // Bind agenda items/sections to AI blocks — ID first, fuzzy title fallback.
  // Same two-pass matcher the comparison modal used.
  const bindings: {
    items: Map<string, AiAgendaItem | null>;
    sections: Map<string, AiAgendaItem | null>;
  } = (() => {
    const itemMap = new Map<string, AiAgendaItem | null>();
    const sectionMap = new Map<string, AiAgendaItem | null>();
    if (!aiNotes) return { items: itemMap, sections: sectionMap };

    const STOPWORDS = new Set([
      "the", "a", "an", "and", "or", "of", "to", "for", "in", "on", "at",
      "by", "with", "from", "is", "are",
    ]);

    const canonicalize = (title: string): string => {
      let s = splitTitle(title).name;
      while (true) {
        const next = s.replace(/\s*\[\d{1,2}:\d{2}(?::\d{2})?\]\s*$/, "");
        if (next === s) break;
        s = next;
      }
      s = s.replace(/\s+/g, " ").trim();
      s = s.replace(/[.:–—]+$/, "").trim();
      return s.toLowerCase();
    };

    const tokenize = (canon: string): string[] =>
      canon.split(/\s+/).filter((t) => t.length > 0 && !STOPWORDS.has(t));

    const aiItems = aiNotes.minutesOutput.agendaItems;
    const aiCanon = aiItems.map((a) => canonicalize(a.title));
    const aiTokens = aiCanon.map(tokenize);
    const claimed = new Set<number>();

    const pickTier = (hits: number[], agendaIdx: number): number | null => {
      if (hits.length === 0) return null;
      if (hits.length === 1) return hits[0];
      let best = hits[0];
      let bestDist = Math.abs(best - agendaIdx);
      for (let k = 1; k < hits.length; k++) {
        const d = Math.abs(hits[k] - agendaIdx);
        if (d < bestDist) {
          best = hits[k];
          bestDist = d;
        }
      }
      return best;
    };

    const matchTitle = (title: string, ordinal: number): number | null => {
      const wanted = canonicalize(title);
      const wantedTokens = tokenize(wanted);

      const exact: number[] = [];
      for (let i = 0; i < aiCanon.length; i++) {
        if (!claimed.has(i) && aiCanon[i] === wanted && wanted.length > 0) exact.push(i);
      }
      let chosen = pickTier(exact, ordinal);

      if (chosen === null && wanted.length > 0) {
        const sub: number[] = [];
        for (let i = 0; i < aiCanon.length; i++) {
          if (claimed.has(i) || !aiCanon[i]) continue;
          if (aiCanon[i].includes(wanted) || wanted.includes(aiCanon[i])) sub.push(i);
        }
        chosen = pickTier(sub, ordinal);
      }

      if (chosen === null && wantedTokens.length > 0) {
        const tok: number[] = [];
        for (let i = 0; i < aiTokens.length; i++) {
          if (claimed.has(i) || aiTokens[i].length === 0) continue;
          const aSet = new Set(aiTokens[i]);
          const wSet = new Set(wantedTokens);
          const shorter = aSet.size < wSet.size ? aSet : wSet;
          const longer = aSet.size < wSet.size ? wSet : aSet;
          let overlap = 0;
          for (const t of shorter) if (longer.has(t)) overlap++;
          if (overlap / shorter.size >= 0.8) tok.push(i);
        }
        chosen = pickTier(tok, ordinal);
      }

      return chosen;
    };

    const agendaCandidates: BindableItem[] = sections
      .filter((s) => !s.isPrivate)
      .flatMap((s) => s.items.filter((i) => !i.isPrivate));
    agendaCandidates.forEach((item) => {
      for (let i = 0; i < aiItems.length; i++) {
        if (claimed.has(i)) continue;
        if (aiItems[i].agendaItemId === item.id) {
          claimed.add(i);
          itemMap.set(item.id, aiItems[i]);
          break;
        }
      }
    });

    agendaCandidates.forEach((item, agendaIdx) => {
      if (itemMap.has(item.id)) return;
      const chosen = matchTitle(item.title, agendaIdx);
      if (chosen !== null) {
        claimed.add(chosen);
        itemMap.set(item.id, aiItems[chosen]);
      } else {
        itemMap.set(item.id, null);
      }
    });

    const visibleSections = sections.filter((s) => !s.isPrivate);
    visibleSections.forEach((section) => {
      for (let i = 0; i < aiItems.length; i++) {
        if (claimed.has(i)) continue;
        if (aiItems[i].sectionTitle && aiItems[i].sectionTitle === section.title) {
          claimed.add(i);
          sectionMap.set(section.id, aiItems[i]);
          break;
        }
      }
    });
    visibleSections.forEach((section, sectionIdx) => {
      if (sectionMap.has(section.id)) return;
      const chosen = matchTitle(section.title, sectionIdx);
      if (chosen !== null) {
        claimed.add(chosen);
        sectionMap.set(section.id, aiItems[chosen]);
      } else {
        sectionMap.set(section.id, null);
      }
    });

    return { items: itemMap, sections: sectionMap };
  })();

  // entity key ("item:<id>" / "section:<id>") → AI document block index
  const blockIndex = new Map<string, number>();
  if (aiNotes) {
    const all = aiNotes.minutesOutput.agendaItems;
    for (const [itemId, ai] of bindings.items) {
      if (ai) blockIndex.set(`item:${itemId}`, all.indexOf(ai));
    }
    for (const [sectionId, ai] of bindings.sections) {
      if (ai) blockIndex.set(`section:${sectionId}`, all.indexOf(ai));
    }
  }

  // Reverse: AI document block index → entity key, so clicking an AI block can
  // scroll the matching editor entry into view.
  const entityByBlock = new Map<number, string>();
  for (const [entityKey, idx] of blockIndex) entityByBlock.set(idx, entityKey);

  return { blockIndex, entityByBlock };
}

/**
 * The section the sheet is in while it sits on `activeKey` — the section
 * itself, or the one holding the item. The AI column keeps this section open.
 */
export function sectionKeyFor(
  activeKey: string | null,
  sections: BindableSection[],
): string | null {
  if (!activeKey) return null;
  if (activeKey.startsWith("section:")) return activeKey;
  const owner = sections.find((s) => s.items.some((i) => `item:${i.id}` === activeKey));
  return owner ? `section:${owner.id}` : null;
}

/**
 * The AI blocks each agenda entry shows in the Cards editor, keyed by entity
 * ("item:<id>" / "section:<id>"). An entry's own block comes first. A block
 * that matched no entry stays in the section it falls in — it joins that
 * section's card, marked off-agenda — and one before any matched block joins
 * the first section, so nothing the AI wrote is left without a card.
 */
export function aiBlocksByEntry(
  blockCount: number,
  entityByBlock: Map<number, string>,
  sections: BindableSection[],
): Map<string, { idx: number; offAgenda: boolean }[]> {
  const out = new Map<string, { idx: number; offAgenda: boolean }[]>();
  const add = (key: string, entry: { idx: number; offAgenda: boolean }) => {
    const list = out.get(key) ?? [];
    list.push(entry);
    out.set(key, list);
  };
  let running: string | null = null;
  const orphans: number[] = [];
  for (let idx = 0; idx < blockCount; idx++) {
    const key = entityByBlock.get(idx);
    if (key) {
      add(key, { idx, offAgenda: false });
      running = sectionKeyFor(key, sections) ?? running;
    } else if (running) {
      add(running, { idx, offAgenda: true });
    } else {
      orphans.push(idx);
    }
  }
  const first = sections[0] ? `section:${sections[0].id}` : null;
  if (first) for (const idx of orphans) add(first, { idx, offAgenda: true });
  return out;
}

/**
 * Agenda placement for every AI block that matched an entry: its section's
 * number and name and, for an item, the agenda item's own title. Taken from
 * the agenda rather than the model's titles, so the AI column's section tiles
 * and item titles read exactly as the draft's do even where the model worded
 * a title differently. Blocks that matched nothing are absent.
 */
export function aiBlockLabels(
  entityByBlock: Map<number, string>,
  sections: BindableSection[],
): Map<number, AiBlockLabel> {
  const out = new Map<number, AiBlockLabel>();
  for (const [idx, key] of entityByBlock) {
    for (const section of sections) {
      const { prefix: sectionNumber, name: sectionName } = splitTitle(section.title);
      const base = { sectionKey: `section:${section.id}`, sectionNumber, sectionName };
      if (key === `section:${section.id}`) {
        out.set(idx, { ...base, itemTitle: null });
        break;
      }
      const item = section.items.find((i) => key === `item:${i.id}`);
      if (item) {
        out.set(idx, { ...base, itemTitle: item.title });
        break;
      }
    }
  }
  return out;
}
