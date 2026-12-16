# GrowFi Design System

Source of truth for the GrowFi web application (`platform/frontend/`). Values below are extracted from `platform/frontend/src/app/globals.css`, `platform/frontend/src/app/layout.tsx`, and existing components.

## Color Palette

### Core App Tokens (`@theme inline`)
| Role | Token | Value | Usage |
| --- | --- | --- | --- |
| Primary | `--color-primary` | `#006f33` | Primary brand actions, active tab underlines, links, positive emphasis |
| Primary Container | `--color-primary-container` | `#0b8a43` | Elevated brand accents, banner titles, blockquote borders |
| Primary Fixed | `--color-primary-fixed` | `#7ffc97` | Soft mint highlights, token badges, confirmation tint (`bg-primary-fixed/30`) |
| Primary Fixed Dim | `--color-primary-fixed-dim` | `#62df7d` | Secondary mint highlight |
| On Primary | `--color-on-primary` | `#ffffff` | Text/icons on primary fills |
| On Primary Fixed Variant | `--color-on-primary-fixed-variant` | `#005320` | High-contrast green text on `primary-fixed` pills/badges |
| Secondary | `--color-secondary` | `#224e7c` | Informational/secondary accents |
| Secondary Container | `--color-secondary-container` | `#326a9f` | Secondary accent container |
| Surface | `--color-surface` | `#f4f7f2` | App page background |
| Surface Bright | `--color-surface-bright` | `#fbfcf8` | Bright container highlight |
| Surface Dim | `--color-surface-dim` | `#d9ded6` | Muted surface |
| Surface Container Lowest | `--color-surface-container-lowest` | `#ffffff` | Primary card backgrounds, form inputs |
| Surface Container Low | `--color-surface-container-low` | `#f0f4ed` | Nested form wells, token rows, sidebar nav trays |
| Surface Container | `--color-surface-container` | `#e9eee5` | Standard container fill |
| Surface Container High | `--color-surface-container-high` | `#e0e7dd` | Hover fills, skeletons |
| Surface Container Highest | `--color-surface-container-highest` | `#d6dfd1` | Token pills, MAX button chips |
| Surface Variant | `--color-surface-variant` | `#dde6da` | Neutral tinted fill |
| On Surface | `--color-on-surface` | `#141915` | Primary body and heading text |
| On Surface Variant | `--color-on-surface-variant` | `#465244` | Secondary text, labels, metadata |
| Outline | `--color-outline` | `#667260` | Strong borders and dividers |
| Outline Variant | `--color-outline-variant` | `#bdcab8` | Subtle card/input borders (typically `/15` to `/45` opacity) |
| Inverse Surface | `--color-inverse-surface` | `#202820` | Dark surfaces |
| Inverse On Surface | `--color-inverse-on-surface` | `#eff1f3` | Text on dark surfaces |
| Error | `--color-error` | `#ba1a1a` | Error text and destructive states |

### Semantic Status Surfaces
- **Success / Confirmation**: `bg-primary-fixed/30 border border-primary/30 text-primary` (inline banners) and `bg-emerald-50/95 border-emerald-200 text-emerald-900` (toasts).
- **Warning / Caution**: `bg-amber-50 border border-amber-200 text-amber-900` (body `text-amber-800`, icon `text-amber-600`).
- **Error**: `bg-red-50 border border-red-200 text-error` (inline banners) and `bg-rose-50/95 border-rose-200 text-rose-900` (toasts).
- **Pending / Info**: `bg-sky-50/95 border-sky-200 text-sky-900` (pending toasts) and `bg-white/95 border-slate-200 text-slate-900` (info toasts).

### Landing Palette (`@theme`, scoped to `.landing-root`)
- `--color-ink: #000000`
- `--color-muted: #4a4a4a`
- `--color-line: #e5e5e5`
- `--color-brand-deep: #006b2c`
- `--color-brand: #00873a`
- `--color-brand-mint: #7ffc97`

### Gradients
- `.regen-gradient`: `linear-gradient(135deg, #006b2c 0%, #00873a 100%)` — used on primary wallet/on-chain action buttons.

## Typography

Loaded via `next/font/google` in `platform/frontend/src/app/layout.tsx`:
- **Primary app font (`--font-sans`)**: `Plus Jakarta Sans` (weights `400, 500, 600, 700, 800`, `--font-jakarta`), falling back to `Inter` (`--font-inter`), `ui-sans-serif`, `system-ui`, `sans-serif`.
- **Landing display font (`--font-header` / `--font-display`)**: `Be Vietnam Pro` (weight `700`, `--font-be-vietnam-pro`), letter-spacing `-0.04em`.

### Scale & Hierarchy (App)
- **Panel headings**: `text-2xl font-bold tracking-tight text-on-surface`
- **Card / Section titles**: `text-sm font-semibold text-on-surface` or `text-base font-bold`
- **Numeric amount inputs**: `text-3xl font-bold text-on-surface`
- **Body & helper copy**: `text-sm text-on-surface-variant` (compact hints: `text-xs`)
- **Micro field labels / section eyebrows**: `text-xs font-semibold uppercase tracking-wider text-on-surface-variant` (or `text-[11px] font-bold uppercase tracking-wider`)
- **Selection highlight**: `rgba(0, 111, 51, 0.18)` with `var(--color-on-surface)` text.

## Layout, Spacing & Radii

- **Page max width**: `max-w-7xl mx-auto px-4 md:px-8 lg:px-16`
- **Campaign detail split**: `flex-col lg:flex-row gap-8 md:gap-12 items-start` with `lg:w-[65%]` main column and `lg:w-[35%]` sticky aside (`top-40`); full width on `manage` tab (`lg:grid-cols-[220px_minmax(0,1fr)]`).
- **Sticky chrome**: Header + sticky campaign tab bar (`sticky top-20 z-40 bg-surface/82 backdrop-blur-xl border-b border-outline-variant/15`).
- **Radii**:
  - Top-level cards: `rounded-2xl` (`1rem`) or `rounded-[1.35rem]`
  - Inner wells / banners / full-width form buttons: `rounded-xl` (`0.75rem`)
  - Pill CTAs, chips, wallet controls, lifecycle buttons: `rounded-full`
  - Compact alerts / links: `rounded-lg` (`0.5rem`)

## Surfaces & Elevation

- `.app-card`: white-to-off-white vertical gradient (`rgba(255,255,255,0.94)` to `rgba(250,252,248,0.9)`), `1px` translucent `outline-variant` border, subtle top inner highlight, soft botanical shadow (`0 24px 70px -46px rgba(14, 35, 17, 0.42)`).
- `.app-card-soft`: lighter nested card variant (`0 18px 48px -38px rgba(14, 35, 17, 0.38)`).
- `.glass-section` / `.glass-card` (landing): translucent white with `backdrop-filter: blur(18px–28px) saturate(1.1–1.2)`.

## Component Conventions

### Buttons & Interactive Controls
- **Primary on-chain CTA**: `.regen-gradient text-white font-semibold` (or `font-bold`), `h-11`–`h-14`, `rounded-full` (inline banners/lifecycle) or `rounded-xl` (full-width forms), `hover:opacity-90`, `disabled:opacity-50 disabled:cursor-not-allowed`, inline `<Spinner />` during signature (`sig`) and confirmation (`chain`) phases.
- **Secondary / neutral pill**: `bg-white/88 border border-outline-variant/35 text-on-surface rounded-full` or `bg-on-surface text-white rounded-full` for save/manage actions.
- **Destructive / danger**: red outline or solid error style matching `text-error` / `border-red-200`.
- **Tactile press**: `.app-control` applies `220ms cubic-bezier(0.16, 1, 0.3, 1)` transitions and `translateY(1px) scale(0.99)` on `:active`.

### Transaction Feedback Pattern
Every on-chain action panel must combine:
1. **Button phase state**: disabled while in flight, showing `<Spinner />` and phase-specific label (wallet signature vs on-chain confirmation).
2. **Inline feedback banner inside the panel/banner**:
   - **Confirmed**: `bg-primary-fixed/30 border border-primary/30 text-on-primary-fixed-variant` (or `text-primary`) with a concise confirmation label and an explorer link (`txUrl(hash)`) when a hash is available.
   - **Error**: `bg-red-50 border border-red-200 text-error rounded-xl p-3 text-xs break-words` with actionable text (silent on wallet user rejection).
3. **Toast notification (`useTxNotify`)**: bottom-right viewport (`fixed bottom-4 right-4 z-50 max-w-sm`) with explorer link action.
4. **Wrong-network guard**: check `useExpectedChain()` before submitting writes so users on the wrong network are prompted to switch instead of triggering silent RPC/wallet failures.

### Localization & Motion
- All user-visible UI strings must come from `next-intl` message files across all 5 locales (`en`, `it`, `es`, `fr`, `pt`).
- Respect `prefers-reduced-motion: reduce` (already enforced globally in `globals.css`).
