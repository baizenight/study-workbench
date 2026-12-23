// fast-xml-parser 薄封装：严格 XML 校验 + preserveOrder 元素树遍历工具。
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { assert } from './shared.mjs';

export const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const XML_PARSER = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  trimValues: false
});

export function assertXmlWellFormed(xml, label) {
  if (typeof xml !== 'string' || xml.length === 0) {
    throw new Error(`${label}: XML 内容为空`);
  }
  const result = XMLValidator.validate(xml);
  if (result !== true) {
    const detail = result && result.err ? `${result.err.msg}（行 ${result.err.line} 列 ${result.err.col}）` : '未知错误';
    throw new Error(`${label}: XML 结构非法：${detail}`);
  }
  return true;
}

export function parseXml(xml) {
  return XML_PARSER.parse(xml);
}

export function tagName(node) {
  if (!node || typeof node !== 'object') return null;
  for (const key of Object.keys(node)) {
    if (key === '#text' || key === ':@') continue;
    if (/^[A-Za-z_][\w:.-]*$/.test(key)) return key;
  }
  return null;
}

export function rawChildren(node) {
  const name = tagName(node);
  if (!name) return [];
  const children = node[name];
  return Array.isArray(children) ? children : [];
}

export function childElements(node) {
  return rawChildren(node).filter((child) => tagName(child) !== null);
}

export function childrenNamed(node, name) {
  return childElements(node).filter((child) => tagName(child) === name);
}

export function findElements(nodes, name, results = []) {
  const list = Array.isArray(nodes) ? nodes : [nodes];
  for (const node of list) {
    if (tagName(node) === name) results.push(node);
    for (const child of childElements(node)) findElements([child], name, results);
  }
  return results;
}

export function textOf(node) {
  if (!node || typeof node !== 'object') return '';
  if (Object.prototype.hasOwnProperty.call(node, '#text')) return String(node['#text'] ?? '');
  let output = '';
  for (const child of rawChildren(node)) {
    if (tagName(child) === null) {
      if (Object.prototype.hasOwnProperty.call(child, '#text')) output += String(child['#text'] ?? '');
    } else {
      output += textOf(child);
    }
  }
  return output;
}

export function assertContains(haystack, needle, label) {
  assert(typeof haystack === 'string' && haystack.includes(needle), label);
  return true;
}
