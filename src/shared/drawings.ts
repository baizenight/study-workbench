/**
 * 纯函数、无 DOM 的绘图规格与求值核心：
 * 后端内置绘图工具与渲染端共享，负责安全校验、表达式求值、规格归一化与几何计算。
 */

export {
  DEFAULT_FUNCTION_SAMPLES,
  DRAWING_KINDS,
  DrawingInputError,
  MAX_DRAWING_SOURCE_LENGTH,
  drawingKindFromLanguage
} from './drawing/types';
export type {
  DrawingKind,
  FunctionGraphSpec,
  GeometryBounds,
  GeometryCircle,
  GeometryPoint,
  GeometrySegment,
  GeometrySpec
} from './drawing/types';

export { compileExpression, evaluateExpression } from './drawing/expression';

export {
  parseFunctionGraphJson,
  parseFunctionGraphSpec,
  serializeFunctionGraphSpec
} from './drawing/function-spec';

export {
  parseGeometryJson,
  parseGeometrySpec,
  serializeGeometrySpec
} from './drawing/geometry-spec';

export { validateDrawingSource } from './drawing/source-validation';

export { buildFunctionGraphScene, geometryBounds } from './drawing/scene';
export type { FunctionCurve, FunctionGraphScene } from './drawing/scene';
