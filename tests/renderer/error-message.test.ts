import { describe, expect, it } from 'vitest';
import { getUserFacingErrorMessage } from '../../src/renderer/error-message';

describe('用户可见错误消息', () => {
  it('提取普通 Error 的消息', () => {
    expect(getUserFacingErrorMessage(new Error('工作区名称不能为空'))).toBe('工作区名称不能为空');
  });

  it('剥离 Electron IPC 包装的 Error 前缀', () => {
    expect(getUserFacingErrorMessage(new Error("Error invoking remote method 'workbench:create-workspace': Error: 工作区名称不能为空"))).toBe(
      '工作区名称不能为空'
    );
  });

  it('支持字符串错误并裁掉空白', () => {
    expect(getUserFacingErrorMessage('  主题无效  ')).toBe('主题无效');
  });

  it('空消息或未知错误回退为兜底文案', () => {
    expect(getUserFacingErrorMessage(new Error('   '), '操作失败')).toBe('操作失败');
    expect(getUserFacingErrorMessage(null, '操作失败')).toBe('操作失败');
    expect(getUserFacingErrorMessage(undefined)).toBe('操作失败，请重试');
  });
});
