export const styles = `
:host {
  all: initial;
  color-scheme: light;
  --tahrir-bg: #ffffff;
  --tahrir-panel: #f7f9f8;
  --tahrir-ink: #13201c;
  --tahrir-muted: #5d6c65;
  --tahrir-line: #d9e2de;
  --tahrir-accent: #0b7a5a;
  --tahrir-accent-strong: #075e45;
  --tahrir-accent-soft: #e7f5ef;
  --tahrir-warn: #8a5a00;
  --tahrir-warn-soft: #fff4d6;
  --tahrir-danger: #a3312b;
  --tahrir-shadow: 0 24px 80px rgba(5, 22, 16, 0.28), 0 4px 16px rgba(5, 22, 16, 0.16);
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: var(--tahrir-ink);
  font-size: 14px;
  line-height: 1.45;
}
*, *::before, *::after { box-sizing: border-box; }
button, select, textarea, input { font: inherit; }
[hidden] { display: none !important; }
.tahrir-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.tahrir-fab {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483000;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 11px 16px;
  border: 1px solid rgba(255,255,255,0.25);
  border-radius: 999px;
  background: linear-gradient(135deg, #0b7a5a, #075e45);
  color: #fff;
  font-weight: 700;
  font-size: 14px;
  letter-spacing: 0.01em;
  box-shadow: 0 10px 28px rgba(7, 69, 51, 0.32);
  cursor: pointer;
  transition: transform 120ms ease, box-shadow 120ms ease;
}
.tahrir-fab:hover { transform: translateY(-1px); box-shadow: 0 14px 34px rgba(7, 69, 51, 0.38); }
.tahrir-fab:focus-visible { outline: 3px solid #fff; outline-offset: 2px; box-shadow: 0 0 0 6px #075e45, 0 10px 28px rgba(7, 69, 51, 0.32); }
.tahrir-fab-dot { width: 8px; height: 8px; border-radius: 50%; background: #9ff0d3; box-shadow: 0 0 0 3px rgba(159, 240, 211, 0.25); }

.tahrir-overlay {
  position: fixed;
  inset: 0;
  z-index: 2147483100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.tahrir-backdrop {
  position: absolute;
  inset: 0;
  background: rgba(8, 24, 18, 0.55);
  backdrop-filter: blur(3px);
}
.tahrir-window {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(2200px, calc(100vw - 32px));
  height: min(1600px, calc(100vh - 32px));
  background: var(--tahrir-bg);
  border: 1px solid rgba(255,255,255,0.4);
  border-radius: 12px;
  box-shadow: var(--tahrir-shadow);
  overflow: hidden;
  outline: none;
}
.tahrir-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--tahrir-line);
  background: linear-gradient(180deg, #fbfdfc, #f4f8f6);
}
.tahrir-eyebrow { color: var(--tahrir-accent-strong); font-size: 12px; font-weight: 800; letter-spacing: 0.12em; text-transform: uppercase; margin-bottom: 1px; }
.tahrir-title { margin: 0; font-size: 17px; line-height: 1.25; letter-spacing: -0.01em; }
.tahrir-subtitle { margin-top: 1px; color: var(--tahrir-muted); font-size: 12px; }
.tahrir-header-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.tahrir-chapter:focus-visible, .tahrir-provider-select:focus-visible { outline: 2px solid var(--tahrir-accent-strong); outline-offset: 1px; }
.tahrir-chapter, .tahrir-provider-select { max-width: 220px; padding: 7px 10px; border: 1px solid var(--tahrir-line); border-radius: 9px; background: #fff; color: var(--tahrir-ink); }
.tahrir-account { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--tahrir-muted); }
.tahrir-account strong { color: var(--tahrir-ink); }
.tahrir-ref-chip { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border: 1px solid var(--tahrir-line); border-radius: 999px; background: #fff; color: var(--tahrir-muted); font-size: 12px; white-space: nowrap; }
.tahrir-ref-chip strong { color: var(--tahrir-ink); }
.tahrir-ref-chip.is-blocked { background: var(--tahrir-warn-soft); border-color: #efddb0; color: var(--tahrir-warn); }
.tahrir-ref-chip.is-blocked strong { color: var(--tahrir-warn); }
.tahrir-icon { width: 34px; height: 34px; padding: 0; display: inline-flex; align-items: center; justify-content: center; font-size: 22px; line-height: 1; }

.tahrir-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 11px;
  border: 1px solid var(--tahrir-line);
  border-radius: 9px;
  background: #fff;
  color: var(--tahrir-ink);
  font-size: 12.5px;
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
}
.tahrir-btn:hover { background: var(--tahrir-panel); border-color: #b9cac3; }
.tahrir-btn:focus-visible { outline: 2px solid #075e45; outline-offset: 1px; }
.tahrir-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.tahrir-btn.primary { background: var(--tahrir-accent); border-color: var(--tahrir-accent); color: white; }
.tahrir-btn.primary:hover { background: var(--tahrir-accent-strong); border-color: var(--tahrir-accent-strong); }
.tahrir-btn.warn { background: #fff8e5; border-color: #ead7a6; color: #6c4a00; }
.tahrir-btn.subtle { background: transparent; }
.tahrir-btn.danger { color: var(--tahrir-danger); }

/* Always occupies a line so typing never shifts the panes when stale state changes. */
.tahrir-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  min-height: 30px;
  padding: 4px 12px;
  background: var(--tahrir-warn-soft);
  color: var(--tahrir-warn);
  border-bottom: 1px solid #efddb0;
  font-size: 12px;
  line-height: 1.35;
}
.tahrir-banner strong { font-weight: 800; flex: 0 0 auto; }
.tahrir-mobile-tabs { display: none; }
.tahrir-banner.is-neutral {
  background: #f1f5f3;
  color: #4d5d56;
  border-bottom-color: var(--tahrir-line);
}
.tahrir-banner.is-ok {
  background: var(--tahrir-accent-soft);
  color: var(--tahrir-accent-strong);
  border-bottom-color: #c4e5d8;
}
.tahrir-banner.is-error {
  background: #fff2f0;
  color: var(--tahrir-danger);
  border-bottom-color: #efc3bf;
}

.tahrir-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.05fr);
  gap: 1px;
  flex: 1;
  min-height: 0;
  background: var(--tahrir-line);
}
.tahrir-pane { display: flex; flex-direction: column; min-width: 0; min-height: 0; background: var(--tahrir-bg); }
.tahrir-pane-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 10px;
  background: var(--tahrir-panel);
  border-bottom: 1px solid var(--tahrir-line);
  font-size: 12px;
  color: var(--tahrir-muted);
}
.tahrir-pane-head h3 { margin: 0; font-size: 12.5px; color: var(--tahrir-ink); display: flex; align-items: center; gap: 7px; }
.tahrir-pill { display: inline-block; padding: 2px 7px; border-radius: 999px; background: var(--tahrir-accent-soft); color: var(--tahrir-accent-strong); font-size: 10px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; }
.tahrir-pill.readonly { background: #eef1f4; color: #4d5863; }
.tahrir-pane-tools { display: inline-flex; align-items: center; gap: 7px; min-width: 0; }
.tahrir-pane-info { font-variant-numeric: tabular-nums; text-align: right; }

.tahrir-source-editor {
  position: relative;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  background: #fbfdfc;
}
.tahrir-editor,
.tahrir-editor-highlight {
  position: absolute;
  inset: 0;
  margin: 0;
  padding: 10px 12px 16px;
  border: 0;
  font-family: "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 13px;
  line-height: 1.55;
  tab-size: 2;
  white-space: pre;
  box-sizing: border-box;
}
.tahrir-editor-highlight {
  z-index: 0;
  overflow: hidden;
  pointer-events: none;
  background: transparent;
  color: #16241f;
}
.tahrir-editor-highlight code { font: inherit; white-space: inherit; }
.tahrir-editor {
  z-index: 1;
  width: 100%;
  height: 100%;
  min-height: 0;
  resize: none;
  outline: none;
  overflow: auto;
  background: transparent;
  color: transparent;
  -webkit-text-fill-color: transparent;
  caret-color: #16241f;
}
.tahrir-editor:focus { background: transparent; box-shadow: inset 0 0 0 2px var(--tahrir-accent-strong); }
.tahrir-editor::selection { background: rgba(185, 238, 220, 0.56); color: transparent; -webkit-text-fill-color: transparent; }
.tahrir-editor::placeholder { color: var(--tahrir-muted); -webkit-text-fill-color: var(--tahrir-muted); }

.tahrir-editor-highlight .hljs-comment { color: #52635c; font-style: italic; }
.tahrir-editor-highlight .hljs-keyword,
.tahrir-editor-highlight .hljs-selector-tag { color: #0b7a5a; font-weight: 700; }
.tahrir-editor-highlight .hljs-string,
.tahrir-editor-highlight .hljs-regexp { color: #a3541c; }
.tahrir-editor-highlight .hljs-number,
.tahrir-editor-highlight .hljs-literal { color: #7a3ea0; }
.tahrir-editor-highlight .hljs-title,
.tahrir-editor-highlight .hljs-title.function_ { color: #1e5aa8; }
.tahrir-editor-highlight .hljs-meta { color: #68736f; font-weight: 700; }
.tahrir-editor-highlight .hljs-section { color: #0b6a51; font-weight: 800; }
.tahrir-editor-highlight .hljs-strong { color: #16241f; font-weight: 800; }
.tahrir-editor-highlight .hljs-emphasis { color: #2e4e43; font-style: italic; }
.tahrir-editor-highlight .hljs-code { color: #0b6f58; background: rgba(11, 122, 90, 0.08); border-radius: 4px; padding: 0 2px; }
.tahrir-editor-highlight .hljs-link { color: #1e5aa8; text-decoration: underline; }
.tahrir-editor-highlight .hljs-addition { color: #075e45; background: rgba(11, 122, 90, 0.12); }
.tahrir-editor-highlight .hljs-deletion { color: #a3312b; background: rgba(163, 49, 43, 0.10); }
.tahrir-editor-highlight .hljs-quote { color: #68736f; }
.tahrir-editor-highlight .hljs-bullet { color: #0b7a5a; font-weight: 800; }
.tahrir-editor-highlight .hljs-attr { color: #8a5a00; }
.tahrir-editor-highlight .hljs-symbol { color: #7a3ea0; }
.tahrir-editor-highlight .hljs-table { color: #3e4e47; }
.tahrir-editor-highlight .hljs-variable,
.tahrir-editor-highlight .hljs-params { color: #16241f; }
.tahrir-editor-highlight .hljs-type { color: #0b6a51; }
.tahrir-editor-highlight .hljs-built_in { color: #1e5aa8; }
.tahrir-editor-highlight .hljs-operator { color: #68736f; }

.tahrir-preview-pane { background: #fff; }
.tahrir-preview, .tahrir-preview * { user-select: none; -webkit-user-select: none; }
.tahrir-preview a[href] { cursor: pointer; }
.tahrir-candidates { display: none !important; }
.tahrir-preview {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 8px 10px;
  background: #fff;
}
.tahrir-empty { padding: 28px 18px; text-align: center; color: var(--tahrir-muted); font-size: 13px; }
.tahrir-cell {
  position: relative;
  margin: 0 0 8px;
  border: 1px solid var(--tahrir-line);
  border-radius: 11px;
  background: #fff;
  cursor: pointer;
  transition: border-color 120ms ease, box-shadow 120ms ease, background 120ms ease;
  outline: none;
}
.tahrir-cell:hover { border-color: #075e45; box-shadow: 0 0 0 3px rgba(11, 122, 90, 0.10); background: #fcfffd; }
.tahrir-cell:focus-visible { border-color: #075e45; outline: 2px solid #075e45; outline-offset: 2px; background: #fcfffd; }
.tahrir-cell.tahrir-cell-active { border-color: var(--tahrir-accent); box-shadow: 0 0 0 3px rgba(11, 122, 90, 0.16); }
.tahrir-cell-meta {
  padding: 4px 10px;
  border-bottom: 1px dashed var(--tahrir-line);
  background: #f8faf9;
  border-radius: 10px 10px 0 0;
  color: #52635c;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
}
.tahrir-cell-body { padding: 8px 10px 4px; }
.tahrir-markdown-body > :first-child { margin-top: 0; }
.tahrir-markdown-body > :last-child { margin-bottom: 0; }
.tahrir-markdown-body h1 { font-size: 20px; margin: 4px 0 10px; }
.tahrir-markdown-body h2 { font-size: 17px; margin: 4px 0 10px; }
.tahrir-markdown-body h3 { font-size: 15px; margin: 4px 0 8px; }
.tahrir-markdown-body [data-anchor-id] { scroll-margin-top: 12px; }
.tahrir-markdown-body p { margin: 0 0 7px; }
.tahrir-markdown-body a { color: var(--tahrir-accent-strong); }
.tahrir-markdown-body blockquote { margin: 8px 0; padding: 8px 12px; border-left: 3px solid #b7d9cc; background: #f6fbf9; color: #33443d; border-radius: 0 8px 8px 0; }
.tahrir-markdown-body blockquote p:last-child { margin-bottom: 0; }
.tahrir-markdown-body code { font-family: "JetBrains Mono", Consolas, monospace; font-size: 0.9em; background: #f1f5f3; padding: 1px 4px; border-radius: 4px; }
.tahrir-markdown-body pre { background: #0f1c18; color: #e6f4ee; padding: 10px 12px; border-radius: 8px; overflow: auto; }
.tahrir-markdown-body .tahrir-math-display { display: block; margin: 0.7em 0; padding: 2px 0; overflow-x: auto; overflow-y: hidden; }
.tahrir-markdown-body .tahrir-math-inline { display: inline; }
.tahrir-markdown-body math { font-size: 1.05em; }
.tahrir-markdown-body .tahrir-math-display math { margin: 0 auto; }
.tahrir-markdown-body table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
.tahrir-markdown-body th, .tahrir-markdown-body td { border: 1px solid var(--tahrir-line); padding: 5px 7px; text-align: left; }
.tahrir-code-source { margin: 0; padding: 12px 14px; background: #0f1c18; color: #e6f4ee; overflow: auto; font-family: "JetBrains Mono", Consolas, monospace; font-size: 12px; line-height: 1.5; border-radius: 0; white-space: pre; }
.tahrir-code-not-executed { padding: 6px 14px; border-top: 1px solid var(--tahrir-line); background: #f7f9f8; color: var(--tahrir-muted); font-size: 12px; font-style: italic; }
.tahrir-cell-outputs { padding: 8px 12px 12px; display: flex; flex-direction: column; gap: 8px; background: #f8fbfa; border-top: 1px solid var(--tahrir-line); border-radius: 0 0 10px 10px; }
.tahrir-output { border: 1px solid #dfe8e4; border-radius: 8px; background: #fff; overflow: hidden; }
.tahrir-output-text { margin: 0; padding: 8px 10px; font-family: "JetBrains Mono", Consolas, monospace; font-size: 12px; white-space: pre-wrap; overflow: auto; }
.tahrir-output-error { margin: 0; padding: 8px 10px; font-family: "JetBrains Mono", Consolas, monospace; font-size: 12px; color: #8a1c16; background: #fff2f0; white-space: pre-wrap; }
.tahrir-output-html { padding: 9px 10px; overflow: auto; }
.tahrir-output-image { display: block; max-width: 100%; height: auto; padding: 6px; }
.tahrir-output-unsupported { padding: 8px 10px; color: var(--tahrir-muted); font-size: 12px; }
.tahrir-raw-cell { margin: 0; padding: 10px 12px; white-space: pre-wrap; color: var(--tahrir-muted); font-size: 12px; }

.tahrir-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px 10px;
  flex-wrap: wrap;
  padding: 6px 10px;
  border-top: 1px solid var(--tahrir-line);
  background: #fbfdfc;
}
.tahrir-status-wrap { flex: 1 1 260px; min-width: 0; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.tahrir-status { flex: 1 1 auto; min-width: 0; color: var(--tahrir-muted); font-size: 12.5px; overflow-wrap: anywhere; }
.tahrir-result { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.tahrir-result-link {
  color: var(--tahrir-accent-strong);
  font-size: 12px;
  font-weight: 800;
  text-decoration: underline;
  white-space: nowrap;
}
.tahrir-result-link:hover { color: var(--tahrir-accent); }
.tahrir-result-link:focus-visible, .tahrir-status a:focus-visible, .tahrir-local-help-card a:focus-visible { outline: 2px solid var(--tahrir-accent-strong); outline-offset: 2px; border-radius: 3px; }
.tahrir-status.error { color: var(--tahrir-danger); }
.tahrir-status.success { color: var(--tahrir-accent-strong); }
.tahrir-status a { color: var(--tahrir-accent-strong); font-weight: 700; }
.tahrir-actions { display: flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; }
.tahrir-submit-group { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-left: 4px; border-left: 1px solid var(--tahrir-line); }
.tahrir-footer-brand {
  flex: 1 0 100%;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 3px;
  border-top: 1px solid var(--tahrir-line);
  color: var(--tahrir-muted);
  font-size: 12px;
}
.tahrir-brand-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--tahrir-muted);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}
.tahrir-brand-link:hover { color: var(--tahrir-accent-strong); }
.tahrir-repo-link { text-decoration: underline; }
.tahrir-brand-link:focus-visible, .tahrir-powered-link:focus-visible { outline: 2px solid #075e45; outline-offset: 2px; }
.tahrir-powered-link { color: var(--tahrir-accent-strong); font-weight: 700; text-decoration: none; }
.tahrir-powered-link:hover { text-decoration: underline; }
.tahrir-hint { color: var(--tahrir-muted); font-size: 12px; }
.tahrir-split { position: relative; display: inline-flex; align-items: stretch; }
.tahrir-split > .tahrir-btn:first-child { border-top-right-radius: 0; border-bottom-right-radius: 0; }
.tahrir-split-arrow { border-top-left-radius: 0; border-bottom-left-radius: 0; border-left-color: rgba(255,255,255,0.28); padding-left: 9px; padding-right: 9px; min-width: 38px; }
.tahrir-pr-menu {
  position: absolute;
  right: 0;
  bottom: calc(100% + 6px);
  z-index: 30;
  min-width: 180px;
  padding: 5px;
  border: 1px solid var(--tahrir-line);
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 8px 28px rgba(5, 22, 16, 0.2);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.tahrir-pr-menu-item {
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--tahrir-ink);
  font-size: 12.5px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.tahrir-pr-menu-item:hover { background: var(--tahrir-panel); }
.tahrir-pr-menu-item:focus-visible { outline: 2px solid var(--tahrir-accent-strong); outline-offset: 1px; }
.tahrir-pr-menu-item:disabled, .tahrir-pr-menu-item[aria-disabled="true"] { opacity: 0.55; cursor: not-allowed; }
.tahrir-pr-menu-note { padding: 7px 10px; color: var(--tahrir-muted); font-size: 12px; line-height: 1.4; white-space: normal; }
.tahrir-pr-menu-divider { height: 1px; margin: 3px 4px; background: var(--tahrir-line); }
.tahrir-more-wrap { position: relative; display: inline-flex; }
.tahrir-more-menu { min-width: 150px; }

.tahrir-local-help {
  position: absolute;
  inset: 0;
  z-index: 9;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.tahrir-local-help-backdrop { position: absolute; inset: 0; background: rgba(8, 24, 18, 0.5); backdrop-filter: blur(2px); }
.tahrir-local-help-card {
  position: relative;
  width: min(680px, 100%);
  max-height: min(88vh, 760px);
  overflow: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding: 16px 18px;
  border: 1px solid rgba(255, 255, 255, 0.5);
  border-radius: 14px;
  background: var(--tahrir-bg);
  box-shadow: var(--tahrir-shadow);
  color: var(--tahrir-ink);
}
.tahrir-local-help-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.tahrir-local-help-card h3 { margin: 0; font-size: 17px; line-height: 1.25; }
.tahrir-local-help-card p { margin: 8px 0; font-size: 13px; line-height: 1.5; }
.tahrir-local-help-card ol { margin: 8px 0; padding-left: 20px; font-size: 13px; line-height: 1.5; }
.tahrir-local-help-card ul { margin: 5px 0 0; padding-left: 18px; }
.tahrir-local-help-card li { margin-bottom: 8px; }
.tahrir-local-help-card ul li { margin-bottom: 3px; }
.tahrir-local-help-card code { font-family: "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace; font-size: 12px; background: #eef4f1; padding: 1px 4px; border-radius: 4px; }
.tahrir-local-help-card pre { margin: 7px 0 2px; padding: 10px 12px; border-radius: 8px; background: #0f1c18; color: #e6f4ee; overflow: auto; }
.tahrir-local-help-card pre code { background: transparent; padding: 0; color: inherit; font-size: 12px; line-height: 1.5; white-space: pre-wrap; }
.tahrir-local-help-card a { color: var(--tahrir-accent-strong); font-weight: 600; }
.tahrir-local-help-repo { color: var(--tahrir-muted); font-size: 12px; }
.tahrir-local-help-note {
  margin: 10px 0;
  padding: 9px 11px;
  border: 1px solid #efddb0;
  border-radius: 8px;
  background: var(--tahrir-warn-soft);
  color: var(--tahrir-warn);
  font-size: 12.5px;
  line-height: 1.45;
}
.tahrir-local-help-note strong { font-weight: 800; }

.tahrir-submit-preview {
  position: absolute;
  inset: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.tahrir-submit-preview-backdrop { position: absolute; inset: 0; background: rgba(8, 24, 18, 0.5); backdrop-filter: blur(2px); }
.tahrir-submit-preview.is-busy .tahrir-submit-preview-backdrop { pointer-events: none; }
.tahrir-submit-preview-fallback-row { display: flex; justify-content: flex-start; }
.tahrir-submit-preview-card {
  position: relative;
  display: flex;
  flex-direction: column;
  width: min(760px, 100%);
  max-height: min(84vh, 760px);
  background: var(--tahrir-bg);
  border: 1px solid rgba(255,255,255,0.5);
  border-radius: 14px;
  box-shadow: var(--tahrir-shadow);
  overflow: hidden;
  outline: none;
}
.tahrir-submit-preview-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border-bottom: 1px solid var(--tahrir-line);
  background: linear-gradient(180deg, #fbfdfc, #f4f8f6);
}
.tahrir-submit-preview-title { margin: 0; font-size: 17px; line-height: 1.25; }
.tahrir-submit-preview-content { padding: 12px 14px; overflow: auto; display: flex; flex-direction: column; gap: 10px; }
.tahrir-submit-preview-meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 12px; margin: 0; font-size: 12.5px; }
.tahrir-submit-preview-meta dt { color: var(--tahrir-muted); font-weight: 600; }
.tahrir-submit-preview-meta dd { margin: 0; overflow-wrap: anywhere; font-weight: 600; }
.tahrir-submit-preview-field { display: flex; flex-direction: column; gap: 5px; }
.tahrir-submit-preview-field-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.tahrir-submit-preview-label { color: var(--tahrir-muted); font-size: 12px; font-weight: 800; letter-spacing: 0.06em; text-transform: uppercase; }
.tahrir-submit-preview-edit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--tahrir-line);
  border-radius: 7px;
  background: #fff;
  color: var(--tahrir-muted);
  font-size: 13px;
  cursor: pointer;
}
.tahrir-submit-preview-edit:hover { color: var(--tahrir-ink); background: var(--tahrir-panel); }
.tahrir-submit-preview-edit:focus-visible { outline: 2px solid #075e45; outline-offset: 1px; }
.tahrir-submit-preview-edit:disabled { opacity: 0.5; cursor: not-allowed; }
.tahrir-submit-preview-input,
.tahrir-submit-preview-textarea {
  width: 100%;
  border: 1px solid var(--tahrir-line);
  border-radius: 8px;
  background: #fff;
  color: var(--tahrir-ink);
  padding: 8px 10px;
  font-size: 13px;
  line-height: 1.45;
}
.tahrir-submit-preview-input[readonly],
.tahrir-submit-preview-textarea[readonly] { background: var(--tahrir-panel); color: #3f4f48; cursor: pointer; }
.tahrir-submit-preview-input.is-editable,
.tahrir-submit-preview-textarea.is-editable { background: #fff; }
.tahrir-submit-preview-input:focus,
.tahrir-submit-preview-textarea:focus { outline: 2px solid #075e45; outline-offset: 1px; border-color: var(--tahrir-accent); }
.tahrir-submit-preview-input:disabled,
.tahrir-submit-preview-textarea:disabled { opacity: 0.65; background: var(--tahrir-panel); }
.tahrir-submit-preview-textarea {
  min-height: 150px;
  max-height: 280px;
  resize: vertical;
  font-family: "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
}
.tahrir-submit-preview-highlight-wrap {
  position: relative;
  border: 1px solid var(--tahrir-line);
  border-radius: 8px;
  background: #fff;
  overflow: hidden;
}
.tahrir-submit-preview-highlight-wrap:focus-within {
  outline: 2px solid #075e45;
  outline-offset: 1px;
  border-color: var(--tahrir-accent);
}
.tahrir-submit-preview-highlight-wrap.is-disabled {
  opacity: 0.65;
  background: var(--tahrir-panel);
}
.tahrir-submit-preview-highlight {
  z-index: 0;
  padding: 8px 10px;
  border: 0;
  font-family: inherit;
  font-size: 13px;
  line-height: 1.45;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  overflow: hidden;
  background: transparent;
  color: var(--tahrir-ink);
}
.tahrir-submit-preview-title-highlight {
  white-space: pre;
  overflow-wrap: normal;
}
.tahrir-submit-preview-body-highlight {
  font-family: "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 12px;
  line-height: 1.5;
}
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-input,
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-textarea {
  position: relative;
  z-index: 1;
  display: block;
  width: 100%;
  margin: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: transparent;
  -webkit-text-fill-color: transparent;
  caret-color: var(--tahrir-ink);
  box-sizing: border-box;
}
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-input:focus,
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-textarea:focus {
  outline: none;
  border-color: transparent;
}
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-input:disabled,
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-textarea:disabled {
  opacity: 1;
  background: transparent;
}
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-input::selection,
.tahrir-submit-preview-highlight-wrap .tahrir-submit-preview-textarea::selection {
  background: rgba(185, 238, 220, 0.56);
  color: transparent;
  -webkit-text-fill-color: transparent;
}
.tahrir-submit-preview-diff {
  margin: 0;
  padding: 10px 12px;
  max-height: 240px;
  overflow: auto;
  border: 1px solid var(--tahrir-line);
  border-radius: 8px;
  background: #0f1c18;
  color: #e6f4ee;
  font-family: "JetBrains Mono", "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tahrir-submit-preview-validation { color: var(--tahrir-danger); font-size: 12px; font-weight: 600; }
.tahrir-submit-preview-error {
  padding: 9px 11px;
  border: 1px solid #efc3bf;
  border-radius: 8px;
  background: #fff2f0;
  color: var(--tahrir-danger);
  font-size: 12.5px;
  line-height: 1.45;
  font-weight: 600;
}
.tahrir-submit-preview-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
  padding: 10px 16px;
  border-top: 1px solid var(--tahrir-line);
  background: #fbfdfc;
}
.tahrir-submit-preview-actions .tahrir-hint { flex: 1 1 auto; }

@media (max-width: 900px) {
  .tahrir-overlay { padding: 0; }
  .tahrir-window { width: 100%; height: 100%; max-height: none; border-radius: 0; border: 0; }
  .tahrir-body { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1fr) minmax(0, 1fr); }
  .tahrir-header { padding: 10px 12px; align-items: flex-start; }
  .tahrir-title { font-size: 16px; }
  .tahrir-chapter { max-width: 150px; }
  .tahrir-pane-head { padding: 7px 10px; }
  .tahrir-footer { padding: 8px 10px; gap: 8px; }
  .tahrir-actions { justify-content: flex-start; }
  .tahrir-submit-group { border-left: 0; padding-left: 0; }
  .tahrir-btn { padding: 7px 9px; }
  .tahrir-submit-preview { padding: 10px; }
  .tahrir-submit-preview-card { max-height: 92vh; }
  .tahrir-submit-preview-meta { grid-template-columns: 1fr; gap: 2px; }
  .tahrir-submit-preview-meta dd { margin-bottom: 6px; }
}
@media (max-width: 700px) {
  .tahrir-mobile-tabs {
    display: flex;
    gap: 6px;
    padding: 6px 10px;
    border-bottom: 1px solid var(--tahrir-line);
    background: var(--tahrir-panel);
  }
  .tahrir-mobile-tab {
    flex: 1;
    min-height: 38px;
    border: 1px solid var(--tahrir-line);
    border-radius: 8px;
    background: #fff;
    color: var(--tahrir-ink);
    font: inherit;
    font-size: 13px;
    font-weight: 700;
    cursor: pointer;
  }
  .tahrir-mobile-tab.is-active { background: var(--tahrir-accent-soft); border-color: var(--tahrir-accent-strong); color: var(--tahrir-accent-strong); }
  .tahrir-mobile-tab:focus-visible { outline: 3px solid var(--tahrir-accent-strong); outline-offset: 2px; }
  .tahrir-body { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1fr); }
  .tahrir-body.is-mobile-source .tahrir-preview-pane { display: none; }
  .tahrir-body.is-mobile-preview .tahrir-source-pane { display: none; }
  .tahrir-header { padding: 8px 10px; }
  .tahrir-footer { padding: 6px 10px; gap: 6px; }
  .tahrir-footer-brand { gap: 6px; }
  .tahrir-pr-menu { left: 0; right: auto; max-width: calc(100vw - 20px); }
  .tahrir-local-help, .tahrir-submit-preview { padding: 8px; }
  .tahrir-local-help-card, .tahrir-submit-preview-card { max-height: calc(100vh - 16px); max-height: calc(100dvh - 16px); }
  .tahrir-submit-preview-content { padding: 10px; }
  .tahrir-submit-preview-head, .tahrir-submit-preview-actions { padding-left: 10px; padding-right: 10px; }
}
@media (pointer: coarse), (max-width: 700px) {
  .tahrir-btn, .tahrir-chapter, .tahrir-provider-select, .tahrir-pr-menu-item { min-height: 44px; }
  .tahrir-split-arrow, .tahrir-icon { min-width: 44px; }
  .tahrir-brand-link, .tahrir-powered-link { display: inline-flex; align-items: center; min-height: 44px; padding: 0 6px; }
  .tahrir-mobile-tab { min-height: 44px; }
  .tahrir-local-help-card, .tahrir-submit-preview-diff { scrollbar-width: thin; }
}
@media (forced-colors: active) {
  .tahrir-editor-highlight, .tahrir-submit-preview-highlight { display: none; }
  .tahrir-editor, .tahrir-submit-preview-input, .tahrir-submit-preview-textarea {
    color: CanvasText !important;
    -webkit-text-fill-color: CanvasText !important;
    background: Canvas !important;
  }
  .tahrir-source-editor, .tahrir-submit-preview-highlight-wrap, .tahrir-cell, .tahrir-btn, .tahrir-fab, .tahrir-mobile-tab, .tahrir-provider-select, .tahrir-chapter {
    border: 1px solid ButtonText;
  }
  .tahrir-editor:focus, .tahrir-submit-preview-input:focus, .tahrir-submit-preview-textarea:focus {
    outline: 2px solid Highlight;
    outline-offset: -2px;
  }
  .tahrir-cell.tahrir-cell-active, .tahrir-cell:focus-visible, .tahrir-mobile-tab.is-active {
    outline: 3px solid Highlight;
    outline-offset: 2px;
  }
  .tahrir-btn.primary { background: ButtonFace; color: ButtonText; }
  .tahrir-fab { background: ButtonFace; color: ButtonText; }
}
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }
  .tahrir-fab:hover { transform: none; }
}
`;
