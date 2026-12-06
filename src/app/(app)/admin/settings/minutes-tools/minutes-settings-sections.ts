/**
 * The Minutes Tools settings, one entry each, for the minutes editor's
 * Customize Minutes modal. Each entry shows Minutes Tools focused on just that
 * setting (`MinutesToolsClient`'s `focus`), so the modal and the full panel
 * render — and save — through the same code.
 *
 * Plain data, kept out of the panel's own module so the editor can draw the
 * modal's nav without loading the panel chunk.
 */

export type MinutesSettingsSectionId =
  | "starting-text"
  | "export-location"
  | "export-format"
  | "motion-wording"
  | "header"
  | "ai-maker"
  | "ai-review"
  | "speakers";

export interface MinutesSettingsSection {
  id: MinutesSettingsSectionId;
  /** Nav label. */
  label: string;
  group: string;
  /** Heading and lede when the panel is focused on this setting. */
  title: string;
  description: string;
}

export const MINUTES_SETTINGS_SECTIONS: readonly MinutesSettingsSection[] = [
  {
    id: "starting-text",
    label: "Starting Text",
    group: "Capture & Draft",
    title: "Starting Text",
    description: "What an item's minutes hold before anyone writes in them, in Capture and Draft.",
  },
  {
    id: "export-location",
    label: "Export Location",
    group: "Export",
    title: "Export Location",
    description: "Where a finished draft goes to be exported.",
  },
  {
    id: "export-format",
    label: "Export Format",
    group: "Export",
    title: "Export Format",
    description: "How sections and items are laid out in the exported minutes.",
  },
  {
    id: "motion-wording",
    label: "Motion Wording",
    group: "Export",
    title: "Motion Wording",
    description: "How a motion and its vote are written into the exported minutes.",
  },
  {
    id: "header",
    label: "Minutes Header",
    group: "Export",
    title: "Minutes Header",
    description: "The image at the top of exported minutes, how it sits beside the title, and the title's size.",
  },
  {
    id: "ai-maker",
    label: "AI Minute Maker",
    group: "AI",
    title: "AI Minute Maker",
    description: "AI minutes written from the meeting's audio, and what each run hands back.",
  },
  {
    id: "ai-review",
    label: "AI Quality Review",
    group: "AI",
    title: "AI Quality Review",
    description: "An AI check of the human minutes against the AI minutes.",
  },
  {
    id: "speakers",
    label: "Speakers",
    group: "People",
    title: "Speakers",
    description: "The board members and administrators Draft Minutes names as speakers.",
  },
];
