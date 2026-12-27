import type { CSSProperties } from 'react';
import { isSvgMaskDecoration, type FileDecoration } from '../core/fileDecoration';

/**
 * Renders a validated file-tree decoration. SVG data URLs become a CSS mask
 * (so the glyph inherits `currentColor`); the legacy text/emoji fallback is a
 * plain text node. No provider HTML is ever injected.
 */
export function FileDecorationIcon({ decoration }: { decoration: FileDecoration }) {
  const tileStyle: CSSProperties | undefined = decoration.color ? { background: decoration.color } : undefined;
  if (!isSvgMaskDecoration(decoration.icon)) {
    return (
      <span className="drawer-file-icon-tile" style={tileStyle} aria-hidden="true">
        <span className="drawer-file-icon drawer-file-icon--text">{decoration.icon}</span>
      </span>
    );
  }

  const maskUrl = `url(${JSON.stringify(decoration.icon)})`;
  const maskStyle: CSSProperties = {
    WebkitMaskImage: maskUrl,
    maskImage: maskUrl,
    WebkitMaskRepeat: 'no-repeat',
    maskRepeat: 'no-repeat',
    WebkitMaskPosition: 'center',
    maskPosition: 'center',
    WebkitMaskSize: 'contain',
    maskSize: 'contain',
  };
  return (
    <span className="drawer-file-icon-tile" style={tileStyle} aria-hidden="true">
      <span className="drawer-file-icon drawer-file-icon--mask" style={maskStyle} />
    </span>
  );
}
