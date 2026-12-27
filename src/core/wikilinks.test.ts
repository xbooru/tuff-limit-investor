import { describe, expect, it } from 'vitest';
import {
  backlinksFor,
  buildBacklinkIndex,
  extractTags,
  extractWikiLinks,
  maskCode,
  normalizeLinkPath,
  resolveLink,
  suggestLinks,
  type NoteIndexEntry,
} from './wikilinks';

const NOTES = [
  { path: 'Dashboard.md', title: 'Dashboard' },
  { path: 'guides/Wikilinks.md', title: 'Wikilinks' },
  { path: 'guides/Search.md', title: 'Search' },
  { path: 'notes/Duplicate.md', title: 'Duplicate' },
  { path: 'archive/Duplicate.md', title: 'Duplicate' },
];

describe('maskCode', () => {
  it('preserves length so offsets stay valid', () => {
    const source = 'a `code` b\n\n```js\nconst x = 1;\n```\n';
    const masked = maskCode(source);
    expect(masked).toHaveLength(source.length);
    expect(masked).not.toContain('const');
  });
});

describe('extractWikiLinks', () => {
  it('extracts a plain link with offsets', () => {
    const source = 'See [[Dashboard]] for more.';
    const links = extractWikiLinks(source);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ target: 'Dashboard', alias: null, heading: null, embed: false });
    expect(source.slice(links[0].start, links[0].end)).toBe('[[Dashboard]]');
  });

  it('parses aliases, headings and block references', () => {
    const links = extractWikiLinks('[[guides/Search#Syntax|Searching]] and [[Note^abc123]]');
    expect(links[0]).toMatchObject({
      target: 'guides/Search',
      alias: 'Searching',
      heading: 'Syntax',
      embed: false,
    });
    expect(links[1]).toMatchObject({ target: 'Note', blockId: 'abc123' });
  });

  it('marks embeds', () => {
    const links = extractWikiLinks('![[Dashboard]]');
    expect(links[0].embed).toBe(true);
    expect(links[0].target).toBe('Dashboard');
  });

  it('ignores links inside code fences and inline code', () => {
    const source = ['```', '[[NotALink]]', '```', '', 'inline `[[AlsoNot]]` and [[Real]]'].join('\n');
    const links = extractWikiLinks(source);
    expect(links.map((l) => l.target)).toEqual(['Real']);
  });

  it('ignores brackets glued to a preceding word', () => {
    expect(extractWikiLinks('word[[Nope]]')).toHaveLength(0);
    expect(extractWikiLinks('([[Yes]])')).toHaveLength(1);
  });
});

describe('extractTags', () => {
  it('finds inline and nested tags', () => {
    const source = 'Ship it #demo and #project/beta today #guide.';
    const tags = extractTags(source).map((t) => t.tag);
    expect(tags).toEqual(['demo', 'project/beta', 'guide']);
  });

  it('does not treat headings or C# as tags', () => {
    const source = '# Heading\n\nI write C# and #real-tag.';
    const tags = extractTags(source).map((t) => t.tag);
    expect(tags).toEqual(['real-tag']);
  });

  it('ignores tags inside code', () => {
    const source = 'Use `#not-a-tag` here but #yes-tag works.\n\n```\n#fence-tag\n```';
    const tags = extractTags(source).map((t) => t.tag);
    expect(tags).toEqual(['yes-tag']);
  });

  it('requires at least one letter or digit', () => {
    expect(extractTags('text # text').map((t) => t.tag)).toEqual([]);
    expect(extractTags('text #a text').map((t) => t.tag)).toEqual(['a']);
  });
});

describe('normalizeLinkPath', () => {
  it('drops extensions and trailing slashes', () => {
    expect(normalizeLinkPath('guides/Search.md')).toBe('guides/Search');
    expect(normalizeLinkPath('./guides/Search/')).toBe('guides/Search');
    expect(normalizeLinkPath('  spaced  ')).toBe('spaced');
  });
});

describe('resolveLink', () => {
  it('prefers an exact path match', () => {
    const result = resolveLink('guides/Search', NOTES);
    expect(result.note?.path).toBe('guides/Search.md');
    expect(result.ambiguous).toBe(false);
  });

  it('falls back to a unique basename', () => {
    const result = resolveLink('Search', NOTES);
    expect(result.note?.path).toBe('guides/Search.md');
  });

  it('reports ambiguity when two notes share a basename', () => {
    const result = resolveLink('Duplicate', NOTES);
    expect(result.ambiguous).toBe(true);
    expect(result.candidates).toHaveLength(2);
  });

  it('returns null for unknown targets', () => {
    const result = resolveLink('Nothing', NOTES);
    expect(result.note).toBeNull();
    expect(result.candidates).toHaveLength(0);
  });
});

function entry(path: string, source: string): NoteIndexEntry {
  return {
    path,
    title: path.split('/').pop()!.replace('.md', ''),
    links: extractWikiLinks(source),
    tags: extractTags(source).map((t) => t.tag),
  };
}

describe('buildBacklinkIndex', () => {
  const entries = [
    entry('A.md', 'See [[B]] and [[C|see c]] and [[Missing]].'),
    entry('B.md', 'B links to [[C]].'),
    entry('C.md', 'No links here.'),
    entry('D.md', 'Links to [[d self]].'),
  ];

  it('records each source per target', () => {
    const index = buildBacklinkIndex(entries);
    expect(backlinksFor(index, 'B').sort()).toEqual(['A.md']);
    expect(backlinksFor(index, 'C').sort()).toEqual(['A.md', 'B.md']);
  });

  it('does not create a self-referencing backlink', () => {
    const index = buildBacklinkIndex(entries);
    expect(backlinksFor(index, 'D')).toEqual([]);
  });

  it('collects unresolved targets for ghost nodes', () => {
    const index = buildBacklinkIndex(entries);
    expect([...index.unresolved]).toContain('Missing');
  });

  it('reports no backlinks for an unknown note', () => {
    expect(backlinksFor(buildBacklinkIndex(entries), 'Nope')).toEqual([]);
  });
});

describe('suggestLinks', () => {
  it('ranks an exact title match first', () => {
    const results = suggestLinks('Search', NOTES);
    expect(results[0].title).toBe('Search');
  });

  it('matches on path fragments and stays alphabetical for ties', () => {
    const results = suggestLinks('guides/', NOTES);
    expect(results.map((r) => r.title)).toEqual(['Search', 'Wikilinks']);
  });

  it('returns everything for an empty query', () => {
    expect(suggestLinks('', NOTES)).toHaveLength(NOTES.length);
  });

  it('respects the limit', () => {
    expect(suggestLinks('', NOTES, 2)).toHaveLength(2);
  });
});