declare module 'co-body' {
  import type { IncomingMessage } from 'http'

  interface ParseOptions {
    encoding?: BufferEncoding
    length?: number
    limit?: number | string
    onProtoPoisoning?: 'error' | 'remove' | 'ignore'
    returnRawBody?: boolean
    strict?: boolean
  }

  export function json(
    request: IncomingMessage,
    options?: ParseOptions & { returnRawBody?: false }
  ): Promise<unknown>
}
