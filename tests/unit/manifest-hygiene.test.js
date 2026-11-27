import { describe, test, expect } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');
const SRC_DIR = path.join(ROOT, 'src');

function walkFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function toPosixRel(absPath) {
  return path.relative(ROOT, absPath).split(path.sep).join('/');
}

describe('Phase 99 manifest & codebase hygiene contracts', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const srcFiles = walkFiles(SRC_DIR);

  test('every ES module reachable from src/content/main.js is listed in web_accessible_resources', () => {
    const visited = new Set();
    const queue = ['src/content/main.js'];

    while (queue.length > 0) {
      const current = queue.shift();
      if (visited.has(current)) continue;
      visited.add(current);

      const content = fs.readFileSync(path.join(ROOT, current), 'utf8');
      const importRe = /(?:import|export)\s+(?:[^'"]*\s+from\s+)?['"](\.[^'"]+)['"]/g;
      let match;
      while ((match = importRe.exec(content)) !== null) {
        const resolved = path.posix.normalize(
          path.posix.join(path.posix.dirname(current), match[1])
        );
        if (fs.existsSync(path.join(ROOT, resolved)) && !visited.has(resolved)) {
          queue.push(resolved);
        }
      }
    }

    const warSet = new Set(manifest.web_accessible_resources[0].resources);
    const missing = [...visited].filter((rel) => !warSet.has(rel));
    expect(missing).toEqual([]);
  });

  test('ui-tokens.css is loaded before overlay.css in isolated content_scripts', () => {
    const cssList = manifest.content_scripts[1].css;
    const tokensIdx = cssList.indexOf('src/shared/ui-tokens.css');
    const overlayIdx = cssList.indexOf('src/content/overlay.css');
    expect(tokensIdx).toBeGreaterThanOrEqual(0);
    expect(overlayIdx).toBeGreaterThan(tokensIdx);
  });

  test('zero native blocking alert() or confirm() calls remain in src/', () => {
    const offenders = srcFiles
      .filter((f) => f.endsWith('.js') && !toPosixRel(f).startsWith('src/shared/libs/'))
      .filter((f) => {
        const stripped = fs
          .readFileSync(f, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '');
        return /\b(?:window\.)?(?:alert|confirm)\s*\(/.test(stripped);
      })
      .map(toPosixRel);

    expect(offenders).toEqual([]);
  });

  test('assets/previews/ is retired with zero remaining references in src/ or manifest.json', () => {
    expect(fs.existsSync(path.join(ROOT, 'assets', 'previews'))).toBe(false);

    const refs = srcFiles
      .filter((f) => /assets\/previews/i.test(fs.readFileSync(f, 'utf8')))
      .map(toPosixRel);
    if (/assets\/previews/i.test(JSON.stringify(manifest))) {
      refs.push('manifest.json');
    }

    expect(refs).toEqual([]);
  });

  test('zero CSS background-clip: text or -webkit-text-fill-color: transparent declarations remain in src/', () => {
    const offenders = srcFiles
      .filter((f) => f.endsWith('.css'))
      .filter((f) => {
        const stripped = fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
        return (
          /background-clip\s*:\s*text/i.test(stripped) ||
          /-webkit-text-fill-color\s*:\s*transparent/i.test(stripped)
        );
      })
      .map(toPosixRel);

    expect(offenders).toEqual([]);
  });

  test('Rule 12: MAX_LINES_PER_BATCH remains strictly 50 in translator.js', () => {
    const translatorSrc = fs.readFileSync(
      path.join(SRC_DIR, 'background', 'translator.js'),
      'utf8'
    );
    const match = translatorSrc.match(/MAX_LINES_PER_BATCH\s*=\s*(\d+)/);
    expect(match).not.toBeNull();
    expect(Number(match[1])).toBe(50);
  });

  test('isolated content scripts contain zero innerHTML, outerHTML, or insertAdjacentHTML sinks', () => {
    const contentDir = path.join(SRC_DIR, 'content');
    const contentFiles = walkFiles(contentDir).filter(
      (f) => f.endsWith('.js') && !path.basename(f).startsWith('main-world-')
    );
    const offenders = contentFiles
      .filter((f) => {
        const stripped = fs
          .readFileSync(f, 'utf8')
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '');
        return /\.(?:innerHTML|outerHTML)\s*=|\.insertAdjacentHTML\s*\(/.test(stripped);
      })
      .map(toPosixRel);

    expect(offenders).toEqual([]);
  });
});
