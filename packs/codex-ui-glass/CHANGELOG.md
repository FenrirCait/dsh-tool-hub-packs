# codex-ui-glass

## 1.2.2

- Align the floating mica glass layout with Tool Hub's narrow-viewport insets: at `820px` and below, `.th-root` uses `8px` padding and gap, `.th-top` offsets itself `8px` from the top and sides, and `.th-content` uses a `72px` top inset; at `560px` and below, `.th-content` tightens to `64px` while the topbar keeps its `8px` offsets. The overrides are scoped to `data-dsh-glass-float`, leaving compat's flush layout, desktop float spacing, tokens and DOM untouched.
- Confirmed compatible with `codex-ui v2.4.28`: the glass contract is unchanged from v2.4.26.

## 1.2.1

- Keep `.th-main` free of `backdrop-filter`, and drop card/group-head blur while a dialog backdrop is open: a filter on either ancestor creates a containing block and makes the fixed group-member transfer dialog scroll with its list. Glass remains on cards, dialogs, the topbar and the side rail outside that dialog state. A dialog that itself nests another dialog also drops its blur while the inner backdrop is open, so the nested confirm anchors to the viewport too.

## 1.2.0

Stable release for Tool Hub 2.1.0. It styles the plugin's own surfaces and never paints the host
window.

- Official DSH wordmark behind the panel: gradient-filled SVG, blue/cyan/violet brand glow, and a
  brighter non-inverted treatment in dark mode.
- Topbar is an independent floating capsule: 12px gaps, 18px corners, backdrop blur and a shadow;
  it uses `--dsh-glass-card-raised`, so clear / standard / frosted change its transparency.
- Content scrolls underneath the capsule (76px top inset), so rows stay visible through the
  glass instead of being hidden by a white band.
- The tool-hub root paints its own light glass gradient + dot texture; dialogs, cards, side rail and
  dock button follow the same three material levels.
- Leaving the pack disabled is safe: the client's brand node stays hidden and the panel keeps its
  normal layout.


## 1.1.3

- Fix invisible brand/count badges in Codex dark (brand background and label-on-color both
  collapsed to near-black).


## 1.1.2

- Primary buttons use a fixed high-contrast accent in every Codex theme; default buttons keep
  label-primary text and a visible rim.


## 1.1.1

- Fix invisible primary buttons in Codex dark: use the accent token for the tint/border and
  label-primary for text instead of a near-black brand background.


## 1.1.0

- Dialogs and fields now consume codex-ui's own `--dsh-glass-card` / `--dsh-glass-card-raised`
  tokens, so Clear / Standard / Frosted match its 8/25/45 frost levels exactly.


## 1.0.9

- Dialog, field and scrim opacity now derive from the selected material preset
  (`--dsh-glass-frost`), so Clear / Standard / Frosted change the panel too.


## 1.0.8

- Lighter dialog scrim so the glass no longer reads as flat grey.


## 1.0.7

- High-transparency dialogs and fields.


## 1.0.6

- Dialogs are a little more transparent while staying readable.
- Add a faint DSH dot grid and wordmark as the panel ground.


## 1.0.5

- Follow both layout modes: compat returns to the official flush layout, float uses rounded panels.
- Follow codex's floor-glow switch with two soft brand spots (no opaque background).


## 1.0.4

- Align the left rail and main column as two equal-height rounded glass panels.


## 1.0.3

- Dialogs use a light scrim and a readable glass surface instead of a full-page grey blur.


## 1.0.2

- Make the host plugin wrapper transparent when the tool hub is inside it, so the DSH
  background shows through instead of a white plugin sheet.


## 1.0.1

- Let the DSH wallpaper show through instead of painting a panel gradient.
- Do not paint the sidebar entry chip (the host icon keeps its own color).


## 1.0.0

- Follows codex-ui's `data-dsh-glass` / `data-dsh-glass-float` / `data-dsh-glass-compat` DOM
  contract and its `--dsh-glass-*` material tokens.
- Styles the panel cards, group headers, rows, dialogs, inputs, dock button and sidebar entry.
- No ops, no settings, no host state: installation is a folder copy plus the extension toggle.
