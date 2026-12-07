/**
 * 提交动作：重置 / 分支切换确认 / 标签 chips / 贮藏 / 发布条 / 悬停卡。
 *
 * 层叠顺序即本文件的挂载顺序（见 styles.ts 的 CSS_PARTS）：写在后面的模块
 * 覆盖前面的，同一模块内越靠后的规则越优先。要让新规则赢过某条既有规则，
 * 就写在它所在的模块之后。颜色一律走 --dsw-alias-* 变量，深浅色主题才一致。
 */
export const CSS = `
/* reset dialog: mode radios + hard-mode lost-files warning */
.gp-reset__modes{display:flex;flex-direction:column;gap:6px}
.gp-reset__mode{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer}
.gp-reset__mode--on{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2)}
.gp-reset__mode--danger.gp-reset__mode--on{border-color:var(--dsw-alias-state-error-primary)}
.gp-reset__mode .gp-check{margin-top:2px;flex:none}
.gp-reset__modetext{display:flex;flex-direction:column;gap:2px;min-width:0}
.gp-reset__modelabel{font-size:12px;color:var(--dsw-alias-label-primary)}
.gp-reset__mode--danger .gp-reset__modelabel{color:var(--dsw-alias-state-error-primary);font-weight:600}
.gp-reset__modehint{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary)}
.gp-reset__lost{border:1px solid var(--dsw-alias-state-error-primary);border-radius:8px;padding:8px 10px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent)}
.gp-reset__warn{font-size:12px;font-weight:600;color:var(--dsw-alias-state-error-primary);margin-bottom:4px}
.gp-reset__lostlist{margin:0;padding-left:16px;max-height:120px;overflow-y:auto;font-size:11px;font-family:var(--dsw-font-mono,ui-monospace,monospace);color:var(--dsw-alias-label-secondary)}
.gp-reset__lostlist li{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gp-reset__lostmore{font-family:inherit;color:var(--dsw-alias-label-tertiary);list-style:none;margin-left:-16px}
.gp-reset__ack{color:var(--dsw-alias-state-error-primary)}
.gp-reset__dirtywarn{font-size:11px;line-height:1.5;color:var(--dsw-alias-state-warn-primary,#e0982e)}

/* set-upstream dialog: one radio row per candidate remote (always shown, even
 * for a single candidate — the user confirms the config write explicitly) */
.gp-upstream__list{display:flex;flex-direction:column;gap:6px}
.gp-upstream__option{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer}
.gp-upstream__option--on{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2)}
.gp-upstream__option .gp-check{margin-top:2px;flex:none}
.gp-upstream__text{display:flex;flex-direction:column;gap:2px;min-width:0}
.gp-upstream__label{font-size:12px;color:var(--dsw-alias-label-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.gp-upstream__hint{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* branch-switch confirm: tracking note + dirty-work-tree warning + the switch mode radios */
.gp-bpick__extra{display:flex;flex-direction:column;gap:8px}
.gp-bpick__note{font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.gp-bpick__warn{font-size:11px;line-height:1.5;color:var(--dsw-alias-state-warn-primary,#e0982e)}
.gp-bpick__modes{display:flex;flex-direction:column;gap:6px}
.gp-bpick__mode{display:flex;align-items:flex-start;gap:8px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;cursor:pointer}
.gp-bpick__mode--on{border-color:var(--dsw-alias-state-business-primary);background:var(--dsw-alias-bg-layer-2)}
.gp-bpick__mode .gp-check{margin-top:2px;flex:none}
.gp-bpick__modetext{display:flex;flex-direction:column;gap:2px;min-width:0}
.gp-bpick__modelabel{font-size:12px;color:var(--dsw-alias-label-primary)}
.gp-bpick__modehint{font-size:11px;line-height:1.4;color:var(--dsw-alias-label-tertiary)}

/* commit detail action area: tag chips on their own wrapping row (shown only
 * when tags exist), action buttons on a second row below */
.gp-detail__ops{display:flex;flex-direction:column;align-items:flex-start;gap:8px;margin-bottom:10px}
.gp-detail__tags{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.gp-detail__tagname{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:180px}
.gp-detail__actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
/* Compact commit-detail ops: the touch rule lifts every .gp-btn to 36px, which
 * makes revert / reset / create-tag tall for such low-frequency actions. Keep
 * them at the compact control height (30px) instead. */
.gp-panel[data-layout="compact"] .gp-detail__actions .gp-btn{height:30px}
.gp-ref-chip--del{display:inline-flex;align-items:center;gap:4px;max-width:100%}
.gp-ref-chip__x{display:inline-flex;align-items:center;padding:0;margin-left:2px;border:none;background:none;color:inherit;cursor:pointer;opacity:.7}
.gp-ref-chip__x:hover{opacity:1;color:var(--dsw-alias-state-error-primary)}

/* stash list (changes page, below the change list) */
.gp-stash{flex:none;border-top:1px solid var(--dsw-alias-border-l2)}
.gp-stash-row{display:flex;align-items:center;gap:8px;padding:5px 10px;font-size:12px}
.gp-stash-row__info{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px}
.gp-stash-row__msg{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.gp-stash-row__meta{display:flex;gap:8px;font-size:10px;color:var(--dsw-alias-label-tertiary)}
.gp-stash-row__actions{flex:none;display:flex;align-items:center;gap:4px}

/* Commit preview: the fixed-height wrapper preserves the row's own grid and the
 * virtual window's height contract; the card itself is portalled elsewhere. */
.gp-commit-preview{display:grid;min-width:0;height:100%}
.gp-commit-row[role="button"]:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
/* Read-only row-anchored preview: no pointer interaction, so scanning the list
 * can never land the cursor on a card. Surface keeps the public preview+media
 * material (translucent menu fill, backdrop blur, radius-lg, panel elevation);
 * only the content is ours. 18/20px = the media card's 8px plus the content's
 * former 10px/12px inset, so the text sits where the public card had it.
 * Placement, width and the height cap come from preview-fit.ts (they need a
 * measurement); the card clips its body and says where the rest lives instead
 * of growing a scrollport it cannot scroll. z-index 70 keeps it over the sticky
 * toolbar (40) and under the modals (999+); the context menu suppresses it.
 * The pointer-events:none surface is guarded by the card's own capture
 * listeners, so a press inside its rectangle cannot select the row beneath. */
.gp-hovercard{position:fixed;z-index:70;box-sizing:border-box;padding:18px 20px;border:0;border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-layer-2)));backdrop-filter:var(--dsw-menu-backdrop-filter,blur(40px) saturate(150%));box-shadow:var(--dsw-elevation-panel,0 8px 24px rgba(0,0,0,.16));color:var(--dsw-alias-label-primary);font-size:12px;pointer-events:none;overflow:hidden;display:flex;flex-direction:column}
.gp-hovercard__subject{font-weight:600;color:var(--dsw-alias-label-primary);margin-bottom:4px;white-space:normal;word-break:break-word;overflow-wrap:anywhere}
.gp-hovercard__meta{display:flex;align-items:baseline;gap:8px;font-size:11px;color:var(--dsw-alias-label-tertiary);margin-bottom:8px;flex-wrap:wrap;overflow-wrap:anywhere}
.gp-hovercard__status{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--dsw-alias-label-tertiary)}
.gp-hovercard__body{flex:0 1 auto;margin:0;font-family:inherit;font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;word-break:break-word;overflow:hidden;min-height:0}
.gp-hovercard__more{flex:none;margin-top:8px;padding-top:6px;border-top:1px solid var(--dsw-alias-border-l2);font-size:11px;color:var(--dsw-alias-label-tertiary)}
`
