import DOMPurify from 'dompurify';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';
const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
const SVG_DATA_URL_PREFIX = 'data:image/svg+xml;charset=utf-8,';

const FORBIDDEN_TAGS = [
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'a',
  'audio',
  'video',
  'source',
  'track',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'meta',
  'link',
  'base',
  'canvas',
  'animate',
  'animatemotion',
  'animatetransform',
  'set',
  'discard',
  'handler'
] as const;

const FORBIDDEN_ATTRS = ['srcdoc', 'action', 'formaction', 'ping', 'srcset'] as const;

const FORBIDDEN_TAG_SET: ReadonlySet<string> = new Set(FORBIDDEN_TAGS);
const FORBIDDEN_ATTR_SET: ReadonlySet<string> = new Set(FORBIDDEN_ATTRS);

/** 仅允许同文档片段引用（#id）或内嵌光栅 data 图；外链、javascript:、SVG data 一律拒绝。 */
function isSafeUri(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.startsWith('#')) return true;
  return /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=_\-\s]+$/i.test(trimmed);
}

function decodeCssEscapes(input: string): string {
  return input
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' ';
      return String.fromCodePoint(code);
    })
    .replace(/\\([^\n\r\f0-9a-fA-F])/g, '$1');
}

function normalizeCssForInspection(value: string): string {
  const withoutComments = value.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return decodeCssEscapes(withoutComments).toLowerCase();
}

function hasOnlySafeCssUrls(normalizedCss: string): boolean {
  if (/@import\b/.test(normalizedCss)) return false;
  if (/\b(?:expression|image-set|cross-fade)\s*\(/.test(normalizedCss)) return false;
  if (/(?:javascript|vbscript)\s*:/.test(normalizedCss)) return false;
  if (/behavior\s*:|-moz-binding|-o-link\s*:/.test(normalizedCss)) return false;
  if (/<\s*\/?\s*(?:script|style|iframe|foreignobject)\b/.test(normalizedCss)) return false;

  const urlPattern = /url\s*\(\s*(['"]?)([^'")]*)\1\s*\)/g;
  let match: RegExpExecArray | null;
  let safeCount = 0;
  while ((match = urlPattern.exec(normalizedCss)) !== null) {
    const target = (match[2] ?? '').trim();
    if (!isSafeUri(target)) return false;
    safeCount += 1;
  }
  const mentions = normalizedCss.match(/url\s*\(/g)?.length ?? 0;
  return safeCount === mentions;
}

function isSafeStyleAttribute(value: string): boolean {
  const normalized = normalizeCssForInspection(value);
  if (/\burl\s*\(/.test(normalized)) return false;
  if (/@import\b/.test(normalized)) return false;
  if (/\bexpression\s*\(/.test(normalized)) return false;
  if (/(?:javascript|vbscript)\s*:/.test(normalized)) return false;
  if (/behavior\s*:|-moz-binding|-o-link\s*:/.test(normalized)) return false;
  return true;
}

function isSafeStyleSheet(text: string): boolean {
  return hasOnlySafeCssUrls(normalizeCssForInspection(text));
}

function sanitizeElementAttributes(element: Element): void {
  for (const attribute of Array.from(element.attributes)) {
    const name = attribute.name.toLowerCase();
    const value = attribute.value;

    if (
      name.startsWith('on') ||
      FORBIDDEN_ATTR_SET.has(name) ||
      name === 'data' ||
      name === 'background' ||
      name === 'poster' ||
      name === 'xml:base'
    ) {
      element.removeAttribute(attribute.name);
      continue;
    }

    if (name === 'xmlns') {
      if (value !== SVG_NAMESPACE) element.removeAttribute(attribute.name);
      continue;
    }
    if (name === 'xmlns:xlink') {
      if (value !== XLINK_NAMESPACE) element.removeAttribute(attribute.name);
      continue;
    }

    if (name === 'style') {
      if (!isSafeStyleAttribute(value)) element.removeAttribute(attribute.name);
      continue;
    }

    if (name === 'href' || name === 'src' || name.endsWith(':href')) {
      if (!isSafeUri(value)) element.removeAttribute(attribute.name);
      continue;
    }

    if (/url\s*\(/i.test(value) && !hasOnlySafeCssUrls(normalizeCssForInspection(value))) {
      element.removeAttribute(attribute.name);
    }
  }
}

function hasSafeHref(element: Element): boolean {
  return Array.from(element.attributes).some(
    (attribute) =>
      (attribute.localName === 'href' || attribute.name.toLowerCase().endsWith(':href')) &&
      isSafeUri(attribute.value)
  );
}

export function sanitizeSvgMarkup(svg: string): string | null {
  if (typeof svg !== 'string' || svg.trim().length === 0) return null;
  if (typeof DOMPurify.sanitize !== 'function' || DOMPurify.isSupported === false) return null;

  let fragment: DocumentFragment;
  try {
    fragment = DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      RETURN_DOM_FRAGMENT: true,
      FORBID_TAGS: [...FORBIDDEN_TAGS],
      FORBID_ATTR: [...FORBIDDEN_ATTRS],
      ADD_DATA_URI_TAGS: ['image']
    }) as unknown as DocumentFragment;
  } catch {
    return null;
  }

  if (!fragment || typeof fragment.querySelector !== 'function') return null;
  const root = fragment.firstElementChild;
  if (!root || root.localName.toLowerCase() !== 'svg') return null;

  for (const element of Array.from(root.querySelectorAll('*'))) {
    const tag = element.localName.toLowerCase();
    if (FORBIDDEN_TAG_SET.has(tag)) {
      element.remove();
      continue;
    }
    sanitizeElementAttributes(element);
    if (tag === 'style') {
      if (!isSafeStyleSheet(element.textContent ?? '')) element.remove();
      continue;
    }
    if ((tag === 'image' || tag === 'feimage') && !hasSafeHref(element)) {
      element.remove();
    }
  }
  sanitizeElementAttributes(root);

  if (root.getAttribute('xmlns') !== SVG_NAMESPACE) {
    root.setAttribute('xmlns', SVG_NAMESPACE);
  }
  const needsXlink = Array.from(root.querySelectorAll('*')).some((element) =>
    Array.from(element.attributes).some((attribute) => attribute.name.toLowerCase() === 'xlink:href')
  );
  if (needsXlink && !root.getAttribute('xmlns:xlink')) {
    root.setAttributeNS(XMLNS_NAMESPACE, 'xmlns:xlink', XLINK_NAMESPACE);
  }

  let output: string;
  try {
    output = new XMLSerializer().serializeToString(root);
  } catch {
    return null;
  }
  if (!/<svg\b/i.test(output)) return null;
  return output;
}

export function svgToDataUrl(svg: string): string {
  return `${SVG_DATA_URL_PREFIX}${encodeURIComponent(svg)}`;
}
