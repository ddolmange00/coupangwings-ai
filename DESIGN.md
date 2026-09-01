# Kaibra Product Design Contract

## Direction

- Register: product
- Visual lane: calm Linear-like professional workspace
- Information topology: relevant master/detail only
- Commerce treatment: exact marketplace products use compact shopping-search rows
- Theme: light-first with complete dark-mode support

## Palette

| Role | Light value |
| --- | --- |
| Canvas | `#F7F9F8` |
| Surface | `#FFFFFF` |
| Ink | `#15201E` |
| Secondary text | `#596662` |
| Border | `#D9E1DE` |
| Primary | `#0F766E` |
| Primary hover | `#115E59` |
| Selected tint | `#E7F4F1` |
| Warning | `#A96300` |
| Error | `#B42318` |
| Success | `#237A57` |

Deep teal communicates the active path, selection, and focus. Warning, error, and success colors are semantic only and must include an icon or text label.

## Typography

- UI family: Korean-aware operating-system sans stack
- Raw errors and machine identifiers: Cascadia Mono / SFMono / Consolas fallback
- Fixed product-UI ramp:
  - Caption and badge: `0.75rem`
  - Compact table and supporting controls: `0.875rem`
  - Body and primary controls: `1rem`
  - Section heading: `1.125rem`
  - Page heading: `1.5rem`
- Prices and comparison numbers use tabular figures.
- User-facing explanations and recovery instructions are never caption-sized.

## Layout

- 4px spacing base; common steps are 4, 8, 12, 16, 24, and 32px.
- Related controls stay within 8–12px; feature groups use 16–24px; decision surfaces separate by 32px.
- Desktop drill-down uses a relevant master/detail split. The master contains siblings in the selected branch only; the detail owns the current next decision.
- At the root, showing all top-level categories is allowed because no branch has been selected yet.
- After selection, unrelated branches leave the main work surface.
- Use dividers and alignment before adding cards. Never nest cards.

## Navigation

- The global sidebar exposes one `소싱` destination.
- Sourcing subpages live in the local top navigation: `추천 후보`, `키워드 검색`, `변화 추세`, `카테고리 관리`.
- Breadcrumbs preserve the selected category/topic/keyword path and provide a back route.
- URL query parameters preserve selection so browser Back restores the previous decision.

## Data and state

- Broad category/topic stages show demand, trend, competition, provenance, and freshness—not price or margin.
- Exact product search starts only after a final keyword is chosen or explicitly searched.
- LLM output may normalize titles and group product types. It may not invent or extract prices when structured product fields exist.
- Price is always tied to an exact offer with source, URL, and collection time.
- Margin is always tied to a concrete supplier SKU and matched marketplace offer.
- Loading, partial, empty, and error are separate states. A failed source remains visible with its reason and recovery path.

## Surface and interaction

- Mostly flat white surfaces on a cool neutral canvas
- 1px borders; 6–8px radii for controls and selectable rows
- No gradients, glass, glow, oversized metrics, or decorative AI imagery
- Hover never substitutes for focus; selected state is distinct from keyboard focus
- Motion is limited to short state continuity and is removed or reduced under `prefers-reduced-motion`

