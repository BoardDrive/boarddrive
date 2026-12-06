/**
 * Which sections sit either side of the one being read, for the end-of-section
 * pager in the agenda viewer and in the Minutes Mode panel.
 *
 * Deliberately structural rather than typed to `Section`: the two callers
 * navigate different lists — the viewer walks the role-filtered sections a
 * reader may actually open, Minutes Mode walks the whole meeting — and the
 * pager must never offer a section its own caller would refuse to render.
 * Taking whatever list the caller navigates is what guarantees that.
 */

export interface PagerSection {
  id: string;
  title: string;
  itemCount: number;
}

interface SectionNeighbors {
  prev: PagerSection | null;
  next: PagerSection | null;
}

interface SectionLike {
  id: string;
  title: string;
  items?: readonly unknown[];
}

const NONE: SectionNeighbors = { prev: null, next: null };

function toPagerSection(section: SectionLike): PagerSection {
  return {
    id: section.id,
    title: section.title,
    itemCount: section.items?.length ?? 0,
  };
}

export function resolveSectionNeighbors(
  sections: readonly SectionLike[],
  activeSectionId: string | null,
): SectionNeighbors {
  if (!activeSectionId) return NONE;
  const index = sections.findIndex((section) => section.id === activeSectionId);
  // An id that isn't in this list yields nothing rather than falling back to
  // position 0. The viewer hydrates its sections after first paint, so an
  // unresolved id means "not known yet" — a pager that answered it by pointing
  // at the second section would be wrong, not merely unhelpful.
  if (index === -1) return NONE;
  return {
    prev: index > 0 ? toPagerSection(sections[index - 1]) : null,
    next: index < sections.length - 1 ? toPagerSection(sections[index + 1]) : null,
  };
}
