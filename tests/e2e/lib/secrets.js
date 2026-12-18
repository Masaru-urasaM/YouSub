// Secret handling for the E2E harness: read only the named keys from .env, and redact
// key material from everything the harness writes or prints. Pure helpers, unit-tested in
// tests/unit/e2e-harness.test.js.

// Provider key shapes that must never reach a log line, even when they are not one of the
// values the harness loaded (for example a key echoed back inside an error message).
const KEY_PATTERNS = [
  { re: /gsk_[\w-]{8,}/g, label: 'gsk_' },
  { re: /sk-ant-[\w-]{8,}/g, label: 'sk-ant-' },
  { re: /AIza[\w-]{20,}/g, label: 'AIza' },
  { re: /\bsk-[\w-]{20,}/g, label: 'sk-' },
];

/**
 * Parse .env text and return only the requested names. Lines without a NAME= prefix
 * (for example a bare pasted key) are ignored, so they can never be picked up by accident.
 * @param {string} text
 * @param {string[]} names
 * @returns {Record<string, string>}
 */
export function parseEnvText(text, names) {
  const wanted = new Set(names);
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const match = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match || !wanted.has(match[1])) continue;
    let value = match[2].trim();
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.length >= 2 && value.endsWith(quote)) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }
    if (value) out[match[1]] = value;
  }
  return out;
}

/**
 * Replace known secret values and anything shaped like a provider key.
 * @param {unknown} value - any value; non-strings are JSON-serialized first
 * @param {string[]} [knownSecrets] - exact values to mask (keys loaded from .env)
 * @returns {string}
 */
export function redactSecrets(value, knownSecrets = []) {
  let text = typeof value === 'string' ? value : safeStringify(value);
  for (const secret of knownSecrets) {
    if (typeof secret === 'string' && secret.length >= 8) {
      text = text.split(secret).join(`<redacted:${secret.length}>`);
    }
  }
  for (const { re, label } of KEY_PATTERNS) {
    text = text.replace(re, `${label}<redacted>`);
  }
  return text;
}

/**
 * Describe a secret without revealing it.
 * @param {string|undefined} value
 * @returns {string}
 */
export function describeSecret(value) {
  return typeof value === 'string' && value ? `present (${value.length} chars)` : 'missing';
}

function safeStringify(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
