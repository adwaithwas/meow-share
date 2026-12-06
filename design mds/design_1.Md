---
version: alpha
name: Cadrify
description: British civic design meets quiet operational software. A white canvas, deep navy ink, civic blue for action and forest green for confirmed states, with structure drawn by 1px hairlines rather than shadows or tints.
colors:
  primary: "#2C5A8C"
  primary-hover: "#1F3F66"
  primary-pressed: "#163059"
  on-primary: "#FFFFFF"
  primary-soft: "#EEF3F9"
  on-primary-soft: "#1F3F66"
  brand: "#2F5D4F"
  brand-dark: "#21443A"
  brand-soft: "#DBE7E2"
  ink: "#0E1A2B"
  ink-700: "#25334A"
  ink-600: "#3D485C"
  slate: "#5C6678"
  subtle: "#616B80"
  ink-400: "#8C94A3"
  ink-300: "#BDC2CC"
  ink-200: "#DCDFE5"
  ink-100: "#EBEDF1"
  well: "#F4F5F8"
  background: "#FFFFFF"
  surface: "#FFFFFF"
  hairline: "rgba(14, 26, 43, 0.12)"
  hairline-soft: "rgba(14, 26, 43, 0.08)"
  hairline-strong: "rgba(14, 26, 43, 0.20)"
  focus-halo: "#DCE7F2"
  warning: "#A38219"
  warning-text: "#7A5E10"
  warning-bg: "#F8F2DA"
  warning-border: "#E5D696"
  danger: "#9B2C2C"
  danger-text: "#7A1F1F"
  danger-bg: "#F7EAEA"
  danger-border: "#E4B9B9"
  success-text: "#1D6B41"
  success-bg: "#E2F3E9"
  success-border: "#A5D6B9"
  info-text: "#24558F"
  info-bg: "#E3EDFA"
  info-border: "#A9C5EA"
  score-1: "#2E8B57"
  score-2: "#64B896"
  score-3: "#E0A82E"
  score-4: "#DD7A3D"
  score-5: "#C8403B"
  chart-1: "#2A7FF0"
  chart-2: "#00A06A"
  chart-3: "#DC6803"
  chart-4: "#9B5DE5"
  chart-5: "#E0453C"
  chart-6: "#0E9CB8"
  chart-7: "#7A8B00"
  chart-8: "#E45C9E"
  dark-background: "#0A111C"
  dark-surface: "#131F2E"
  dark-text: "#E6EBF2"
  dark-muted: "#9BA5B5"
  dark-primary: "#6096D0"
typography:
  display:
    fontFamily: Inter
    fontSize: 32px
    fontWeight: 500
    lineHeight: 1.15
    letterSpacing: -0.02em
  headline-lg:
    fontFamily: Inter
    fontSize: 24px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: -0.01em
  headline-md:
    fontFamily: Inter
    fontSize: 19px
    fontWeight: 600
    lineHeight: 1.3
  headline-sm:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.3
  body-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.5
  label-md:
    fontFamily: Inter
    fontSize: 13px
    fontWeight: 600
    lineHeight: 1.25
  label-sm:
    fontFamily: Inter
    fontSize: 11.5px
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: 0.03em
  code:
    fontFamily: IBM Plex Mono
    fontSize: 12px
    fontWeight: 400
    lineHeight: 1.3
    letterSpacing: 0.01em
  marketing-body:
    fontFamily: Source Sans 3
    fontSize: 17px
    fontWeight: 400
    lineHeight: 1.6
rounded:
  sm: 2px
  md: 4px
  lg: 6px
  full: 999px
spacing:
  xxs: 4px
  xs: 8px
  sm: 12px
  md: 16px
  lg: 24px
  xl: 32px
  2xl: 48px
  3xl: 64px
  4xl: 96px
  gutter: 24px
  margin: 64px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: 0 14px
    height: 32px
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-primary-active:
    backgroundColor: "{colors.primary-pressed}"
  button-secondary:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.on-primary-soft}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: 0 14px
    height: 32px
  button-confirm:
    backgroundColor: "{colors.brand-soft}"
    textColor: "{colors.brand-dark}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: 0 14px
    height: 32px
  button-danger:
    backgroundColor: "{colors.danger-bg}"
    textColor: "{colors.danger-text}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: 0 14px
    height: 32px
  button-ghost:
    backgroundColor: transparent
    textColor: "{colors.ink-600}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    padding: 0 14px
    height: 32px
  button-ghost-hover:
    backgroundColor: "{colors.well}"
    textColor: "{colors.ink}"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body-md}"
    rounded: "{rounded.sm}"
    padding: 7px 10px
    height: 32px
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    typography: "{typography.body-sm}"
    rounded: "{rounded.sm}"
    padding: 4px 10px
  status-pill-active:
    backgroundColor: "{colors.success-bg}"
    textColor: "{colors.success-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 2px 8px
  status-pill-draft:
    backgroundColor: "{colors.warning-bg}"
    textColor: "{colors.warning-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 2px 8px
  status-pill-info:
    backgroundColor: "{colors.info-bg}"
    textColor: "{colors.info-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 2px 8px
  status-pill-error:
    backgroundColor: "{colors.danger-bg}"
    textColor: "{colors.danger-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
    padding: 2px 8px
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
  table-header:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.slate}"
    typography: "{typography.label-sm}"
    padding: 9px 12px
  table-row-hover:
    backgroundColor: "{colors.well}"
---

# Cadrify

## Overview

Cadrify is campaign software for British political parties: voter data, door-knocking rounds, polling day, volunteers, leaflet drops and paperwork. The look is British civic design crossed with quiet operational software. It should feel like a well-run council form or a good public-sector service, not a start-up landing page.

The canvas is white everywhere. Text is a deep navy ink, never pure black. Structure comes from 1px hairlines in translucent ink, not from tinted bands, gaps or shadows. Colour is spent on two things only: actions (civic blue) and state (forest for confirmed, amber for needs-review, crimson for destructive). Everything else is ink and white.

Pages are dense and calm. Organisers work through long lists of electors, doors and rounds, so rows are one line high, numbers sit in table cells rather than sentences, and nothing on the page explains how it works. If a page needs a paragraph to be understood, the page is wrong.

## Colors

- **Civic blue** (`#2C5A8C`): the one action colour. Primary buttons, links, focus rings, selected navigation, info pills. Hover `#1F3F66`, pressed `#163059`.
- **Forest** (`#2F5D4F`): the brand colour and confirmed state. "Contacted", "active", "paid up". Used as a soft fill (`#DBE7E2` with `#21443A` text) on confirm buttons.
- **Ink** (`#0E1A2B`): primary text and structural lines. Deep navy.
- **Slate** (`#5C6678`): secondary text, captions, table headings.
- **Subtle** (`#616B80`): the lightest text colour allowed on white (clears 4.5:1). The lighter ink steps (`#8C94A3` and below) are for fills and graphics only, never text.
- **Signal amber** (`#A38219`): warnings, drafts, needs-review, not-yet-voted. Never decorative.
- **Crimson** (`#9B2C2C`): destructive actions only. Never decorative.
- **Well** (`#F4F5F8`): a cool recessed tint for hover rows, tracks and disabled fields.
- **Hairlines**: ink at 12% (`rgba(14,26,43,0.12)`) by default, 8% for soft dividers, 20% under table headings.

Status pills pair a pale fill, a mid border and dark text from the same hue: active green `#E2F3E9` / `#1D6B41`, draft amber `#F8F2DA` / `#7A5E10`, info blue `#E3EDFA` / `#24558F`, error `#F7EAEA` / `#7A1F1F`.

**Data colours are separate from interface colours.**

- The canvass score runs from strong support to firm against: `#2E8B57`, `#64B896`, `#E0A82E`, `#DD7A3D`, `#C8403B`. No data is `#8C94A3`; knocked with no answer is `#BDC2CC`. This scale is canonical and appears on maps, charts and legends app-wide.
- Categorical chart series take slots 1 to 8 in order and never reorder: `#2A7FF0`, `#00A06A`, `#DC6803`, `#9B5DE5`, `#E0453C`, `#0E9CB8`, `#7A8B00`, `#E45C9E`. A ninth series folds into "Other". When more than two series are drawn, hue is never the only signal: add a direct label, a value or a texture.
- Party colours follow each party's own (Labour `#E4003B`, Conservative `#0087DC`, Lib Dem `#FAA61A`, Green `#02A95B`, Reform `#12B6CF`).

**Dark mode** steps up in lightness as surfaces rise: canvas `#0A111C`, cards `#131F2E`, text `#E6EBF2` (never pure white), muted `#9BA5B5`. Links and accents lift to `#6096D0`; filled buttons keep the deep `#2C5A8C` with white text.

## Typography

- **Inter** for all app UI, weights 400, 500 and 600. Body text is 14px at 1.5 line height. Small text is 13px.
- **Source Sans 3** for the public marketing site, weights 400 to 700.
- **IBM Plex Mono** only for real codes and identifiers: elector numbers, polling district codes, GSS codes, timestamps, at 12px. Never for labels, prices, bylines or decoration.

Scale: display 32px / 500, H1 24px / 600, H2 19px / 600, H3 16px / 600, body 14px, small 13px, code 12px. Display and H1 tighten slightly (-0.02em and -0.01em). Headings are one colour and one weight.

Copy is British English and sentence case everywhere, including buttons, headings and table headings.

## Layout

- 8px base unit. Steps: 4, 8, 12, 16, 24, 32, 48, 64, 96.
- 12-column grid with 24px gutters and a 64px outer margin at 1440px.
- Controls are 32px high (28px small). On a phone every typing field is 16px text so iOS does not zoom, and touch targets grow to 44px.
- In the app, regions are divided by hairlines. On the marketing site there are no full-width hairlines: sections are separated by space and pale grey wells, and hairlines stay on cards, tables and fields.
- Rows are dense: one line, no zebra striping, grey only on hover.

## Elevation & Depth

Depth is mostly flat. Hairlines do the work that shadows do elsewhere.

- Buttons sit on a faint lift: `0 1px 2px rgba(14,26,43,0.08)`; solid primary buttons add a 14% white inner top edge.
- Level 1 (cards that need it): `0 1px 0 rgba(14,26,43,0.04), 0 1px 2px rgba(14,26,43,0.06)`.
- Level 2 (dropdowns, popovers): `0 2px 4px rgba(14,26,43,0.06), 0 8px 16px rgba(14,26,43,0.06)`.
- Level 3 (dialogs): `0 12px 32px rgba(14,26,43,0.12)` over a 28% ink scrim.
- Focus is a ring, not a shadow: a 1px civic blue edge with a 3px `#DCE7F2` halo.

Shadows are always ink-tinted. Never coloured.

## Shapes

Corners are small and consistent: 2px for inputs and chips, 4px for buttons, cards and panels, 6px for large surfaces. Full rounding is kept for status pills and avatars, and little else.

Icons are Lucide line icons at a 1.5px stroke, 16 or 20px, inline SVG in `currentColor`. No icon fonts, no emoji.

## Components

- **Buttons**: 32px high, 0 14px padding, 13px semibold, 4px radius. Primary is solid civic blue with white text. Secondary is a pale blue fill (`#EEF3F9`) with dark blue text. Confirm is pale forest with dark forest text. Danger is pale crimson with dark crimson text. Ghost has no fill and greys on hover. Disabled drops to 45% opacity.
- **Inputs and selects**: white, 1px hairline border, 2px radius, 7px 10px padding, 14px text (16px on phones). The label sits above in 14px medium; required marks are crimson, "optional" is subtle grey. Focus turns the border civic blue with a pale blue halo.
- **Panels and cards**: white, 1px hairline border, 4px radius, no shadow. A panel header is 13px semibold, separated from its body by a soft hairline.
- **Tables**: white heading row in 11.5px semibold slate, sentence case, over a 20% ink hairline. Rows are one line with 12px side padding, divided by hairlines, and turn the cool well grey on hover. A selected row uses the pale info blue.
- **Chips** (filters, choices): white, hairline border, 2px radius, 4px 10px padding, 13px regular. Hover adds the well tint and a stronger border.
- **Status pills**: fully rounded, 2px 8px padding, small semibold text on the pale status fills above. Only where they carry information.
- **Maps**: a muted Positron basemap with data drawn on top in the score or state colours. The map is the background; the data is the colour.

## Do's and Don'ts

**Do**
- Keep the canvas white and draw structure with 1px hairlines.
- Spend colour only on actions and state. If something is coloured, it means something.
- Show data as data: a figure, a label or a table cell, not a sentence restating what the table already shows.
- Use sentence case everywhere, including table headings and buttons.
- Keep rows dense and one line high, with grey only on hover.
- Keep monospace for real identifiers (GSS codes, elector numbers, timestamps).
- Say what happened and what to do in errors, empty states and destructive confirmations.

**Don't**
- Don't use cream, paper, beige, stone or ivory backgrounds, or terracotta and coral accents with them.
- Don't put a coloured or italic accent phrase inside a headline.
- Don't put eyebrow or kicker labels above headings, or use tracked uppercase small text as a labelling style.
- Don't use monospace for decoration, or a serif display headline on a sans page.
- Don't use gradients, glassmorphism or coloured shadows.
- Don't explain how a figure is worked out or where data comes from on the page, and don't add keys that spell out what a highlight means.
- Don't use amber or crimson decoratively, and don't use ink lighter than `#616B80` for text.
