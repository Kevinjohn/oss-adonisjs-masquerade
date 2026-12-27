import type { MasqueradeBarRenderData } from '../types.ts'
import type { BarAssets } from './source_loader.ts'

const ALLOWED_PLACEHOLDERS = new Set<keyof MasqueradeBarRenderData>([
  'targetId',
  'targetLabel',
  'actorId',
  'access',
  'accessLabel',
  'routeKind',
  'startedAt',
  'expiresAt',
  'contextToken',
  'csrfToken',
  'stopUrl',
  'redirectAfterStop',
  'position',
  'nonce',
])

/** Escape characters with special meaning in HTML text and attribute values. */
export function escapeHtml(value: string): string {
  return value.replace(/[&"'<>]/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;'
      case '"':
        return '&quot;'
      case "'":
        return '&#39;'
      case '<':
        return '&lt;'
      default:
        return '&gt;'
    }
  })
}

/** Serialise JSON for safe embedding inside a `<script type="application/json">` tag. */
export function escapeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function escapeStyleTag(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style')
}

function escapeScriptTag(js: string): string {
  return js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
}

function buildBootstrapScript(js: string, nonceAttr: string, shadowDom: boolean): string {
  const shadowFallback = shadowDom
    ? [
        'if (!host.shadowRoot) {',
        '  var tpl = host.querySelector("template[shadowrootmode]");',
        '  if (tpl && host.attachShadow) {',
        '    var sr = host.attachShadow({ mode: "open" });',
        '    sr.appendChild(tpl.content.cloneNode(true));',
        '    tpl.remove();',
        '  }',
        '}',
      ].join('\n')
    : ''

  const lines = [
    '(function(){',
    'var script = document.currentScript;',
    'var host = (script && script.closest && script.closest("[data-masquerade-bar]")) || document.getElementById("adonisjs-masquerade-bar");',
    'if (!host) return;',
    ...(shadowFallback ? [shadowFallback] : []),
    'var stateEl = host.querySelector("script[data-masquerade-state]");',
    'var state = stateEl ? JSON.parse(stateEl.textContent || "{}") : {};',
    'var root = host.shadowRoot || host;',
    '(function(root, state, host){',
    escapeScriptTag(js),
    '})(root, state, host);',
    '})();',
  ]
  return `<script${nonceAttr}>${lines.join('\n')}</script>`
}

/** Replace allowlisted `{{key}}` placeholders with HTML-escaped bar data. */
export function interpolateBarHtml(template: string, data: MasqueradeBarRenderData): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, key: string) => {
    if (!ALLOWED_PLACEHOLDERS.has(key as keyof MasqueradeBarRenderData)) return match
    const raw = data[key as keyof MasqueradeBarRenderData]
    return raw === undefined ? '' : escapeHtml(String(raw))
  })
}

/** Render the injectable HTML fragment for the masquerade bar. */
export function renderBarFragment(
  assets: BarAssets,
  data: MasqueradeBarRenderData,
  options: { shadowDom: boolean }
): string {
  const nonceAttr = data.nonce ? ` nonce="${escapeHtml(data.nonce)}"` : ''
  const html = interpolateBarHtml(assets.html, data)
  const styleBlock = assets.css ? `<style${nonceAttr}>${escapeStyleTag(assets.css)}</style>` : ''
  const clientState = {
    targetId: data.targetId,
    targetLabel: data.targetLabel,
    ...(data.actorId !== undefined ? { actorId: data.actorId } : {}),
    access: data.access,
    accessLabel: data.accessLabel,
    routeKind: data.routeKind,
    startedAt: data.startedAt,
    expiresAt: data.expiresAt,
    contextToken: data.contextToken,
    ...(data.csrfToken !== undefined ? { csrfToken: data.csrfToken } : {}),
    ...(data.stopUrl !== undefined ? { stopUrl: data.stopUrl } : {}),
    ...(data.redirectAfterStop !== undefined ? { redirectAfterStop: data.redirectAfterStop } : {}),
    position: data.position,
  }
  const stateBlock = `<script type="application/json" data-masquerade-state>${escapeJsonForScript(clientState)}</script>`
  const scriptBlock = assets.js ? buildBootstrapScript(assets.js, nonceAttr, options.shadowDom) : ''
  const body = options.shadowDom
    ? `<template shadowrootmode="open">${styleBlock}${html}</template>`
    : `${styleBlock}${html}`
  return `<adonisjs-masquerade-bar id="adonisjs-masquerade-bar" data-masquerade-bar data-position="${escapeHtml(data.position)}">${body}${stateBlock}${scriptBlock}</adonisjs-masquerade-bar>`
}
