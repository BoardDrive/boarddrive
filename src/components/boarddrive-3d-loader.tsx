/**
 * The 3D BoardDrive folder character, floating gently for page loads.
 *
 * Two variants, same art and the same calm language — no hop, no squash and
 * stretch, no blink:
 *
 *   square (default)  floats in place: a slow 2.8s rise and settle of 5% of
 *                     its height on sine easing, rocking ±1.25°, over a
 *                     ground shadow that tightens and fades as it lifts.
 *   wide              glides left → right → left across a long track in one
 *                     7.2s round trip, bobbing six times per trip (1.2s
 *                     each) and leaning
 *                     ±2.5° into its direction of travel (never mirrored, so
 *                     the face stays readable). The shadow rides underneath.
 *
 * Everything that moves is an HTML box (an <img> and divs), so plain CSS
 * transforms are safe here even inside translate-centred dialogs — the SVG
 * caveat in boarddrive-loader.tsx does not apply. All motion lives in
 * globals.css (`.bd-float3d-*`). This component only computes sizes: the root
 * box, and for `wide` the rail inset (half the character + `margin` on each
 * side) so the glide keyframes can run 0% → 100% of the rail with no JS
 * measurement. The character's centre therefore travels
 * trackWidth − size − 2·margin, and its edges, lean and shadow always keep at
 * least `margin` of clear space at the turnarounds, at any trackWidth. The
 * track's min-width is size + 2·margin so the rail can never invert.
 * `prefers-reduced-motion` is handled in CSS: the character rests (centred,
 * for `wide`) and breathes on opacity.
 *
 * Both variants also light the tab's three window buttons in sequence, like
 * the flat loader: `ButtonLights` lays a dim disc and a glow over each painted
 * button, inside the same element as the <img>, so they ride the float, rock
 * and lean with the art. Opacity only; timing in globals.css.
 *
 * The art is public/boarddrive-folder-3d.png (887×834, transparent, baked
 * ground shadow removed so the CSS one can move independently).
 */

/** Image aspect (834 / 887) and the root's extra height for the float + shadow. */
const ART_RATIO = 834 / 887;
const HEADROOM = 1.12;

/** Dim + glow overlays for the red, yellow and green tab buttons. */
function ButtonLights() {
  return (
    <>
      {(["r", "y", "g"] as const).map((c) => (
        <span key={c} className={`bd-float3d-btn bd-float3d-btn-${c}`}>
          <span className="bd-float3d-btn-dim" />
          <span className="bd-float3d-btn-glow" />
        </span>
      ))}
    </>
  );
}

export default function BoardDrive3DLoader({
  size = 96,
  variant = "square",
  trackWidth = "100%",
  margin,
  className = "",
  label = "Loading",
  src = "/boarddrive-folder-3d.png",
}: {
  /** Character width in px. */
  size?: number;
  /** `square` floats in place; `wide` also glides back and forth along a track. */
  variant?: "square" | "wide";
  /** `wide` only: the track's width (px number or any CSS length). Defaults to filling its container. */
  trackWidth?: number | string;
  /** `wide` only: clear space (px) between the character and each end of the track at the turnarounds. Defaults to 45% of `size`, which covers the ±2.5° lean with room to spare. */
  margin?: number;
  className?: string;
  label?: string;
  src?: string;
}) {
  const height = Math.round(size * ART_RATIO * HEADROOM);
  /* Plain <img>: a fixed, already-sized static asset with no layout to
     optimise, animated every frame — /_next/image would add nothing. */
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img className="bd-float3d-img" src={src} alt="" width={887} height={834} draggable={false} />
  );

  if (variant === "wide") {
    const gap = margin ?? Math.round(size * 0.45);
    const inset = size / 2 + gap;
    return (
      <div
        className={`bd-float3d-track ${className}`}
        style={{ width: trackWidth, minWidth: size + 2 * gap, height }}
        role="status"
        aria-label={label}
      >
        <div className="bd-float3d-rail" style={{ left: inset, right: inset }} aria-hidden="true">
          <div className="bd-float3d-glider" style={{ width: size, marginLeft: -size / 2 }}>
            <span className="bd-float3d-shadow" />
            <div className="bd-float3d-lean">
              <div className="bd-float3d-bob">
                {img}
                <ButtonLights />
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`bd-float3d ${className}`}
      style={{ width: size, height }}
      role="status"
      aria-label={label}
    >
      <span className="bd-float3d-shadow" aria-hidden="true" />
      <div className="bd-float3d-body" aria-hidden="true">
        {img}
        <ButtonLights />
      </div>
    </div>
  );
}
