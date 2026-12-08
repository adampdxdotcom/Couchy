# Couchy Design System (`DESIGN.md`)

Single source of truth for Couchy's visual language so companion tools (such as **Couchy Companion**) can match Couchy's look, feel, density, and component ergonomics.

---

## 1. Tech Stack & Setup

- **Framework**: React + Tailwind CSS v4 (`@import "tailwindcss";`)
- **Theme**: Dark-first (`<html lang="en" class="dark">`)
- **Icons**: `lucide-react` (stroke icons, `w-3.5 h-3.5` in compact controls, `w-4 h-4` in standard buttons/inputs)
- **Brand Mark**: Square rounded mark (`w-6 h-6 rounded-md object-contain`) paired with `font-display font-bold tracking-tight text-lg text-zinc-100`

### Fonts (`index.html`)

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link
  href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400..700;1,9..40,400..700&family=JetBrains+Mono:wght@400;500;600&family=Plus+Jakarta+Sans:wght@500;600;700&display=swap"
  rel="stylesheet"
/>
```

### Base CSS (`src/index.css`)

```css
@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

@layer base {
  :root {
    --font-display: 'Plus Jakarta Sans', system-ui, sans-serif;
    --font-sans: 'DM Sans', system-ui, sans-serif;
    --font-mono: 'JetBrains Mono', monospace;
  }

  body {
    font-family: var(--font-sans);
    background-color: #090a0f;
    color: #f4f4f5;
  }

  h1, h2, h3, h4, .font-display {
    font-family: var(--font-display);
  }

  code, pre, .font-mono {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
  }
}

.tabular-nums {
  font-variant-numeric: tabular-nums;
}
```

### Body Classes

```html
<body class="bg-zinc-950 text-zinc-100 antialiased selection:bg-indigo-500/30 selection:text-indigo-200">
```

---

## 2. Color Palette & Surface Hierarchy

Couchy uses a flat, low-glare **Zinc** dark hierarchy with crisp `1px` borders instead of heavy drop shadows, and **Indigo** as the primary interactive accent.

| Role | Token / Hex | Usage |
|---|---|---|
| **App Canvas** | `#090a0f` / `bg-zinc-950` | Page background, top header, nested wells, inputs inside cards |
| **Primary Panel / Card** | `bg-zinc-900` (`#18181b`) | Main panels, sidebars, workspace cards, toolbar inputs on canvas |
| **Elevated / Hover Surface** | `bg-zinc-800` (`#27272a`) | Segmented active states, subtle badges, hover fills |
| **Primary Border** | `border-zinc-800` / `border-zinc-800/80` | Cards, dividers (`divide-zinc-800/80`), header bottom border |
| **Interactive Hover Border** | `hover:border-zinc-700` or `hover:border-zinc-600` | Secondary buttons, clickable cards |
| **Primary Text** | `text-zinc-100` (`#f4f4f5`) | Headings, active labels, primary values |
| **Secondary Text** | `text-zinc-300` / `text-zinc-400` | Body copy, inactive tabs, icons, subtitles |
| **Muted / Meta Text** | `text-zinc-500` | Placeholders, timestamps, secondary counters |

### Accent & Semantic Colors

| Semantic Role | Primary Fill / Border / Text | Usage |
|---|---|---|
| **Primary Accent (Indigo)** | `bg-indigo-600 hover:bg-indigo-500 text-white` · subtle: `bg-indigo-500/10 border-indigo-500/40 text-indigo-200` · focus: `focus:border-indigo-500` / `focus:border-indigo-500/60` | Primary CTAs, active nav underline (`border-indigo-500`), selected cards (`border-indigo-500 ring-1 ring-indigo-500/40`), active period/tab pills |
| **Success / Online (Emerald)** | `text-emerald-300` / `text-emerald-400` · pill: `bg-emerald-950/60 border-emerald-500/50 text-emerald-200` | Online dots, positive growth deltas, thumbs-up, published state |
| **Warning / Activity / Highlight (Amber)** | `text-amber-300` / `text-amber-400` · banner: `bg-amber-950/35 border-amber-500/25 text-amber-200` | Alerts, warnings, reactions, leaderboards, drop markers |
| **Danger / Error (Rose)** | `text-rose-300` / `text-rose-400` · button: `bg-rose-500/10 border-rose-500/30 hover:bg-rose-500/20 text-rose-200` | Destructive actions, errors, negative deltas |

---

## 3. Typography & Density

Couchy is an **information-dense studio utility**, not a marketing site:

- **Brand wordmark**: `text-lg font-display font-bold tracking-tight text-zinc-100`
- **Page / section titles**: `text-sm font-display font-semibold text-zinc-100` (or `text-base` for top-level views)
- **Panel / card headers**: `text-xs font-display font-semibold text-zinc-100`
- **Eyebrow / uppercase section labels**: `text-[11px] font-semibold uppercase tracking-wider text-zinc-400` (or `text-[10px] font-mono uppercase tracking-wider text-zinc-500`)
- **Default workspace body**: `text-xs` (`12px`) for workspaces/forms/tables, `text-sm` (`14px`) for top-level nav links and primary search inputs
- **Micro metadata & counts**: `text-[11px]` or `text-[10px] font-mono tabular-nums` (always use `font-mono tabular-nums` for numbers, counts, prices, resolutions, and ratios)

---

## 4. Layout & Chrome

### Top Navigation Header (`TopNavHeader`)
- Single-row sticky bar, full width, compact height:
  ```html
  <header class="relative z-30 flex items-center justify-between gap-3 sm:gap-6 px-3.5 sm:px-6 py-2 sm:py-2.5 bg-zinc-950 border-b border-zinc-800/80">
  ```
- **Left**: Brand logo + wordmark (`inline-flex items-center gap-2 text-lg font-display font-bold tracking-tight text-zinc-100`).
- **Center**: Horizontal text nav links with `gap-6`, `text-sm font-medium py-1 border-b-2`:
  - Active: `text-zinc-100 border-indigo-500`
  - Inactive: `text-zinc-400 border-transparent hover:text-zinc-200 hover:border-zinc-700`
- **Right**: Primary status pill or primary workspace CTA (`rounded-xl` or `rounded-lg`).

### Workspace Split Layout (Sidebar + Main)
Used for tool/studio workspaces (e.g., Civitai Workspace):
- Container: `px-5 py-5 max-w-[1440px] mx-auto text-xs`
- Two-column grid: `grid grid-cols-1 lg:grid-cols-[310px_minmax(0,1fr)] xl:grid-cols-[336px_minmax(0,1fr)] gap-5 items-start`
- Sticky left rail: `lg:sticky lg:top-4`
- Main column: `min-w-0 space-y-4`

---

## 5. Component Recipes

### Cards & Panels
- **Standard panel**: `bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-3`
- **Divided multi-section panel**: `bg-zinc-900 border border-zinc-800 rounded-xl divide-y divide-zinc-800/80`
- **Nested well inside a card**: `bg-zinc-950 border border-zinc-800 rounded-lg p-3`
- **Dropdown / Popover / Modal**: `bg-zinc-950/98 backdrop-blur-2xl border border-zinc-800 rounded-2xl shadow-2xl` (scrim: `bg-black/80 backdrop-blur-sm`)

### Buttons
All buttons use `cursor-pointer transition-colors whitespace-nowrap shrink-0 inline-flex items-center justify-center gap-1.5 disabled:opacity-50`:
- **Primary CTA**: `px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium`
- **Secondary button (on `zinc-900` card)**: `px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium`
- **Secondary button (on `zinc-950` canvas)**: `px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-xs font-medium`
- **Destructive button**: `px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/30 hover:bg-rose-500/20 text-rose-200 text-xs font-medium`
- **Icon-only button**: `p-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100`

### Segmented Controls & Sub-Tabs
- **Sub-tab bar**: `inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-900 border border-zinc-800`
  - Active tab: `px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium` (or `bg-zinc-800 text-zinc-100` for compact inline switches)
  - Inactive tab: `px-3.5 py-2 rounded-lg text-zinc-400 hover:text-zinc-200 text-xs font-medium`
- **Compact toggle switch group** (e.g., `Growth (+) | Total`, `D W M Y`):
  - Track: `inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5`
  - Active option: `px-2 py-0.5 rounded bg-zinc-800 text-zinc-100` (or `bg-indigo-600 text-white`)
  - Inactive option: `px-2 py-0.5 rounded text-zinc-400 hover:text-zinc-200`

### Inputs & Selects
- **Input inside a `zinc-900` card**: `px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500/60 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500`
- **Search input on `zinc-950` bar**: `pl-10 pr-9 py-2 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-sm text-zinc-100 placeholder:text-zinc-500`

### Image / Media Cards
- **Card container**: `rounded-lg overflow-hidden border transition-colors cursor-pointer`
  - Default: `bg-zinc-950/70 border-zinc-800 hover:border-zinc-600`
  - Selected / Approved: `bg-zinc-950 border-indigo-500 ring-1 ring-indigo-500/40`
- **Image frame**: `relative aspect-[4/5] bg-zinc-950 overflow-hidden` with `w-full h-full object-cover`
- **Bottom metadata scrim** (when overlaying stats/resolutions on photos):
  ```html
  <div class="absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
  ```
- **Card footer**: `px-2 py-1.5` with `text-xs font-medium text-zinc-100 truncate` title and `text-[10px] text-zinc-500 truncate mt-0.5` subtitle.

### Filter / Status Chips
- **Inactive**: `px-2.5 py-1 rounded-md border border-zinc-800 bg-zinc-950/60 text-zinc-500 hover:text-zinc-300 text-[11px] font-medium`
- **Active**: `px-2.5 py-1 rounded-md border border-indigo-500/40 bg-indigo-500/10 text-indigo-200 text-[11px] font-medium`
- Avoid oversized decorative pill clutter (`rounded-full` is reserved for tiny status dots and progress tracks; use `rounded-md` or `rounded-lg` for chips and badges).

---

## 6. Styling Principles & Companion App Alignment

1. **No bright glare or gradients on chrome**: Stick to flat `zinc-950` / `zinc-900` / `zinc-800` surfaces with `1px` borders. Only use subtle gradients on image readability scrims.
2. **Tabular numbers everywhere**: Apply `font-mono tabular-nums` to counts, prices (`$0.04`), dimensions (`1147×1536`), percentages, and indices (`001`, `36 of 36`).
3. **Consistent corner radii**:
   - `rounded-2xl` → Modals & floating popovers
   - `rounded-xl` → Main panels, top-level status pill, sub-tab bar
   - `rounded-lg` → Buttons, inputs, image cards, nested wells
   - `rounded-md` → Compact chips & badges
4. **Companion app accent option**:
   - **Exact twin**: Swap primary buttons, active tabs, selected cards, checkboxes, and focus rings to **Indigo** (`indigo-600` / `indigo-500`).
   - **Distinct sibling**: Keep all Zinc surfaces, borders, fonts, spacing, and radii identical to this spec, and use **Amber** (`amber-500` / `amber-400`) exclusively as the companion app's signature accent so you can tell at a glance which app tab you're in.
