import { XMLParser, XMLValidator } from 'fast-xml-parser';

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const XLINK_NAMESPACE = 'http://www.w3.org/1999/xlink';

const FORBIDDEN_TAGS: ReadonlySet<string> = new Set([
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
]);

const FORBIDDEN_ATTRS: ReadonlySet<string> = new Set([
  'srcdoc',
  'action',
  'formaction',
  'ping',
  'srcset',
  'data',
  'background',
  'poster',
  'xml:base'
]);

const XML_PARSER_OPTIONS = {
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '',
  textNodeName: '#text',
  cdataPropName: '#cdata',
  trimValues: false,
  parseTagValue: false,
  parseAttributeValue: false,
  processEntities: false,
  htmlEntities: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  maxNestedTags: 160
} as const;

const MAX_SVG_DEPTH = 128;

function invalidSvg(message = 'SVG 产物包含不安全或不合法内容'): Error {
  return new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeXmlEntitiesStrict(value: string): string {
  if (!value.includes('&')) return value;
  const remaining = value.replace(
    /&(?:#(?:x[0-9a-fA-F]+|\d+)|amp|lt|gt|quot|apos);/g,
    ''
  );
  if (remaining.includes('&')) {
    throw invalidSvg('SVG 产物包含未声明的 XML 实体');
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
      throw invalidSvg('SVG 产物包含非法字符实体');
    }
  );
}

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

function cdataText(raw: unknown): string {
  if (typeof raw === 'string') return raw;
  if (!Array.isArray(raw)) return '';
  let output = '';
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const text = item['#text'];
    if (typeof text === 'string') output += text;
  }
  return output;
}

interface ParsedAttribute {
  name: string;
  localName: string;
  value: string;
}

interface ValidatedElement {
  tag: string;
  attributes: ParsedAttribute[];
}

function elementKey(raw: Record<string, unknown>): string {
  const keys = Object.keys(raw).filter((key) => key !== ':@' && !key.startsWith('#'));
  if (keys.length !== 1) throw invalidSvg();
  return keys[0]!;
}

function parseAttributes(raw: Record<string, unknown>): ParsedAttribute[] {
  const attrs = raw[':@'];
  if (attrs === undefined) return [];
  if (!isRecord(attrs)) throw invalidSvg();
  return Object.entries(attrs).map(([name, rawValue]) => {
    const lowerName = name.toLowerCase();
    const value = decodeXmlEntitiesStrict(typeof rawValue === 'string' ? rawValue : String(rawValue));
    const colon = lowerName.indexOf(':');
    const localName = colon > 0 ? lowerName.slice(colon + 1) : lowerName;
    if (
      !lowerName ||
      lowerName.startsWith('on') ||
      localName.startsWith('on') ||
      FORBIDDEN_ATTRS.has(lowerName) ||
      FORBIDDEN_ATTRS.has(localName)
    ) {
      throw invalidSvg();
    }
    if (lowerName === 'xmlns') {
      if (value !== SVG_NAMESPACE) throw invalidSvg();
    } else if (lowerName === 'xmlns:xlink') {
      if (value !== XLINK_NAMESPACE) throw invalidSvg();
    } else if (lowerName.startsWith('xmlns:')) {
      throw invalidSvg();
    }
    if (lowerName === 'style') {
      if (!isSafeStyleAttribute(value)) throw invalidSvg();
    }
    if (lowerName === 'href' || lowerName === 'src' || lowerName.endsWith(':href')) {
      if (!isSafeUri(value)) throw invalidSvg();
    }
    if (/url\s*\(/i.test(value) && !hasOnlySafeCssUrls(normalizeCssForInspection(value))) {
      throw invalidSvg();
    }
    return { name: lowerName, localName, value };
  });
}

function validateElement(raw: Record<string, unknown>, depth: number): ValidatedElement {
  if (depth > MAX_SVG_DEPTH) throw invalidSvg('SVG 产物嵌套过深');
  const rawName = elementKey(raw);
  if (rawName.includes(':')) throw invalidSvg();
  const tag = rawName.toLowerCase();
  if (FORBIDDEN_TAGS.has(tag)) throw invalidSvg();
  const attributes = parseAttributes(raw);

  const rawChildren = raw[rawName];
  if (tag === 'style') {
    let css = '';
    if (rawChildren !== undefined) {
      if (!Array.isArray(rawChildren)) throw invalidSvg();
      for (const child of rawChildren) {
        if (!isRecord(child)) throw invalidSvg();
        if ('#text' in child) {
          css += decodeXmlEntitiesStrict(String(child['#text'] ?? ''));
        } else if ('#cdata' in child) {
          css += decodeXmlEntitiesStrict(cdataText(child['#cdata']));
        } else if ('#comment' in child) {
          continue;
        } else {
          throw invalidSvg();
        }
      }
    }
    if (!hasOnlySafeCssUrls(normalizeCssForInspection(css))) throw invalidSvg();
    return { tag, attributes };
  }

  if (tag === 'image' || tag === 'feimage') {
    const hasSafeHref = attributes.some(
      (attribute) => attribute.localName === 'href' && isSafeUri(attribute.value)
    );
    if (!hasSafeHref) throw invalidSvg();
  }

  if (rawChildren !== undefined) {
    if (!Array.isArray(rawChildren)) throw invalidSvg();
    for (const child of rawChildren) {
      if (!isRecord(child)) throw invalidSvg();
      if ('#text' in child) {
        decodeXmlEntitiesStrict(String(child['#text'] ?? ''));
        continue;
      }
      if ('#cdata' in child) {
        decodeXmlEntitiesStrict(cdataText(child['#cdata']));
        continue;
      }
      if ('#comment' in child) continue;
      validateElement(child, depth + 1);
    }
  }
  return { tag, attributes };
}

/**
 * 主进程落盘/打开/导出前的 SVG 严格校验：
 * 仅接受结构良好、无 DOCTYPE/ENTITY/PI、单 `<svg>` 根、符合允许策略的 SVG 源码。
 */
export function validateSvgForStorage(source: unknown): string {
  if (typeof source !== 'string') throw invalidSvg('SVG 产物源码必须是文本');
  const text = source.trim();
  if (text.length === 0) throw invalidSvg('SVG 产物源码不能为空');
  if (text.includes('\0')) throw invalidSvg();

  const withoutCommentsAndCdata = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  if (/<!DOCTYPE\b/i.test(withoutCommentsAndCdata) || /<!ENTITY\b/i.test(withoutCommentsAndCdata)) {
    throw invalidSvg('SVG 产物不支持 DOCTYPE/ENTITY 声明');
  }
  const withoutXmlDeclaration = text.replace(/^\s*<\?xml[\s\S]*?\?>/, '');
  if (/<\?[\s\S]*?\?>/.test(withoutXmlDeclaration.replace(/<!--[\s\S]*?-->/g, ''))) {
    throw invalidSvg();
  }

  let validation: ReturnType<typeof XMLValidator.validate>;
  try {
    validation = XMLValidator.validate(text, { allowBooleanAttributes: false });
  } catch {
    throw invalidSvg('SVG 产物 XML 格式无效');
  }
  if (validation !== true) throw invalidSvg('SVG 产物 XML 格式无效');

  let parsed: unknown;
  try {
    parsed = new XMLParser(XML_PARSER_OPTIONS).parse(text);
  } catch {
    throw invalidSvg('SVG 产物 XML 解析失败');
  }
  if (!Array.isArray(parsed)) throw invalidSvg();

  let rootSeen = false;
  for (const raw of parsed) {
    if (!isRecord(raw)) throw invalidSvg();
    if ('#text' in raw) {
      if (decodeXmlEntitiesStrict(String(raw['#text'] ?? '')).trim().length > 0) throw invalidSvg();
      continue;
    }
    if ('#comment' in raw) continue;
    if ('#cdata' in raw) {
      if (decodeXmlEntitiesStrict(cdataText(raw['#cdata'])).trim().length > 0) throw invalidSvg();
      continue;
    }
    if (rootSeen) throw invalidSvg();
    const root = validateElement(raw, 0);
    if (root.tag !== 'svg') throw invalidSvg('SVG 产物根元素必须是 svg');
    rootSeen = true;
  }
  if (!rootSeen) throw invalidSvg('SVG 产物缺少 svg 根元素');
  return text;
}
