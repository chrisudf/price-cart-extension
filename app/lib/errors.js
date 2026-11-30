// 店家相关错误（同 app/stores/base.py）。message 是给人看的中文。

export class StoreError extends Error {
  constructor(store, message) {
    super(`[${store}] ${message}`);
    this.name = this.constructor.name;
    this.store = store;
    this.detail = message;
  }
}

/** 被反爬拦了。 */
export class BlockedError extends StoreError {}

/** 商品不存在或已下架。 */
export class NotFoundError extends StoreError {}

/** 页面或 JSON 结构和预期不一样——多半是店家改版了，要改解析器。 */
export class ParseError extends StoreError {}

/** 网络错误、超时、5xx / 429 重试后仍失败。 */
export class FetchError extends StoreError {}

/** 请求超时（15 秒）。 */
export class FetchTimeout extends FetchError {}
