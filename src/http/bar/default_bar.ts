/** Default markup for the automatic masquerade bar. Ejected by `node ace masquerade:eject-bar`. */
export const DEFAULT_BAR_HTML = `<aside class="mb-bar" data-position="{{position}}" data-access="{{access}}" data-route-kind="{{routeKind}}" data-stop-url="{{stopUrl}}" role="region" aria-label="Masquerade mode active">
  <div class="mb-feedback" data-masquerade-feedback role="alert" aria-live="assertive"></div>
  <div class="mb-row">
    <div class="mb-left">
      <span class="mb-message" title="Masquerading as {{targetLabel}}"><span class="mb-prefix">Masquerading as </span><strong class="mb-target">{{targetLabel}}</strong></span>
      <span class="mb-badge" data-access="{{access}}">{{accessLabel}}</span>
      <span class="mb-route-badge">Operator<span class="mb-route-suffix"> page</span></span>
      <span class="mb-expiry">Expires <time data-masquerade-countdown datetime="{{expiresAt}}">{{expiresAt}}</time></span>
    </div>
    <div class="mb-right">
      <span class="mb-no-stop">No stop<span class="mb-no-stop-suffix"> route</span></span>
      <form class="mb-form" method="post" action="{{stopUrl}}" data-masquerade-stop>
        <input type="hidden" name="_csrf" value="{{csrfToken}}">
        <input type="hidden" name="_masqueradeContext" value="{{contextToken}}">
        <button class="mb-exit" type="submit">Exit</button>
      </form>
    </div>
  </div>
</aside>
`

/** Default styles for the automatic masquerade bar (deliberately bright red, pinned over everything). */
export const DEFAULT_BAR_CSS = `:host {
  all: initial;
  position: fixed !important;
  left: 0 !important;
  right: 0 !important;
  bottom: 0 !important;
  z-index: 2147483647 !important;
  display: block !important;
  pointer-events: auto !important;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
}

:host([data-position="top"]) {
  top: 0 !important;
  bottom: auto !important;
}

.mb-bar {
  box-sizing: border-box;
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 2147483647;
  display: flex;
  flex-direction: column;
  background: #cc0000;
  color: #ffffff;
  border-top: 3px solid #fde047;
  box-shadow: 0 -4px 20px rgba(0, 0, 0, 0.45);
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  line-height: 1.2;
}

.mb-bar[data-position="top"] {
  top: 0;
  bottom: auto;
  flex-direction: column-reverse;
  border-top: 0;
  border-bottom: 3px solid #fde047;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.45);
}

.mb-feedback {
  box-sizing: border-box;
  width: 100%;
  padding: 5px 14px;
  background: #111111;
  color: #ffffff;
  border-bottom: 1px solid rgba(255, 255, 255, 0.25);
  font-size: 12px;
  font-weight: 700;
  line-height: 1.35;
  white-space: normal;
  overflow-wrap: anywhere;
}

.mb-bar[data-position="top"] .mb-feedback {
  border-bottom: 0;
  border-top: 1px solid rgba(255, 255, 255, 0.25);
}

.mb-feedback:empty {
  display: none;
}

.mb-row {
  box-sizing: border-box;
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 14px max(6px, env(safe-area-inset-bottom));
  overflow: hidden;
  white-space: nowrap;
}

.mb-bar[data-position="top"] .mb-row {
  padding: max(6px, env(safe-area-inset-top)) 14px 6px;
}

.mb-left {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
}

.mb-right {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
}

.mb-message {
  flex: 0 1 auto;
  font-weight: 600;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.mb-target {
  font-weight: 900;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.mb-badge,
.mb-route-badge {
  flex: 0 0 auto;
  white-space: nowrap;
  display: inline-block;
  padding: 2px 7px;
  border-radius: 3px;
  font-size: 11px;
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  background: rgba(0, 0, 0, 0.4);
  color: #ffffff;
  border: 1px solid rgba(255, 255, 255, 0.7);
}

.mb-badge[data-access="edit"] {
  background: #111111;
  color: #fde047;
  border-color: #fde047;
}

.mb-route-badge {
  display: none;
}

.mb-bar[data-route-kind="raw"] .mb-route-badge {
  display: inline-block;
}

.mb-expiry {
  flex: 0 0 auto;
  white-space: nowrap;
  font-size: 12px;
  color: #ffffff;
}

.mb-no-stop {
  display: none;
  flex: 0 0 auto;
  white-space: nowrap;
  padding: 2px 8px;
  border-radius: 3px;
  background: #111111;
  color: #ffffff;
  font-size: 12px;
  font-weight: 700;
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
  white-space: nowrap;
  padding: 4px 12px;
  background: #ffffff;
  color: #991b1b;
  border: 2px solid #111111;
  border-radius: 4px;
  font-weight: 900;
  font-size: 12px;
  line-height: 1.2;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.mb-exit:hover {
  background: #fde047;
  color: #111111;
}

.mb-exit:disabled {
  opacity: 0.75;
  cursor: wait;
}

@media (max-width: 780px) {
  .mb-prefix {
    display: none;
  }
}

@media (max-width: 640px) {
  .mb-row {
    gap: 6px;
    padding: 6px 8px max(6px, env(safe-area-inset-bottom));
  }

  .mb-bar[data-position="top"] .mb-row {
    padding: max(6px, env(safe-area-inset-top)) 8px 6px;
  }

  .mb-feedback {
    padding: 5px 8px;
  }

  .mb-left {
    gap: 5px;
  }

  .mb-prefix,
  .mb-expiry,
  .mb-route-suffix,
  .mb-no-stop-suffix {
    display: none;
  }

  .mb-message {
    min-width: 0;
  }

  .mb-badge,
  .mb-route-badge {
    padding: 2px 4px;
    font-size: 9.5px;
    letter-spacing: 0.02em;
  }

  .mb-route-badge {
    flex: 0 0 auto;
  }

  .mb-no-stop {
    padding: 2px 5px;
    font-size: 10px;
  }

  .mb-exit {
    padding: 4px 10px;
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
        countdown.textContent = 'EXPIRED';
        return false;
      }
      const minutes = Math.floor(remaining / 60);
      const seconds = String(remaining % 60).padStart(2, '0');
      countdown.textContent = 'in ' + minutes + 'm ' + seconds + 's';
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
    const originalText = button ? button.textContent : '';
    if (button) {
      button.disabled = true;
      button.textContent = 'Exiting...';
    }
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
      if (button) {
        button.disabled = false;
        button.textContent = originalText || 'Exit';
      }
    }
  };

  if (stopEl.tagName === 'FORM') stopEl.addEventListener('submit', submitStop);
  else stopEl.addEventListener('click', submitStop);
}
`
