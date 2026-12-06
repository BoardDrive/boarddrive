"use client";

import { useEffect, useState } from "react";
import { SectionSaveButton } from "@/components/animated-save-button";
import { HelpVideoField } from "./help-video-field";

interface ArticleDetail {
  id: string;
  category: string;
  defaultTitle: string;
  defaultBody: string;
  titleOverride: string | null;
  bodyOverride: string | null;
  video: { fileName: string | null; contentType: string | null; sizeBytes: number | null } | null;
}

export function HelpArticleEditor({
  topicId,
  onSaved,
}: {
  topicId: string;
  onSaved: () => void;
}) {
  const [article, setArticle] = useState<ArticleDetail | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setLoaded(false);
    setSaved(false);
    setSaveError(null);
    fetch(`/api/platform/help-articles/${topicId}`)
      .then((r) => r.json())
      .then((json) => {
        const a = json.article as ArticleDetail;
        setArticle(a);
        setTitle(a.titleOverride ?? "");
        setBody(a.bodyOverride ?? "");
      })
      .catch((err) => console.error("[help-article-editor] failed to load:", err))
      .finally(() => setLoaded(true));
  }, [topicId]);

  const dirty = article
    ? title !== (article.titleOverride ?? "") || body !== (article.bodyOverride ?? "")
    : false;

  async function handleSave() {
    setSaving(true);
    setSaved(false);
    setSaveError(null);
    try {
      const res = await fetch(`/api/platform/help-articles/${topicId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, body }),
      });
      if (res.ok) {
        const json = await res.json();
        setArticle((prev) =>
          prev ? { ...prev, titleOverride: json.article.titleOverride, bodyOverride: json.article.bodyOverride } : prev
        );
        setTitle(json.article.titleOverride ?? "");
        setBody(json.article.bodyOverride ?? "");
        setSaved(true);
        onSaved();
        setTimeout(() => setSaved(false), 2500);
      } else {
        const json = await res.json().catch(() => ({}));
        setSaveError(json.error || `Could not save (${res.status})`);
      }
    } catch (err) {
      console.error("[help-article-editor] save failed:", err);
      setSaveError("Could not reach the server. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  if (!loaded || !article) {
    return (
      <div
        className="rounded-xl p-6"
        style={{ border: "1px solid var(--border-light)", background: "var(--card)", color: "var(--text-light)", fontSize: "0.9375rem" }}
      >
        Loading…
      </div>
    );
  }

  return (
    <div className="rounded-xl p-5" style={{ border: "1px solid var(--border-light)", background: "var(--card)" }}>
      <div
        className="font-semibold uppercase mb-1"
        style={{ fontSize: "0.6875rem", letterSpacing: "0.05em", color: "var(--text-light)" }}
      >
        {article.category} · {article.id}
      </div>
      <h2 className="font-semibold mb-4" style={{ fontFamily: "var(--font-display)", fontSize: "1.125rem", color: "var(--text)" }}>
        {article.titleOverride || article.defaultTitle}
      </h2>

      <div className="space-y-4">
        <div>
          <label className="block font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
            Title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={article.defaultTitle}
            className="w-full rounded-lg px-3 py-2"
            style={{ border: "1px solid var(--border)", background: "var(--surface)", color: "var(--text)", fontSize: "0.875rem" }}
          />
          <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.75rem" }}>
            Leave blank to use the default shown above.
          </p>
        </div>

        <div>
          <label className="block font-medium mb-1.5" style={{ color: "var(--text-muted)", fontSize: "0.8125rem" }}>
            Body
          </label>
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={article.defaultBody}
            rows={10}
            className="w-full rounded-lg px-3 py-2"
            style={{
              border: "1px solid var(--border)",
              background: "var(--surface)",
              color: "var(--text)",
              fontSize: "0.875rem",
              lineHeight: 1.5,
              resize: "vertical",
            }}
          />
          <p className="mt-1" style={{ color: "var(--text-light)", fontSize: "0.75rem" }}>
            Blank-line paragraphs, **bold**, and :icon:name: are supported — same as the default copy. Leave blank to use it.
          </p>
        </div>

        <HelpVideoField topicId={topicId} video={article.video} onChange={onSaved} />

        <div className="flex items-center justify-end gap-3 pt-3" style={{ borderTop: "1px solid var(--border-light)" }}>
          {saveError && (
            <p role="alert" className="rounded-lg px-3 py-1.5" style={{ background: "var(--danger-bg)", color: "var(--danger)", fontSize: "0.8125rem" }}>
              Save failed: {saveError}
            </p>
          )}
          <SectionSaveButton
            dirty={dirty}
            saving={saving}
            saved={saved}
            failed={saveError !== null}
            onClick={handleSave}
            label="Save changes"
          />
        </div>
      </div>
    </div>
  );
}
