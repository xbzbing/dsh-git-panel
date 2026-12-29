/**
 * 骨架 / tabbar / body / 版本条 / 字号步进 / 通用按钮 / 空态 / tip 包裹。
 *
 * 层叠顺序即本文件的挂载顺序（见 styles.ts 的 CSS_PARTS）：写在后面的模块
 * 覆盖前面的，同一模块内越靠后的规则越优先。要让新规则赢过某条既有规则，
 * 就写在它所在的模块之后。颜色一律走 --dsw-alias-* 变量，深浅色主题才一致。
 */
export const CSS = `
.gp-panel{display:flex;flex-direction:column;height:100%;min-height:0;color:var(--dsw-alias-label-primary);font-size:13px;position:relative;
  /* One selection language across the three list panes (Overview commits,
   * Changes rows, Files tree): primary-tinted fill + a 3px inset left bar. */
  --gp-select-bg:color-mix(in srgb,var(--dsw-alias-state-business-primary) 16%,transparent);
  --gp-select-bar:inset 3px 0 0 var(--dsw-alias-state-business-primary);
  /* The font-step factor, so host-pixel reserves can be divided by the zoom
   * applied to this root. */
  --gp-zoom:1}
/* DSH 0.4.0-alpha.2 removed the host-side composer-overlay opt-in. A
 * conversation view now fills the available view area and reaches under the
 * sticky composer itself, while its body keeps the composer-height reserve
 * below. The padding reserve must not become an unbounded auto-height panel.
 * Do not give this root a z-index: it would create a stacking context that
 * traps the in-place fullscreen reader and diff card (z-index 1000) below the
 * host composer (z-index 9). The width handles are hidden in the conversation
 * body instead. The zoom factor divides the host-pixel composer reserve so
 * font stepping does not enlarge the panel past the host viewport. This rule
 * is scoped to the versioned conversation marker only: the sidebar still gets
 * its definite height from the base rule above. */
.gp-panel[data-gp-conversation-layout="sticky-composer"]{height:auto;flex:1 1 0;min-height:0;margin-block:1px calc(-1 * var(--dsh-composer-height,152px) / var(--gp-zoom,1));overflow:hidden}
/* The old host hid the width handles when the view opted into the composer
 * overlay. New hosts have no such opt-in; hide the handles only in the
 * conversation body that actually contains this panel so the full-bleed view
 * covers the strip without a root stacking context. */
[data-conversation-content]:has(.gp-panel[data-gp-conversation-layout="sticky-composer"]) [data-width-handle]{display:none}
.gp-panel[data-font-delta="1"]{--gp-zoom:1.08;zoom:1.08;font-size:14px}
.gp-panel[data-font-delta="-1"]{--gp-zoom:.92;zoom:.92;font-size:12px}
/* The travelling fill behind a list's active row (see row-slider.tsx): one
 * block, drawn once and moved, so a switch reads as the highlight travelling
 * instead of two rows swapping colours in a single frame. Each list supplies
 * the coordinates; the row keeps no background of its own. It sits behind the
 * rows (first child, no z-index) and scrolls with them.
 *
 * Every list uses the same shape: flush with the scroller on both sides and
 * square on the left, so the select bar is a straight vertical line. */
.gp-rowslider{position:absolute;left:0;right:0;top:0;border-radius:0 6px 6px 0;background:var(--gp-select-bg);box-shadow:var(--gp-select-bar);pointer-events:none}
.gp-rowslider--settled{transition:transform .22s cubic-bezier(.2,.7,.3,1),height .22s cubic-bezier(.2,.7,.3,1)}
.gp-rowslider--off{opacity:0}
.gp-tabbar{display:flex;align-items:center;gap:4px;padding:6px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);flex:none;flex-wrap:nowrap;min-width:0}
/* The composer floats over the view's bottom in both conversation contracts
 * (the old host overlay and the new view-owned sticky layout). Reserve its
 * height as bottom padding so the panel's own bottom rows (commit box / commit
 * comment) stay above it instead of being covered. The reserve is in host
 * pixels, so divide it by the zoom on the panel root. */
.gp-body{flex:1;min-height:0;display:flex;overflow:hidden;padding-bottom:calc((var(--dsh-composer-height,140px) + 12px) / var(--gp-zoom,1));transition:opacity .18s ease}
/* The sidebar has no composer floating over it, so the reserved height would
   be dead space at the bottom of every view. */
.gp-panel[data-gp-host="sidebar"] .gp-body{padding-bottom:0}
/* version + update-check cluster, pushed to the tab bar's trailing edge */
.gp-verbar{margin-left:auto;display:inline-flex;align-items:center;gap:8px}
.gp-verbar__tag{font-size:11px;color:var(--dsw-alias-label-tertiary);font-family:var(--dsw-font-mono,ui-monospace,monospace)}
.gp-verbar__btn{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer;white-space:nowrap}
.gp-verbar__btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
.gp-verbar__btn:disabled{opacity:.6;cursor:default}
.gp-verbar__status{font-size:11px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gp-verbar__status--ok{color:var(--dsw-alias-state-success-primary)}
.gp-verbar__status--new{color:var(--dsw-alias-state-warn-primary,var(--dsw-alias-state-business-primary))}
.gp-verbar__status--err{color:var(--dsw-alias-state-error-primary)}
.gp-verbar__link{color:var(--dsw-alias-state-business-primary);font-size:11px;text-decoration:none;white-space:nowrap}
.gp-verbar__link:hover{text-decoration:underline}
.gp-verbar__gh{color:var(--dsw-alias-label-secondary);text-decoration:none}
.gp-verbar__gh:hover{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
/* star link: hollow by default, fills to a gold star on hover */
.gp-verbar__gh--starred:hover{color:var(--dsw-alias-state-warn-primary,#e3b341)}
.gp-verbar__gh--starred:hover svg{fill:currentColor}
/* The sub-tab switcher is this plugin's own ui/segmented.tsx (grid track, pill
 * and sliding indicator). We only place the tab list in our flex bar and supply
 * the icon/label spans inside each tab's label; SegmentedTabs itself owns the
 * tablist role, the aria-selected / aria-controls / tabindex wiring, the
 * keyboard walk and the indicator's inline width formula. */
.gp-tabbar__tabs{flex:0 1 auto;min-width:0}
.gp-tab__icon{display:inline-flex;align-items:center;justify-content:center;width:15px;height:15px;flex:none}
/* The sidebar chip's leading glyph. The chip lays its own title slot out as a
   flex row with a gap, so the icon only has to refuse shrinking when the chip
   clips its title. */
.gp-sidebar-title-icon{flex:none}
.gp-tab__label{white-space:nowrap}
/* The selected label turns bold (css/controls.ts), so a label sized by its own
 * text would change width with the selection and drag the track's geometry with
 * it. A zero-height bold copy holds each label at its bold width whatever the
 * selection, so the track keeps one stable width across tab switches. */
.gp-tab__label{display:inline-flex;flex-direction:column;align-items:center}
.gp-tab__label::after{content:attr(data-label);height:0;overflow:hidden;visibility:hidden;font-weight:600;pointer-events:none;user-select:none}
/* Trailing cluster (font stepper + version bar). display:contents makes it
 * transparent to the tab-bar flex in the wide layout — font sits after the
 * tabs, version bar floats right via its own margin-left:auto — identical to a
 * flat layout. The compact layout re-materializes it as a single trailing item. */
.gp-tabbar__trailing{display:contents}
/* A repository switch dims the body; this badge names the reason so the stale
 * panes are not read as the new checkout's state. */
.gp-tabbar__switching{display:inline-flex;align-items:center;gap:6px;flex:none;font-size:12px;line-height:1;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.gp-font{margin-left:4px;display:inline-flex;align-items:center;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;overflow:hidden}
.gp-font button{border:0;border-left:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:22px;width:24px;height:24px;padding:0;cursor:pointer}
.gp-font button:first-child{border-left:0}
.gp-font button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
/* The current step is stored as aria-pressed, so the selected cell needs no
 * parallel class: it keeps the filled background even while hovered. */
.gp-font button[aria-pressed="true"]{background:var(--dsw-alias-bg-module-platform);color:var(--dsw-alias-label-primary);font-weight:600}
.gp-font button:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
/* Full-height, centred message pane for an empty / idle / error body. The padding
 * sits inside that height (border-box): as content-box it added 48px on top of
 * the parent's content box, so an empty pane scrolled its own container. */
.gp-empty{box-sizing:border-box;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;height:100%;color:var(--dsw-alias-label-tertiary);font-size:12px;padding:24px;text-align:center}
.gp-files-wrap{display:flex;flex-direction:column;width:100%;height:100%;min-height:0}
.gp-files-wrap>.gp-files{flex:1;min-height:0;height:auto}
.gp-notice{flex:none;padding:8px 14px;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-2);border-bottom:1px solid var(--dsw-alias-border-l2)}
/* A notice that carries one action (the workspace-file offer in the browser
 * layout where no Git pane exists): the text takes the free width, the action
 * pins right. A warning tone marks a configured file that cannot be used. */
/* The plain .gp-notice rule is re-declared by css/diff.ts, which sits later in
 * CSS_PARTS and would win on equal weight — the double class keeps the warning
 * tone above so the notice can carry it. */
.gp-notice.gp-notice--warn{color:var(--dsw-alias-state-warn-primary,#e0982e)}
.gp-notice__act{flex:none;padding:1px 8px;border:1px solid var(--dsw-alias-border-l2);border-radius:5px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:11px;line-height:1.6;cursor:pointer}
.gp-notice__act:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.gp-notice__act:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.gp-notice__act:disabled{opacity:.6;cursor:default}
.gp-toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:8px;padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l2);flex:none}
.gp-changes__toolbar{flex-wrap:nowrap;gap:4px;overflow-x:auto}
.gp-changes__toolbar .gp-icon-btn{flex:none}
/* Compact history toolbar: one control height across the branch pill, the
 * search input, the select triggers and the icon buttons (the touch media query
 * used to leave only .gp-btn at 36px, so the branch pill towered over its row).
 * The author / since / refresh group starts collapsed behind a chevron. */
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-btn,
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-search,
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-select-trigger{height:30px}
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-select-trigger{min-height:30px}
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-icon-btn{width:30px;height:30px}
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-btn{flex:none;max-width:55%;min-width:0;gap:5px}
.gp-btn__label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* Square 30px chevron button: the scoped selector keeps the 30px box and zero
 * padding ahead of the later, equally specific gp-btn base rule. */
.gp-toolbar .gp-toolbar__more-toggle{flex:none;width:30px;box-sizing:border-box;padding:0;justify-content:center}
.gp-toolbar__chev{display:inline-flex;transition:transform .12s ease}
.gp-toolbar__chev--up{transform:rotate(180deg)}
.gp-toolbar__more{flex:1 1 100%;display:flex;align-items:center;flex-wrap:wrap;gap:8px;min-width:0}
/* Compact secondary filters: the author / since pickers and the refresh button
 * sit as one content-sized group flushed left, 8px apart. The pickers arrive
 * wrapped by the local Menu root, which stretches when the row is a flex
 * container — a stretched picker keeps its label left-aligned and leaves the
 * rest of the box empty, so the gaps read uneven. */
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-toolbar__more>*{flex:0 0 auto}
.gp-panel[data-layout="compact"] .gp-history .gp-toolbar .gp-toolbar__more{justify-content:flex-start}
.gp-changes__toolbar .gp-icon-btn:disabled{opacity:.4;cursor:default}
.gp-changes__toolbar .gp-icon-btn:hover:disabled{background:transparent}
.gp-changes__toolbar .gp-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:-2px}
.gp-changes__toolbar .gp-icon-btn>span{display:inline-flex}
.gp-changes__refresh--busy svg{animation:gp-spin 1s linear infinite}
.gp-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;white-space:nowrap;cursor:pointer}
.gp-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.gp-btn:disabled{opacity:.5;cursor:default}
.gp-btn--primary{border-color:transparent;background:var(--dsw-alias-state-business-primary);color:#fff}
.gp-btn--primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-business-primary) 85%,#000);color:#fff}
.gp-icon-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.gp-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover)}
/* Tip shell: carries the hover handlers so a disabled child still explains
 * itself. Hit-testing must reach the wrapper — a disabled control swallows
 * pointer events in browsers — and the shell itself is a tight flex box so the
 * child's geometry (and the tip anchor) is unchanged. */
.gp-tip-wrap{display:inline-flex;align-items:center;flex:none;min-width:0}
.gp-tip-wrap>button:disabled{pointer-events:none}
`
