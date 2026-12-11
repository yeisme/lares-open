## Why

Mobile layout, motion and native shells are next. They need a shared, DOM-free design-token source, a language switch, an installable shell with background notifications, and optional sounds, without each reinventing them. Today colours live only in CSS, motion durations are duplicated in `ui-kit`, copy is Chinese-only, and there is no manifest or service worker.

## What Changes

- **Tokens**: new `packages/tokens` (`@pa/tokens`) exports `light`, `dark`, `radius`, `motion`, `typeScale`, `elevation`. A unit test parses `tailwind.css` and asserts every value matches. `@pa/ui-kit` `MOTION` and `MOTION_EASE` now read from it. The hex-colour gate allowlists only the token mirror file.
- **DOM-free guard**: a unit test fails if `client-core`, `contracts` or `tokens` sources reference `window`, `document`, `localStorage`, `react-dom` or `@pa/ui-kit`. No violations were found.
- **i18n**: in-house `t`, `useT`, `setLocalePref` in `@pa/ui-kit/src/i18n` with zh-CN (default) and en tables, a key and placeholder parity test, `<html lang>` sync, and a `locale` preference (`zh-CN` | `en` | `system`). Migrated: main nav, command-palette goto entries, page titles, connection badge and recovery texts, boot splash, status bar tracker, vocab status and kill-switch tables (English column added, API unchanged), and a language control in system preferences.
- **PWA**: web manifest, SVG and maskable icons, apple meta tags, `viewport-fit=cover`, `sw.js` (network-first HTML, cache-first hashed assets, never `/v1` or `/api`, `notificationclick` routing), production-only registration that is skipped under `?mode=mock`, and `notify.ts` with a `notifications` preference (default off, permission requested only from the settings toggle).
- **Sounds**: `ui-kit/src/sfx/synth.ts` renders five marimba-like sounds deterministically; `playSound` is a no-op unless the `sounds` preference (default off) is on. Settings toggle added.
- **Docs**: `docs/design-system.md`.

## Impact

- New preferences `locale`, `sounds`, `notifications` in the existing `SafeUiPreferences` whitelist (no new localStorage keys).
- No contract, transport or layout changes; shell structure and breakpoints untouched. Default language stays Chinese so existing test ids and labels are unchanged.
- Not translated yet: most page bodies, dialogs, aria labels and mock content (see tasks).
