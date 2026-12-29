/** Information hints use the local Tooltip (ui/tooltip.tsx); only the anchor shell is
 * ours (layout for the row/head/path controls the hint hangs off). */
export const CSS = `
.gp-info-tip-anchor{display:inline-flex;flex:none;min-width:0}
.gp-info-tip-anchor>span{display:block;min-width:0;width:100%}
.gp-info-tip-anchor--grow{flex:1 1 120px;min-width:0}
.gp-info-tip-anchor--block{display:block;width:100%;min-width:0}
.gp-info-tip-anchor--grow button{width:100%}
.gp-info-tip-anchor--disabled button{pointer-events:none}
.gp-info-tip-anchor--head .gp-repolist__head{width:calc(100% - 8px)}
.gp-files__path-tip{flex:1 1 120px}
.gp-modal__path-tip{flex:1 1 auto}
.gp-diff__path-tip{flex:0 1 auto}
.gp-files__path-tip button,.gp-modal__path-tip button,.gp-diff__path-tip button{width:100%}
`
