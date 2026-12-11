## Context

The stage is an SVG slab with a transparent list of real buttons on top. Visual work must not change the accessible tree: one button per member, roving tabindex, bubble text inside the accessible name.

## Decisions

- **Geometry stays, canvas grows.** The 3x2 isometric grid keeps its centres; the canvas gets 12 units of slab thickness at the bottom (`VB_H = 262`). Seat percentages use the same constants as the SVG.
- **Furniture is data-free SVG.** `IsoBox` draws three faces from semantic tokens (card top, foreground at 7% / 13% sides). Props sit under a 0.78 scale so figures stay the main subject. Tile tint uses `team-*` at 16% / 7%, alternating by `(col + row) % 2`.
- **Figures.** Same parameterised BotAppearance, with a card-coloured head outline to separate head from body, a body at 82% of the bot colour, a soft shoulder highlight, feet. Eyes and accessories unchanged.
- **Seats by rank.** Members are placed by order within their zone, not by `seat.index`, so duplicate indices cannot stack figures. The ordering is the existing sort (zone, then seat index).
- **Walking.** Position changes are a `left/top` CSS transition on the list item (`--motion-slow`, spring ease), so the global reduced-motion rule and `data-reduce-motion` neutralise it. A small hook marks movers for 360 ms and swaps their pose to walking; it returns nothing when `prefersReducedMotion()`.
- **Quiet bubbles.** In split mode only attention bubbles are always visible; the rest become visible on hover and keyboard focus (`group-hover` / `group-focus-visible`), but stay in the DOM and the accessible name.
- **Digest seal is computed, not asserted.** Cards run `parseBlueprint` / `parseOrgPack` locally (SHA-256 of the canonical JSON) and show 「摘要已核验」 only when it matches; otherwise 「摘要不一致」 in attention text. The digest prefix is in `title`.
- **Budget** is not part of a blueprint; it belongs to the Offer. It is shown prominently in the shared `OfferFields` with a hint and validation, not invented on the card.

## Risks

- Taller canvas shifts seat top percentages; unit tests only assert the horizontal ones.
- The seal re-hashes about twenty manifests on first render; memoised per item.
