import { XMLParser, XMLValidator } from 'fast-xml-parser';

/** 最大 XML 嵌套深度，防止极端嵌套耗尽调用栈。 */
const MAX_XML_DEPTH = 512;

export interface XmlElement {
  readonly name: string;
  readonly prefix: string;
  readonly localName: string;
  readonly attrs: Record<string, string>;
  readonly children: XmlNode[];
}

export type XmlNode = XmlElement | string;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 解码 XML 五个预定义实体与十进制/十六进制数字字符引用。 */
export function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text.replace(
    /&(#(?:[xX][0-9a-fA-F]+|\d+)|amp|lt|gt|quot|apos);/g,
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
      if (body.startsWith('#')) {
        const isHex = body[1] === 'x' || body[1] === 'X';
        const code = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
        if (
          Number.isInteger(code) &&
          code >= 0 &&
          code <= 0x10ffff &&
          !(code >= 0xd800 && code <= 0xdfff)
        ) {
          try {
            return String.fromCodePoint(code);
          } catch {
            return match;
          }
        }
      }
      return match;
    }
  );
}

function invalidXmlError(partName: string): Error {
  return new Error(`PPTX 文件损坏：${partName} XML 格式无效`);
}

function invalidRootError(partName: string): Error {
  return new Error(`PPTX 文件损坏：${partName} XML 格式无效（根节点无效）`);
}

function splitName(name: string): { prefix: string; localName: string } {
  const colon = name.indexOf(':');
  if (colon > 0 && colon < name.length - 1) {
    return { prefix: name.slice(0, colon), localName: name.slice(colon + 1) };
  }
  return { prefix: '', localName: name };
}

/** fast-xml-parser 5 保留顺序输出使用 `{ tag: children, ':@': attrs }` 形式。 */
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
  maxNestedTags: MAX_XML_DEPTH + 64
} as const;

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

function convertRawNodes(rawNodes: unknown, depth: number, partName: string): XmlNode[] {
  if (!Array.isArray(rawNodes)) return [];
  if (depth > MAX_XML_DEPTH) {
    throw new Error(`PPTX 文件损坏：${partName} XML 格式无效（嵌套过深）`);
  }
  const result: XmlNode[] = [];
  for (const raw of rawNodes) {
    if (!isRecord(raw)) continue;
    if ('#text' in raw) {
      const text = raw['#text'];
      if (typeof text === 'string') result.push(decodeXmlEntities(text));
      continue;
    }
    if ('#cdata' in raw) {
      result.push(cdataText(raw['#cdata']));
      continue;
    }
    if ('#comment' in raw) continue;

    const tagName = Object.keys(raw).find((key) => key !== ':@' && !key.startsWith('#'));
    if (!tagName) continue;
    const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
    const rawAttrs = raw[':@'];
    if (isRecord(rawAttrs)) {
      for (const [key, value] of Object.entries(rawAttrs)) {
        attrs[key] = decodeXmlEntities(typeof value === 'string' ? value : String(value));
      }
    }
    const { prefix, localName } = splitName(tagName);
    const children = convertRawNodes(raw[tagName], depth + 1, partName);
    result.push({ name: tagName, prefix, localName, attrs, children });
  }
  return result;
}

/**
 * 校验 XML 格式（含 close tag 栈、单根、根节点名称），拒绝 DOCTYPE/ENTITY，
 * 再解析为保留文档顺序的轻量 DOM。
 */
export function parseXmlPart(source: string, partName: string, expectedRoot: string): XmlElement {
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  if (!text.trim()) throw invalidXmlError(partName);

  const withoutCommentsAndCdata = text
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '');
  if (/<!DOCTYPE\b/i.test(withoutCommentsAndCdata) || /<!ENTITY\b/i.test(withoutCommentsAndCdata)) {
    throw new Error(
      `PPTX 文件损坏：${partName} XML 格式无效（不支持 DOCTYPE/ENTITY 声明）`
    );
  }

  let validation: ReturnType<typeof XMLValidator.validate>;
  try {
    validation = XMLValidator.validate(text, { allowBooleanAttributes: false });
  } catch {
    throw invalidXmlError(partName);
  }
  if (validation !== true) throw invalidXmlError(partName);

  let parsed: unknown;
  try {
    parsed = new XMLParser(XML_PARSER_OPTIONS).parse(text);
  } catch {
    throw invalidXmlError(partName);
  }

  const nodes = convertRawNodes(parsed, 1, partName);
  const elements: XmlElement[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      if (node.trim().length > 0) throw invalidXmlError(partName);
      continue;
    }
    elements.push(node);
  }
  if (elements.length !== 1) {
    throw invalidXmlError(partName);
  }
  const root = elements[0]!;
  if (root.localName !== expectedRoot) throw invalidRootError(partName);
  return root;
}

export function decodePartBytes(bytes: Uint8Array, partName: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw invalidXmlError(partName);
  }
}

export function parseXmlBytes(
  bytes: Uint8Array,
  partName: string,
  expectedRoot: string
): XmlElement {
  return parseXmlPart(decodePartBytes(bytes, partName), partName, expectedRoot);
}

export function isElement(node: XmlNode): node is XmlElement {
  return typeof node !== 'string';
}

export function elementChildren(element: XmlElement): XmlElement[] {
  return element.children.filter(isElement);
}

export function directChild(
  element: XmlElement,
  localName: string,
  prefix?: string
): XmlElement | undefined {
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.localName !== localName) continue;
    if (prefix !== undefined && child.prefix !== prefix) continue;
    return child;
  }
  return undefined;
}

export function findDescendant(
  element: XmlElement,
  localName: string,
  prefix?: string
): XmlElement | undefined {
  for (const child of element.children) {
    if (!isElement(child)) continue;
    if (child.localName === localName && (prefix === undefined || child.prefix === prefix)) {
      return child;
    }
    const nested = findDescendant(child, localName, prefix);
    if (nested) return nested;
  }
  return undefined;
}

export function findDescendants(
  element: XmlElement,
  localName: string,
  prefix?: string
): XmlElement[] {
  const result: XmlElement[] = [];
  const visit = (node: XmlElement): void => {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      if (child.localName === localName && (prefix === undefined || child.prefix === prefix)) {
        result.push(child);
      }
      visit(child);
    }
  };
  visit(element);
  return result;
}

export function attrByLocalName(
  element: XmlElement,
  localName: string,
  prefix?: string
): string | undefined {
  for (const [key, value] of Object.entries(element.attrs)) {
    const colon = key.indexOf(':');
    const keyPrefix = colon > 0 ? key.slice(0, colon) : '';
    const keyLocal = colon > 0 ? key.slice(colon + 1) : key;
    if (keyLocal !== localName) continue;
    if (prefix !== undefined && keyPrefix !== prefix) continue;
    return value;
  }
  return undefined;
}

export function textContent(element: XmlElement): string {
  let output = '';
  for (const child of element.children) {
    output += isElement(child) ? textContent(child) : child;
  }
  return output;
}
