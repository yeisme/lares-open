## ADDED Requirements

### Requirement: Desktop capsule default route SHALL normalize empty target to /inbox
`desktop/capsule.go` `sanitizeCapsuleRoute` MUST normalize an empty or whitespace-only target route to `"/inbox"` instead of `"/dispatch"`, and `desktop/capsule_test.go` MUST verify `QuickDispatchHandoff` against `"/inbox"`.

#### Scenario: Empty capsule route defaults to /inbox
- **WHEN** `sanitizeCapsuleRoute("")` or `sanitizeCapsuleRoute("   ")` is invoked in `desktop/capsule.go`
- **THEN** it returns `"/inbox"` with `nil` error
- **AND** `CGO_ENABLED=0 go test -count=1 ./...` in `desktop/` passes after `node desktop/build.mjs --prepare`
