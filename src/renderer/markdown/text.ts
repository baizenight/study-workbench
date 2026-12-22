export function isBlank(line: string): boolean {
  return line.trim().length === 0;
}

export function leadingIndent(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === ' ') width += 1;
    else if (char === '\t') width += 4;
    else break;
  }
  return width;
}
