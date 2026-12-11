## 1. Implementation
- [x] 1.1 Add a proprietary `LICENSE` and set `license: UNLICENSED` in the root package.json, keeping `private: true`
- [x] 1.2 Rewrite `README.md` as a public README with a real screenshot, a status table, quick start, and the 模型与费用 note; move developer details to `docs/development.md`
- [x] 1.3 Contracts: import types, `parseImportPreview`, `parseImportApplyResult`, `defaultImportSelection`
- [x] 1.4 bff-client: `HttpImportTransport`, `MockImportTransport`, `createImportTransport`
- [x] 1.5 System page: `ImportPanel` and the `import-flow` helpers
- [x] 1.6 `#/guide` public page with five demo screenshots
- [x] 1.7 Production dependency license scan: no copyleft in the shipped bundle (`bun run notices`; desktop Go deps MIT/Apache-2.0/BSD checked by hand)

## 2. Verification
- [x] 2.1 Unit `import-flow.test.tsx`: parsers, size and JSON check, failure classification, mock transport, panel flow
- [x] 2.2 e2e `import.spec.ts`: preview to apply, secrets note, disabled unsupported item, axe in light and dark at 1440 and 390, public guide
- [x] 2.3 typecheck, selector gate, oxlint
