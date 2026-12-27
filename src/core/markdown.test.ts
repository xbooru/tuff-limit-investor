import { describe, expect, it } from 'vitest';
import { renderInline, renderMarkdown } from './markdown';

describe('renderMarkdown', () => {
  it('renders headings with ids', () => {
    const html = renderMarkdown('# Getting Started\n\n## Why it works');
    expect(html).toContain('<h1 id="getting-started">Getting Started</h1>');
    expect(html).toContain('<h2 id="why-it-works">Why it works</h2>');
  });

  it('renders paragraphs and joins wrapped lines', () => {
    expect(renderMarkdown('one\ntwo')).toContain('<p>one\ntwo</p>');
  });

  it('renders unordered lists', () => {
    const html = renderMarkdown('- alpha\n- beta');
    expect(html).toContain('<ul class="md-list">');
    expect(html).toContain('<li>alpha</li>');
    expect(html).toContain('<li>beta</li>');
  });

  it('renders ordered lists', () => {
    const html = renderMarkdown('1. first\n2. second');
    expect(html).toContain('<ol class="md-list">');
    expect(html).toContain('<li>first</li>');
  });

  it('renders task lists with the source line recorded', () => {
    const html = renderMarkdown('- [ ] todo\n- [x] done');
    expect(html).toContain('type="checkbox" data-task-line="0"');
    expect(html).toContain('type="checkbox" data-task-line="1" checked');
  });

  it('renders fenced code without interpreting its contents', () => {
    const html = renderMarkdown('```ts\nconst a = *1*;\n# not a heading\nconst el = <div>;\n```');
    expect(html).toContain('data-lang="ts"');
    expect(html).toContain('const a = *1*;');
    expect(html).not.toContain('<h1');
    expect(html).toContain('&lt;');
  });

  it('renders tables with alignment', () => {
    const html = renderMarkdown(['| A | B |', '| :-- | --: |', '| 1 | 2 |'].join('\n'));
    expect(html).toContain('<table class="md-table">');
    expect(html).toContain('<th style="text-align:left">A</th>');
    expect(html).toContain('<th style="text-align:right">B</th>');
    expect(html).toContain('<td style="text-align:left">1</td>');
  });

  it('renders blockquotes including nested content', () => {
    const html = renderMarkdown('> quoted **text**\n> more');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<strong>text</strong>');
  });

  it('renders horizontal rules', () => {
    expect(renderMarkdown('a\n\n---\n\nb')).toContain('<hr />');
  });

  it('escapes HTML in note content', () => {
    const html = renderMarkdown('<script>alert(1)</script>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('renderInline', () => {
  it('renders emphasis, strong, strikethrough and highlight', () => {
    expect(renderInline('**b**')).toBe('<strong>b</strong>');
    expect(renderInline('*i*')).toBe('<em>i</em>');
    expect(renderInline('~~gone~~')).toBe('<del>gone</del>');
    expect(renderInline('==mark==')).toBe('<mark>mark</mark>');
  });

  it('does not treat snake_case words as emphasis', () => {
    expect(renderInline('some_variable_name')).toBe('some_variable_name');
  });

  it('renders inline code literally', () => {
    expect(renderInline('use `[[not a link]]` here')).toBe(
      'use <code class="md-inline-code">`[[not a link]]`</code> here',
    );
  });

  it('does not throw on stray code token delimiters', () => {
    expect(() => renderInline('\u00000\u0000')).not.toThrow();
    expect(renderInline('\u000099999\u0000')).toBe('\u000099999\u0000');
  });

  it('renders markdown links and blocks javascript: URLs', () => {
    expect(renderInline('[site](https://example.org)')).toContain('href="https://example.org"');
    expect(renderInline('[bad](javascript:alert(1))')).not.toContain('<a ');
  });

  it('rejects control-character-obfuscated URL schemes', () => {
    for (const code of [0x00, 0x01, 0x0b, 0x0c, 0x7f, 0x85]) {
      const payload = `[bad](${String.fromCharCode(code)}javascript:alert(1))`;
      expect(renderInline(payload)).not.toContain('<a ');
      expect(renderInline(payload)).not.toContain('href=');
    }
    expect(renderInline('[bad](https://example.org/a\u0001javascript:alert(1))')).not.toContain('<a ');
    expect(renderInline('[bad](java\u0001script:alert(1))')).not.toContain('<a ');
  });

  it('renders images', () => {
    const html = renderInline('![alt text](img/a.png)');
    expect(html).toContain('<img class="md-image"');
    expect(html).toContain('alt="alt text"');
  });

  it('renders resolved and unresolved wikilinks differently', () => {
    const known = renderMarkdown('[[Dashboard]]', { resolveWikiLink: () => true });
    expect(known).toContain('class="md-wikilink"');
    expect(known).toContain('data-wikilink="Dashboard"');

    const unknown = renderMarkdown('[[Missing]]', { resolveWikiLink: () => false });
    expect(unknown).toContain('is-unresolved');
  });

  it('renders aliases and heading fragments', () => {
    const html = renderMarkdown('[[Search#Syntax|Searching]]');
    expect(html).toContain('>Searching#Syntax</a>');
  });

  it('renders embeds through the context, falling back to a span', () => {
    const html = renderMarkdown('![[Diagram]]', {
      renderEmbed: (target) => (target === 'Diagram' ? '<figure class="md-figure"></figure>' : null),
    });
    expect(html).toContain('<figure class="md-figure">');

    const fallback = renderMarkdown('![[Other]]');
    expect(fallback).toContain('class="md-embed');
  });
});
