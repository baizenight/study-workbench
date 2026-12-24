// 技巧真机验证共享常量与 DOM 探针。
export const TEMP_PREFIX = 'study-workbench-skills-verify-';
export const EVIDENCE_RELATIVE_PATH = 'docs/ui/skills-evidence.json';
export const MODEL_NAME = '技巧验收模型';
export const MODEL_ID = 'gpt-4o-mini';
export const API_KEY = 'sk-skill-verify';
export const SKILL_NAMES = [
  '讲解与推导',
  '苏格拉底提问',
  '费曼复述',
  '出题机（出题+批改）',
  '错题归因',
  '对比表',
  '思维导图',
  '一页纸速记',
  '双语精读',
  '作文批改'
];
export const ENABLED_AUTO_SKILLS = [
  'builtin-explain',
  'builtin-socratic',
  'builtin-quiz',
  'builtin-error-analysis'
];
export const COMPOSER_OPTION_LABELS = [
  '不使用技巧',
  '讲解与推导',
  '苏格拉底提问',
  '出题机（出题+批改）',
  '错题归因',
  '思维导图',
  '一页纸速记',
  '双语精读',
  '作文批改',
  '思维导图（导入）'
];

export const DEFAULT_OPTIONS = Object.freeze({
  rebuild: false,
  keepData: false,
  json: false,
  help: false,
  outDir: null,
  width: 1440,
  height: 900,
  timeoutMs: 60000
});

export const SKILLS_PAGE_PROBE = String.raw`(() => {
  const textOf = (node) => String(node?.textContent || '').replace(/\s+/g, ' ').trim();
  const panel = document.querySelector('#preset-mgmt-panel-skills');
  const cards = panel
    ? Array.from(panel.querySelectorAll('.skill-mgmt-card')).map((card) => ({
        name: textOf(card.querySelector('.preset-mgmt-card-title')),
        badges: Array.from(card.querySelectorAll('.skill-mgmt-badges .badge')).map(textOf),
        trigger: textOf(card.querySelector('.skill-mgmt-trigger-badge')),
        state: textOf(card.querySelector('.skill-mgmt-state-badge')),
        enabled: Boolean(card.querySelector('input[type="checkbox"]')?.checked),
        buttons: Array.from(card.querySelectorAll('.preset-mgmt-actions button')).map(
          (button) => button.getAttribute('aria-label') || textOf(button)
        )
      }))
    : [];
  return {
    present: Boolean(panel),
    cards,
    summary: textOf(panel?.querySelector('.preset-mgmt-pin-summary')),
    notice: textOf(panel?.querySelector('.preset-mgmt-status')) || null,
    alert: textOf(panel?.querySelector('.preset-mgmt-alert')) || null,
    placeholder: textOf(panel?.querySelector('.preset-mgmt-placeholder')) || null,
    importInput: Boolean(panel?.querySelector('input[type="file"][aria-label="导入技巧文件"]')),
    formOpen: Boolean(panel?.querySelector('form'))
  };
})()`;

export const COMPOSER_SKILLS_PROBE = String.raw`(() => {
  const select = document.querySelector('select[aria-label="技巧选择"]');
  return {
    present: Boolean(select),
    disabled: Boolean(select?.disabled),
    value: select?.value ?? null,
    title: select?.getAttribute('title') ?? null,
    options: select
      ? Array.from(select.options).map((option) => ({
          value: option.value,
          label: option.textContent.trim()
        }))
      : []
  };
})()`;
