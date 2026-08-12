import type { InstanceOptions, IOContext } from '@vtex/api'
import { ExternalClient } from '@vtex/api'

import { withSanitizedClientTelemetry } from './sanitizedClientOptions'

interface GetHtml {
  data: string
  errorRedirectUrl: string
  success: boolean
  isTemporal: boolean
}
export default class KeywordFetcher extends ExternalClient {
  constructor(context: IOContext, options?: InstanceOptions) {
    super(
      'https://api.turbotraffic.com/',
      context,
      withSanitizedClientTelemetry({ ...options })
    )
  }

  public async getHtml(keyword: string): Promise<GetHtml> {
    const get = await this.http.get(
      `consult/html?keyword=${keyword}&brand=${this.context.account}`,
      {
        metric: 'keyword-get',
      }
    )

    return get
  }
}
