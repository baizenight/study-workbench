// 真机验收脚本共享的 CLI 参数解析（digest-verify 与 chat-markdown-verify 复用）。
export function parseArgv(argv = [], { defaults, booleanOptions = {}, valueOptions = {}, aliases = {} }) {
  const options = { ...defaults };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (typeof token !== 'string' || token.length === 0) {
      throw new Error('参数必须是非空字符串');
    }
    let name = token;
    let inlineValue;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 2) {
        name = token.slice(0, eq);
        inlineValue = token.slice(eq + 1);
      }
    }
    name = aliases[name] ?? name;

    if (Object.hasOwn(booleanOptions, name)) {
      if (inlineValue !== undefined) throw new Error(`${name} 不接受取值`);
      options[booleanOptions[name]] = true;
      continue;
    }
    if (Object.hasOwn(valueOptions, name)) {
      const spec = valueOptions[name];
      let value = inlineValue;
      if (value === undefined) {
        if (index + 1 >= argv.length) throw new Error(`${name} 缺少取值`);
        value = argv[index + 1];
        if (typeof value !== 'string' || value.startsWith('--')) {
          throw new Error(`${name} 缺少取值`);
        }
        index += 1;
      }
      if (value.length === 0) throw new Error(`${name} 缺少取值`);
      options[spec.key] = spec.parse ? spec.parse(value, name) : value;
      continue;
    }
    throw new Error(`未知参数：${token}`);
  }
  return options;
}

export function parsePositiveInteger(raw, flag) {
  const text = String(raw);
  if (!/^\d+$/.test(text)) {
    throw new Error(`${flag} 需要正整数，收到「${text}」`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${flag} 需要正整数，收到「${text}」`);
  }
  return value;
}
