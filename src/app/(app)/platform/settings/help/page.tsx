"use client";

/**
 * Platform Settings → Help Content: edit the wording of any help article and
 * attach a video that plays next to "Show me" in the in-app help panel.
 * Changes apply to every district immediately — this is product
 * documentation, not tenant data (see src/lib/help/overrides.ts).
 */

import { useState } from "react";
import { SettingsTabs } from "../_shared";
import { HelpArticlePicker } from "./help-article-picker";
import { HelpArticleEditor } from "./help-article-editor";

export default function PlatformHelpContentPage() {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  return (
    <div className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div className="mb-6">
        <h1
          className="font-semibold tracking-tight mt-1"
          style={{
            fontFamily: "var(--font-display)",
            color: "var(--primary-900)",
            fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
          }}
        >
          Help Content
        </h1>
        <p className="mt-2" style={{ color: "var(--text-muted)", fontSize: "1.0625rem" }}>
          Edit the wording of any help article and attach a short video that
          plays next to &ldquo;Show me.&rdquo; Changes apply to every district
          immediately.
        </p>
      </div>

      <SettingsTabs />

      <div className="grid grid-cols-1 md:grid-cols-[280px_1fr] gap-5">
        <HelpArticlePicker
          selectedId={selectedId}
          onSelect={setSelectedId}
          refreshKey={refreshKey}
        />
        {selectedId ? (
          <HelpArticleEditor
            topicId={selectedId}
            onSaved={() => setRefreshKey((k) => k + 1)}
          />
        ) : (
          <div
            className="rounded-xl flex items-center justify-center"
            style={{
              border: "1px solid var(--border-light)",
              background: "var(--card)",
              color: "var(--text-light)",
              fontSize: "0.9375rem",
              minHeight: "300px",
            }}
          >
            Select a topic to edit its help content.
          </div>
        )}
      </div>
    </div>
  );
}
