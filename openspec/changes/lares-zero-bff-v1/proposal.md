# Wave 6B direct control-plane SDK

## Why

Web imported HTTP clients and offline ledgers from the same private workspace entry. Splitting their dependency graphs allows the deployable Web build to exclude the demo code and media entirely.

## What Changes

Web uses the REST, SSE and WebSocket transports exported by @pa/api-client. The Web workbench owns projection refresh after a mutation and recovery after an expired cursor. Demo constructors, scenarios and media live in @pa/api-mocks. Mobile and server compatibility tests can explicitly import that workspace as a development dependency.

## Compatibility and rollback

PR #35 introduced both successor packages alongside the original client. Wave 6B ends that transition for these private workspaces and migrates their callers atomically. Existing HTTP routes, idempotency keys, revision checks and stream cursors keep their wire format. Deployments can continue to use the previous base URL environment key. Revert the Wave 6B commit and install its predecessor's lockfile to restore the old client and bundle together.
