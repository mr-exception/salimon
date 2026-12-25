# Cockpit world-view fixture

This separate entry implements the camera slice of
[approved N1](../../../docs/navigation-design.md#approved-n1--interactive-world-view).
It is outside the browser game entry and normal production bundle. The camera,
scene and viewport live in [`src/worldView`](../../src/worldView), which the
online cockpit uses too.

From `client/`, run `npx playwright test -c playwright.world-view.config.ts`
to build the isolated preview and test it in Chromium. To inspect it locally,
build and serve only the projected preview:

```sh
npx vite build --config tests/world-view.vite.config.ts --outDir /tmp/salimon-world-view-build
npx vite preview --outDir /tmp/salimon-world-view-build --host 127.0.0.1 --port 4375
```

Open `http://127.0.0.1:4375/tests/world-view.html`.

- The camera starts focused on Scout. Left drag or the arrow keys orbit;
  middle drag or Shift + arrows pan. Wheel, pinch, and + / − adjust
  logarithmic distance. Click selects and double-click or Enter focuses.
  Contacts and labelled buttons provide equivalent touch and keyboard
  actions, including for contacts outside the view or behind a globe.
- The perspective scene uses metric geometry relative to the fixture
  origin, with symbolic screen labels for small or distant objects. Globe
  materials are synthetic and carry no canonical geologic information.
- At build time the existing scanner and current-contact boundary project
  the mock catalog to typed, ship-relative snapshots. The isolated HTML
  receives those snapshots only. Camera state and focus survive viewport
  remount. The fixture snapshot selector feeds a later observation for
  follow tests and never dispatches a time or ship command.
- Select a visible globe, then use **Globe pick** and click/tap its
  unobstructed sphere, or orbit and use **Select facing site** (S).
  Points store the published v1 planet reference, the canonical site cell ID
  and the sampled body-fixed radial. The inverse spin rounds the unit
  components at 10⁻¹² before normalization to stabilize canonical axis ties.
  The point survives camera changes and remount; its marker hides on the
  far side or when the globe is symbolic. Screen symbols never pick terrain.
- **Ship forecast** and **Body paths** integrate the published visible inputs
  through the shared coast kernel, with a 480 s fixture horizon and known
  contact stopping the corresponding path. Sources and sphere radii are
  independent of render LOD. Body paths are finite forecasts under the
  fixture's linear source ephemerides, without a closed-orbit guarantee.
  Missing, mismatched or incomplete publications yield one generic
  unavailable state and no paths. No hidden source is serialized.
- This fixture does not qualify landing, canonical terrain relief or
  textures, ship command wiring or live authority.
