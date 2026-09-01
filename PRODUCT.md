# Product Context

## Product register

- Register: product
- Platform: Windows Electron desktop app backed by a responsive Next.js web UI
- Primary user: a Korean Coupang seller or operator doing focused product-sourcing work

## Purpose

Turn broad category and keyword signals into a narrow, explainable sourcing path that ends in exact marketplace products and per-SKU economics. The product should help the operator decide what to investigate next without treating a broad keyword's average price as a product margin.

## Core promise

Broad signals become a relevant branch, then verified products—not keyword-average guesses.

## Primary workflow

1. Rank registered top-level categories using keyword demand and trend evidence.
2. Drill into a selected mid-level topic, then a leaf topic and product archetype.
3. Show only the selected branch and its directly related choices on the current screen.
4. Search for real, registered marketplace products only after the branch is sufficiently narrow.
5. Compare exact supplier and marketplace offers at the SKU level, with source and confidence visible.

## Information-architecture rules

- One screen owns one decision level.
- Keep the current selection, its directly related alternatives, and the next decision together.
- Remove unrelated categories, sibling branches, and stale results from the main work surface after navigation.
- Preserve orientation with a breadcrumb and a clear back path instead of leaving prior screens expanded.
- Do not fetch or present prices while the user is still evaluating a broad topic.
- Final economics belong to a concrete SKU and matched market offers, never to an undifferentiated keyword.

## Product personality

- Precise
- Calm
- Dense enough for professional comparison
- Evidence-first rather than promotional

## Differentiating evidence

- Source-specific keyword demand and trend signals
- Real marketplace product titles, URLs, images, and prices
- Explicit source availability and failure states
- Product normalization and match confidence
- SKU-level supplier cost, landed cost, selling price, and margin

## Anti-references

- Dashboard pages that show every category, metric, recommendation, and result at once
- Repeated card grids that flatten unlike decisions into the same shape
- Decorative SaaS styling that competes with product evidence
- AI recommendations that hide their source, confidence, or missing data
- Market-price averages attached to broad category or keyword labels

## Design principles

1. Progressive disclosure: reveal detail only when the current branch earns it.
2. Relevant branch only: keep unrelated content off the active screen.
3. Clear provenance: distinguish discovery signals, provisional search evidence, and verified offers.
4. Fail visibly: name the unavailable source, affected scope, and recovery path.
5. SKU as the final unit: make the product—not the keyword—the unit of price and margin decisions.
6. Stable wayfinding: preserve the chosen path through breadcrumbs, back navigation, and URL/state restoration.

## Accessibility baseline

- WCAG 2.2 AA contrast
- Full keyboard operation with visible focus
- Status meaning that does not rely on color alone
- Minimum 44px touch targets where touch input is possible
- Reduced-motion behavior for non-essential transitions
- Usable at 200% zoom and a 320px CSS viewport without losing core actions

