# Salimon branding reference

**Owner decision pending.** Review the orbital silhouette at favicon size, the
light and monochrome wordmarks, and their use in the built game menu and About
page. This reference has no bearing on the Scout’s in-world geometry or controls.

| Reference | Asset and intended use |
| --- | --- |
| Light wordmark | [SVG](../../client/public/branding/wordmark.svg) for dark screens. Ivory letterforms with a cyan orbit and ochre point. |
| Monochrome wordmark | [SVG](../../client/public/branding/wordmark-mono.svg) for light backgrounds or single-ink use. |
| Favicon | [32 px SVG](../../client/public/branding/favicon.svg) with simplified strokes for small tabs. |
| App icon | [SVG](../../client/public/branding/app-icon.svg) and [180 px PNG](../../client/public/branding/apple-touch-icon.png). |
| Share artwork | [Editable SVG](../sources/branding/social.svg) and [1200 × 630 PNG](../../client/public/branding/social.png). This is concept artwork. |
| Website screenshot | [Lossless WebP](../../client/public/branding/scout-gameplay.webp) from the built client on Vesper. |

Leave at least one mark radius of clear space around the lockup. Use the
standalone icon when the wordmark cannot be read at the available size. The
wordmark uses drawn letterforms. Website body text uses the Expedition Interface
font stack and existing color tokens, with a system fallback.

The wordmark, icons and social composition are original Salimon artwork.
The original artwork uses the project art convention `LicenseRef-Salimon-Project`
with attribution to Salimon contributors. No third-party artwork was imported.
The share artwork uses system DejaVu Sans for its subtitle. Raster exports
were generated using the project's locked Sharp version 0.35.5.

The gameplay image is the unretouched `outdoor.png` capture from the built
SURV expedition test at commit `ea9b9a947cec0444dfb403667a97a90542831bce`.
It was taken at 1280 × 800, DPR 1, with Chromium 156.0.8078.4 and the
test’s fixed November 4 game clock. The WebP export preserves the original
pixels. The About page identifies the image as gameplay and derives the
build version from the client package metadata.
