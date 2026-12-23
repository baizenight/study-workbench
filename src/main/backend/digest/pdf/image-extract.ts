import type { PDFPageProxy } from 'pdfjs-dist';
import { DigestResourceLimitError } from '../errors';
import { OPS } from './loader';
import { PDF_LIMITS, type PdfBudget } from './limits';

export interface PdfImageLocator {
  readonly y: number;
  readonly index: number;
  readonly width: number;
  readonly height: number;
  readonly order: number;
}

type Matrix = readonly [number, number, number, number, number, number];
type MutableMatrix = [number, number, number, number, number, number];

const MAX_GRAPHICS_STACK = 1024;

function identityMatrix(): MutableMatrix {
  return [1, 0, 0, 1, 0, 0];
}

function multiplyMatrix(first: Matrix, second: Matrix): MutableMatrix {
  const [a1, b1, c1, d1, e1, f1] = first;
  const [a2, b2, c2, d2, e2, f2] = second;
  return [
    a1 * a2 + b1 * c2,
    a1 * b2 + b1 * d2,
    c1 * a2 + d1 * c2,
    c1 * b2 + d1 * d2,
    e1 * a2 + f1 * c2 + e2,
    e1 * b2 + f1 * d2 + f2
  ];
}

function imageTopY(matrix: Matrix): number {
  const corners: readonly (readonly [number, number])[] = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1]
  ];
  let top = matrix[5];
  for (const [x, y] of corners) {
    const transformedY = matrix[1] * x + matrix[3] * y + matrix[5];
    if (transformedY > top) top = transformedY;
  }
  return top;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asArray(value: unknown): readonly unknown[] | null {
  return Array.isArray(value) ? value : null;
}

function numberAt(values: readonly unknown[] | null, index: number): number | null {
  if (!values) return null;
  const value = values[index];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readMatrix(values: readonly unknown[] | null): Matrix | null {
  if (!values || values.length < 6) return null;
  const a = numberAt(values, 0);
  const b = numberAt(values, 1);
  const c = numberAt(values, 2);
  const d = numberAt(values, 3);
  const e = numberAt(values, 4);
  const f = numberAt(values, 5);
  if (a === null || b === null || c === null || d === null || e === null || f === null) {
    return null;
  }
  return [a, b, c, d, e, f];
}

function readImageDimensions(value: unknown): { width: number; height: number } | null {
  if (!isRecord(value)) return null;
  const width = value.width;
  const height = value.height;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { width, height };
}

function lookupIntrinsicDimensions(
  page: PDFPageProxy,
  objId: string
): { width: number; height: number } | null {
  try {
    if (!page.objs.has(objId)) return null;
    return readImageDimensions(page.objs.get(objId));
  } catch {
    return null;
  }
}

function readIndexedNumber(sequence: object, index: number): number | null {
  const value = (sequence as { [key: number]: unknown })[index];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function sequenceLength(sequence: unknown): number {
  if (!sequence || typeof sequence !== 'object') return 0;
  const length = (sequence as { length?: unknown }).length;
  return typeof length === 'number' && Number.isFinite(length) && length > 0 ? length : 0;
}

/**
 * 从算子列表提取图片位置：跟踪 CTM 的 save/restore/transform，记录图片绘制算子
 * 的像素尺寸与顶部 y 坐标，输出与文字事件按 y 排序所需的定位信息。
 */
export async function extractPageImages(
  page: PDFPageProxy,
  budget: PdfBudget
): Promise<PdfImageLocator[]> {
  const operatorList = await budget.await(page.getOperatorList());
  const functions: readonly number[] = operatorList.fnArray;
  const argumentsList: readonly unknown[] = operatorList.argsArray;
  if (functions.length > PDF_LIMITS.maxOperatorsPerPage) {
    throw new DigestResourceLimitError(
      `PDF 单页操作符数量超过上限（最多 ${PDF_LIMITS.maxOperatorsPerPage} 个）`
    );
  }

  let ctm: MutableMatrix = identityMatrix();
  const stack: MutableMatrix[] = [];
  const images: PdfImageLocator[] = [];

  const saveState = (): void => {
    if (stack.length >= MAX_GRAPHICS_STACK) {
      throw new DigestResourceLimitError('PDF 图形状态栈过深，无法解析');
    }
    stack.push(ctm);
  };

  const restoreState = (): void => {
    const previous = stack.pop();
    if (previous) ctm = previous;
  };

  const recordImage = (width: number, height: number, matrix: Matrix, order: number): void => {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return;
    }
    if (images.length >= PDF_LIMITS.maxImagesPerPage) {
      throw new DigestResourceLimitError(
        `PDF 单页图片数量超过上限（最多 ${PDF_LIMITS.maxImagesPerPage} 张）`
      );
    }
    images.push({
      y: imageTopY(matrix),
      index: images.length + 1,
      width,
      height,
      order
    });
  };

  for (let index = 0; index < functions.length; index += 1) {
    if ((index & 2047) === 0) budget.check();
    const fn = functions[index];
    const args = asArray(argumentsList[index]);

    if (fn === OPS.save) {
      saveState();
      continue;
    }
    if (fn === OPS.restore) {
      restoreState();
      continue;
    }
    if (fn === OPS.transform) {
      const matrix = readMatrix(args);
      if (matrix) ctm = multiplyMatrix(matrix, ctm);
      continue;
    }
    if (fn === OPS.paintFormXObjectBegin) {
      saveState();
      const matrix = readMatrix(asArray(args?.[0]));
      if (matrix) ctm = multiplyMatrix(matrix, ctm);
      continue;
    }
    if (fn === OPS.paintFormXObjectEnd) {
      restoreState();
      continue;
    }
    if (fn === OPS.paintImageXObject) {
      const width = numberAt(args, 1);
      const height = numberAt(args, 2);
      const objId = args?.[0];
      const intrinsic =
        typeof objId === 'string' && (width === null || height === null)
          ? lookupIntrinsicDimensions(page, objId)
          : null;
      recordImage(width ?? intrinsic?.width ?? 0, height ?? intrinsic?.height ?? 0, ctm, index);
      continue;
    }
    if (fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
      const inline = readImageDimensions(args?.[0]) ?? {
        width: numberAt(args, 1) ?? 0,
        height: numberAt(args, 2) ?? 0
      };
      recordImage(inline.width, inline.height, ctm, index);
      continue;
    }
    if (fn === OPS.paintImageXObjectRepeat) {
      const objId = args?.[0];
      const scaleX = numberAt(args, 1) ?? 0;
      const scaleY = numberAt(args, 2) ?? 0;
      const positions = args?.[3];
      const intrinsic =
        typeof objId === 'string' ? lookupIntrinsicDimensions(page, objId) : null;
      const width = intrinsic?.width ?? Math.abs(scaleX);
      const height = intrinsic?.height ?? Math.abs(scaleY);
      if (!positions || typeof positions !== 'object') continue;
      const count = sequenceLength(positions);
      for (let offset = 0; offset + 1 < count; offset += 2) {
        if ((offset & 2047) === 0) budget.check();
        const positionX = readIndexedNumber(positions, offset);
        const positionY = readIndexedNumber(positions, offset + 1);
        if (positionX === null || positionY === null) continue;
        const local: Matrix = [scaleX, 0, 0, scaleY, positionX, positionY];
        recordImage(width, height, multiplyMatrix(local, ctm), index);
      }
    }
  }

  return images;
}
