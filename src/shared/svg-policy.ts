/**
 * 平台无关的 SVG 安全策略单一真相源。
 * 主进程存储校验（svg-safety.ts）与渲染端消毒（sanitize.ts）共享同一套禁用标签/属性、
 * 命名空间、事件属性、URI、CSS 与 XML 实体判定，避免两端口径漂移。
 */
export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
export const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';
export const XMLNS_NAMESPACE = 'http://www.w3.org/2000/xmlns/';
export const MAX_SVG_DEPTH = 128;

export const SVG_FORBIDDEN_TAGS = Object.freeze([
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
] as const);

export const SVG_FORBIDDEN_ATTRS = Object.freeze([
  'srcdoc',
  'action',
  'formaction',
  'ping',
  'srcset',
  'data',
  'background',
  'poster',
  'xml:base'
] as const);

export const SVG_FORBIDDEN_TAG_SET: ReadonlySet<string> = new Set(SVG_FORBIDDEN_TAGS);
export const SVG_FORBIDDEN_ATTR_SET: ReadonlySet<string> = new Set(SVG_FORBIDDEN_ATTRS);

export function getSvgAttributeLocalName(name: string): string {
  const lower = name.toLowerCase();
  const colon = lower.indexOf(':');
  return colon > 0 ? lower.slice(colon + 1) : lower;
}

/** 命名空间标签（含冒号）与禁用标签一律不可用。 */
export function isDisallowedSvgTagName(rawName: string): boolean {
  const lower = rawName.toLowerCase();
  if (lower.length === 0 || lower.includes(':')) return true;
  return SVG_FORBIDDEN_TAG_SET.has(lower);
}

/** 同时检查事件属性全名与本地名（如 xlink:onload、foo:action 均被拒绝）。 */
export function isForbiddenSvgAttribute(name: string): boolean {
  const lower = name.toLowerCase();
  if (lower.length === 0) return true;
  const localName = getSvgAttributeLocalName(lower);
  return (
    lower.startsWith('on') ||
    localName.startsWith('on') ||
    SVG_FORBIDDEN_ATTR_SET.has(lower) ||
    SVG_FORBIDDEN_ATTR_SET.has(localName)
  );
}

/** 仅允许标准 SVG 命名空间与 xlink 命名空间声明；其他 xmlns:* 一律视为不安全。 */
export function isAllowedSvgNamespaceDeclaration(name: string, value: string): boolean {
  const lower = name.toLowerCase();
  if (lower === 'xmlns') return value === SVG_NAMESPACE;
  if (lower === 'xmlns:xlink') return value === XLINK_NAMESPACE;
  if (lower.startsWith('xmlns:')) return false;
  return true;
}

/** 仅允许同文档片段引用（#id）或内嵌光栅 data 图；外链、javascript:、SVG data 一律拒绝。 */
export function isSafeSvgUri(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.startsWith('#')) return true;
  return /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=_\-\s]+$/i.test(trimmed);
}

function decodeXmlEntitiesStrict(value: string): string {
  if (!value.includes('&')) return value;
  const remaining = value.replace(
    /&(?:#(?:x[0-9a-fA-F]+|\d+)|amp|lt|gt|quot|apos);/g,
    ''
  );
  if (remaining.includes('&')) {
    throw new Error('SVG 产物包含未声明的 XML 实体');
  }
  return value.replace(
    /&(#(?:x[0-9a-fA-F]+|\d+)|amp|lt|gt|quot|apos);/g,
    (match, body: string): string => {
      switch (body) {
        case 'amp':
          return '&';
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        default:
          break;
      }
      const isHex = body[1] === 'x' || body[1] === 'X';
      const code = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (
        Number.isInteger(code) &&
        code > 0 &&
        code <= 0x10ffff &&
        !(code >= 0xd800 && code <= 0xdfff)
      ) {
        return String.fromCodePoint(code);
      }
      throw new Error('SVG 产物包含非法字符实体');
    }
  );
}

export { decodeXmlEntitiesStrict };

function decodeCssEscapes(input: string): string {
  return input
    .replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ' ';
      return String.fromCodePoint(code);
    })
    .replace(/\\([^\n\r\f0-9a-fA-F])/g, '$1');
}

export function normalizeCssForInspection(value: string): string {
  const withoutComments = value.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return decodeCssEscapes(withoutComments).toLowerCase();
}

export function hasOnlySafeCssUrls(normalizedCss: string): boolean {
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
    if (!isSafeSvgUri(target)) return false;
    safeCount += 1;
  }
  const mentions = normalizedCss.match(/url\s*\(/g)?.length ?? 0;
  return safeCount === mentions;
}

export function isSafeSvgStyleAttribute(value: string): boolean {
  const normalized = normalizeCssForInspection(value);
  if (/\burl\s*\(/.test(normalized)) return false;
  if (/@import\b/.test(normalized)) return false;
  if (/\bexpression\s*\(/.test(normalized)) return false;
  if (/(?:javascript|vbscript)\s*:/.test(normalized)) return false;
  if (/behavior\s*:|-moz-binding|-o-link\s*:/.test(normalized)) return false;
  return true;
}

export function isSafeSvgStyleSheet(text: string): boolean {
  return hasOnlySafeCssUrls(normalizeCssForInspection(text));
}

export function isSafeSvgAttribute(name: string, value: string): boolean {
  const lowerName = name.toLowerCase();
  if (isForbiddenSvgAttribute(lowerName)) return false;
  if (!isAllowedSvgNamespaceDeclaration(lowerName, value)) return false;
  if (lowerName === 'style') {
    if (!isSafeSvgStyleAttribute(value)) return false;
  }
  if (lowerName === 'href' || lowerName === 'src' || lowerName.endsWith(':href')) {
    if (!isSafeSvgUri(value)) return false;
  }
  if (/url\s*\(/i.test(value) && !hasOnlySafeCssUrls(normalizeCssForInspection(value))) {
    return false;
  }
  return true;
}

export function isSafeSvgHrefAttribute(name: string, value: string): boolean {
  return getSvgAttributeLocalName(name) === 'href' && isSafeSvgUri(value);
}

export function hasSafeSvgHref(
  attributes: ReadonlyArray<{ readonly name: string; readonly value: string }>
): boolean {
  return attributes.some((attribute) =>
    isSafeSvgHrefAttribute(attribute.name, attribute.value)
  );
}

export function hasForbiddenSvgDoctypeOrEntity(text: string): boolean {
  const withoutCommentsAndCdata = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  return (
    /<!DOCTYPE\b/i.test(withoutCommentsAndCdata) ||
    /<!ENTITY\b/i.test(withoutCommentsAndCdata)
  );
}

export function hasForbiddenSvgProcessingInstruction(text: string): boolean {
  const withoutXmlDeclaration = text.replace(/^\s*<\?xml[\s\S]*?\?>/, '');
  return /<\?[\s\S]*?\?>/.test(withoutXmlDeclaration.replace(/<!--[\s\S]*?-->/g, ''));
}
