import { XMLParser, XMLValidator } from 'fast-xml-parser';
import {
  MAX_SVG_DEPTH,
  decodeXmlEntitiesStrict,
  hasForbiddenSvgDoctypeOrEntity,
  hasForbiddenSvgProcessingInstruction,
  hasSafeSvgHref,
  isDisallowedSvgTagName,
  isSafeSvgAttribute,
  isSafeSvgStyleSheet
} from '../../shared/svg-policy';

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

function invalidSvg(message = 'SVG 产物包含不安全或不合法内容'): Error {
  return new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
    if (!isSafeSvgAttribute(lowerName, value)) throw invalidSvg();
    return { name: lowerName, value };
  });
}

function validateElement(raw: Record<string, unknown>, depth: number): ValidatedElement {
  if (depth > MAX_SVG_DEPTH) throw invalidSvg('SVG 产物嵌套过深');
  const rawName = elementKey(raw);
  if (isDisallowedSvgTagName(rawName)) throw invalidSvg();
  const tag = rawName.toLowerCase();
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
    if (!isSafeSvgStyleSheet(css)) throw invalidSvg();
    return { tag, attributes };
  }

  if ((tag === 'image' || tag === 'feimage') && !hasSafeSvgHref(attributes)) {
    throw invalidSvg();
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
 * 仅接受结构良好、无 DOCTYPE/ENTITY/PI、单 `<svg>` 根、符合共享安全策略的 SVG 源码。
 */
export function validateSvgForStorage(source: unknown): string {
  if (typeof source !== 'string') throw invalidSvg('SVG 产物源码必须是文本');
  const text = source.trim();
  if (text.length === 0) throw invalidSvg('SVG 产物源码不能为空');
  if (text.includes('\0')) throw invalidSvg();

  if (hasForbiddenSvgDoctypeOrEntity(text)) {
    throw invalidSvg('SVG 产物不支持 DOCTYPE/ENTITY 声明');
  }
  if (hasForbiddenSvgProcessingInstruction(text)) {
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
