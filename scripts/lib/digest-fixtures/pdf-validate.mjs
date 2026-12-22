// PDF 结构自检：校验头、xref 偏移、trailer、流长度/FlateDecode 与页面内容。
import { inflateSync } from 'node:zlib';
import { assert } from './shared.mjs';

function bodyWellFormed(objects) {
  for (const info of objects.values()) {
    if (info.streamRaw) continue;
    const open = (info.dictionary.match(/<</g) ?? []).length;
    const close = (info.dictionary.match(/>>/g) ?? []).length;
    if (open !== close) return false;
  }
  return true;
}

export function validatePdf(buffer, label) {
  const latin1 = buffer.toString('latin1');
  assert(latin1.startsWith('%PDF-1.4\n'), `${label}: 文件头不是 %PDF-1.4`);
  assert(/%\xE2\xE3\xCF\xD3/.test(latin1.slice(0, 16)), `${label}: 缺少 PDF 二进制注释行`);
  assert(/%%EOF\s*$/.test(latin1), `${label}: 文件末尾缺少 %%EOF`);
  const startxrefMatch = /startxref\r?\n(\d+)\r?\n%%EOF\s*$/.exec(latin1);
  assert(startxrefMatch, `${label}: 缺少 startxref`);
  const xrefOffset = Number(startxrefMatch[1]);
  assert(xrefOffset > 0 && xrefOffset < buffer.length, `${label}: startxref 偏移越界`);
  const xrefSlice = latin1.slice(xrefOffset);
  const xrefHeader = /^xref\n0 (\d+)\n/.exec(xrefSlice);
  assert(xrefHeader, `${label}: xref 表头格式非法`);
  const xrefCount = Number(xrefHeader[1]);
  let cursor = xrefOffset + xrefHeader[0].length;
  const entries = [];
  for (let index = 0; index < xrefCount; index += 1) {
    const entry = latin1.slice(cursor, cursor + 20);
    const match = /^(\d{10}) (\d{5}) ([nf]) \n$/.exec(entry);
    assert(match, `${label}: xref 条目 ${index} 格式非法：${JSON.stringify(entry)}`);
    entries.push({ offset: Number(match[1]), generation: Number(match[2]), type: match[3] });
    cursor += 20;
  }
  assert(entries[0].type === 'f' && entries[0].generation === 65535, `${label}: xref 第 0 项应为 free`);
  const trailerStart = cursor;
  assert(latin1.startsWith('trailer\n', trailerStart), `${label}: xref 后缺少 trailer`);
  const trailerEnd = latin1.indexOf('startxref', trailerStart);
  assert(trailerEnd > trailerStart, `${label}: trailer 未闭合`);
  const trailer = latin1.slice(trailerStart, trailerEnd);
  const sizeMatch = /\/Size (\d+)/.exec(trailer);
  const rootMatch = /\/Root (\d+) 0 R/.exec(trailer);
  assert(sizeMatch && Number(sizeMatch[1]) === xrefCount, `${label}: trailer /Size 与 xref 数量不一致`);
  assert(rootMatch && Number(rootMatch[1]) === 1, `${label}: trailer /Root 应指向对象 1`);

  const objects = new Map();
  for (let objectNumber = 1; objectNumber < xrefCount; objectNumber += 1) {
    const entry = entries[objectNumber];
    assert(entry.type === 'n', `${label}: 对象 ${objectNumber} 应为 in-use`);
    const header = `${objectNumber} 0 obj\n`;
    assert(
      latin1.startsWith(header, entry.offset),
      `${label}: xref 偏移 ${entry.offset} 未指向对象 ${objectNumber} 头部`
    );
    const bodyStart = entry.offset + header.length;
    const endIndex = latin1.indexOf('\nendobj', bodyStart);
    assert(endIndex !== -1, `${label}: 对象 ${objectNumber} 缺少 endobj`);
    const body = buffer.subarray(bodyStart, endIndex);
    const bodyLatin1 = body.toString('latin1');
    const info = { objectNumber, body: bodyLatin1 };
    const streamIndex = bodyLatin1.indexOf('stream\n');
    if (streamIndex !== -1) {
      const dictText = bodyLatin1.slice(0, streamIndex);
      const dictMatch = /^<< ([\s\S]*) >>\n?$/.exec(dictText.trimEnd());
      assert(dictMatch, `${label}: 对象 ${objectNumber} 的流字典格式非法`);
      const dictionary = dictMatch[1];
      const lengthMatch = /\/Length (\d+)/.exec(dictionary);
      assert(lengthMatch, `${label}: 对象 ${objectNumber} 的流缺少 /Length`);
      const length = Number(lengthMatch[1]);
      const dataStart = bodyStart + streamIndex + 'stream\n'.length;
      const dataEnd = dataStart + length;
      assert(dataEnd <= buffer.length, `${label}: 对象 ${objectNumber} 的流长度越界`);
      assert(
        latin1.startsWith('\nendstream', dataEnd),
        `${label}: 对象 ${objectNumber} 的 /Length 与 stream 数据长度不一致`
      );
      const rawStream = buffer.subarray(dataStart, dataEnd);
      let decoded = rawStream;
      if (/\/Filter \/FlateDecode/.test(dictionary)) {
        try {
          decoded = inflateSync(rawStream);
        } catch (error) {
          throw new Error(`${label}: 对象 ${objectNumber} 的 FlateDecode 流解压失败：${error.message}`);
        }
      }
      info.dictionary = dictionary;
      info.streamRaw = rawStream;
      info.streamDecoded = decoded;
      info.streamText = decoded.toString('latin1');
    } else {
      info.dictionary = bodyLatin1;
    }
    objects.set(objectNumber, info);
  }

  const pageObjects = [...objects.values()].filter(
    (item) => !item.streamRaw && /\/Type \/Page(?!s)\b/.test(item.dictionary)
  );
  const pagesObjects = [...objects.values()].filter(
    (item) => !item.streamRaw && /\/Type \/Pages\b/.test(item.dictionary)
  );
  assert(pagesObjects.length === 1, `${label}: 应有且仅有一个 /Type /Pages 对象`);
  const pagesDict = pagesObjects[0].dictionary;
  const countMatch = /\/Count (\d+)/.exec(pagesDict);
  assert(countMatch, `${label}: /Pages 缺少 /Count`);
  const pageCount = Number(countMatch[1]);
  assert(pageCount === pageObjects.length, `${label}: /Count 与页面对象数量不一致`);
  assert(
    /\/Type \/Catalog\b/.test(objects.get(1).dictionary) && /\/Pages 2 0 R/.test(objects.get(1).dictionary),
    `${label}: Catalog 对象非法`
  );
  assert(bodyWellFormed(objects), `${label}: 对象字典括号不平衡`);
  return { objects, pageObjects, pageCount, xrefOffset, entries };
}

export function validateSampleTextPdf(buffer, label) {
  const parsed = validatePdf(buffer, label);
  assert(parsed.pageCount === 3, `${label}: 期望 3 页，实际 ${parsed.pageCount} 页`);
  const contentStreams = [...parsed.objects.values()].filter(
    (item) => item.streamRaw && !/\/Subtype \/Image/.test(item.dictionary)
  );
  assert(contentStreams.length === 3, `${label}: 期望 3 个内容流，实际 ${contentStreams.length}`);
  for (const stream of contentStreams) {
    assert(/\/Filter \/FlateDecode/.test(stream.dictionary), `${label}: 内容流必须使用 FlateDecode`);
  }
  const pageStreams = parsed.pageObjects.map((page) => {
    const ref = /\/Contents (\d+) 0 R/.exec(page.dictionary);
    assert(ref, `${label}: 页面缺少 /Contents 引用`);
    const stream = parsed.objects.get(Number(ref[1]));
    assert(stream && stream.streamText !== undefined, `${label}: /Contents 引用无效`);
    return stream.streamText;
  });
  const [page1, page2, page3] = pageStreams;

  assert(/\/F2 20 Tf/.test(page1) && page1.includes('(Linear Algebra Lecture Notes) Tj'), `${label}: 第 1 页标题缺失或字号不是 Helvetica-Bold 20`);
  assert(/\/F1 12 Tf/.test(page1) && page1.includes('sample text PDF fixture'), `${label}: 第 1 页段落缺失`);
  assert(page1.includes('Keywords: linear algebra'), `${label}: 第 1 页关键词段落缺失`);
  assert(/\/F1 11 Tf/.test(page2), `${label}: 第 2 页表格应使用 Helvetica 11`);
  for (const cell of ['Concept', 'Formula', 'Unit', 'Page', 'Velocity', 'Acceleration', 'Kinetic Energy', 'Mass-Energy', 'E = mc^2']) {
    assert(page2.includes(`(${cell}) Tj`), `${label}: 第 2 页表格缺少单元格 ${cell}`);
  }
  const positions = [...page2.matchAll(/1 0 0 1 (\d+) (\d+) Tm\n\(/g)].map((match) => ({
    x: Number(match[1]),
    y: Number(match[2])
  }));
  const distinctX = [...new Set(positions.map((item) => item.x))];
  const distinctY = [...new Set(positions.map((item) => item.y))];
  assert(distinctX.length === 4, `${label}: 第 2 页表格应有 4 列 x 坐标，实际 ${distinctX.length}`);
  assert(distinctY.length === 5, `${label}: 第 2 页表格应有 5 行 y 坐标，实际 ${distinctY.length}`);
  for (const x of [...distinctX].sort((a, b) => a - b)) {
    const count = positions.filter((item) => item.x === x).length;
    assert(count === 5, `${label}: 第 2 页列 x=${x} 应有 5 个单元格，实际 ${count}`);
  }
  assert(page3.includes('(E = mc^2) Tj'), `${label}: 第 3 页缺少公式行 E = mc^2`);
  assert(/\/Im1 Do\b/.test(page3), `${label}: 第 3 页缺少 /Im1 Do 图片指令`);
  assert(/\bcm\b/.test(page3), `${label}: 第 3 页缺少 cm 定位矩阵`);
  const imageObjects = [...parsed.objects.values()].filter((item) =>
    /\/Subtype \/Image/.test(item.dictionary ?? '')
  );
  assert(imageObjects.length === 1, `${label}: 应有且仅有 1 个图片 XObject`);
  const image = imageObjects[0];
  assert(/\/Width 2\b/.test(image.dictionary) && /\/Height 2\b/.test(image.dictionary), `${label}: 图片应为 2x2`);
  assert(/\/ColorSpace \/DeviceRGB\b/.test(image.dictionary), `${label}: 图片应为 DeviceRGB`);
  assert(/\/BitsPerComponent 8\b/.test(image.dictionary), `${label}: 图片应为 8 位`);
  assert(image.streamDecoded && image.streamDecoded.length === 12, `${label}: 2x2 RGB 图片解压后应为 12 字节`);
  assert(
    /\/XObject << \/Im1 11 0 R >>/.test(parsed.pageObjects[2].dictionary),
    `${label}: 第 3 页资源未引用 /Im1`
  );
  return {
    summary: `PDF 1.4，${parsed.pageCount} 页，xref/trailer OK，${contentStreams.length} 个 FlateDecode 内容流，第 3 页 /Im1 Do 2x2 RGB 图片 OK`
  };
}

export function validateScanNoTextPdf(buffer, label) {
  const parsed = validatePdf(buffer, label);
  assert(parsed.pageCount === 1, `${label}: 期望 1 页，实际 ${parsed.pageCount} 页`);
  const contentStreams = [...parsed.objects.values()].filter(
    (item) => item.streamRaw && !/\/Subtype \/Image/.test(item.dictionary)
  );
  assert(contentStreams.length === 1, `${label}: 期望 1 个内容流`);
  const content = contentStreams[0].streamText;
  assert(/\/Filter \/FlateDecode/.test(contentStreams[0].dictionary), `${label}: 内容流必须使用 FlateDecode`);
  assert(/\/Im1 Do\b/.test(content), `${label}: 扫描件应绘制 /Im1`);
  assert(!/\bBT\b|\bTj\b|\bTJ\b|\bTf\b|\bTd\b|\bTm\b/.test(content), `${label}: 扫描件内容流不得包含文字操作符`);
  assert(!/\([^)]*\)\s*T[jJ]/.test(content), `${label}: 扫描件内容流不得绘制文字`);
  const image = [...parsed.objects.values()].find((item) => /\/Subtype \/Image/.test(item.dictionary ?? ''));
  assert(image, `${label}: 扫描件缺少图片 XObject`);
  assert(image.streamDecoded && image.streamDecoded.length === 16 * 16 * 3, `${label}: 扫描件图片像素数据长度不符`);
  return { summary: `PDF 1.4，1 页，仅 16x16 RGB 图片 XObject（无文字绘制操作符），xref/trailer OK` };
}
