/** Default markup for the automatic masquerade bar. Ejected by `node ace masquerade:eject-bar`. */
export const DEFAULT_BAR_HTML = `<aside class="mb-bar" data-position="{{position}}" data-access="{{access}}" role="status" aria-live="polite">
  <div class="mb-left">
    <span class="mb-pill">MASQUERADE ACTIVE</span>
    <span class="mb-message">You are masquerading as <strong class="mb-target">{{targetLabel}}</strong></span>
    <span class="mb-badge" data-access="{{access}}">{{accessLabel}}</span>
    <span class="mb-expiry">Expires <time data-masquerade-countdown datetime="{{expiresAt}}">{{expiresAt}}</time></span>
  </div>
  <form class="mb-form" method="post" action="{{stopUrl}}" data-masquerade-stop>
    <input type="hidden" name="_csrf" value="{{csrfToken}}">
    <input type="hidden" name="_masqueradeContext" value="{{contextToken}}">
    <button class="mb-exit" type="submit">Exit masquerade</button>
  </form>
</aside>
`

/** Default styles for the automatic masquerade bar (deliberately bright red, pinned over everything). */
export const DEFAULT_BAR_CSS = `:host {
  all: initial;
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2147483647;
  display: block;
  pointer-events: auto;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}

:host([data-position="top"]) {
  top: 0;
  bottom: auto;
}

.mb-bar {
  box-sizing: border-box;
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2147483647;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: 10px 18px;
  background: #e11d1d;
  color: #ffffff;
  border-top: 4px solid #fde047;
  box-shadow: 0 -4px 20px rgba(0, 0, 0, 0.45);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 14px;
  line-height: 1.35;
}

.mb-bar[data-position="top"] {
  top: 0;
  bottom: auto;
  border-top: 0;
  border-bottom: 4px solid #fde047;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.45);
}

.mb-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.mb-pill {
  display: inline-block;
  padding: 2px 8px;
  background: #fde047;
  color: #111111;
  font-weight: 900;
  font-size: 11px;
  letter-spacing: 0.08em;
  border-radius: 3px;
  text-transform: uppercase;
}

.mb-message {
  font-weight: 600;
}

.mb-target {
  font-weight: 900;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.mb-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  background: rgba(0, 0, 0, 0.35);
  color: #ffffff;
  border: 1px solid rgba(255, 255, 255, 0.55);
}

.mb-badge[data-access="edit"] {
  background: #111111;
  color: #fde047;
  border-color: #fde047;
}

.mb-expiry {
  font-size: 12px;
  opacity: 0.95;
}

.mb-form {
  margin: 0;
}

.mb-form[action=""] {
  display: none;
}

.mb-exit {
  appearance: none;
  cursor: pointer;
  padding: 6px 14px;
  background: #ffffff;
  color: #b91c1c;
  border: 2px solid #111111;
  border-radius: 4px;
  font-weight: 900;
  font-size: 13px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.mb-exit:hover {
  background: #fde047;
  color: #111111;
}

.mb-exit:disabled {
  opacity: 0.65;
  cursor: wait;
}
`

/**
 * Default client script for the automatic masquerade bar.
 *
 * Executed inside an IIFE with `(root, state, host)` where `root` is the shadow root (or wrapper
 * element when `shadowDom: false`), `state` is the parsed JSON payload and `host` is the wrapper
 * element in the document body.
 */
export const DEFAULT_BAR_JS = `const countdown = root.querySelector('[data-masquerade-countdown]');
if (countdown && state.expiresAt) {
  const expiresMs = Date.parse(state.expiresAt);
  if (!Number.isNaN(expiresMs)) {
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
      if (remaining === 0) {
        countdown.textContent = 'EXPIRED';
        return;
      }
      const minutes = Math.floor(remaining / 60);
      const seconds = String(remaining % 60).padStart(2, '0');
      countdown.textContent = 'in ' + minutes + 'm ' + seconds + 's';
    };
    updateCountdown();
    const timer = window.setInterval(() => {
      if (!host.isConnected) {
        window.clearInterval(timer);
        return;
      }
      updateCountdown();
    }, 1000);
  }
}

const stopEl = root.querySelector('[data-masquerade-stop]');
if (stopEl && state.stopUrl) {
  const submitStop = async (event) => {
    event.preventDefault();
    const button = stopEl.matches('button') ? stopEl : stopEl.querySelector('button[type="submit"], button');
    const originalText = button ? button.textContent : '';
    if (button) {
      button.disabled = true;
      button.textContent = 'Exiting...';
    }
    try {
      const headers = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'X-Masquerade-Context': state.contextToken,
      };
      if (state.csrfToken) headers['X-CSRF-TOKEN'] = state.csrfToken;
      const response = await window.fetch(state.stopUrl, {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers,
        body: '{}',
      });
      if (response.ok || response.status === 409) {
        if (state.redirectAfterStop) window.location.assign(state.redirectAfterStop);
        else window.location.reload();
        return;
      }
    } catch {
      // Fall through to restore the button so the operator can retry.
    }
    if (button) {
      button.disabled = false;
      button.textContent = originalText || 'Exit masquerade';
    }
  };

  if (stopEl.tagName === 'FORM') stopEl.addEventListener('submit', submitStop);
  else stopEl.addEventListener('click', submitStop);
}
`
