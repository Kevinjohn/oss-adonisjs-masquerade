/** Default markup for the automatic masquerade bar. Ejected by `node ace masquerade:eject-bar`. */
export const DEFAULT_BAR_HTML = `<aside class="mb-bar" data-position="{{position}}" data-access="{{access}}" data-route-kind="{{routeKind}}" data-stop-url="{{stopUrl}}" role="region" aria-label="Masquerade mode active">
  <div class="mb-feedback" data-masquerade-feedback role="alert" aria-live="assertive"></div>
  <div class="mb-row">
    <div class="mb-left">
      <span class="mb-indicator" aria-hidden="true">
        <span class="mb-ping"></span>
        <span class="mb-dot"></span>
      </span>
      <span class="mb-message" title="Masquerading as {{targetLabel}}"><span class="mb-prefix">Masquerading as </span><strong class="mb-target">{{targetLabel}}</strong></span>
      <span class="mb-sep" aria-hidden="true"></span>
      <span class="mb-badge" data-access="{{access}}">{{accessLabel}}</span>
      <span class="mb-route-badge"><span>Operator<span class="mb-route-suffix"> page</span></span></span>
    </div>
    <div class="mb-right">
      <span class="mb-expiry" title="Session expires at {{expiresAt}}">
        <svg class="mb-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
        <span class="mb-visually-hidden">Expires</span>
        <time data-masquerade-countdown datetime="{{expiresAt}}">{{expiresAt}}</time>
      </span>
      <span class="mb-no-stop">No stop<span class="mb-no-stop-suffix"> route</span></span>
      <form class="mb-form" method="post" action="{{stopUrl}}" data-masquerade-stop>
        <input type="hidden" name="_csrf" value="{{csrfToken}}">
        <input type="hidden" name="_masqueradeContext" value="{{contextToken}}">
        <button class="mb-exit" type="submit">
          <svg class="mb-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
            <polyline points="16 17 21 12 16 7"></polyline>
            <line x1="21" y1="12" x2="9" y2="12"></line>
          </svg>
          <span data-masquerade-exit-label>Exit</span>
        </button>
      </form>
    </div>
  </div>
</aside>
`

/** Default styles for the automatic masquerade bar (floating ShadCN-style dock with a red glow). */
export const DEFAULT_BAR_CSS = `:host {
  all: initial;
  position: fixed !important;
  inset: auto 0 16px 0 !important;
  z-index: 2147483647 !important;
  display: flex !important;
  justify-content: center !important;
  padding: 0 12px env(safe-area-inset-bottom) !important;
  pointer-events: none !important;
  font-family: var(--sans, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  -webkit-font-smoothing: antialiased;
  color: #09090b;
}

:host([data-position="top"]) {
  inset: 16px 0 auto 0 !important;
  padding: env(safe-area-inset-top) 12px 0 !important;
}

/*
 * Some themes (such as ShadCN on Tailwind 3) store bare channels like "0 0% 100%" in --card. Such a
 * gradient or color is invalid, so the white background-color and the :host color apply instead.
 */
.mb-bar {
  --mb-bg: var(--card, #ffffff);
  --mb-border: var(--masquerade-border, rgba(220, 38, 38, 0.58));
  --mb-fg: var(--ink, var(--card-foreground, #09090b));
  --mb-fg-soft: var(--ink-2, #27272a);
  --mb-muted: var(--muted-foreground, var(--muted, #71717a));
  --mb-secondary-bg: var(--paper, #f4f4f5);
  --mb-secondary-border: var(--line-2, #e4e4e7);
  --mb-btn-bg: var(--btn, #18181b);
  --mb-btn-fg: var(--btn-fg, #fafafa);
  --mb-accent: var(--masquerade-accent, #dc2626);
  --mb-edit-bg: var(--masquerade-edit-bg, rgba(220, 38, 38, 0.1));
  --mb-edit-fg: var(--masquerade-edit-fg, #b91c1c);
  --mb-edit-border: var(--masquerade-edit-border, rgba(220, 38, 38, 0.3));
  --mb-shadow: var(
    --masquerade-glow,
    0 0 0 1px rgba(220, 38, 38, 0.25),
    0 0 24px rgba(220, 38, 38, 0.42),
    0 10px 28px -8px rgba(9, 9, 11, 0.2)
  );

  box-sizing: border-box;
  pointer-events: auto;
  width: fit-content;
  max-width: min(820px, 100%);
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 10px 8px 14px;
  background-color: #ffffff;
  background-image: linear-gradient(var(--mb-bg), var(--mb-bg));
  color: var(--mb-fg);
  border: 1px solid var(--mb-border);
  border-radius: 12px;
  box-shadow: var(--mb-shadow);
  font-family: var(--sans, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 1.4;
}

.mb-bar[data-position="top"] {
  flex-direction: column-reverse;
}

.mb-feedback {
  display: block;
  min-height: 22px;
  padding: 4px 10px;
  border-radius: 7px;
  background: var(--mb-edit-bg);
  color: var(--mb-edit-fg);
  border: 1px solid var(--mb-edit-border);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}

.mb-feedback:empty {
  display: none;
}

.mb-row {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  white-space: nowrap;
}

.mb-left {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.mb-right {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.mb-indicator {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 10px;
  height: 10px;
  flex: none;
}

.mb-ping {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  background: var(--mb-accent);
  opacity: 0.35;
  animation: mb-ping 2s cubic-bezier(0, 0, 0.2, 1) infinite;
}

.mb-dot {
  position: relative;
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  background: var(--mb-accent);
}

@keyframes mb-ping {
  75%,
  100% {
    transform: scale(2.1);
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .mb-ping {
    animation: none;
  }
}

.mb-message {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mb-prefix {
  color: var(--mb-muted);
  font-weight: 400;
}

.mb-target {
  color: var(--mb-fg);
  font-weight: 600;
  letter-spacing: -0.01em;
}

.mb-sep {
  width: 1px;
  height: 16px;
  background: var(--mb-secondary-border);
  flex: none;
}

.mb-badge,
.mb-route-badge {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 9999px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.01em;
  background: var(--mb-secondary-bg);
  color: var(--mb-fg-soft);
  border: 1px solid var(--mb-secondary-border);
  white-space: nowrap;
}

.mb-badge[data-access="edit"] {
  background: var(--mb-edit-bg);
  color: var(--mb-edit-fg);
  border-color: var(--mb-edit-border);
  font-weight: 600;
}

.mb-route-badge {
  display: none;
}

.mb-bar[data-route-kind="raw"] .mb-route-badge {
  display: inline-flex;
}

.mb-expiry {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  color: var(--mb-muted);
  white-space: nowrap;
}

.mb-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.mb-icon {
  width: 13px;
  height: 13px;
  flex: none;
}

.mb-no-stop {
  display: none;
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--mb-muted);
  white-space: nowrap;
}

.mb-bar[data-stop-url=""] .mb-no-stop {
  display: inline;
}

.mb-form {
  margin: 0;
  flex: 0 0 auto;
}

.mb-form[action=""] {
  display: none;
}

.mb-exit {
  appearance: none;
  cursor: pointer;
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 30px;
  padding: 0 11px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: var(--mb-btn-bg);
  color: var(--mb-btn-fg);
  font-family: inherit;
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  transition: opacity 0.15s ease, transform 0.1s ease;
}

.mb-exit:hover {
  opacity: 0.88;
}

.mb-exit:active {
  transform: scale(0.98);
}

.mb-exit:focus-visible {
  outline: 2px solid var(--focus, #2563eb);
  outline-offset: 2px;
}

.mb-exit:disabled {
  opacity: 0.6;
  cursor: wait;
}

@media (max-width: 780px) {
  .mb-prefix,
  .mb-sep {
    display: none;
  }
}

@media (max-width: 640px) {
  :host {
    inset: auto 0 10px 0 !important;
    padding: 0 6px env(safe-area-inset-bottom) !important;
  }

  :host([data-position="top"]) {
    inset: 10px 0 auto 0 !important;
    padding: env(safe-area-inset-top) 6px 0 !important;
  }

  .mb-bar {
    width: 100%;
    padding: 6px 8px;
    font-size: 12px;
  }

  .mb-row {
    gap: 6px;
  }

  .mb-left {
    gap: 5px;
  }

  .mb-right {
    gap: 6px;
  }

  .mb-expiry,
  .mb-route-suffix,
  .mb-no-stop-suffix {
    display: none;
  }

  .mb-message {
    max-width: none;
    min-width: 0;
  }

  .mb-badge,
  .mb-route-badge {
    height: 20px;
    padding: 0 5px;
    font-size: 10px;
  }

  .mb-no-stop {
    font-size: 10px;
  }

  .mb-exit {
    height: 28px;
    gap: 4px;
    padding: 0 8px;
    font-size: 12px;
  }

  .mb-exit .mb-icon {
    width: 12px;
    height: 12px;
  }
}
`

/**
 * Default client script for the automatic masquerade bar.
 *
 * Executed as a classic script inside an IIFE with `(root, state, host)` where `root` is the
 * shadow root (or wrapper element when `shadowDom: false`), `state` is the parsed JSON payload
 * and `host` is the `<adonisjs-masquerade-bar>` wrapper element in the document body.
 */
export const DEFAULT_BAR_JS = `const countdown = root.querySelector('[data-masquerade-countdown]');
if (countdown && state.expiresAt) {
  const expiresMs = Date.parse(state.expiresAt);
  if (!Number.isNaN(expiresMs)) {
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
      if (remaining === 0) {
        countdown.textContent = 'Expired';
        return false;
      }
      const minutes = Math.floor(remaining / 60);
      const seconds = String(remaining % 60).padStart(2, '0');
      countdown.textContent = minutes + ':' + seconds;
      return true;
    };
    if (updateCountdown()) {
      const timer = window.setInterval(() => {
        if (!host.isConnected || !updateCountdown()) {
          window.clearInterval(timer);
        }
      }, 1000);
    }
  }
}

const feedback = root.querySelector('[data-masquerade-feedback]');
const setFeedback = (message) => {
  if (feedback) {
    feedback.textContent = message;
    feedback.title = message;
  }
};

const stopEl = root.querySelector('[data-masquerade-stop]');
if (stopEl && state.stopUrl) {
  let pending = false;
  const submitStop = async (event) => {
    event.preventDefault();
    if (pending) return;
    pending = true;
    setFeedback('');
    const button = stopEl.matches('button')
      ? stopEl
      : stopEl.querySelector('button[type="submit"], button');
    const label =
      button && typeof button.querySelector === 'function'
        ? button.querySelector('[data-masquerade-exit-label]') || button
        : button;
    const originalText = label ? label.textContent : '';
    if (button) button.disabled = true;
    if (label) label.textContent = 'Exiting...';
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timeoutId = controller ? window.setTimeout(() => controller.abort(), 15000) : null;
    try {
      const headers = {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
        'X-Masquerade-Context': state.contextToken,
      };
      if (state.csrfToken) headers['X-CSRF-TOKEN'] = state.csrfToken;
      const body = new URLSearchParams({ _masqueradeContext: state.contextToken });
      if (state.csrfToken) body.set('_csrf', state.csrfToken);
      const response = await window.fetch(state.stopUrl, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'manual',
        headers,
        body: body.toString(),
        ...(controller ? { signal: controller.signal } : {}),
      });
      const navigateFreshGet = (destination) => {
        const currentUrl = new URL(window.location.href);
        const currentNoHash = currentUrl.pathname + currentUrl.search;
        if (!destination) {
          window.location.assign(currentNoHash);
          return;
        }
        try {
          const targetUrl = new URL(destination, currentUrl.href);
          const targetNoHash = targetUrl.pathname + targetUrl.search;
          if (
            targetUrl.hash !== '' &&
            targetUrl.origin === currentUrl.origin &&
            targetNoHash === currentNoHash
          ) {
            window.location.assign(currentNoHash);
            return;
          }
          window.location.assign(targetNoHash + targetUrl.hash);
        } catch {
          window.location.assign(currentNoHash);
        }
      };
      if (response.type === 'opaqueredirect') {
        navigateFreshGet(null);
        return;
      }
      if (response.ok) {
        let confirmedIdle = false;
        const type =
          response.headers && response.headers.get
            ? response.headers.get('content-type') || ''
            : '';
        const mediaType = type.split(';')[0].trim().toLowerCase();
        if (
          (mediaType === 'application/json' || mediaType.endsWith('+json')) &&
          typeof response.json === 'function'
        ) {
          try {
            const payload = await response.json();
            if (payload && payload.isMasquerading === false) confirmedIdle = true;
          } catch {
            confirmedIdle = false;
          }
        }
        if (confirmedIdle) {
          navigateFreshGet(state.redirectAfterStop || null);
          return;
        }
        setFeedback('Could not confirm exit - reload to check status.');
      } else if (response.status === 409) {
        setFeedback('Masquerade context changed - reload to refresh.');
      } else if (response.status === 429) {
        setFeedback('Too many exit attempts - wait and try again.');
      } else if (response.status === 503) {
        setFeedback('Could not confirm exit - reload to check status.');
      } else {
        setFeedback('Could not exit masquerade - try again.');
      }
    } catch (error) {
      if (error && error.name === 'AbortError') {
        setFeedback('Exit request timed out - reload to check status.');
      } else {
        setFeedback('Could not exit masquerade - try again.');
      }
    } finally {
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      pending = false;
      if (button) button.disabled = false;
      if (label) label.textContent = originalText || 'Exit';
    }
  };

  if (stopEl.tagName === 'FORM') stopEl.addEventListener('submit', submitStop);
  else stopEl.addEventListener('click', submitStop);
}
`
