## Context

The app has one CSS token file, a hand-written Chinese vocab table, a HUD sound system (`sound` preference, file-free WebAudio cues) and no installable shell.

## Decisions

- **Tokens mirror CSS, not the reverse.** Tailwind v4 needs CSS variables at build time, so the CSS stays authoritative for rendering and `@pa/tokens` mirrors it; the drift test makes them equal. The colour map was generated once from the CSS; keys are camelCased variable names.
- **Hex allowlist.** `scripts/check-ui-selectors.mjs` allows hex only in `packages/tokens/src/colors.ts`.
- **i18n shape.** Keys are typed from `zh-CN.ts`. `t` reads a module-level current locale; `useT` subscribes with `useSyncExternalStore` so only components that call it re-render. Vocab objects expose `label` as a getter so existing `STATUS_VOCAB[x].label` call sites keep working and follow the locale. Missing keys fall back to zh-CN, then to the key.
- **Locale lives in prefs.** `WorkbenchContext` applies it in the state initialiser (first frame) and in the prefs effect.
- **Manifest is checked in.** A test ties `theme_color` and `background_color` to `light.bgBackground`, the html theme-color metas to light and dark backgrounds, and icon colours to token values.
- **Service worker.** Plain JS in `public/`. Shell precache is `./`, manifest and icon; hashed assets are cached on first use. It never handles `/v1`, `/api`, cross-origin or non-GET requests. The test loads `sw.js` in a `vm` with stubs.
- **Notifications** use `registration.showNotification` with `data.route` validated as an in-app hash route, in both `notify.ts` and `sw.js`.
- **Sounds.** `renderSound` is pure (seeded mulberry32 for the mallet click, partials 1, 3.9 and 9.2, exponential decay, normalised to peak 0.8). The new `sounds` preference is separate from the existing HUD `sound` preference.

## Risks

- Memoised components that read vocab getters without `useT` may keep stale labels until their next render after a language switch.
- The service worker is only exercised by the vm test and the production build; real install behaviour needs a browser check.
