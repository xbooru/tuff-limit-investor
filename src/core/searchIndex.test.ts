import { describe, expect, it } from 'vitest';
import { SearchIndex, parseQuery, segmentSnippet, tokenize, type IndexDocument } from './searchIndex';

function doc(overrides: Partial<IndexDocument> & { id: string }): IndexDocument {
  return {
    path: `${overrides.id}.md`,
    title: overrides.id,
    text: '',
    tags: [],
    ...overrides,
  };
}

describe('tokenize', () => {
  it('lowercases and splits on punctuation', () => {
    expect(tokenize('Hello, World!')).toEqual(['hello', 'world']);
  });

  it('emits CJK characters and bigrams', () => {
    const tokens = tokenize('知识库');
    expect(tokens).toContain('知');
    expect(tokens).toContain('知识');
    expect(tokens).toContain('库');
  });

  it('tokenizes Cyrillic words instead of dropping them', () => {
    expect(tokenize('Видео, заметки и планы!')).toEqual(['видео', 'заметки', 'и', 'планы']);
    expect(tokenize('Заметка-2026')).toEqual(['заметка', '2026']);
  });
});

describe('parseQuery', () => {
  it('splits terms, phrases and filters', () => {
    const parsed = parseQuery('graph tag:demo "local first" -draft path:guides/');
    expect(parsed.terms).toContain('graph');
    expect(parsed.tags).toEqual(['demo']);
    expect(parsed.phrases).toEqual(['local first']);
    expect(parsed.excluded).toEqual(['draft']);
    expect(parsed.paths).toEqual(['guides/']);
  });
});

describe('SearchIndex', () => {
  it('finds documents by term', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: 'the quick brown fox' }));
    index.add(doc({ id: 'b', text: 'lazy dog sleeps' }));

    const results = index.search('brown');
    expect(results.map((r) => r.id)).toEqual(['a']);
  });

  it('finds Russian notes by a Cyrillic query and does not return unrelated notes', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'video', title: 'Видео', text: 'Видео и клипы в заметке' }));
    index.add(doc({ id: 'other', title: 'Атомные привычки', text: 'Совершенно другой текст про книги' }));

    expect(index.search('видео').map((r) => r.id)).toEqual(['video']);
    expect(index.search('Видео').map((r) => r.id)).toEqual(['video']);
    expect(index.search('несуществующее')).toHaveLength(0);
  });

  it('requires all terms when multiple are given', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: 'quick brown fox' }));
    index.add(doc({ id: 'b', text: 'quick river' }));

    expect(index.search('quick brown').map((r) => r.id)).toEqual(['a']);
    expect(index.search('quick zebra').map((r) => r.id)).toHaveLength(0);
  });

  it('ranks rarer terms higher (BM25 idf)', () => {
    const index = new SearchIndex();
    for (let i = 0; i < 20; i += 1) {
      index.add(doc({ id: `noise-${i}`, text: 'common word repeated' }));
    }
    index.add(doc({ id: 'rare', text: 'common word unique-needle' }));

    const results = index.search('unique-needle');
    expect(results[0].id).toBe('rare');
  });

  it('scores a matching document above a non-matching one', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: 'graph view' }));
    index.add(doc({ id: 'b', text: 'unrelated' }));
    index.add(doc({ id: 'c', text: 'graph' }));

    const results = index.search('graph');
    expect(results).toHaveLength(2);
    expect(results[0].score).toBeGreaterThanOrEqual(results[1].score);
  });

  it('supports phrase matching', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: 'local first software' }));
    index.add(doc({ id: 'b', text: 'first, then local' }));

    expect(index.search('"local first"').map((r) => r.id)).toEqual(['a']);
  });

  it('filters by tag, including nested tags', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', tags: ['project'] }));
    index.add(doc({ id: 'b', tags: ['project/beta'] }));
    index.add(doc({ id: 'c', tags: ['journal'] }));

    expect(index.search('tag:project').map((r) => r.id).sort()).toEqual(['a', 'b']);
    expect(index.search('tag:project/beta').map((r) => r.id)).toEqual(['b']);
  });

  it('filters by path', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', path: 'guides/one.md', title: 'one' }));
    index.add(doc({ id: 'b', path: 'notes/two.md', title: 'two' }));

    expect(index.search('path:guides/').map((r) => r.id)).toEqual(['a']);
  });

  it('excludes notes matching a negated term', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: 'graph draft' }));
    index.add(doc({ id: 'b', text: 'graph final' }));

    expect(index.search('graph -draft').map((r) => r.id)).toEqual(['b']);
  });

  it('updates incrementally without stale hits', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: 'original content' }));
    expect(index.search('original')).toHaveLength(1);

    index.add(doc({ id: 'a', text: 'replaced content' }));
    expect(index.search('original')).toHaveLength(0);
    expect(index.search('replaced')).toHaveLength(1);
    expect(index.stats().documents).toBe(1);
  });

  it('removes documents and their postings', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: 'ephemeral' }));
    expect(index.remove('a')).toBe(true);
    expect(index.remove('a')).toBe(false);
    expect(index.search('ephemeral')).toHaveLength(0);
    expect(index.stats().terms).toBe(0);
  });

  it('adds many documents in one pass', () => {
    const index = new SearchIndex();
    index.addAll([doc({ id: 'a', text: 'one' }), doc({ id: 'b', text: 'two' })]);
    expect(index.stats()).toMatchObject({ documents: 2, postings: expect.any(Number) });
    expect(index.stats().postings).toBeGreaterThan(0);
  });

  it('returns snippets with highlight ranges', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', text: `${'filler '.repeat(40)}needle${' filler'.repeat(40)}` }));
    const [result] = index.search('needle');

    expect(result.snippet).toContain('needle');
    expect(result.highlights.length).toBeGreaterThan(0);
    const [range] = result.highlights;
    expect(result.snippet.slice(range.start, range.end).replace(/…/g, '')).toContain('needle');
  });

  it('honours the result limit', () => {
    const index = new SearchIndex();
    for (let i = 0; i < 10; i += 1) index.add(doc({ id: `n${i}`, text: 'graph' }));
    expect(index.search('graph', { limit: 3 })).toHaveLength(3);
  });

  it('lists all documents when only filters are used', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'a', tags: ['x'] }));
    index.add(doc({ id: 'b', tags: ['y'] }));
    expect(index.search('tag:x').map((r) => r.id)).toEqual(['a']);
  });

  it('sorts by date when asked', () => {
    const index = new SearchIndex();
    index.add(doc({ id: 'old', text: 'graph', mtime: 1 }));
    index.add(doc({ id: 'new', text: 'graph', mtime: 2 }));
    expect(index.search('graph', { sortByDate: true }).map((r) => r.id)).toEqual(['new', 'old']);
  });
});

describe('segmentSnippet', () => {
  it('splits text into plain and highlighted runs', () => {
    const segments = segmentSnippet('find the needle here', [{ start: 9, end: 15 }]);
    expect(segments).toEqual([
      { text: 'find the ', hit: false },
      { text: 'needle', hit: true },
      { text: ' here', hit: false },
    ]);
  });

  it('returns the whole string when there are no ranges', () => {
    expect(segmentSnippet('plain', [])).toEqual([{ text: 'plain', hit: false }]);
  });
});
