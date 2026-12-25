import { hasNegatedMentionSuffix, isNegatedMentionPrefix, splitClauses } from './reference-trigger-model';

export interface ExplicitReferenceMention {
  name: string;
  kind: 'at' | 'quoted';
  start: number;
  end: number;
}

function isNameBoundary(character: string | undefined): boolean {
  return character === undefined || /[\s，。；！？,!?;:：、)）】\]}]/u.test(character);
}

/** Parse explicit @name and 《name》 mentions using ticket 15's clause and negation rules. */
export function findExplicitReferenceMentions(
  content: string,
  names: readonly string[]
): ExplicitReferenceMention[] {
  const uniqueNames = [...new Set(names.map((name) => name.trim()).filter(Boolean))]
    .sort((left, right) => right.length - left.length);
  const found: ExplicitReferenceMention[] = [];

  let clauseSearchFrom = 0;
  for (const clause of splitClauses(content)) {
    const clauseOffset = content.indexOf(clause.text, clauseSearchFrom);
    if (clauseOffset < 0) continue;
    clauseSearchFrom = clauseOffset + clause.text.length;
    const lower = clause.text.toLowerCase();
    if (!lower) continue;
    const mentions: Array<{ start: number; end: number; name: string; kind: 'at' | 'quoted' }> = [];
    for (const name of uniqueNames) {
      const normalized = name.toLowerCase();
      for (const [prefix, suffix, kind] of [['@', '', 'at'], ['《', '》', 'quoted']] as const) {
        const token = `${prefix}${normalized}${suffix}`;
        let offset = 0;
        while (offset < lower.length) {
          const start = lower.indexOf(token, offset);
          if (start < 0) break;
          const end = start + token.length;
          const before = start > 0 ? lower[start - 1] : undefined;
          const after = lower[end];
          const bounded = kind === 'quoted' || (
            (before === undefined || !/[a-z0-9_]/u.test(before)) &&
            (isNameBoundary(after) || /[\u3400-\u9fff]/u.test(after ?? ''))
          );
          if (bounded) mentions.push({ start, end, name, kind });
          offset = end;
        }
      }
    }

    mentions.sort((left, right) => left.start - right.start || right.end - left.end);
    const accepted: typeof mentions = [];
    for (const mention of mentions) {
      if (accepted.some((item) => item.start <= mention.start && item.end >= mention.end)) continue;
      const prefix = clause.text.slice(0, mention.start);
      const suffix = clause.text.slice(mention.end);
      if (isNegatedMentionPrefix(prefix) || hasNegatedMentionSuffix(suffix)) continue;
      accepted.push(mention);
    }
    found.push(...accepted.map(({ name, kind, start, end }) => ({
      name,
      kind,
      start: clauseOffset + start,
      end: clauseOffset + end
    })));
  }
  return found;
}
