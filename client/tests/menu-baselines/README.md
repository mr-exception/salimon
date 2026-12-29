# Menu references

These 21 PNGs show every page of the online menu at 1280×720, with the errors that a player can meet there (#1420).
They are real captures of the built client with answers that the test gives itself. They are not generated artwork.
Appearance approval is **pending owner review**.

`sign-in`, `lobby` and `credits` include their background picture. The other pages are captured without it, which keeps the
files small and also shows the dark fallback. `manifest.json` binds the browser, the fonts, the pixel policy and the hash of each file.
There are no masks and no tolerated pixels.

- Compare: `npm run test:browser:menu`. The comparison needs the browser version of the manifest, which is the one that the locked Playwright installs.
- Prove that a defect fails: `npm run test:browser:menu:negative`.
- Propose new references: `SALIMON_MENU_CANDIDATES=$PWD/test-results/menu-candidates npx playwright test --config playwright.menu.config.ts --project references`.
  Look at the originals, then copy them here in a reviewed change.
