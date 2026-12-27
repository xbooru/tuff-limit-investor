import { describe, expect, it } from 'vitest';
import {
  FILE_DECORATION_SVG_URL_MAX_LENGTH,
  FILE_DECORATION_TEXT_MAX_CODE_POINTS,
  isSvgMaskDecoration,
  normalizeFileDecoration,
} from './fileDecoration';

const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M2 2h20v20H2z" fill="currentColor"/></svg>';
const svgUrl = `data:image/svg+xml,${encodeURIComponent(svg)}`;

describe('normalizeFileDecoration', () => {
  it('accepts a short text/emoji fallback and valid tile colors', () => {
    expect(normalizeFileDecoration('★')).toEqual({ icon: '★' });
    expect(normalizeFileDecoration({ icon: '📌', color: '#abc' })).toEqual({ icon: '📌', color: '#abc' });
    expect(normalizeFileDecoration({ icon: 'A', color: '#11223344' })).toEqual({ icon: 'A', color: '#11223344' });
    expect(normalizeFileDecoration({ icon: 'A', color: 'rgb(12, 34, 56)' })).toEqual({ icon: 'A', color: 'rgb(12, 34, 56)' });
    expect(normalizeFileDecoration({ icon: 'A', color: 'rgba(12,34,56,0.5)' })).toEqual({ icon: 'A', color: 'rgba(12,34,56,0.5)' });
    expect(normalizeFileDecoration({ icon: 'A', color: 'var(--color-accent)' })).toEqual({ icon: 'A', color: 'var(--color-accent)' });
  });

  it('accepts a validated monochrome SVG data URL in urlencoded and base64 forms', () => {
    expect(normalizeFileDecoration(svgUrl)).toEqual({ icon: svgUrl });
    const base64 = `data:image/svg+xml;base64,${btoa(svg)}`;
    expect(normalizeFileDecoration(base64)).toEqual({ icon: base64 });
    const utf8 = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    expect(normalizeFileDecoration(utf8)).toEqual({ icon: utf8 });
    expect(isSvgMaskDecoration(svgUrl)).toBe(true);
    expect(isSvgMaskDecoration('★')).toBe(false);
  });

  it('rejects scripts, event handlers, links, foreignObject, styles and external URLs', () => {
    const unsafe = [
      '<svg><script>alert(1)</script></svg>',
      '<svg onload="alert(1)"><path d="M0 0"/></svg>',
      '<svg><a href="https://example.com"><path d="M0 0"/></a></svg>',
      '<svg><image href="https://example.com/a.png"/></svg>',
      '<svg><foreignObject><p>x</p></foreignObject></svg>',
      '<svg><style>path { fill: red; }</style><path d="M0 0"/></svg>',
      '<svg><path d="M0 0" style="fill: red"/></svg>',
      '<svg><path d="M0 0" fill="url(https://example.com/a.svg#x)"/></svg>',
      '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg/>',
      '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0" fill="http://example.com/x"/></svg>',
      '<svg><set attributeName="onload" to="alert(1)"/></svg>',
      '<svg><animate attributeName="href" to="javascript:alert(1)"/></svg>',
    ];
    for (const markup of unsafe) {
      expect(normalizeFileDecoration(`data:image/svg+xml,${encodeURIComponent(markup)}`)).toBeNull();
    }
  });

  it('rejects oversized, malformed and non-SVG data URLs', () => {
    const tooLong = `data:image/svg+xml,${encodeURIComponent(`<svg>${'a'.repeat(FILE_DECORATION_SVG_URL_MAX_LENGTH)}</svg>`)}`;
    expect(normalizeFileDecoration(tooLong)).toBeNull();
    expect(normalizeFileDecoration('data:image/png;base64,AAAA')).toBeNull();
    expect(normalizeFileDecoration('data:image/svg+xml;base64,%%%')).toBeNull();
    expect(normalizeFileDecoration('data:image/svg+xml')).toBeNull();
    expect(normalizeFileDecoration(`${svgUrl}&x=${'a'.repeat(FILE_DECORATION_SVG_URL_MAX_LENGTH)}`)).toBeNull();
  });

  it('rejects long or control-character text fallbacks', () => {
    expect(normalizeFileDecoration('a'.repeat(FILE_DECORATION_TEXT_MAX_CODE_POINTS))).toEqual({ icon: 'a'.repeat(FILE_DECORATION_TEXT_MAX_CODE_POINTS) });
    expect(normalizeFileDecoration('a'.repeat(FILE_DECORATION_TEXT_MAX_CODE_POINTS + 1))).toBeNull();
    expect(normalizeFileDecoration('a\nb')).toBeNull();
    expect(normalizeFileDecoration('   ')).toBeNull();
  });

  it('ignores invalid colors and invalid result shapes', () => {
    expect(normalizeFileDecoration({ icon: 'A', color: 'red' })).toEqual({ icon: 'A' });
    expect(normalizeFileDecoration({ icon: 'A', color: 'rgb(999,0,0)' })).toEqual({ icon: 'A' });
    expect(normalizeFileDecoration({ icon: 'A', color: 'rgba(0,0,0,2)' })).toEqual({ icon: 'A' });
    expect(normalizeFileDecoration({ icon: 'A', color: 'var(--color-accent, red)' })).toEqual({ icon: 'A' });
    expect(normalizeFileDecoration({ icon: 'A', color: 'url(https://example.com)' })).toEqual({ icon: 'A' });
    expect(normalizeFileDecoration({ icon: 'A', color: 42 })).toEqual({ icon: 'A' });
    expect(normalizeFileDecoration({ icon: 42 })).toBeNull();
    expect(normalizeFileDecoration(null)).toBeNull();
    expect(normalizeFileDecoration(undefined)).toBeNull();
    expect(normalizeFileDecoration([])).toBeNull();
  });
});
