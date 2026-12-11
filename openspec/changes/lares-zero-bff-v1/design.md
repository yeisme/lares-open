# Web transport selection

Development and demo builds inspect the document query before mounting React. Only an explicit case-sensitive mode=mock loads @pa/api-mocks. Live transport creation is synchronous. A live HTTP failure surfaces through the existing UI error state. A failed demo import stops mounting.

The production Web build excludes the mock import at compile time, rejects rendered mock modules in every output chunk, and omits the demo media directory. A production request for mock mode shows how to access a demo instead of starting a live session. Run bun run dev:mock for the development demo or bun run --cwd apps/web build:demo for an independently previewable build under temp/web-demo.
