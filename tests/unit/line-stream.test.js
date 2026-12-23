import { jest, describe, test, expect } from '@jest/globals';

/** D24 / Decision 44: subtitle lines out of a JSON answer that is still being written. */
const { createJsonObjectScanner, createLineStream } =
  await import('../../src/background/line-stream.js');

const segments = ['Hello there my friend', 'How are you today', 'Fine'].map((text) => ({ text }));
const answer = (items) => JSON.stringify({ lines: items });
const good = [
  { n: 0, a: 'Hello there my', t: 'こんにちは {友} "よ"' },
  { n: 1, a: 'How are you', t: '元気\\ですか' },
  { n: 2, a: 'Fine', t: '元気です' },
];

function collect(text, { size = 1, tgt = 'ja', sourceAnchorLock = true } = {}) {
  const onLine = jest.fn();
  const push = createLineStream(segments, { tgt, sourceAnchorLock, onLine });
  for (let i = 0; i < text.length; i += size) push(text.slice(i, i + size));
  return onLine.mock.calls.map(([segment, line]) => [segments.indexOf(segment), line]);
}

describe('createJsonObjectScanner', () => {
  test('reports an object with its last character, not later', () => {
    const onObject = jest.fn();
    const push = createJsonObjectScanner(onObject);
    push('{"lines":[{"n":0,"t":"a"');
    expect(onObject).not.toHaveBeenCalled();
    push('}');
    expect(onObject).toHaveBeenCalledWith({ n: 0, t: 'a' });
  });
});

describe('createLineStream', () => {
  test.each([1, 2, 7, 1000])('finds every line when the pieces have %i characters', (size) => {
    expect(collect(answer(good), { size })).toEqual([
      [0, 'こんにちは {友} "よ"'],
      [1, '元気\\ですか'],
      [2, '元気です'],
    ]);
  });

  test('works inside a Markdown fence and with a bare array', () => {
    expect(collect('```json\n' + answer(good) + '\n```')).toHaveLength(3);
    expect(collect(JSON.stringify(good))).toHaveLength(3);
  });

  test('a shifted, unknown, empty or anchorless line is not shown', () => {
    const items = [
      { n: 0, a: 'How are you', t: 'shifted' },
      { n: 1, t: 'no anchor' },
      { n: 2, a: 'Fine', t: '  ' },
      { n: 9, a: 'Fine', t: 'no such line' },
      { a: 'Fine', t: 'no number' },
    ];
    expect(collect(answer(items))).toEqual([]);
  });

  test('without anchors only an unbroken count is trusted', () => {
    const items = [
      { n: 0, t: 'a' },
      { n: 2, t: 'c' },
    ];
    expect(collect(answer(items), { sourceAnchorLock: false })).toEqual([[0, 'a']]);
  });

  test('a line in a foreign script waits for the correction', () => {
    const items = [{ n: 2, a: 'Fine', t: 'Fine 好的' }];
    expect(collect(answer(items), { tgt: 'fr' })).toEqual([]);
    expect(collect(answer(items), { tgt: 'ja' })).toHaveLength(1);
  });
});
