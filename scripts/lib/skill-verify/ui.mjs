import { assert } from '../electron-harness.mjs';
import { waitForCondition } from '../digest-verify/runtime.mjs';
import {
  clickButtonExact,
  clickNavLink,
  ev,
  setFileInputViaCdp,
  setSelectControlExpression,
  setTextControlExpression
} from '../preset-verify/ui.mjs';
import { SKILLS_PAGE_PROBE } from './constants.mjs';

export async function setFormValue(client, selector, value, timeoutMs = 15000) {
  const result = await ev(client, setTextControlExpression(selector, value), timeoutMs);
  assert(result?.ok === true, `无法填写表单字段：${selector}`);
  return result;
}

export async function setFormSelect(client, selector, value, timeoutMs = 15000) {
  const result = await ev(client, setSelectControlExpression(selector, value), timeoutMs);
  assert(result?.ok === true, `无法选择表单项：${selector}`);
  return result;
}

export async function openSkillsTab(ctx, client, assertAlive) {
  await clickNavLink(ctx, client, assertAlive, '预设与技巧管理');
  await waitForCondition(
    client,
    `(() => {
      const heading = document.querySelector('#page-heading');
      if (!heading || !String(heading.textContent || '').includes('预设与技巧管理')) return false;
      if (document.querySelector('.preset-mgmt-loading')) return false;
      return document.querySelectorAll('.preset-mgmt-card').length >= 5;
    })()`,
    {
      timeoutMs: ctx.options.timeoutMs,
      description: '预设与技巧管理页载入',
      beforePoll: assertAlive
    }
  );
  await clickButtonExact(ctx, client, '技巧');
  await waitForCondition(
    client,
    `(() => {
      const panel = document.querySelector('#preset-mgmt-panel-skills');
      if (!panel || document.querySelector('.preset-mgmt-loading')) return false;
      return panel.querySelectorAll('.skill-mgmt-card').length >= 10;
    })()`,
    {
      timeoutMs: ctx.options.timeoutMs,
      description: '技巧页签载入',
      beforePoll: assertAlive
    }
  );
}

export async function toggleSkill(client, name, timeoutMs = 15000) {
  const label = JSON.stringify(`启用 ${name}`);
  return ev(
    client,
    `(() => {
      const checkbox = Array.from(
        document.querySelectorAll('#preset-mgmt-panel-skills input[type="checkbox"]')
      ).find((item) => item.getAttribute('aria-label') === ${label});
      if (!checkbox) return { clicked: false, before: null };
      const before = Boolean(checkbox.checked);
      checkbox.click();
      return { clicked: true, before };
    })()`,
    timeoutMs
  );
}

export async function probeSkillsPage(ctx, client) {
  return ev(client, SKILLS_PAGE_PROBE, ctx.options.timeoutMs);
}

export async function setSkillFileInput(client, filePath, timeoutMs) {
  return setFileInputViaCdp(
    client,
    filePath,
    timeoutMs,
    'input[type="file"][aria-label="导入技巧文件"]'
  );
}
