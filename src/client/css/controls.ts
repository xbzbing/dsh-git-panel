/**
 * Controls: five groups of plugin-owned markup, in DOM order — the StateDot
 * loading ring, the segmented tabs/control, the menu surface, the tooltip
 * bubble and the markdown renderer. Every class carries the gp- prefix and every
 * colour comes from a host --dsw-alias-* / --dsw-radius-* token.
 */
export const CSS = `
.gp-state-dot{position:relative;display:inline-block;flex:none;color:var(--dsw-alias-label-tertiary)}
.gp-state-dot--ongoing{display:inline-flex;align-items:center;justify-content:center;color:var(--dsw-alias-label-tertiary)}
.gp-state-dot__svg{display:block;animation:gp-state-dot-rotate 1.5s linear infinite}
.gp-state-dot__motion{transform-origin:12px 12px}
@keyframes gp-state-dot-rotate{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.gp-state-dot__svg{animation:none}}

.gp-seg-tabs{--gp-seg-tabs-inset:4px;position:relative;display:grid;box-sizing:border-box;padding:var(--gp-seg-tabs-inset);border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-module-platform)}
.gp-seg-tabs__indicator{position:absolute;inset:var(--gp-seg-tabs-inset) auto var(--gp-seg-tabs-inset) var(--gp-seg-tabs-inset);box-sizing:border-box;border:0.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-3);transition:transform 180ms ease;pointer-events:none}
.gp-seg-tabs__tab{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:5px;height:34px;padding:0 12px;border:0;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:14px;line-height:20px;white-space:nowrap;cursor:pointer;transition:color 180ms ease}
.gp-seg-tabs__tab[aria-selected='true']{background:transparent;color:var(--dsw-alias-label-primary);font-weight:500}
@media (hover:hover){.gp-seg-tabs__tab:hover:not(:disabled){background:transparent;color:var(--dsw-alias-label-primary)}}
.gp-seg-tabs__tab:focus-visible,.gp-seg-control__tab:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
@media (prefers-reduced-motion:reduce){.gp-seg-tabs__indicator,.gp-seg-tabs__tab,.gp-seg-control__indicator,.gp-seg-control__tab{transition:none}}

.gp-seg-control{position:relative;display:inline-grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:2px;box-sizing:border-box;padding:4px;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-interactive-bg-hover)}
.gp-seg-control__indicator{position:absolute;top:4px;left:4px;width:calc((100% - 8px - 2px * (var(--gp-seg-count) - 1)) / var(--gp-seg-count));height:calc(100% - 8px);border:0;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-soft);transform:translateX(calc(var(--gp-seg-index) * (100% + 2px)));transition:transform 160ms ease;pointer-events:none}
.gp-seg-control__tab{position:relative;z-index:1;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:28px;padding:0 16px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;font-weight:500;white-space:nowrap;cursor:pointer;transition:color 120ms ease}
.gp-seg-control__tab[aria-selected='true']{color:var(--dsw-alias-label-primary)}
@media (hover:hover){.gp-seg-control__tab:hover:not(:disabled){color:var(--dsw-alias-label-primary)}}
.gp-seg-control__tab:disabled{cursor:default;opacity:.4}

.gp-menu-root{position:relative;display:inline-flex;align-items:center;min-width:0}
.gp-menu-list{position:absolute;top:calc(100% + 4px);left:0;z-index:1100;box-sizing:border-box;display:flex;flex-direction:column;min-width:120px;max-width:min(360px,calc(100vw - 16px));max-height:min(420px,calc(100vh - 16px));overflow:auto;padding:4px;border:1px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg);background:var(--dsw-specific-menu,var(--dsw-alias-bg-layer-3));box-shadow:var(--dsw-elevation-panel);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px}
.gp-menu-list[data-portal='true']{position:fixed}
.gp-menu-item{box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;min-height:30px;padding:4px 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;white-space:nowrap}
.gp-menu-item:hover:not(:disabled),.gp-menu-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}
.gp-menu-item:disabled{opacity:.45;cursor:default}
.gp-menu-item--selected{font-weight:500}
.gp-menu-item--danger{color:var(--dsw-alias-state-error-primary)}
.gp-menu-item__icon,.gp-menu-item__check{display:inline-flex;align-items:center;justify-content:center;flex:none}
.gp-menu-item__check{width:14px;height:14px;color:var(--dsw-alias-label-secondary)}
.gp-menu-item__label{flex:1;min-width:0}
.gp-menu-item__shortcut{display:inline-flex;align-items:center;gap:3px;flex:none;color:var(--dsw-alias-label-tertiary);font-size:11px}
.gp-menu-separator{height:1px;margin:4px 0;background:var(--dsw-alias-border-l2)}
.gp-menu-label{padding:4px 8px;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:16px;white-space:normal}

.gp-tooltip{display:inline-flex;align-items:center;gap:8px;position:fixed;z-index:100;width:max-content;box-sizing:border-box;max-width:min(50vw,calc(100vw - 24px));max-height:calc(100vh - 24px);overflow:auto;padding:3px 7px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-tooltip-bg);color:var(--dsw-alias-tooltip-label);font-size:13px;line-height:20px;white-space:pre-line;overflow-wrap:break-word;pointer-events:none;animation:gp-tooltip-in 150ms var(--ds-ease-in-out)}
.gp-tooltip[data-portal]{z-index:1100}
.gp-tooltip[data-side='bottom']{transform:translateX(-50%)}
.gp-tooltip[data-side='top']{transform:translate(-50%,-100%)}
.gp-tooltip__label{min-width:0}
@keyframes gp-tooltip-in{from{opacity:0}}
@media (prefers-reduced-motion:reduce){.gp-tooltip{animation:none}}

.gp-markdown{min-width:0;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.65}
.gp-markdown>:first-child{margin-top:0}
.gp-markdown h1,.gp-markdown h2,.gp-markdown h3,.gp-markdown h4,.gp-markdown h5,.gp-markdown h6{margin:24px 0 12px;font-weight:600;line-height:1.3}
.gp-markdown h1{font-size:1.8em}
.gp-markdown h2{font-size:1.5em}
.gp-markdown h3{font-size:1.25em}
.gp-markdown h4{font-size:1.1em}
.gp-markdown h5,.gp-markdown h6{font-size:1em}
.gp-markdown p{margin:12px 0}
.gp-markdown a{color:var(--dsw-alias-link);font-weight:500;text-decoration:none}
.gp-markdown a:hover{text-decoration:underline}
.gp-markdown code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em;padding:.1em .35em;border-radius:4px;background:var(--dsw-alias-bg-layer-2)}
.gp-markdown pre{position:relative;margin:12px 0;padding:12px 14px;overflow:auto;border-radius:var(--dsw-radius-md);background:var(--dsw-alias-bg-layer-2)}
.gp-markdown pre code{display:block;padding:0;background:transparent;font-size:12.5px;line-height:1.6;white-space:pre}
.gp-markdown blockquote{margin:12px 0;padding-left:12px;border-left:3px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.gp-markdown ul,.gp-markdown ol{margin:12px 0;padding-left:22px}
.gp-markdown li+li{margin-top:4px}
.gp-markdown li>p{margin:4px 0}
.gp-markdown table{display:block;max-width:100%;margin:12px 0;overflow:auto;border-collapse:collapse}
.gp-markdown th,.gp-markdown td{padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);text-align:left}
.gp-markdown th{background:var(--dsw-alias-bg-layer-2);font-weight:600}
.gp-markdown hr{margin:20px 0;border:0;border-top:1px solid var(--dsw-alias-border-l2)}
.gp-markdown img{max-width:100%;height:auto}
.gp-markdown .gp-md-footnotes{margin-top:24px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l2)}
.gp-markdown .gp-md-footnotes h2{font-size:1em}
.gp-markdown .gp-md-code{position:relative}
.gp-markdown .gp-md-code__copy{position:absolute;top:6px;right:6px;height:22px;padding:0 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:5px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;cursor:pointer;opacity:0}
.gp-markdown .gp-md-code:hover .gp-md-code__copy,.gp-markdown .gp-md-code__copy:focus-visible{opacity:1}
.gp-markdown .gp-md-code__copy:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
`
