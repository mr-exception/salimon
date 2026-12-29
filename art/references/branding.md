# Salimon branding reference

**Approved by the owner** (#1433): the [original artwork](../sources/branding/salimon-echoes-of-absenat.png) of
"Salimon: Echoes of Absenat". The orbital S is the lasting mark of Salimon. The subtitle belongs to the current game.
Write the name exactly like that. The files below were made from it, and wait for the owner's look in the built client.

| File | Use |
| --- | --- |
| [Logo](../../client/public/branding/logo.svg) | The whole logo, white, for dark screens: menu and About page. |
| [Wide logo](../../client/public/branding/logo-wide.svg) | The same three parts beside each other, for a menu window that is less than 900 px high. |
| [One-color logo](../../client/public/branding/logo-mono.svg) | Dark ink for light backgrounds. |
| [Symbol](../../client/public/branding/symbol.svg) | Where the letters cannot be read, such as the header of the policy pages. |
| [Favicon](../../client/public/branding/favicon.svg) and [ICO](../../client/public/favicon.ico) with 16, 32 and 48 px | Symbol on a dark tile. A thin outline of the same color keeps the orbit visible. |
| [App icon](../../client/public/branding/app-icon.svg) and [180 px PNG](../../client/public/branding/apple-touch-icon.png) | Symbol on a dark square. |
| [Share artwork](../../client/public/branding/social.png) | 1200 × 630, from this [SVG](../sources/branding/social.svg). This is concept artwork. |
| [Website screenshot](../../client/public/branding/scout-gameplay.webp) | Lossless WebP from the online game. |

[logo.svg](../sources/branding/logo.svg) is a trace of the original with [Potrace](https://potrace.sourceforge.net/), at double size after a
blur of 1.5 px, with alphamax 1 and opttolerance 0.6. Drawn over the original, 97 of its 1,572,864 pixels differ by more than half.
`node scripts/branding-assets.mjs` in `client/` makes all other files from it with the project's locked Sharp. Do not redraw the
letters: no font has them.

Headings of the online menu use [Orbitron](https://github.com/theleagueof/orbitron) 600, Latin, from `@fontsource/orbitron` 6.0.0. It is served with the
client under the [SIL Open Font License 1.1](../../client/public/branding/orbitron-license.txt). Player names, text and controls keep the
Expedition Interface font stack.

Leave some clear space around the logo. The artwork uses the project art convention `LicenseRef-Salimon-Project`
with attribution to Salimon contributors.

The gameplay image is the unretouched `outdoor.png` capture from the built
SURV expedition test at commit `ea9b9a947cec0444dfb403667a97a90542831bce`.
It was taken at 1280 × 800, DPR 1, with Chromium 156.0.8078.4 and the
test’s fixed November 4 game clock. The WebP export preserves the original
pixels. The About page identifies the image as gameplay and derives the
build version from the client package metadata.
