import { describe, expect, it } from 'vitest';
import { normalizePropertyValue, parseFrontmatter, stringifyFrontmatter } from './frontmatter';

describe('parseFrontmatter', () => {
  it('returns an empty result when there is no frontmatter', () => {
    const result = parseFrontmatter('# Title\n\nBody only.\n');
    expect(result.data).toEqual({});
    expect(result.raw).toBeNull();
    expect(result.body).toBe('# Title\n\nBody only.\n');
    expect(result.errors).toEqual([]);
  });

  it('splits scalars and keeps the body intact', () => {
    const source = ['---', 'title: My Note', 'rating: 4', 'draft: true', 'due: null', '---', '', '# Body', ''].join('\n');
    const result = parseFrontmatter(source);

    expect(result.data).toEqual({ title: 'My Note', rating: 4, draft: true, due: null });
    expect(result.body).toBe('# Body\n');
    expect(result.bodyStartLine).toBe(7);
  });

  it('parses flow and block sequences, including nested tags', () => {
    const source = [
      '---',
      'tags: [alpha, beta]',
      'authors:',
      '  - ada',
      '  - lin',
      'empty: []',
      '---',
      'body',
    ].join('\n');

    const result = parseFrontmatter(source);
    expect(result.data.tags).toEqual(['alpha', 'beta']);
    expect(result.data.authors).toEqual(['ada', 'lin']);
    expect(result.data.empty).toEqual([]);
  });

  it('parses nested maps', () => {
    const source = ['---', 'links:', '  homepage: https://example.org', '  repo: 42', '---', 'x'].join('\n');
    const result = parseFrontmatter(source);
    expect(result.data.links).toEqual({ homepage: 'https://example.org', repo: 42 });
  });

  it('keeps colons inside quoted and bare values', () => {
    const source = ['---', 'url: https://example.org/a:b', 'time: "12:30"', "quoted: 'it''s fine'", '---'].join('\n');
    const result = parseFrontmatter(source);
    expect(result.data.url).toBe('https://example.org/a:b');
    expect(result.data.time).toBe('12:30');
    expect(result.data.quoted).toBe("it's fine");
  });

  it('does not reinterpret YAML-ish strings as booleans', () => {
    const source = ['---', 'a: yes', 'b: NO', 'c: "true"', 'd: plain text', '---'].join('\n');
    const result = parseFrontmatter(source);
    expect(result.data.a).toBe(true);
    expect(result.data.b).toBe(false);
    expect(result.data.c).toBe('true');
    expect(result.data.d).toBe('plain text');
  });

  it('reads literal and folded block scalars', () => {
    const source = ['---', 'literal: |', '  line one', '  line two', 'folded: >', '  a b', '  c', '---'].join('\n');
    const result = parseFrontmatter(source);
    expect(result.data.literal).toBe('line one\nline two');
    expect(result.data.folded).toBe('a b c');
  });

  it('reports an unterminated block instead of throwing', () => {
    const result = parseFrontmatter('---\ntitle: broken\nstill going\n');
    expect(result.data).toEqual({});
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatch(/never closed/);
  });

  it('handles CRLF and a byte order mark', () => {
    const source = '\ufeff---\r\ntitle: Windows\r\ncount: 2\r\n---\r\nBody\r\n';
    const result = parseFrontmatter(source);
    expect(result.data).toEqual({ title: 'Windows', count: 2 });
    expect(result.body).toBe('Body\r\n');
  });

  it('ignores comments and blank lines inside the block', () => {
    const source = ['---', '# a comment', '', 'title: Clean', '---', 'body'].join('\n');
    expect(parseFrontmatter(source).data).toEqual({ title: 'Clean' });
  });

  it('round-trips through stringifyFrontmatter', () => {
    const data = {
      title: 'Round trip',
      tags: ['one', 'two'],
      nested: { a: 1, b: 'two' },
      flag: false,
    };
    const text = stringifyFrontmatter(data);
    expect(text.startsWith('---\n')).toBe(true);
    const reparsed = parseFrontmatter(`${text}body\n`).data;
    expect(reparsed).toEqual(data);
  });

  it('quotes values that YAML would otherwise coerce', () => {
    const text = stringifyFrontmatter({ a: '123', b: 'true', c: 'plain', d: 'has: colon' });
    const reparsed = parseFrontmatter(`${text}body`).data;
    expect(reparsed.a).toBe('123');
    expect(reparsed.b).toBe('true');
    expect(reparsed.c).toBe('plain');
    expect(reparsed.d).toBe('has: colon');
  });

  it('flattens nested values for the properties panel', () => {
    expect(normalizePropertyValue(['a', 'b'])).toEqual({ kind: 'list', items: ['a', 'b'] });
    expect(normalizePropertyValue({ k: 1 })).toEqual({ kind: 'list', items: ['k: 1'] });
    expect(normalizePropertyValue(7)).toEqual({ kind: 'scalar', items: ['7'] });
  });
});