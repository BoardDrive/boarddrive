import { preloadable } from "@/lib/preloadable";

/** The item editor's code, kept out of the loader's chunk. See preloadable. */
export const itemEditorChunk = preloadable(() => import("./item-editor-client"));
