/**
 * compact 与共享布局：紧凑 tabbar / 返回条 / 单栏 / 阅读器 / 抽屉 / 触摸 / 缩放。
 *
 * 层叠顺序即本文件的挂载顺序（见 styles.ts 的 CSS_PARTS）：写在后面的模块
 * 覆盖前面的，同一模块内越靠后的规则越优先。要让新规则赢过某条既有规则，
 * 就写在它所在的模块之后。颜色一律走 --dsw-alias-* 变量，深浅色主题才一致。
 */
export const CSS = `
/* ===================================================================
 * Compact (mobile / narrow-split) layout
 * The panel root carries data-layout="compact" at or below COMPACT_BP
 * (layout.ts). The three-column tabs collapse to a single column that
 * drills from a list into a detail/diff/preview with a back button; the
 * branch filter moves into a bottom sheet. All rules below hang off the
 * attribute, so the wide layout is byte-for-byte unchanged. Portaled
 * surfaces (modal, sheet) sit outside .gp-panel and are keyed off their
 * own classes / viewport media queries instead.
 * =================================================================== */

/* Tab bar: one row. Compact shows the short tab labels (Git / 变更 / 文件)
 * and drops the font stepper + version cluster entirely (the font step lives
 * on the plugin config page). The long labels are swapped for short ones in
 * Panel.tsx; nothing is clipped.
 * Keep the platform track's grey module background and sliding indicator (the
 * animation is transform on the indicator); only tighten the paddings so the
 * short labels get more of the row width. */
/* The tab switcher is this plugin's own ui/segmented.tsx, and this is its DOM
 * contract: the indicator is a DIRECT aria-hidden span child whose inline width
 * is calc((100% - 2 * var(--gp-seg-tabs-inset)) / n), with css/controls.ts
 * reading the same variable for its inset. The variable is therefore the single
 * knob for the indicator's geometry, and the rule below only tightens it from
 * 4px to 2px — which yields (100% - 4px) / n for every n (three panes, or one
 * alone when a cwd without a checkout collapses the bar to the browser), so no
 * rule has to restate the divisor or carry !important. If segmented.tsx stops
 * making the indicator a direct span or stops reading the variable, compact
 * geometry breaks silently: test/e2e/repo-switcher.mjs pins the indicator to
 * (track-4)/3, so run it after touching either side. */
.gp-panel[data-layout="compact"] .gp-tabbar__tabs{flex:1 1 auto;padding:2px;border-radius:8px;--gp-seg-tabs-inset:2px}
.gp-panel[data-layout="compact"] .gp-tabbar__tabs--single{flex:0 0 auto}
/* The switch badge keeps its dot only: the compact bar has no room for a label
 * beside the tabs (base.ts paints the full badge). */
.gp-panel[data-layout="compact"] .gp-tabbar__switching-label{display:none}
/* Slightly shorter cells + less side padding so "Overview" fits on a phone. */
.gp-panel[data-layout="compact"] .gp-tabbar__tabs>[role="tab"]{height:30px;padding:0 8px;font-size:12px}
.gp-panel[data-layout="compact"] .gp-tabbar__trailing{display:flex;flex:none;align-items:center;margin-left:auto}

/* Shared drill-in back bar (overview detail / files preview). The Changes
 * diff and Files bar reuse just the .gp-subhead__back button inline. */
.gp-subhead{display:flex;align-items:center;gap:8px;padding:7px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);flex:none}
.gp-subhead__back{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;flex:none;white-space:nowrap}
.gp-subhead__back:hover{background:var(--dsw-alias-interactive-bg-hover)}
.gp-subhead__back:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
/* Compact drill-in back buttons (返回列表 / 返回文件树 / 返回变更列表) match the
 * 30px control height of the history toolbar's branch-filter pill. */
.gp-panel[data-layout="compact"] .gp-subhead__back{height:30px}
/* The compact commit-detail header carries the change summary on the back
 * button's row: the summary drops its own hairline/padding and takes the
 * trailing edge, clipped (never wrapped) when the counts run long. */
.gp-panel[data-layout="compact"] .gp-detail__summary--inline{margin:0 0 0 auto;padding:0;border-bottom:0;min-width:0;overflow:hidden}
.gp-panel[data-layout="compact"] .gp-detail__summary--inline>span{white-space:nowrap}

/* Overview: single column, each pane fills width + height. position:relative
 * makes the root the containing block for the phone's branch drawer (see
 * css/stacked.ts); nothing else inside is absolutely positioned. */
.gp-overview--compact{flex-direction:column;position:relative}
.gp-overview--compact .gp-col{width:100%}
/* The drill pane grows; the footer status bar keeps its own height below it. */
.gp-overview--compact>.gp-col{flex:1 1 auto;min-height:0;height:auto}
/* Two-line commit rows: subject on top, hash·author·time below; the graph
 * cell stretches to the taller row so lane edges still connect. */
.gp-commit-row--compact{align-items:stretch}
.gp-commit-lines{display:flex;flex-direction:column;justify-content:center;gap:2px;min-width:0}
.gp-commit-row--compact .gp-commit-subject{font-size:13px}
.gp-commit-sub{display:flex;align-items:center;gap:8px;min-width:0;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.gp-commit-row--compact .gp-commit-author{min-width:0;overflow:hidden;text-overflow:ellipsis}
.gp-commit-row--compact .gp-commit-date{flex:none}

/* Changes / Files: the single visible pane takes the full width. */
.gp-changes--compact .gp-changes__left,
.gp-changes--compact .gp-changes__right{flex:1 1 100%;min-width:0;width:100%}
.gp-files--compact .gp-files__tree-wrap,
.gp-files--compact .gp-files__preview{flex:1 1 100%;min-width:0;width:100%}
/* The commit message is the one layout that compresses the field: a phone
 * panel spends its height on the change list, and the editor already folds
 * into a one-line bar when the box is cramped (ChangesTab). Stacked keeps
 * the wide layout's height instead (see css/stacked.ts). */
.gp-panel[data-layout="compact"] .gp-commitbox__msg{min-height:48px}

/* Fullscreen reader: the tab's live preview restyled in place — nothing is
 * re-rendered, so a rendered HTML document keeps its frame and a code view
 * keeps its scroll position. The card is fixed rather than portaled (moving
 * the node would reload the frame), so it depends on no ancestor creating a
 * containing block (transform, filter, contain: paint) and on the backdrop
 * sitting below it in document order.
 *
 * Size: a floor the reader never drops below (920x680 — the size it shipped
 * with, right for a laptop), growth with the viewport (68vw / 80vh) so a big
 * screen gets a big reader instead of a small card floating in it, and a
 * ceiling (1600x1100) past which longer lines stop being readable. The outer
 * min(86vw …) / min(84vh …) arms are the small-window guards: below the floor
 * the vw/vh arm wins exactly as it did before the growth arms existed. */
.gp-files .gp-files__preview--full{position:fixed;inset:0;margin:auto;z-index:1000;width:min(86vw,1600px,max(920px,68vw));height:min(84vh,1100px,max(680px,80vh));min-width:0;max-height:100vh;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1,var(--dsw-alias-border-l2));border-radius:14px;overflow:hidden;box-shadow:0 24px 64px rgba(0,0,0,.32),0 4px 12px rgba(0,0,0,.18);animation:gp-modal-in .18s cubic-bezier(.16,1,.3,1)}
.gp-files__fs-backdrop{position:fixed;inset:0;z-index:999;background:color-mix(in srgb,var(--dsw-alias-bg-base,#000) 62%,transparent);animation:gp-fade-in .12s ease}
.gp-files__fs-screen{flex:none}


/* Image compare stacks vertically in compact: two ~195px columns are unusable
 * on a phone. The single-image before/after mode keeps its full-height row.
 * The portaled diff modal lives outside .gp-panel, so it keeps side-by-side
 * (near-fullscreen at small viewports, where two columns still fit). */
.gp-panel[data-layout="compact"] .gp-imgcmp:not(.gp-imgcmp--single){grid-template-columns:1fr;grid-template-rows:1fr 1fr}

/* Bottom sheet (compact branch/ref filter): slides up from the bottom edge,
 * portaled over the panel. Honors the home-indicator safe area. */
.gp-sheet-backdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:flex-end;background:color-mix(in srgb,var(--dsw-alias-bg-base,#000) 50%,transparent);animation:gp-fade-in .12s ease}
.gp-sheet{display:flex;flex-direction:column;width:100%;max-height:72vh;background:var(--dsw-alias-bg-layer-2);border-radius:16px 16px 0 0;box-shadow:0 -12px 40px rgba(0,0,0,.3);animation:gp-sheet-up .22s cubic-bezier(.16,1,.3,1);padding-bottom:env(safe-area-inset-bottom)}
@keyframes gp-sheet-up{from{transform:translateY(100%)}to{transform:none}}
.gp-sheet__bar{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--dsw-alias-border-l2);flex:none}
.gp-sheet__title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.gp-sheet__close{margin-left:auto;flex:none}
.gp-sheet__body{flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:6px 0}
.gp-sheet__body .gp-branch-row{padding-top:8px;padding-bottom:8px}

/* Compact edit toolbar: save / cancel match the 30px back button and icons. */
.gp-panel[data-layout="compact"] .gp-files__edit-actions .gp-btn{height:30px}
.gp-panel[data-layout="compact"] .gp-files__editor-hint{display:none}

/* Touch devices (independent of width — e.g. a tablet in landscape) get larger
 * hit targets. Change-list rows handle their own fixed-height actions. */
@media (hover:none){
  .gp-icon-btn{width:34px;height:34px}
  .gp-btn{height:36px}
  /* The diff toolbar and the dialog bar size their icon controls with a
   * two-class selector, which outranks the plain .gp-icon-btn / .gp-btn rules
   * above no matter which module comes later. Restating the touch size at that
   * specificity is what keeps those controls tappable; without it they stay at
   * the pointer-density box (28x25) on every touch device. */
  .gp-diff__toolbar .gp-icon-btn,.gp-modal__bar .gp-icon-btn{width:34px;height:34px}
  .gp-modal__bar .gp-files__fs-screen{height:36px}
  .gp-files__edit-actions .gp-btn,.gp-files__edit-notice-btn{height:36px}
  .gp-tree-row{padding-top:7px;padding-bottom:7px}
  .gp-branch-row{padding-top:8px;padding-bottom:8px}
  .gp-branch-row__switch{display:inline-block;height:26px;line-height:24px;padding:0 10px;margin-block:-4px}
}

/* Diff modal on a small viewport (it is portaled outside .gp-panel, so this is
 * keyed on the viewport, not the panel attribute): near-fullscreen, wrapping
 * toolbar. The base rule already uses vw/vh, so this only tightens the fit.
 * The tall height applies to the full-size diff modal only — small confirm
 * dialogs (.gp-modal--sm) stay content-sized, and the vertical inset leaves a
 * tappable backdrop strip above/below the diff modal. The --sm override states
 * height only: its base max-height:min(560px,86vh) already fits inside
 * viewport-48px at every phone height, and re-declaring it here would raise the
 * content cap to 100dvh-48px (~796px at 390×844). */
@media (max-width:640px){
  .gp-modal-backdrop{padding:24px 12px}
  .gp-modal{width:96vw;height:min(90dvh,calc(100dvh - 48px));border-radius:12px}
  .gp-modal--sm{height:auto}
  .gp-modal__bar{flex-wrap:wrap;row-gap:6px}
  .gp-diff--card{width:96vw;height:min(90dvh,calc(100dvh - 48px));border-radius:12px}
}

/* Image zoom: relative wrapper + native-scroll viewport (the viewport class
 * supplies background/padding) + a floating zoom bar. Centering runs through
 * margin:auto — justify-content:center would make the overflow side of an
 * oversized image unreachable. */
.gp-zoom{position:relative;display:flex;flex:1;min-width:0;min-height:0}
.gp-zoom__scroll{flex:1;min-width:0;min-height:0;overflow:auto;overscroll-behavior:contain;display:flex}
/* flex:none is load-bearing: as a flex item a replaced element's automatic
 * minimum size is its natural size, so without it flex-shrink pins the rendered
 * image at max(natural, viewport) and zooming past 100% silently does nothing. */
.gp-zoom__img{display:block;flex:none;margin:auto;max-width:100%;max-height:100%;object-fit:contain;cursor:zoom-in}
/* Zoomed content is draggable with the mouse (see ImageZoom's drag-to-pan); the
 * grab cursor replaces the zoom-in hint once a drag can actually pan. */
.gp-zoom[data-zoomed="true"] .gp-zoom__scroll,.gp-zoom[data-zoomed="true"] .gp-zoom__img{cursor:grab}
.gp-zoom[data-dragging="true"] .gp-zoom__scroll,.gp-zoom[data-dragging="true"] .gp-zoom__img{cursor:grabbing;user-select:none}
.gp-zoom__bar{position:absolute;right:10px;bottom:10px;display:flex;align-items:center;gap:2px;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);box-shadow:0 4px 14px rgba(0,0,0,.18)}
.gp-zoom__btn{display:inline-flex;align-items:center;justify-content:center;min-width:26px;height:24px;padding:0 7px;border:0;border-radius:999px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer}
.gp-zoom__btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.gp-zoom__btn--text{font-size:11px;padding:0 9px;white-space:nowrap}
.gp-zoom__btn[aria-pressed="true"]{background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 12%,transparent);color:var(--dsw-alias-state-business-primary)}
.gp-zoom__pct{min-width:50px;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;font-variant-numeric:tabular-nums}
/* Fullscreen zoom lightbox; mirrors the platform ImageLightbox contract. */
.gp-zl-backdrop{position:fixed;inset:0;z-index:1000}
.gp-zl-stage{position:absolute;inset:var(--dsh-frame-chrome-top,0px) 0 0;display:flex;align-items:center;justify-content:center;padding:40px}
.gp-zl-mask{position:absolute;inset:0;background:color-mix(in srgb,var(--dsw-alias-bg-base,#000) 62%,transparent);backdrop-filter:blur(2px);animation:gp-fade-in .12s ease}
.gp-zl-frame{position:relative;flex:1;height:100%;max-width:min(100%,1600px);min-width:0;display:flex}
/* The viewport carries .gp-zoom__scroll too, so only the img frame styling lives here. */
.gp-zl-viewport img{border-radius:var(--dsw-radius-lg);box-shadow:0 8px 40px rgba(0,0,0,.5)}
.gp-zl-close{position:absolute;top:20px;right:20px;z-index:1;display:grid;place-items:center;width:36px;height:36px;border:0.5px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);cursor:pointer}
.gp-zl-close:hover{background:var(--dsw-alias-interactive-bg-hover)}
.gp-zl-close:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:3px}
@media (prefers-reduced-motion:reduce){
  .gp-sheet,.gp-sheet-backdrop,.gp-modal,.gp-modal-backdrop,.gp-zl-mask,.gp-files__html-mask,.gp-files__fs-backdrop,.gp-files__preview--full,.gp-diff--card,.gp-diff-backdrop{animation:none;transition:none}
}

/* The Git view tab may hide the platform composer (config hideComposer).
 * The marker on <html> comes from composer-hide.ts; the panel must be mounted
 * on the conversation surface (the sidebar's panel sits outside this
 * scrollport) and only the scrollport's direct seat counts, never a composer
 * nested in a card. Blocking composers keep the seat: approval, user question
 * and plan review are the only way to answer a waiting agent.
 *
 * The space itself comes from the platform: hiding the seat makes its
 * ResizeObserver publish --dsh-composer-height:0, which collapses .gp-body's
 * bottom reserve in base.ts and the sticky root's negative bottom margin. On
 * old hosts the composer-overlay contract hides the width handles; on newer
 * hosts base.ts hides them inside the conversation body that contains this
 * panel. Do not restore them. ChatView measures the seat's top edge, so this
 * must stay scoped to a
 * mounted panel and never become a global display:none. An engine without
 * :has() drops the rule and the switch silently does nothing. */
html[data-gp-hide-composer] [data-conversation-scroll]:has([data-gp-host="conversation"]) > [data-composer-seat]:not(:has([data-approval-key],[data-plan-review-key],[data-question-key])){display:none}
`
