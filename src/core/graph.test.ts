import { describe, expect, it } from 'vitest';
import {
  buildGraphData,
  computeGraphStats,
  type GraphBuildOptions,
} from './graph';
import { extractTags, extractWikiLinks, type NoteIndexEntry } from './wikilinks';

function entry(path: string, source: string): NoteIndexEntry {
  return {
    path,
    title: path.split('/').pop()!.replace(/\.md$/, ''),
    links: extractWikiLinks(source),
    tags: extractTags(source).map((t) => t.tag),
  };
}

const ENTRIES: NoteIndexEntry[] = [
  entry('A.md', 'Links to [[B]] and [[C]].'),
  entry('B.md', 'Links to [[C]].'),
  entry('C.md', 'Nothing here. #shared'),
  entry('D.md', 'Points at [[Nowhere]] and carries #shared.'),
];

function build(options: GraphBuildOptions = {}) {
  return buildGraphData(ENTRIES, options);
}

describe('buildGraphData', () => {
  it('creates one node per note', () => {
    const { nodes } = build({ includeUnresolved: false });
    const resolved = nodes.filter((n) => !n.unresolved);
    expect(resolved.map((n) => n.id).sort()).toEqual(['A', 'B', 'C', 'D']);
  });

  it('creates one edge per resolved link', () => {
    const { edges } = build({ includeUnresolved: false });
    expect(edges).toHaveLength(3);
    expect(edges).toContainEqual({ source: 'A', target: 'B' });
    expect(edges).toContainEqual({ source: 'A', target: 'C' });
    expect(edges).toContainEqual({ source: 'B', target: 'C' });
  });

  it('does not duplicate parallel links', () => {
    const repeated = [entry('X.md', '[[Y]] [[Y]] [[Y|alias]]'), entry('Y.md', 'plain')];
    const data = buildGraphData(repeated, { includeUnresolved: false });
    expect(data.edges).toHaveLength(1);
  });

  it('ignores self links', () => {
    const data = buildGraphData([entry('Solo.md', '[[Solo]]')], { includeUnresolved: false });
    expect(data.edges).toHaveLength(0);
  });

  it('adds ghost nodes for unresolved links', () => {
    const { nodes } = build();
    const ghost = nodes.find((n) => n.unresolved);
    expect(ghost).toBeDefined();
    expect(ghost?.id).toBe('missing:Nowhere');
    expect(ghost?.title).toBe('Nowhere');
  });

  it('omits ghost nodes when asked', () => {
    const { nodes } = build({ includeUnresolved: false });
    expect(nodes.filter((n) => n.unresolved)).toHaveLength(0);
  });

  it('records in-degree and out-degree', () => {
    const { nodes } = build({ includeUnresolved: false });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(byId.get('C')?.inDegree).toBe(2);
    expect(byId.get('A')?.outDegree).toBe(2);
    expect(byId.get('A')?.inDegree).toBe(0);
  });

  it('flags notes that only link out as orphans', () => {
    const { nodes } = build({ includeUnresolved: false });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    expect(byId.get('A')?.orphan).toBe(true);
    // C is linked to by others, so it is not an orphan.
    expect(byId.get('C')?.orphan).toBe(false);
  });

  it('optionally connects notes that share a tag', () => {
    const withoutTags = build({ includeUnresolved: false });
    expect(withoutTags.edges).toHaveLength(3);

    const withTags = build({ includeUnresolved: false, linkByTags: true });
    expect(withTags.edges.length).toBeGreaterThan(3);
    expect(withTags.edges).toContainEqual({ source: 'C', target: 'D' });
  });

  it('restricts the graph to a path filter', () => {
    const data = buildGraphData(
      [entry('docs/one.md', '[[two]]'), entry('docs/two.md', 'x'), entry('other/three.md', '[[one]]')],
      { includeUnresolved: false, pathFilter: 'docs/' },
    );
    expect(data.nodes.map((n) => n.id).sort()).toEqual(['docs/one', 'docs/two']);
    expect(data.edges).toHaveLength(1);
  });
});

describe('computeGraphStats', () => {
  it('summarises a connected graph', () => {
    const stats = computeGraphStats(build({ includeUnresolved: false }));
    expect(stats.nodes).toBe(4);
    expect(stats.edges).toBe(3);
    expect(stats.orphans).toBe(1);
    expect(stats.isolated).toBe(1);
    expect(stats.density).toBeGreaterThan(0);
    expect(stats.unresolved).toBe(0);
  });

  it('counts ghosts separately from real notes', () => {
    const stats = computeGraphStats(build());
    expect(stats.nodes).toBe(4);
    expect(stats.unresolved).toBe(1);
  });

  it('handles an empty vault without dividing by zero', () => {
    const stats = computeGraphStats({ nodes: [], edges: [] });
    expect(stats).toMatchObject({ nodes: 0, edges: 0, density: 0, averageDegree: 0 });
  });
});