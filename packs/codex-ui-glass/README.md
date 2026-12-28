# codex-ui glass compat

Copy this folder into an extension root and enable it:

- profile: `<profile>/.sandbox/extensions/codex-ui-glass/`
- shared: `~/.dsh/tool-hub/extensions/codex-ui-glass/`

The manifest declares `styles: ["style.css"]`. The host reads the CSS and the panel injects it
while the extension is loaded.

## What 1.2.2 does

- Aligns floating glass with Tool Hub's narrow-viewport metrics: at `820px` and below, the root
  uses `8px` padding and gap, the topbar sits `8px` from the top and sides, and content starts
  `72px` below the main column's top inset; at `560px` and below, the content inset tightens to
  `64px` while the topbar keeps its `8px` offsets. Only `data-dsh-glass-float` is affected; the
  compat layout stays flush and desktop spacing is unchanged.
- Remains compatible with `codex-ui v2.4.28`: its glass attributes, modes and material tokens used
  by this pack are unchanged.
- Uses the official DSH wordmark as a large, low-contrast background mark. The SVG is gradient-filled
  and carries a brand-blue glow; dark mode keeps the gradient instead of inverting it to grey.
- Makes the topbar an independent floating capsule: 12px gaps, 18px corners, backdrop blur, shadow
  and the `--dsh-glass-card-raised` material. Clear / standard / frosted therefore change its
  transparency.
- Lets the content scroll underneath the capsule, so rows remain visible through the glass.
- Paints the tool-hub root with its own light glass gradient and dot texture, then styles cards,
  dialogs, the side rail and the dock button with the same three material levels.
- Stays inert when disabled: the client's `th-brand-mark` node is hidden by the base client CSS and
  the panel keeps its normal layout.

## DOM contract

The style follows codex-ui's DOM contract, not its source: when codex-ui enables glass it sets

- `<html data-dsh-glass>`
- `data-dsh-glass-float` (mica layout) or `data-dsh-glass-compat` (flat glass)
- `--dsh-glass-blur`, `--dsh-glass-frost`, `--dsh-glass-glow`

on the document. The CSS is scoped to `.th-root`, `.th-dock-btn` and `.th-sidebar-entry`, so it
only touches this plugin's surfaces.

Source mark: `packs/codex-ui-glass/dsh-wordmark.svg` (official DSH wordmark from the app's
`renderer/assets/welcome-brand.svg`).
