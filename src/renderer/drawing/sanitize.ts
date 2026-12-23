import DOMPurify from 'dompurify';
import {
  MAX_SVG_DEPTH,
  SVG_FORBIDDEN_ATTRS,
  SVG_FORBIDDEN_TAGS,
  SVG_NAMESPACE,
  XLINK_NAMESPACE,
  XMLNS_NAMESPACE,
  hasForbiddenSvgDoctypeOrEntity,
  hasForbiddenSvgProcessingInstruction,
  hasSafeSvgHref,
  isDisallowedSvgTagName,
  isSafeSvgAttribute,
  isSafeSvgStyleSheet
} from '../../shared/svg-policy';

const SVG_DATA_URL_PREFIX = 'data:image/svg+xml;charset=utf-8,';

function elementAttributes(element: Element): Array<{ name: string; value: string }> {
  return Array.from(element.attributes).map((attribute) => ({
    name: attribute.name,
    value: attribute.value
  }));
}

function isSafeSvgElementTree(element: Element, depth: number): boolean {
  if (depth > MAX_SVG_DEPTH) return false;
  if (
    isDisallowedSvgTagName(element.tagName) ||
    isDisallowedSvgTagName(element.localName ?? element.tagName)
  ) {
    return false;
  }
  const attributes = elementAttributes(element);
  if (attributes.some((attribute) => !isSafeSvgAttribute(attribute.name, attribute.value))) {
    return false;
  }
  const tag = element.localName.toLowerCase();
  if (tag === 'style' && !isSafeSvgStyleSheet(element.textContent ?? '')) {
    return false;
  }
  if ((tag === 'image' || tag === 'feimage') && !hasSafeSvgHref(attributes)) {
    return false;
  }
  for (const child of Array.from(element.children)) {
    if (!isSafeSvgElementTree(child, depth + 1)) return false;
  }
  return true;
}

function parseSvgDocument(svg: string): Element | null {
  if (typeof DOMParser !== 'function') return null;
  let document: Document;
  try {
    document = new DOMParser().parseFromString(svg, 'image/svg+xml');
  } catch {
    return null;
  }
  if (document.querySelector('parsererror')) return null;
  const root = document.documentElement;
  if (!root || root.localName.toLowerCase() !== 'svg') return null;
  if (!isSafeSvgElementTree(root, 0)) return null;
  return root;
}

/**
 * 渲染端 SVG 净化器：与主进程 validateSvgForStorage 使用同一共享安全策略与相同判定口径。
 * 任何不符合策略的输入直接返回 null（不静默删除危险节点后继续渲染）；通过策略后再经 DOMPurify
 * 消毒并序列化，作为纵深防御。
 */
export function sanitizeSvgMarkup(svg: string): string | null {
  if (typeof svg !== 'string') return null;
  const trimmed = svg.trim();
  if (trimmed.length === 0 || trimmed.includes('\0')) return null;
  if (hasForbiddenSvgDoctypeOrEntity(trimmed) || hasForbiddenSvgProcessingInstruction(trimmed)) {
    return null;
  }
  if (!parseSvgDocument(trimmed)) return null;
  if (typeof DOMPurify.sanitize !== 'function' || DOMPurify.isSupported === false) return null;

  let fragment: DocumentFragment;
  try {
    fragment = DOMPurify.sanitize(trimmed, {
      USE_PROFILES: { svg: true, svgFilters: true },
      RETURN_DOM_FRAGMENT: true,
      FORBID_TAGS: [...SVG_FORBIDDEN_TAGS],
      FORBID_ATTR: [...SVG_FORBIDDEN_ATTRS],
      ADD_DATA_URI_TAGS: ['image']
    }) as unknown as DocumentFragment;
  } catch {
    return null;
  }

  if (!fragment || typeof fragment.querySelector !== 'function') return null;
  const root = fragment.firstElementChild;
  if (!root || root.localName.toLowerCase() !== 'svg') return null;
  if (!isSafeSvgElementTree(root, 0)) return null;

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
