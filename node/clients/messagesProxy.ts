import type { IOContext, InstanceOptions } from '@vtex/api'
import { AppGraphQLClient } from '@vtex/api'

import type { TranslateMessagesArgs } from '../contracts/catalogProxy'
import { withSanitizedClientTelemetry } from './sanitizedClientOptions'

const MESSAGES_TIMEOUT_MS = 10_000
const MESSAGES_MAX_RESPONSE_BYTES = 2 * 1024 * 1024

export interface MessagesLanguagesData {
  languages: {
    supported: string[]
    default: string
  }
}

export interface MessagesTranslationData {
  translate: string[]
}

export interface MessagesGraphQLResponse<T> {
  data?: T
  errors?: Array<{
    message?: string
    path?: ReadonlyArray<string | number>
  }>
}

const LANGUAGES_QUERY = `
  query CatalogProxyLanguages {
    languages {
      supported
      default
    }
  }
`

const TRANSLATE_QUERY = `
  query CatalogProxyTranslate($args: TranslateArgs!) {
    translate(args: $args)
  }
`

export default class MessagesProxyClient extends AppGraphQLClient {
  constructor(context: IOContext, options?: InstanceOptions) {
    super(
      'vtex.messages@1',
      context,
      withSanitizedClientTelemetry({
        ...options,
        retries: 0,
        timeout: MESSAGES_TIMEOUT_MS,
        headers: {
          ...options?.headers,
          VtexIdclientAutCookie: context.authToken,
        },
      })
    )
  }

  public getLanguages(): Promise<
    MessagesGraphQLResponse<MessagesLanguagesData>
  > {
    return this.graphql.query<MessagesLanguagesData, Record<string, never>>(
      {
        query: LANGUAGES_QUERY,
        variables: {},
      },
      {
        maxContentLength: MESSAGES_MAX_RESPONSE_BYTES,
        metric: 'catalog-proxy-message-languages',
      }
    )
  }

  public translate(
    args: TranslateMessagesArgs
  ): Promise<MessagesGraphQLResponse<MessagesTranslationData>> {
    return this.graphql.query<
      MessagesTranslationData,
      { args: TranslateMessagesArgs }
    >(
      {
        query: TRANSLATE_QUERY,
        variables: { args },
      },
      {
        maxContentLength: MESSAGES_MAX_RESPONSE_BYTES,
        metric: 'catalog-proxy-message-translate',
      }
    )
  }
}
