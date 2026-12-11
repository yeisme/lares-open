## 1. Tokens and guards

- [x] 1.1 `packages/tokens` with light, dark, radius, motion, typeScale, elevation
- [x] 1.2 Drift test against `tailwind.css`; ui-kit `MOTION` imports tokens
- [x] 1.3 Hex gate allowlist for the token mirror
- [x] 1.4 DOM-free guard test for client-core, contracts, tokens

## 2. i18n

- [x] 2.1 i18n layer, zh-CN and en tables, parity and key-usage tests
- [x] 2.2 `locale` preference, `<html lang>`, language control in system preferences
- [x] 2.3 Migrate nav, palette entries, page titles, connection and recovery texts, boot splash, status bar tracker
- [x] 2.4 Vocab English column (status, kill switches, connection, recovery)

## 3. PWA and notifications

- [x] 3.1 Manifest, SVG and maskable icons, apple meta, viewport-fit=cover
- [x] 3.2 `sw.js` and production-only registration (skipped under mock)
- [x] 3.3 `notify.ts`, `notifications` preference, settings toggle with explicit permission request

## 4. Sounds

- [x] 4.1 `synth.ts` pure rendering and `playSound`
- [x] 4.2 `sounds` preference and settings toggle

## 5. Docs and verification

- [x] 5.1 `docs/design-system.md`
- [x] 5.2 typecheck, lint, unit tests, build into temp
