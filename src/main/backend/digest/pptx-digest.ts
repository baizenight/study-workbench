import { digestPptxDocument } from './pptx/document';

/**
 * PPTX 本地解析器（ticket 13）薄封装。
 * 内部按职责拆分为 zip（fflate 按需解压）、xml（fast-xml-parser 校验/解析）、
 * relationships（OPC 关系）、omml（结构化 OMML → LaTeX）、slide-render（OOXML 渲染）
 * 与 document（幻灯片排序与汇总）模块。
 *
 * 纯函数：不读写磁盘，不修改传入字节；signal 取消/超时按真实原因抛出。
 */
export function digestPptx(
  bytes: Uint8Array,
  options: { title: string; signal?: AbortSignal }
): string {
  return digestPptxDocument(bytes, options);
}
