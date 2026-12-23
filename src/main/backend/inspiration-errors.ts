import type { InspirationErrorCode } from '../../shared/inspiration';

/** 每日灵感生成链路的语义错误：调用方按 code 分支，message 仅用于展示。 */
export class InspirationError extends Error {
  readonly code: InspirationErrorCode;

  constructor(code: InspirationErrorCode, message: string) {
    super(message);
    this.name = 'InspirationError';
    this.code = code;
  }
}
