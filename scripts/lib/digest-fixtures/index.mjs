// 夹具清单：固定文件名、构造器与结构校验器；供生成器 CLI 与测试/AI 复用。
import { buildPptx } from './pptx-build.mjs';
import { buildSampleTextPdf, buildScanNoTextPdf } from './pdf-build.mjs';
import { validateSampleTextPdf, validateScanNoTextPdf } from './pdf-validate.mjs';
import { sha256 } from './shared.mjs';
import {
  buildSampleMaliciousMd,
  buildSampleNotesMd,
  buildSampleNotesTxt,
  validateSampleMaliciousMd,
  validateSampleNotesMd,
  validateSampleNotesTxt
} from './text-fixtures.mjs';
import { validatePptx } from './validate-pptx.mjs';

export { sha256 };

export const FIXTURE_NAMES = Object.freeze([
  'sample-notes.txt',
  'sample-notes.md',
  'sample-text.pdf',
  'sample-slides.pptx',
  'scan-no-text.pdf',
  'sample-malicious.md'
]);

export function buildAllFixtures() {
  return [
    {
      name: 'sample-notes.txt',
      data: Buffer.from(buildSampleNotesTxt(), 'utf8'),
      validate: validateSampleNotesTxt
    },
    {
      name: 'sample-notes.md',
      data: Buffer.from(buildSampleNotesMd(), 'utf8'),
      validate: validateSampleNotesMd
    },
    {
      name: 'sample-text.pdf',
      data: buildSampleTextPdf(),
      validate: validateSampleTextPdf
    },
    {
      name: 'sample-slides.pptx',
      data: buildPptx(),
      validate: validatePptx
    },
    {
      name: 'scan-no-text.pdf',
      data: buildScanNoTextPdf(),
      validate: validateScanNoTextPdf
    },
    {
      name: 'sample-malicious.md',
      data: Buffer.from(buildSampleMaliciousMd(), 'utf8'),
      validate: validateSampleMaliciousMd
    }
  ];
}
