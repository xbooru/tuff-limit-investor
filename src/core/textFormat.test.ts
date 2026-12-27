import { describe, expect, it } from 'vitest';
import { applyTextFormat } from './textFormat';

describe('selection formatting', () => {
  it('wraps and unwraps bold', () => {
    const wrapped = applyTextFormat('привет мир', 0, 6, 'bold');
    expect(wrapped).toMatchObject({ from: 0, to: 6, insert: '**привет**', anchor: 2, head: 8 });
    const unwrapped = applyTextFormat('**привет** мир', 2, 8, 'bold');
    expect(unwrapped).toMatchObject({ from: 0, to: 10, insert: 'привет' });
  });

  it('wraps italic and does not treat bold as italic', () => {
    expect(applyTextFormat('текст', 0, 5, 'italic')?.insert).toBe('*текст*');
    const insideBold = applyTextFormat('**жирный**', 2, 8, 'italic');
    expect(insideBold).toMatchObject({ from: 2, to: 8, insert: '*жирный*' });
  });

  it('adds a link and places the caret in the URL parentheses', () => {
    const change = applyTextFormat('Lava', 0, 4, 'link');
    expect(change).toMatchObject({ insert: '[Lava]()', anchor: 7, head: 7 });
  });

  it('numbers non-empty selected lines and preserves indentation and blank lines', () => {
    const change = applyTextFormat('один\n\n  два\nтри', 0, 15, 'ordered-list');
    expect(change?.insert).toBe('1. один\n\n  2. два\n3. три');
  });

  it('makes bullets and toggles them off', () => {
    const made = applyTextFormat('один\nдва', 0, 7, 'bullet-list');
    expect(made?.insert).toBe('- один\n- два');
    const stripped = applyTextFormat('- один\n- два', 0, 12, 'bullet-list');
    expect(stripped?.insert).toBe('один\nдва');
  });

  it('converts bullets to ordered list numbers', () => {
    const change = applyTextFormat('- один\n- два', 0, 12, 'ordered-list');
    expect(change?.insert).toBe('1. один\n2. два');
  });

  it('ignores collapsed and invalid selections', () => {
    expect(applyTextFormat('текст', 2, 2, 'bold')).toBeNull();
    expect(applyTextFormat('текст', 0, 99, 'italic')).toBeNull();
    expect(applyTextFormat('   \n', 0, 3, 'ordered-list')).toBeNull();
  });
});
