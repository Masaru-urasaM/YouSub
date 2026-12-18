/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://m.youtube.com/watch?v=mobSilent1"}
 */
import { jest, describe, test, expect, beforeEach, afterEach } from '@jest/globals';

/**
 * Mobile web (m.youtube.com) regression tests for the MAIN-world transcript extractor.
 *
 * The page context on m.youtube.com is the MWEB client. get_panel rejects the transcript
 * request with HTTP 400 FAILED_PRECONDITION for MWEB and answers 200 + segments for WEB
 * (observed on Firefox for Android 162, 2026-12-18). `youtubeServer()` below reproduces
 * that contract, so these tests fail on any build that sends the page's MWEB context to
 * the transcript endpoints. The Phase 81 version of this file deleted ytcfg and answered
 * 200 to every request, which hid the bug (false green).
 */

let xhrInstances = [];
let respond = null;

class MockMobileXHR {
  constructor() {
    this.headers = {};
    this.status = 0;
    this.responseText = '';
    xhrInstances.push(this);
  }
  open(method, url) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(k, v) {
    this.headers[k] = v;
  }
  send(body) {
    this.sentBody = body;
    if (typeof respond !== 'function') return;
    const reply = respond(this);
    if (!reply) return;
    Promise.resolve().then(() => {
      this.status = reply.status;
      this.responseText = JSON.stringify(reply.json ?? {});
      this.onload();
    });
  }
  abort() {}
}

const flushMicrotasks = async (turns = 30) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

async function loadMobileExtractor() {
  let captured;
  jest.resetModules();
  delete window.__yousubMainExtractorReady;
  const spy = jest.spyOn(window, 'addEventListener').mockImplementation((type, fn) => {
    if (type === 'message') captured = fn;
  });
  await import('../../src/content/main-world-extractor.js');
  spy.mockRestore();
  return captured;
}

/** ytcfg as served on m.youtube.com (values trimmed to what the extractor reads). */
function installMwebYtcfg() {
  const data = {
    INNERTUBE_API_KEY: 'test-api-key',
    INNERTUBE_CONTEXT_CLIENT_NAME: 2,
    INNERTUBE_CONTEXT_CLIENT_VERSION: '2.20261217.00.00',
    INNERTUBE_CONTEXT: {
      client: { clientName: 'MWEB', clientVersion: '2.20261217.00.00', hl: 'en', gl: 'US' },
      user: { lockedSafetyMode: false },
      request: { useSsl: true },
    },
  };
  window.ytcfg = { get: (key) => data[key] };
  return data;
}

function panelResponse(segments) {
  return {
    content: {
      items: segments.map(([timestamp, text]) => ({
        transcriptSegmentViewModel: { timestamp, simpleText: text },
      })),
    },
  };
}

/**
 * Fake Innertube server with the observed client contract.
 * @param {{segments?: Array<[string, string]>, playerTracks?: Array}} [opts]
 */
function youtubeServer({ segments = [], playerTracks = [] } = {}) {
  return (xhr) => {
    const body = JSON.parse(xhr.sentBody || '{}');
    const client = body.context?.client?.clientName;
    const path = new URL(xhr.url).pathname;
    if (path.endsWith('/get_panel') || path.endsWith('/get_transcript')) {
      if (client !== 'WEB') {
        return { status: 400, json: { error: { code: 400, status: 'FAILED_PRECONDITION' } } };
      }
      return { status: 200, json: panelResponse(segments) };
    }
    if (path.endsWith('/next')) return { status: 200, json: {} };
    if (path.endsWith('/player')) {
      return {
        status: 200,
        json: { captions: { playerCaptionsTracklistRenderer: { captionTracks: playerTracks } } },
      };
    }
    return { status: 404, json: {} };
  };
}

function mountMobilePlayer(captionTracks) {
  const mobilePlayer = document.createElement('div');
  mobilePlayer.id = 'player-container-id';
  mobilePlayer.getPlayerResponse = () => ({
    videoDetails: { videoId: 'mobSilent1' },
    captions: { playerCaptionsTracklistRenderer: { captionTracks } },
  });
  document.body.appendChild(mobilePlayer);
  return mobilePlayer;
}

/** The YouSub drawer markup that v0.3.1 clicked by mistake (chip text "Transcript"). */
function mountYouSubDrawerChip() {
  const root = document.createElement('div');
  root.id = 'yousub-mobile-fab-root';
  const chips = document.createElement('div');
  chips.id = 'ys-drawer-source-chips';
  const chip = document.createElement('button');
  chip.className = 'yousub-drawer-source-chip';
  chip.textContent = 'Transcript';
  chip.setAttribute('aria-label', 'Transcript');
  const clickSpy = jest.fn();
  chip.addEventListener('click', clickSpy);
  chips.appendChild(chip);
  root.appendChild(chips);
  document.body.appendChild(root);
  return { chip, clickSpy };
}

function sentRequests() {
  return xhrInstances.map((x) => ({
    path: new URL(x.url).pathname,
    client: JSON.parse(x.sentBody || '{}').context?.client?.clientName,
    header: x.headers['X-YouTube-Client-Name'],
  }));
}

describe('Mobile YouTube (m.youtube.com) compatibility (Phase 81, hotfix v0.3.2)', () => {
  const origXHR = global.XMLHttpRequest;
  let postSpy;

  beforeEach(() => {
    xhrInstances = [];
    respond = null;
    delete window.__yousubMainExtractorReady;
    global.XMLHttpRequest = MockMobileXHR;
    document.body.innerHTML = '';
    delete window.ytInitialPlayerResponse;
    delete window.ytcfg;
    postSpy = jest.spyOn(window, 'postMessage').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete window.__yousubMainExtractorReady;
    global.XMLHttpRequest = origXHR;
    delete window.ytInitialPlayerResponse;
    delete window.ytcfg;
    respond = null;
  });

  function results() {
    return postSpy.mock.calls
      .map((c) => c[0])
      .filter((m) => m && m.type === 'YOUSUB_CAPTION_TRACKS');
  }

  async function runExtract(requestId) {
    const handler = await loadMobileExtractor();
    handler({ source: window, data: { type: 'YOUSUB_EXTRACT_CAPTIONS', requestId } });
    await flushMicrotasks();
  }

  test('postInnertubeJson uses https://m.youtube.com same-origin URLs and reads #player-container-id metadata', async () => {
    expect(window.location.origin).toBe('https://m.youtube.com');
    installMwebYtcfg();
    mountMobilePlayer([{ languageCode: 'en', baseUrl: 'https://m.youtube.com/api/timedtext' }]);
    respond = youtubeServer({ segments: [['0:03', 'Mobile line']] });

    await runExtract('req-mob-1');

    expect(xhrInstances.length).toBeGreaterThanOrEqual(1);
    expect(xhrInstances[0].url.startsWith('https://m.youtube.com/youtubei/v1/get_panel')).toBe(
      true
    );
    expect(xhrInstances[0].url).toContain('key=test-api-key');

    const res = results();
    expect(res).toHaveLength(1);
    expect(res[0].requestId).toBe('req-mob-1');
    expect(res[0].error).toBeNull();
    expect(res[0].parsedEntries).toEqual([{ startMs: 3000, endMs: 8000, text: 'Mobile line' }]);
  });

  test('MWEB page: get_panel is sent with the WEB client + matching header and succeeds', async () => {
    installMwebYtcfg();
    mountMobilePlayer([{ languageCode: 'en', kind: 'asr', baseUrl: 'https://m.youtube.com/t' }]);
    respond = youtubeServer({
      segments: [
        ['0:01', 'Line one'],
        ['0:04', 'Line two'],
      ],
    });

    await runExtract('req-mob-web');

    expect(sentRequests()).toEqual([
      { path: '/youtubei/v1/get_panel', client: 'WEB', header: '1' },
    ]);
    const res = results();
    expect(res).toHaveLength(1);
    expect(res[0].error).toBeNull();
    expect(res[0].parsedEntries).toHaveLength(2);
    expect(res[0].diagnostics).toEqual({
      host: 'm.youtube.com',
      pageClient: 'MWEB',
      transcriptClient: 'WEB',
      strategy: 'innertube',
      domFallback: null,
      calls: [{ endpoint: 'get_panel', status: 200, ms: expect.any(Number), client: 'WEB' }],
    });
  });

  test('MWEB page: the transcript override never leaks into ytcfg or the /player request', async () => {
    const cfg = installMwebYtcfg();
    const before = JSON.stringify(cfg.INNERTUBE_CONTEXT);
    // No usable tracks in the page response → /player runs first with the page context.
    mountMobilePlayer([]);
    respond = youtubeServer({
      segments: [['0:02', 'After player']],
      playerTracks: [{ languageCode: 'en', baseUrl: 'https://m.youtube.com/api/timedtext?v=1' }],
    });

    await runExtract('req-mob-player');

    const sent = sentRequests();
    expect(sent[0]).toEqual({ path: '/youtubei/v1/player', client: 'MWEB', header: '2' });
    expect(sent[1]).toEqual({ path: '/youtubei/v1/get_panel', client: 'WEB', header: '1' });
    expect(JSON.stringify(cfg.INNERTUBE_CONTEXT)).toBe(before);
    expect(cfg.INNERTUBE_CONTEXT.client.clientName).toBe('MWEB');

    const res = results();
    expect(res).toHaveLength(1);
    expect(res[0].parsedEntries).toEqual([{ startMs: 2000, endMs: 7000, text: 'After player' }]);
    expect(res[0].diagnostics.calls.map((c) => [c.endpoint, c.status, c.client])).toEqual([
      ['player', 200, 'MWEB'],
      ['get_panel', 200, 'WEB'],
    ]);
  });

  test('caption-less video: DOM fallback is skipped and the YouSub drawer chip is never clicked', async () => {
    installMwebYtcfg();
    mountMobilePlayer([{ languageCode: 'en', baseUrl: 'https://m.youtube.com/t' }]);
    const { clickSpy } = mountYouSubDrawerChip();
    respond = youtubeServer({ segments: [] });

    await runExtract('req-mob-empty');

    expect(clickSpy).not.toHaveBeenCalled();
    const res = results();
    expect(res).toHaveLength(1);
    expect(res[0].parsedEntries).toBeNull();
    expect(res[0].tracks).toHaveLength(1);
    expect(res[0].error).toContain('Transcript request failed on mobile web');
    expect(res[0].diagnostics.domFallback).toBe('skipped-mobile-web');
    expect(res[0].diagnostics.strategy).toBeNull();
    // get_panel (empty) → next (no discovered params) and nothing else; every call used WEB.
    expect(sentRequests()).toEqual([
      { path: '/youtubei/v1/get_panel', client: 'WEB', header: '1' },
      { path: '/youtubei/v1/next', client: 'WEB', header: '1' },
    ]);
  });

  test('caption-less video with no tracks reports a plain no-captions error without DOM work', async () => {
    jest.useFakeTimers();
    installMwebYtcfg();
    mountMobilePlayer([]);
    const { clickSpy } = mountYouSubDrawerChip();
    respond = youtubeServer({ segments: [], playerTracks: [] });

    await runExtract('req-mob-none');

    // No 800 ms expand wait or 10 s segment polling may be pending on mobile web.
    expect(jest.getTimerCount()).toBeLessThanOrEqual(xhrInstances.length);
    expect(clickSpy).not.toHaveBeenCalled();
    const res = results();
    expect(res).toHaveLength(1);
    expect(res[0].error).toBe('No caption tracks found.');
    expect(res[0].diagnostics.domFallback).toBe('skipped-mobile-web');
    expect(sentRequests().map((r) => r.path)).toEqual(['/youtubei/v1/player']);
  });
});
