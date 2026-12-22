// 验证目标常量：隔离工作区名称、类型徽标与夹具清单。
export const WORKSPACE_NAME = 'T13 消化验证';

export const TYPE_LABELS = Object.freeze({
  txt: 'TXT',
  md: 'Markdown',
  pdf: 'PDF',
  pptx: 'PPTX',
  image: '图片',
  audio: '音频',
  video: '视频'
});

export const FIXTURE_DEFINITIONS = Object.freeze([
  { file: 'sample-notes.txt', slug: 'txt', expect: 'done', screenshot: true },
  { file: 'sample-notes.md', slug: 'md', expect: 'done', screenshot: true },
  { file: 'sample-text.pdf', slug: 'pdf', expect: 'done', screenshot: true },
  { file: 'sample-slides.pptx', slug: 'pptx', expect: 'done', screenshot: true },
  { file: 'scan-no-text.pdf', slug: 'scan', expect: 'failed', screenshot: false },
  { file: 'sample-malicious.md', slug: 'malicious', expect: 'done', screenshot: true, optional: true }
]);
