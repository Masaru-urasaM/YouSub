/**
 * ui-icons.js — Trusted-Types-safe inline SVG icon factory (Phase 95).
 *
 * Uses pure `document.createElementNS('http://www.w3.org/2000/svg', ...)`
 * with zero `.innerHTML`, working identically across content scripts,
 * Desktop Popup, Options, and Batch Inspector.
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_SPECS = Object.freeze({
  translate: [
    ['path', { d: 'M5 8l6 6' }],
    ['path', { d: 'M4 14l6-6 2-3' }],
    ['path', { d: 'M2 5h12' }],
    ['path', { d: 'M7 2h1' }],
    ['path', { d: 'M22 22l-5-10-5 10' }],
    ['path', { d: 'M14 18h6' }],
  ],
  sliders: [
    ['line', { x1: '4', y1: '21', x2: '4', y2: '14' }],
    ['line', { x1: '4', y1: '10', x2: '4', y2: '3' }],
    ['line', { x1: '12', y1: '21', x2: '12', y2: '12' }],
    ['line', { x1: '12', y1: '8', x2: '12', y2: '3' }],
    ['line', { x1: '20', y1: '21', x2: '20', y2: '16' }],
    ['line', { x1: '20', y1: '12', x2: '20', y2: '3' }],
    ['line', { x1: '2', y1: '14', x2: '6', y2: '14' }],
    ['line', { x1: '10', y1: '8', x2: '14', y2: '8' }],
    ['line', { x1: '18', y1: '16', x2: '22', y2: '16' }],
  ],
  shorts: [
    ['rect', { x: '6', y: '2', width: '12', height: '20', rx: '3' }],
    ['polygon', { points: '10 9 16 12 10 15 10 9' }],
  ],
  eyeOff: [
    [
      'path',
      { d: 'M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94' },
    ],
    ['path', { d: 'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19' }],
    ['line', { x1: '1', y1: '1', x2: '23', y2: '23' }],
  ],
  sparkles: [
    ['path', { d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z' }],
    ['path', { d: 'M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z' }],
  ],
  play: [['polygon', { points: '6 4 20 12 6 20 6 4' }]],
  stop: [['rect', { x: '6', y: '6', width: '12', height: '12', rx: '2' }]],
  bookmark: [['path', { d: 'M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z' }]],
  clock: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['polyline', { points: '12 7 12 12 15.5 14' }],
  ],
  repeat: [
    ['polyline', { points: '17 2 21 6 17 10' }],
    ['path', { d: 'M3 11V9a4 4 0 0 1 4-4h14' }],
    ['polyline', { points: '7 22 3 18 7 14' }],
    ['path', { d: 'M21 13v2a4 4 0 0 1-4 4H3' }],
  ],
  history: [
    ['path', { d: 'M3 12a9 9 0 1 0 3-6.7L3 8' }],
    ['path', { d: 'M3 3v5h5' }],
    ['polyline', { points: '12 7 12 12 15 14' }],
  ],
  activity: [['polyline', { points: '22 12 18 12 15 21 9 3 6 12 2 12' }]],
  settings: [
    ['circle', { cx: '12', cy: '12', r: '3' }],
    [
      'path',
      {
        d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
      },
    ],
  ],
  chevronDown: [['polyline', { points: '6 9 12 15 18 9' }]],
  grip: [
    ['circle', { cx: '9', cy: '6', r: '1' }],
    ['circle', { cx: '15', cy: '6', r: '1' }],
    ['circle', { cx: '9', cy: '12', r: '1' }],
    ['circle', { cx: '15', cy: '12', r: '1' }],
    ['circle', { cx: '9', cy: '18', r: '1' }],
    ['circle', { cx: '15', cy: '18', r: '1' }],
  ],
  rotateCcw: [
    ['polyline', { points: '1 4 1 10 7 10' }],
    ['path', { d: 'M3.51 15a9 9 0 1 0 2.13-9.36L1 10' }],
  ],
  trash: [
    ['polyline', { points: '3 6 5 6 21 6' }],
    ['path', { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }],
    ['path', { d: 'M10 11v6' }],
    ['path', { d: 'M14 11v6' }],
    ['path', { d: 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }],
  ],
  edit: [
    ['path', { d: 'M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7' }],
    ['path', { d: 'M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z' }],
  ],
  check: [['polyline', { points: '20 6 9 17 4 12' }]],
  close: [
    ['line', { x1: '18', y1: '6', x2: '6', y2: '18' }],
    ['line', { x1: '6', y1: '6', x2: '18', y2: '18' }],
  ],
  key: [
    ['circle', { cx: '7.5', cy: '15.5', r: '4.5' }],
    ['path', { d: 'M21 2l-9.6 9.6' }],
    ['path', { d: 'M15.5 7.5l3 3' }],
    ['path', { d: 'M18 5l2.5 2.5' }],
  ],
  externalLink: [
    ['path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }],
    ['polyline', { points: '15 3 21 3 21 9' }],
    ['line', { x1: '10', y1: '14', x2: '21', y2: '3' }],
  ],
  sun: [
    ['circle', { cx: '12', cy: '12', r: '4' }],
    ['path', { d: 'M12 2v2' }],
    ['path', { d: 'M12 20v2' }],
    ['path', { d: 'M4.93 4.93l1.41 1.41' }],
    ['path', { d: 'M17.66 17.66l1.41 1.41' }],
    ['path', { d: 'M2 12h2' }],
    ['path', { d: 'M20 12h2' }],
    ['path', { d: 'M6.34 17.66l-1.41 1.41' }],
    ['path', { d: 'M19.07 4.93l-1.41 1.41' }],
  ],
  moon: [['path', { d: 'M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z' }]],
  bug: [
    ['rect', { x: '8', y: '6', width: '8', height: '14', rx: '4' }],
    ['path', { d: 'M19 8l-3 2' }],
    ['path', { d: 'M5 8l3 2' }],
    ['path', { d: 'M19 16l-3-2' }],
    ['path', { d: 'M5 16l3-2' }],
    ['path', { d: 'M20 12h-4' }],
    ['path', { d: 'M4 12h4' }],
  ],
  layers: [
    ['polygon', { points: '12 2 2 7 12 12 22 7 12 2' }],
    ['polyline', { points: '2 17 12 22 22 17' }],
    ['polyline', { points: '2 12 12 17 22 12' }],
  ],
  shield: [['path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z' }]],
  search: [
    ['circle', { cx: '11', cy: '11', r: '7' }],
    ['line', { x1: '21', y1: '21', x2: '16.65', y2: '16.65' }],
  ],
  download: [
    ['path', { d: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4' }],
    ['polyline', { points: '7 10 12 15 17 10' }],
    ['line', { x1: '12', y1: '15', x2: '12', y2: '3' }],
  ],
  plus: [
    ['line', { x1: '12', y1: '5', x2: '12', y2: '19' }],
    ['line', { x1: '5', y1: '12', x2: '19', y2: '12' }],
  ],
  info: [
    ['circle', { cx: '12', cy: '12', r: '10' }],
    ['line', { x1: '12', y1: '16', x2: '12', y2: '12' }],
    ['line', { x1: '12', y1: '8', x2: '12.01', y2: '8' }],
  ],
  alertTriangle: [
    [
      'path',
      {
        d: 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z',
      },
    ],
    ['line', { x1: '12', y1: '9', x2: '12', y2: '13' }],
    ['line', { x1: '12', y1: '17', x2: '12.01', y2: '17' }],
  ],
  zap: [['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }]],
  type: [
    ['polyline', { points: '4 7 4 4 20 4 20 7' }],
    ['line', { x1: '9', y1: '20', x2: '15', y2: '20' }],
    ['line', { x1: '12', y1: '4', x2: '12', y2: '20' }],
  ],
  palette: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['circle', { cx: '9', cy: '10', r: '1' }],
    ['circle', { cx: '15', cy: '10', r: '1' }],
    ['circle', { cx: '12', cy: '15', r: '1' }],
  ],
  arrowUp: [
    ['line', { x1: '12', y1: '19', x2: '12', y2: '5' }],
    ['polyline', { points: '5 12 12 5 19 12' }],
  ],
  arrowDown: [
    ['line', { x1: '12', y1: '5', x2: '12', y2: '19' }],
    ['polyline', { points: '19 12 12 19 5 12' }],
  ],
});

export const ICON_NAMES = Object.freeze(Object.keys(ICON_SPECS));

/**
 * Create an accessible, Trusted-Types-safe inline `<svg>` icon node.
 * @param {string} name
 * @param {{ size?: number, className?: string, strokeWidth?: number, doc?: Document }} [opts]
 * @returns {SVGSVGElement}
 */
export function createIcon(
  name,
  { size = 16, className = '', strokeWidth = 1.65, doc = document } = {}
) {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', String(strokeWidth));
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', className ? `ys-icon ${className}` : 'ys-icon');

  const primitives = ICON_SPECS[name] || ICON_SPECS.info;
  for (const [tag, attrs] of primitives) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    svg.appendChild(node);
  }
  return svg;
}

/**
 * Replace a button's children cleanly with an SVG icon (and optional label text).
 * @param {HTMLElement} btn
 * @param {string} iconName
 * @param {{ size?: number, label?: string, className?: string }} [opts]
 */
export function setButtonIcon(btn, iconName, { size = 16, label = '', className = '' } = {}) {
  if (!btn) return;
  const doc = btn.ownerDocument || document;
  const icon = createIcon(iconName, { size, className, doc });
  if (label) {
    const span = doc.createElement('span');
    span.textContent = label;
    btn.replaceChildren(icon, span);
  } else {
    btn.replaceChildren(icon);
  }
}
