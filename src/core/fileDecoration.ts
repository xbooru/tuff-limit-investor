/**
 * File decorations for the core file tree.
 *
 * A decoration is data only: a short text/emoji fallback or a validated
 * monochrome SVG data URL. HTML, scripts and external resources are never
 * accepted. The host renders SVG icons through a CSS mask and never injects
 * provider markup.
 */

export type FileDecorationKind = 'note' | 'folder';

export interface FileDecoration {
  /** Short text/emoji, or a validated data:image/svg+xml URL. */
  icon: string;
  /** Optional validated CSS color for the icon tile background. */
  color?: string;
}

export type FileDecorationValue =
  | string
  | { icon: string; color?: string }
  | null
  | undefined;

export type FileDecorationProvider = (
  path: string,
  kind: FileDecorationKind,
) => FileDecorationValue;

/** Text/emoji fallback icons are deliberately short. */
export const FILE_DECORATION_TEXT_MAX_CODE_POINTS = 8;
/** Hard cap on the whole data URL, before decoding. */
export const FILE_DECORATION_SVG_URL_MAX_LENGTH = 16_384;

const SVG_DATA_URL_PREFIX = 'data:image/svg+xml';

/** True when a validated decoration icon must be rendered as a CSS mask. */
export function isSvgMaskDecoration(icon: string): boolean {
  return icon.toLowerCase().startsWith(SVG_DATA_URL_PREFIX);
}

function isSafeSvg(svg: string): boolean {
  const lower = svg.toLowerCase();
  if (!/<svg(?:\s|>)/.test(lower)) return false;
  if (/<\?|<!doctype|<!entity/.test(lower)) return false;
  if (/<\s*\/?\s*(?:script|foreignobject|iframe|object|embed|image|style|link|meta|base|audio|video|form|input|button|textarea|select|handler|listener|animate|animatemotion|animatetransform|set|discard)\b/.test(lower)) return false;
  if (/\bon[a-z]+\s*=/.test(lower)) return false;
  if (/\b(?:href|src|srcset|formaction|action)\s*=/.test(lower)) return false;
  if (/\bstyle\s*=/.test(lower)) return false;
  if (/url\s*\(|@import|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:/.test(lower)) return false;
  if (/\\/.test(svg)) return false;
  const withoutNamespaces = lower.replace(
    /xmlns(?::[a-z0-9_-]+)?\s*=\s*["']http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink)["']/g,
    '',
  );
  if (/(?:https?|ftp):\/\/|(?:^|[\s"'=:(])\/\//.test(withoutNamespaces)) return false;
  return true;
}

function validateSvgDataUrl(url: string): string | null {
  if (!isSvgMaskDecoration(url) || url.length > FILE_DECORATION_SVG_URL_MAX_LENGTH) return null;
  const comma = url.indexOf(',');
  if (comma < 0) return null;
  const meta = url.slice(0, comma).toLowerCase();
  const payload = url.slice(comma + 1);
  const params = meta.slice(SVG_DATA_URL_PREFIX.length).split(';').filter(Boolean);
  let base64 = false;
  for (const param of params) {
    if (param === 'base64') base64 = true;
    else if (param === 'utf8' || param === 'charset=utf-8' || param === 'charset=utf8' || param === 'charset=us-ascii') continue;
    else return null;
  }
  let svg: string;
  try {
    if (base64) {
      const binary = atob(payload);
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      svg = new TextDecoder().decode(bytes);
    } else {
      svg = decodeURIComponent(payload);
    }
  } catch {
    return null;
  }
  return isSafeSvg(svg) ? url : null;
}

function normalizeIcon(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const icon = value.trim();
  if (!icon) return null;
  if (/^data:/i.test(icon)) return validateSvgDataUrl(icon);
  if (Array.from(icon).length > FILE_DECORATION_TEXT_MAX_CODE_POINTS) return null;
  if (/[\u0000-\u001f\u007f]/.test(icon)) return null;
  return icon;
}

function normalizeColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const color = value.trim();
  if (!color || color.length > 80) return undefined;
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(color)) return color;
  if (/^var\(\s*--[a-z0-9_-]{1,64}\s*\)$/i.test(color)) return color;
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(\d*\.?\d+))?\s*\)$/i.exec(color);
  if (rgb) {
    const channels = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    const alpha = rgb[4] === undefined ? 1 : Number(rgb[4]);
    if (channels.every((channel) => channel >= 0 && channel <= 255) && Number.isFinite(alpha) && alpha >= 0 && alpha <= 1) {
      return color;
    }
  }
  return undefined;
}

/** Validate and normalize a provider result. Returns null for anything unsafe. */
export function normalizeFileDecoration(value: unknown): FileDecoration | null {
  if (typeof value === 'string') {
    const icon = normalizeIcon(value);
    return icon ? { icon } : null;
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    try {
      const record = value as { icon?: unknown; color?: unknown };
      const icon = normalizeIcon(record.icon);
      if (!icon) return null;
      const color = normalizeColor(record.color);
      return color ? { icon, color } : { icon };
    } catch {
      return null;
    }
  }
  return null;
}
