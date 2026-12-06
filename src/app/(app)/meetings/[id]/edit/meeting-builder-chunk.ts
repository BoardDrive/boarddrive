import { preloadable } from "@/lib/preloadable";

/** The agenda editor's code, kept out of the loader's chunk. See preloadable. */
export const meetingBuilderChunk = preloadable(() => import("./meeting-builder-client"));
