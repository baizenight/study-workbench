import { describe, expect, it } from 'vitest';
import {
  locatorMatches,
  normalizeLocatorKey,
  parseDigestSegments
} from '../../src/shared/reference-segments';

describe('消化产物分段与定位解析', () => {
  it('PDF 按页切分并保留图片定位行', () => {
    const markdown = [
      '# 物理讲义',
      '',
      '> 第 1 页',
      '',
      '牛顿第一定律。',
      '',
      '> 图片位置：第 1 页 · 第 1 张（640×480）',
      '',
      '> 第 2 页',
      '',
      '动量守恒定律。'
    ].join('\n');
    const segments = parseDigestSegments(markdown);
    expect(segments.map((segment) => segment.locator)).toEqual(['第 1 页', '第 2 页']);
    expect(segments[0]?.text).toContain('牛顿第一定律');
    expect(segments[0]?.text).toContain('图片位置：第 1 页');
    expect(segments[1]?.text).toBe('动量守恒定律。');
  });

  it('PPTX 按幻灯片标题切分', () => {
    const markdown = [
      '# 演示文稿',
      '',
      '## 第 1 页幻灯片',
      '',
      '标题页',
      '',
      '## 第 2 页幻灯片',
      '',
      '公式：$E = mc^2$'
    ].join('\n');
    const segments = parseDigestSegments(markdown);
    expect(segments).toHaveLength(2);
    expect(segments[0]?.locator).toBe('第 1 页幻灯片');
    expect(segments[1]?.text).toContain('E = mc^2');
  });

  it('音视频按时间戳切分', () => {
    const markdown = [
      '> 来源：lecture.mp3（音频）',
      '',
      '> 时间戳：00:05 - 00:12',
      '',
      '今天我们讲导数。',
      '',
      '> 时间戳：00:12 - 00:25',
      '',
      '导数是变化率。'
    ].join('\n');
    const segments = parseDigestSegments(markdown);
    expect(segments.map((segment) => segment.locator)).toEqual([
      '时间戳：00:05 - 00:12',
      '时间戳：00:12 - 00:25'
    ]);
    expect(segments[1]?.text).toBe('导数是变化率。');
  });

  it('独立图片保留图片位置定位', () => {
    const segments = parseDigestSegments('# 图片\n\n> 图片位置：diagram.png\n\n一条抛物线示意图。');
    expect(segments).toEqual([
      { locator: '图片位置：diagram.png', text: '一条抛物线示意图。' }
    ]);
  });

  it('TXT/MD 按空行分段并记录章节标题，不把标题算作段落', () => {
    const markdown = [
      '# 学习笔记',
      '',
      '## 第一章 极限',
      '',
      '极限是研究函数变化趋势的工具。',
      '',
      '## 第二章 导数',
      '',
      '导数是函数的变化率。',
      '',
      '- 导数定义'
    ].join('\n');
    const segments = parseDigestSegments(markdown);
    expect(segments).toEqual([
      {
        locator: '第 1 段',
        heading: '第一章 极限',
        text: '极限是研究函数变化趋势的工具。'
      },
      {
        locator: '第 2 段',
        heading: '第二章 导数',
        text: '导数是函数的变化率。'
      },
      {
        locator: '第 3 段',
        heading: '第二章 导数',
        text: '- 导数定义'
      }
    ]);
  });

  it('定位匹配兼容空白、全半角冒号与 P 页码写法', () => {
    expect(normalizeLocatorKey(' 第 2 页 ')).toBe('第2页');
    expect(locatorMatches('第 2 页', '第2页')).toBe(true);
    expect(locatorMatches('第 2 页', 'P2')).toBe(true);
    expect(locatorMatches('第 2 页幻灯片', '第2页')).toBe(true);
    expect(locatorMatches('第 3 段', '第 3 段')).toBe(true);
    expect(locatorMatches('时间戳：00:05 - 00:12', '00:05')).toBe(true);
    expect(locatorMatches('时间戳：00:05 - 00:12', '00:05 - 00:12')).toBe(true);
    expect(locatorMatches('图片位置：diagram.png', 'diagram.png')).toBe(true);
    expect(locatorMatches('第 2 页', '第 3 页')).toBe(false);
  });
});
