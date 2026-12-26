/**
 * Shared Milk & Lavender pastel base styles for MiChanBot Twitch browser UIs (/setup and /admin).
 */
export const UI_BASE_STYLES = `
  :root {
    --bg: #faf7fd;
    --surface: #ffffff;
    --surface-2: #f6f2fa;
    --card: #ffffff;
    --input-bg: #ffffff;
    --pill-bg: #f1e9fa;
    --border: #e7ddf2;
    --border-strong: #d5c5e8;
    --text: #332b40;
    --muted: #6e647d;
    --accent: #6f58a8;
    --accent-hover: #5b4587;
    --accent-soft: #efe7fa;
    --accent-ink: #5b4587;
    --ok: #3c9a76;
    --ok-soft: #e6f6f0;
    --ok-border: #bce3d4;
    --ok-ink: #2b614e;
    --warn: #d48c32;
    --warn-soft: #fdf3de;
    --warn-border: #eed49f;
    --warn-ink: #805418;
    --err: #c85a73;
    --err-soft: #fcebf1;
    --err-border: #ecc2d1;
    --err-ink: #8f3b52;
    --info: #4a7fb5;
    --info-soft: #e6f1fc;
    --info-border: #c2dcf5;
    --info-ink: #355d86;
    --bot: #4a7fb5;
    --streamer: #6f58a8;
    --shadow-soft: 0 2px 12px -4px rgba(84, 61, 122, 0.08);
    --radius: 16px;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    padding: 24px 16px 72px;
    font-family: "Nunito", "Quicksand", ui-rounded, "SF Pro Rounded", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", sans-serif;
    background-color: var(--bg);
    background-image:
      radial-gradient(ellipse 75% 42% at 20% 0%, rgba(239, 231, 250, 0.85), transparent 70%),
      radial-gradient(ellipse 65% 38% at 85% 6%, rgba(230, 241, 252, 0.65), transparent 68%),
      radial-gradient(ellipse 60% 35% at 50% 100%, rgba(252, 235, 241, 0.45), transparent 70%);
    background-repeat: no-repeat;
    color: var(--text);
    line-height: 1.55;
    -webkit-font-smoothing: antialiased;
  }
  .wrap { max-width: 980px; margin: 0 auto; }
  .wrap-setup { max-width: 820px; margin: 0 auto; }
  .wrap-narrow { max-width: 520px; margin: 48px auto 0; }
  h1 { font-size: 1.55rem; margin: 0; letter-spacing: -0.015em; color: var(--text); }
  h2 { font-size: 1.12rem; margin: 0 0 8px; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; color: var(--text); }
  p { margin: 6px 0; color: var(--muted); }
  .muted { color: var(--muted); font-size: 0.88rem; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; }

  .brand-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .brand-dot {
    width: 11px;
    height: 11px;
    border-radius: 50%;
    background: var(--accent);
    box-shadow: 0 0 0 4px var(--accent-soft);
    flex-shrink: 0;
  }

  .card {
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 20px;
    margin: 14px 0;
    box-shadow: var(--shadow-soft);
  }
  .subcard {
    background: var(--surface-2);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 16px;
    margin: 12px 0;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 10px;
    border-radius: 999px;
    font-size: 0.78rem;
    font-weight: 600;
    border: 1px solid var(--border);
    background: var(--pill-bg);
    color: var(--muted);
  }
  .pill-ok { background: var(--ok-soft); color: var(--ok-ink); border-color: var(--ok-border); }
  .pill-warn { background: var(--warn-soft); color: var(--warn-ink); border-color: var(--warn-border); }
  .pill-err { background: var(--err-soft); color: var(--err-ink); border-color: var(--err-border); }
  .pill-accent { background: var(--accent-soft); color: var(--accent-ink); border-color: var(--border-strong); }
  .pill-info { background: var(--info-soft); color: var(--info-ink); border-color: var(--info-border); }
  .pill-bot { background: var(--info-soft); color: var(--info-ink); border-color: var(--info-border); }
  .pill-streamer { background: var(--accent-soft); color: var(--accent-ink); border-color: var(--border-strong); }

  label { display: block; font-size: 0.88rem; font-weight: 600; margin: 10px 0 5px; color: var(--text); }
  input[type="text"], input[type="password"], input[type="number"], select, textarea {
    width: 100%;
    padding: 9px 11px;
    border-radius: 10px;
    border: 1px solid var(--border);
    background: var(--input-bg);
    color: var(--text);
    font-size: 0.92rem;
    font-family: inherit;
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  input::placeholder, textarea::placeholder { color: #9b90ab; }
  input:focus, select:focus, textarea:focus {
    outline: none;
    border-color: var(--accent);
    box-shadow: 0 0 0 3px rgba(111, 88, 168, 0.14);
  }
  input.invalid, textarea.invalid { border-color: var(--err); }
  textarea { resize: vertical; min-height: 76px; }
  code {
    background: var(--pill-bg);
    border: 1px solid var(--border);
    color: var(--text);
    padding: 1px 6px;
    border-radius: 6px;
    font-size: 0.86em;
    word-break: break-all;
  }

  .btn-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; }
  button, a.btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    margin: 0;
    padding: 8px 14px;
    border-radius: 10px;
    border: 1px solid transparent;
    background: var(--accent);
    color: #fff;
    font-weight: 600;
    font-size: 0.88rem;
    line-height: 1.25;
    cursor: pointer;
    font-family: inherit;
    text-decoration: none;
    transition: background-color 0.15s, border-color 0.15s, color 0.15s;
  }
  button:hover, a.btn:hover { background: var(--accent-hover); }
  button:disabled { opacity: 0.48; cursor: not-allowed; }
  button.secondary, a.btn.secondary {
    background: var(--surface);
    border-color: var(--border-strong);
    color: var(--text);
  }
  button.secondary:hover, a.btn.secondary:hover { background: var(--pill-bg); }
  button.danger { background: #b84a64; }
  button.danger:hover { background: #9e3c54; }
  button.danger-ghost {
    background: transparent;
    border-color: var(--err-border);
    color: var(--err-ink);
    padding: 7px 10px;
  }
  button.danger-ghost:hover { background: var(--err-soft); }
  button.small, a.btn.small { padding: 6px 10px; font-size: 0.82rem; }

  .banner {
    border-radius: 12px;
    padding: 11px 14px;
    font-size: 0.88rem;
    margin: 10px 0;
  }
  .banner-info { background: var(--info-soft); border: 1px solid var(--info-border); color: var(--info-ink); }
  .banner-warn { background: var(--warn-soft); border: 1px solid var(--warn-border); color: var(--warn-ink); }
  .banner-err { background: var(--err-soft); border: 1px solid var(--err-border); color: var(--err-ink); }

  .msg, .status-msg { font-size: 0.88rem; min-height: 1.2em; }
  .msg { margin-top: 10px; }
  .msg-ok, .status-ok { color: var(--ok-ink); }
  .msg-err, .status-err { color: var(--err-ink); }
  .status-info { color: var(--info-ink); }
  .hidden { display: none !important; }
`;
