## 1. Transport
- [x] 1.1 `push-api.ts` HTTP and mock transports, exported from the package index

## 2. Service worker
- [x] 2.1 `push` handler and `pushsubscriptionchange`

## 3. Settings
- [x] 3.1 Subscribe/unsubscribe on the notifications toggle with graceful fallback
- [x] 3.2 Test button and status line

## 4. Verification
- [x] 4.1 Unit tests for subscribe, fallback, denied, unsubscribe, test outcomes
- [x] 4.2 Live e2e against the session backend (accepts denied/fallback in headless Chromium)
