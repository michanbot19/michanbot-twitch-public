/**
 * Minimal, feature-first layout styles for /admin layered on UI_BASE_STYLES.
 */
export const ADMIN_PAGE_STYLES = `
  body { padding: 0; }

  .shell {
    display: grid;
    grid-template-columns: 224px minmax(0, 1fr);
    min-height: 100vh;
  }

  /* Sidebar */
  .sidebar {
    background: var(--surface);
    border-right: 1px solid var(--border);
    padding: 20px 14px;
    display: flex;
    flex-direction: column;
    gap: 18px;
  }
  .sidebar-brand {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 8px;
  }
  .sidebar-brand-title {
    font-weight: 700;
    font-size: 1rem;
    letter-spacing: -0.01em;
  }
  .sidebar-brand-sub {
    font-size: 0.74rem;
    color: var(--muted);
  }
  .nav-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .nav-item {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px;
    border-radius: 9px;
    border: 1px solid transparent;
    background: transparent;
    color: var(--muted);
    font-size: 0.92rem;
    font-weight: 600;
    text-align: left;
    cursor: pointer;
  }
  .nav-item:hover {
    background: var(--surface-2);
    color: var(--text);
  }
  .nav-item.active {
    background: var(--accent-soft);
    border-color: var(--border-strong);
    color: var(--accent-ink);
  }
  .nav-left {
    display: inline-flex;
    align-items: center;
    gap: 9px;
    min-width: 0;
  }
  .status-dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #c3b7d4;
    flex-shrink: 0;
  }
  .status-dot.on { background: var(--ok); box-shadow: 0 0 0 3px rgba(60, 154, 118, 0.18); }
  .status-dot.warn { background: var(--warn); }
  .status-dot.err { background: var(--err); box-shadow: 0 0 0 3px rgba(200, 90, 115, 0.18); }
  .nav-group {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 8px;
  }
  .nav-group-label {
    font-size: 0.7rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    padding: 4px 12px 2px;
  }
  .nav-divider {
    height: 1px;
    background: var(--border);
    margin: 10px 8px;
  }

  /* Main content */
  .main {
    padding: 28px 32px 72px;
    max-width: 860px;
    width: 100%;
  }
  .page-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 20px;
    padding-bottom: 16px;
    border-bottom: 1px solid var(--border);
  }
  .page-header h1 { font-size: 1.4rem; }
  .page-header p { margin: 4px 0 0; font-size: 0.88rem; }

  /* Master switch */
  .master-switch-wrap {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }
  .switch-state-label {
    font-size: 0.82rem;
    font-weight: 600;
    color: var(--muted);
  }
  .toggle {
    position: relative;
    display: inline-flex;
    align-items: center;
    width: 46px;
    height: 26px;
    cursor: pointer;
    margin: 0;
  }
  .toggle input {
    opacity: 0;
    width: 0;
    height: 0;
    position: absolute;
  }
  .toggle-track {
    position: absolute;
    inset: 0;
    border-radius: 999px;
    background: #e5dcf1;
    border: 1px solid var(--border-strong);
    transition: background 0.18s, border-color 0.18s;
  }
  .toggle-thumb {
    position: absolute;
    left: 3px;
    top: 3px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: #ffffff;
    box-shadow: 0 1px 3px rgba(51, 43, 64, 0.2);
    transition: transform 0.18s, background 0.18s;
  }
  .toggle input:checked + .toggle-track {
    background: var(--accent);
    border-color: var(--accent);
  }
  .toggle input:checked + .toggle-track + .toggle-thumb {
    transform: translateX(20px);
    background: #fff;
  }
  .toggle.locked {
    cursor: not-allowed;
    opacity: 0.72;
  }
  .lock-badge {
    font-size: 0.76rem;
    color: var(--muted);
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surface-2);
  }

  /* Section cards */
  .section-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-bottom: 12px;
  }
  .section-head h2 { margin: 0; font-size: 1.02rem; }

  /* Accounts */
  .accounts-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(270px, 1fr));
    gap: 12px;
  }
  .account-card {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .account-top {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .avatar {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    object-fit: cover;
    border: 1px solid var(--border-strong);
    background: var(--pill-bg);
    flex-shrink: 0;
  }
  .avatar-fallback {
    width: 44px;
    height: 44px;
    border-radius: 50%;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-weight: 700;
    font-size: 0.95rem;
    background: var(--accent-soft);
    color: var(--accent-ink);
    border: 1px solid var(--border-strong);
    flex-shrink: 0;
  }
  .account-meta { min-width: 0; flex: 1; }
  .account-role {
    font-size: 0.74rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    color: var(--muted);
    font-weight: 600;
  }
  .account-name {
    font-weight: 600;
    font-size: 0.95rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .account-status {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8rem;
    color: var(--muted);
    margin-top: 2px;
  }
  .account-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .account-hint {
    font-size: 0.78rem;
    color: var(--muted);
    line-height: 1.4;
  }
  .eventsub-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
    font-size: 0.86rem;
    color: var(--muted);
  }
  .identity-editor {
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .grid2 {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 10px;
  }

  /* Emote list + tier section headers + emote image preview + scrollable meaning field */
  .emote-group {
    margin-top: 16px;
  }
  .emote-group:first-child {
    margin-top: 0;
  }
  .emote-group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    padding: 4px 2px 6px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--border);
  }
  .emote-group-left {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .emote-group-badge {
    margin-top: 0;
  }
  .emote-group-title {
    font-size: 0.74rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .emote-group-count {
    font-size: 0.74rem;
    font-weight: 600;
    color: var(--muted);
  }
  .emote-row {
    display: grid;
    grid-template-columns: 36px minmax(140px, 195px) 1fr auto;
    gap: 8px;
    align-items: start;
    margin: 10px 0;
  }
  .emote-meaning {
    min-height: 56px;
    height: 64px;
    max-height: 160px;
    overflow-y: auto;
    line-height: 1.4;
    resize: vertical;
    scrollbar-width: thin;
    scrollbar-color: var(--border-strong) transparent;
  }
  .emote-thumb {
    width: 36px;
    height: 36px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--pill-bg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    flex-shrink: 0;
  }
  .emote-thumb img {
    width: 28px;
    height: 28px;
    object-fit: contain;
    display: block;
  }
  .emote-thumb-empty {
    font-size: 0.72rem;
    color: var(--muted);
    opacity: 0.6;
  }
  .field-hint { font-size: 0.78rem; color: var(--muted); margin-top: 4px; }
  .field-err { font-size: 0.78rem; color: var(--err-ink); margin-top: 4px; }
  .flag-row {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 16px;
  }
  .flag-text { min-width: 0; flex: 1; }
  .flag-title { font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .flag-key { font-size: 0.74rem; font-weight: 500; color: var(--muted); padding: 1px 6px; border: 1px solid var(--border); border-radius: 6px; }
  .flag-desc { font-size: 0.86rem; margin-top: 4px; line-height: 1.45; }
  .flag-status { font-size: 0.8rem; margin-top: 6px; }
  .emote-code-label {
    font-size: 0.88rem;
    font-weight: 600;
    padding: 8px 10px;
    border-radius: 10px;
    background: var(--surface-2);
    border: 1px solid var(--border);
    color: var(--text);
    word-break: break-all;
  }
  .core-paused-banner {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .info-list {
    margin: 12px 0 0;
    padding-left: 18px;
    color: var(--muted);
    font-size: 0.88rem;
    line-height: 1.55;
  }
  .info-list li {
    margin: 4px 0;
  }
  .usage-badges { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
  .usage-badge { display: inline-block; font-size: 0.72rem; margin-top: 4px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); background: var(--pill-bg); color: var(--muted); }
  .usage-badges .usage-badge { margin-top: 0; }
  .usage-badge.ok { background: var(--ok-soft); color: var(--ok-ink); border-color: var(--ok-border); }

  /* Expandable redemption rules & Twitch channel rewards */
  .reward-group {
    margin-top: 16px;
  }
  .reward-group:first-child {
    margin-top: 0;
  }
  .reward-group-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 4px 2px 6px;
    margin-bottom: 8px;
    border-bottom: 1px solid var(--border);
  }
  .reward-group-title {
    font-size: 0.74rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }
  .reward-group-count {
    font-size: 0.74rem;
    font-weight: 600;
    color: var(--muted);
  }
  .reward-thumb {
    width: 30px;
    height: 30px;
    border-radius: 8px;
    border: 1px solid var(--border);
    background: var(--pill-bg);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    flex-shrink: 0;
  }
  .reward-thumb img {
    width: 22px;
    height: 22px;
    object-fit: contain;
    display: block;
  }
  .reward-thumb-empty {
    font-size: 0.72rem;
    color: var(--muted);
    opacity: 0.75;
  }
  .reward-cost-pill {
    display: inline-flex;
    align-items: center;
    font-size: 0.72rem;
    font-weight: 600;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--muted);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .reward-status-badge {
    display: inline-flex;
    align-items: center;
    font-size: 0.72rem;
    padding: 1px 7px;
    border-radius: 999px;
    border: 1px solid var(--border);
    background: var(--pill-bg);
    color: var(--muted);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .reward-status-badge.ok {
    background: var(--ok-soft);
    color: var(--ok-ink);
    border-color: var(--ok-border);
  }
  .reward-status-badge.warn {
    background: var(--warn-soft);
    color: var(--warn-ink);
    border-color: var(--warn-border);
  }
  .rule-card {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 12px;
    margin: 8px 0;
    overflow: hidden;
  }
  .rule-summary {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 12px 14px;
    cursor: pointer;
    user-select: none;
  }
  .rule-summary:hover {
    background: var(--pill-bg);
  }
  .rule-summary-left {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
    flex: 1;
    flex-wrap: wrap;
  }
  .rule-chevron {
    font-size: 0.85rem;
    color: var(--muted);
    width: 14px;
    text-align: center;
    flex-shrink: 0;
  }
  .rule-title-text {
    font-weight: 600;
    font-size: 0.94rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 100%;
  }
  .rule-title-text.unnamed { color: var(--muted); font-style: italic; }
  .rule-meta {
    font-size: 0.8rem;
    color: var(--muted);
    white-space: nowrap;
  }
  .rule-body {
    padding: 12px 14px 14px;
    border-top: 1px solid var(--border);
  }
  .prompt-row {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 8px;
    align-items: start;
    margin: 8px 0;
  }
  .rule-body > .prompt-row:first-child {
    margin-top: 0;
  }
  .prompt-row.weighted {
    grid-template-columns: 124px 1fr auto;
  }
  .pct-input-wrap {
    display: flex;
    align-items: center;
    background: var(--input-bg);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding-right: 10px;
  }
  .pct-input-wrap:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(111, 88, 168, 0.14); }
  .pct-input-wrap.invalid { border-color: var(--err); }
  .pct-input-wrap input {
    border: none;
    background: transparent;
    padding: 9px 6px 9px 10px;
    text-align: right;
  }
  .pct-input-wrap input:focus { outline: none; box-shadow: none; }
  .pct-suffix {
    font-size: 0.84rem;
    color: var(--muted);
    font-weight: 600;
  }
  .remaining-box {
    height: 38px;
    padding: 0 10px;
    border-radius: 10px;
    border: 1px dashed var(--border-strong);
    background: var(--surface);
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    font-size: 0.8rem;
    color: var(--muted);
    white-space: nowrap;
  }
  .remaining-box strong { color: var(--text); font-size: 0.86rem; }
  .remaining-box.invalid {
    border-color: var(--err-border);
    background: var(--err-soft);
    color: var(--err-ink);
  }
  .remaining-box.invalid strong { color: var(--err-ink); }

  .card-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
    margin-top: 14px;
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }
  .empty-state {
    text-align: center;
    padding: 24px 12px;
    border: 1px dashed var(--border-strong);
    border-radius: 12px;
    color: var(--muted);
    font-size: 0.9rem;
  }
  .raw-repair {
    margin: 10px 0;
    padding: 12px;
    border-radius: 12px;
    background: var(--err-soft);
    border: 1px solid var(--err-border);
  }
  .raw-repair textarea {
    min-height: 150px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.82rem;
  }

  /* Feature Permission / EventSub Modal */
  .modal-backdrop {
    position: fixed;
    inset: 0;
    background: rgba(51, 43, 64, 0.38);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    z-index: 100;
  }
  .modal {
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 16px;
    width: 100%;
    max-width: 500px;
    padding: 20px;
    box-shadow: 0 20px 50px -12px rgba(51, 43, 64, 0.24);
  }
  .modal-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 10px;
  }
  .modal-head h2 { margin: 0; font-size: 1.12rem; }
  .modal-step {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 12px;
    margin: 10px 0;
  }
  .modal-step-title {
    font-weight: 600;
    font-size: 0.88rem;
    margin-bottom: 4px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .modal-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }

  .banner-ok { background: var(--ok-soft); border: 1px solid var(--ok-border); color: var(--ok-ink); }

  @media (max-width: 760px) {
    .shell { grid-template-columns: 1fr; }
    .sidebar {
      border-right: none;
      border-bottom: 1px solid var(--border);
      padding: 14px;
    }
    .nav-list { flex-direction: row; align-items: center; overflow-x: auto; }
    .nav-group { flex-direction: row; margin-top: 0; }
    .nav-group-label { display: none; }
    .nav-divider { width: 1px; height: 22px; margin: 0 4px; flex-shrink: 0; }
    .nav-item { width: auto; white-space: nowrap; }
    .main { padding: 18px 14px 48px; }
    .emote-row, .prompt-row.weighted { grid-template-columns: 1fr; }
  }
`;
