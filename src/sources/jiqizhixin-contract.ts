/** Browser-safe Machine Heart test results and failure identities. */

/** Stable failures returned by the authorized RSS source and its connection test. */
export const JIQIZHIXIN_ERROR_CODES = [
  'TOKEN_REQUIRED', 'UNAUTHORIZED', 'RATE_LIMITED', 'HTTP_ERROR', 'INVALID_RESPONSE',
  'EMPTY_CONTENT', 'TRUNCATED_RESPONSE', 'FETCH_FAILED', 'ARTICLE_NOT_AVAILABLE',
] as const

/** Machine-routable Machine Heart failure. */
export type JiqizhixinSourceErrorCode = (typeof JIQIZHIXIN_ERROR_CODES)[number]

/** Connection-test metadata without subscription credentials or article bodies. */
export interface JiqizhixinTestResult {
  readonly articleCount: number
  readonly skippedPreviewCount: number
  readonly cached: boolean
  readonly fetchedAt: string
}
