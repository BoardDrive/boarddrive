import { notFound } from "next/navigation";
import BoardDriveFlatLoader from "@/components/boarddrive-flat-loader";
import BoardDrive3DLoader from "@/components/boarddrive-3d-loader";
import BoardDriveLoader from "@/components/boarddrive-loader";
import BoardDriveFeedLoader from "@/components/boarddrive-feed-loader";
import HopLoader from "@/components/hop-loader";
import ThinkingLogo from "@/components/thinking-logo";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * Dev-only preview of the BoardDrive loaders: the ones the app uses now (the
 * animated logo SVGs, via ThinkingLogo) and the older flat + 3D folder loaders.
 * Not linked from anywhere; 404s outside `next dev`.
 */
export const metadata = { title: "Loader preview (dev) — BoardDrive" };

export default function LoaderPreviewPage() {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL_ENV === "production") {
    notFound();
  }

  const cardBase = "flex flex-col items-center justify-center gap-6 rounded-xl border p-8 shadow-sm";
  const card = `${cardBase} border-slate-200 bg-white`;
  const label = "text-sm font-medium text-slate-600";

  return (
    <div className="min-h-screen bg-slate-100 px-4 py-10 md:px-8" data-testid="loader-preview">
      <div className="mx-auto max-w-4xl space-y-8">
        <header>
          <h1 className="text-2xl font-semibold text-slate-900">BoardDrive loaders (dev preview)</h1>
          <p className="mt-1 text-sm text-slate-500">
            The first section is what the app uses. The older flat and 3D loaders below are no longer wired in. This page only exists in dev.
          </p>
        </header>

        <section className="space-y-4">
          <h2 className="text-lg font-semibold text-slate-900">In use</h2>
          <div className="grid gap-6 sm:grid-cols-3">
            <section className={card}>
              <BoardDriveLoader size={96} />
              <span className={label}>BoardDriveLoader, 96px (bounce)</span>
            </section>
            <section className={card}>
              <BoardDriveLoader size={24} />
              <span className={label}>BoardDriveLoader, 24px (dots)</span>
            </section>
            <section className={card}>
              <BoardDriveFeedLoader size={64} />
              <span className={label}>BoardDriveFeedLoader (papers)</span>
            </section>
          </div>
          <section className={card}>
            <HopLoader caption="Generating AI minutes" sub="HopLoader (bounce-wide)" />
          </section>
          <div className="grid gap-6 sm:grid-cols-4">
            {(["dots", "papers", "flap", "bounce"] as const).map((kind) => (
              <section key={kind} className={card}>
                <ThinkingLogo kind={kind} size={72} />
                <span className={label}>{kind}</span>
              </section>
            ))}
          </div>
        </section>

        <h2 className="text-lg font-semibold text-slate-900">Older loaders (not wired in)</h2>

        <div className="grid gap-6 sm:grid-cols-2">
          <section className={card}>
            <BoardDriveFlatLoader size={96} />
            <span className={label}>BoardDriveFlatLoader</span>
          </section>
          <section className={card}>
            <BoardDrive3DLoader size={140} />
            <span className={label}>BoardDrive3DLoader variant=&quot;square&quot;</span>
          </section>
        </div>

        <section className={card}>
          <BoardDrive3DLoader variant="wide" size={120} trackWidth="100%" />
          <span className={label}>BoardDrive3DLoader variant=&quot;wide&quot;</span>
        </section>

        <div className="grid gap-6 sm:grid-cols-3">
          <section className={card}>
            <BoardDriveFlatLoader size={40} />
            <span className={label}>Flat, 40px</span>
          </section>
          <section className={card}>
            <BoardDrive3DLoader size={64} />
            <span className={label}>3D square, 64px</span>
          </section>
          <section className={`${cardBase} border-slate-700 bg-slate-800`}>
            <BoardDriveFlatLoader size={56} />
            <span className="text-sm font-medium text-slate-200">Flat on dark</span>
          </section>
        </div>
      </div>
    </div>
  );
}
