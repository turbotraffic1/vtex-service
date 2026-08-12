export type Next = () => Promise<unknown>

export interface LegacyPayloads {
  keyword?: unknown
  sitemap?: unknown
  xml?: unknown
}

export function createNextSpy() {
  let calls = 0

  return {
    get calls() {
      return calls
    },
    next: async () => {
      calls += 1
    },
  }
}

export function createContext(
  params: Record<string, unknown> = {},
  payloads: LegacyPayloads = {}
) {
  const headers: Record<string, string> = {}
  const redirects: string[] = []

  const response = {
    status: undefined as number | undefined,
    set(name: string, value: string) {
      headers[name] = value
    },
    redirect(location: string) {
      redirects.push(location)
      headers.Location = location
      response.status = 302
    },
  }

  const keywordPayload = payloads.keyword
  const sitemapPayload = payloads.sitemap
  const xmlPayload = payloads.xml
  const ctx = {
    body: undefined as unknown,
    clients: {
      keywordFetcher: {
        getHtml: async () => keywordPayload,
      },
      sitemapFetcher: {
        getSitemapHtml: async () => sitemapPayload,
      },
      xmlFetcher: {
        getXml: async () => xmlPayload,
      },
    },
    header: {
      'x-forwarded-host': 'store.example.com',
    },
    response,
    set(values: Record<string, string>) {
      Object.assign(headers, values)
    },
    vtex: {
      route: {
        params,
      },
    },
  }

  return { ctx, headers, redirects }
}

export async function invoke(handler: unknown, ctx: unknown, next: Next) {
  const typedHandler = handler as (
    context: unknown,
    next: Next
  ) => Promise<void>

  await typedHandler(ctx, next)
}
