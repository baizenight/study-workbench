import { attrByLocalName, findDescendants, parseXmlBytes } from './xml';
import type { PptxZipArchive } from './zip';

export interface Relationship {
  readonly target: string;
  readonly external: boolean;
}

/** 读取并校验关系部件（.rels）；缺少关系部件时返回空表，损坏时抛出含部件名的错误。 */
export function loadRelationships(
  archive: PptxZipArchive,
  relsPath: string
): Map<string, Relationship> {
  const result = new Map<string, Relationship>();
  const relsBytes = archive.readPart(relsPath);
  if (!relsBytes) return result;
  const document = parseXmlBytes(relsBytes, relsPath, 'Relationships');
  for (const relationship of findDescendants(document, 'Relationship')) {
    const id =
      relationship.attrs['Id'] ?? relationship.attrs['id'] ?? attrByLocalName(relationship, 'Id');
    const target =
      relationship.attrs['Target'] ??
      relationship.attrs['target'] ??
      attrByLocalName(relationship, 'Target');
    if (!id || !target) continue;
    const mode =
      relationship.attrs['TargetMode'] ??
      relationship.attrs['targetMode'] ??
      attrByLocalName(relationship, 'TargetMode') ??
      '';
    result.set(id, { target, external: mode.toLowerCase() === 'external' });
  }
  return result;
}

/** 将 OPC 关系目标解析为 ZIP 内规范路径；拒绝越出包根部的路径。 */
export function resolvePartPath(baseDir: string, target: string): string | null {
  const value = target.trim().replace(/\\/g, '/');
  if (!value) return null;
  if (value.startsWith('//') || /^[A-Za-z]:/.test(value)) return null;
  const raw = value.startsWith('/') ? value.slice(1) : `${baseDir}/${value}`;
  const segments: string[] = [];
  for (const segment of raw.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join('/') : null;
}

export function decodePartPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function findExistingPart(archive: PptxZipArchive, path: string): string | null {
  if (archive.has(path)) return path;
  const decoded = decodePartPath(path);
  if (archive.has(decoded)) return decoded;
  return null;
}

export function dirOfPart(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  return slash >= 0 ? partPath.slice(0, slash) : '';
}

export function relsPathForPart(partPath: string): string {
  const slash = partPath.lastIndexOf('/');
  const dir = slash >= 0 ? partPath.slice(0, slash) : '';
  const base = slash >= 0 ? partPath.slice(slash + 1) : partPath;
  return dir ? `${dir}/_rels/${base}.rels` : `_rels/${base}.rels`;
}
