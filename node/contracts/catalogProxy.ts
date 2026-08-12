export const CATALOG_READ_SCOPE = 'catalog:products:read' as const
export const TRANSLATIONS_READ_SCOPE = 'catalog:translations:read' as const

export type CatalogProxyScope =
  | typeof CATALOG_READ_SCOPE
  | typeof TRANSLATIONS_READ_SCOPE

export type CatalogProxyOperation =
  | 'products.list'
  | 'products.get'
  | 'skus.get'
  | 'products.offers'
  | 'translations.products.get'
  | 'translations.skus.get'
  | 'translations.messages.languages'
  | 'translations.messages.translate'

export type CatalogProxyRoute =
  | 'catalog.products.list'
  | 'catalog.products.get'
  | 'catalog.skus.get'
  | 'catalog.products.offers'
  | 'catalog.translations.products.get'
  | 'catalog.translations.skus.get'
  | 'catalog.translations.messages.languages'
  | 'catalog.translations.messages.translate'

export const CATALOG_PROXY_ROUTE_BY_OPERATION: Record<
  CatalogProxyOperation,
  CatalogProxyRoute
> = {
  'products.list': 'catalog.products.list',
  'products.get': 'catalog.products.get',
  'skus.get': 'catalog.skus.get',
  'products.offers': 'catalog.products.offers',
  'translations.products.get': 'catalog.translations.products.get',
  'translations.skus.get': 'catalog.translations.skus.get',
  'translations.messages.languages': 'catalog.translations.messages.languages',
  'translations.messages.translate': 'catalog.translations.messages.translate',
}

export interface TrustedProxyKey {
  kid: string
  publicKeyPem: string
}

export interface CatalogProxyClaims {
  iss: 'turbotraffic-catalog-sync'
  aud: 'turbotraffic-vtex-catalog-proxy'
  sub: string
  scope: CatalogProxyScope[]
  iat: number
  exp: number
  jti: string
}

export type MessageBehavior = 'USER_ONLY' | 'USER_AND_APP' | 'FULL'
export type MessageEncoding = 'ICU' | 'HANDLEBARS'

export interface MessageTranslationInput {
  content: string
  context?: string
  behavior?: MessageBehavior
}

export interface IndexedMessagesInput {
  from: string
  messages: MessageTranslationInput[]
}

export interface TranslateMessagesArgs {
  indexedByFrom: IndexedMessagesInput[]
  to: string
  depTree?: string
  encoding?: MessageEncoding
}

export interface CatalogProxyRequestState {
  correlationId: string
  operation: CatalogProxyOperation
  claims?: CatalogProxyClaims
  productId?: number
  skuId?: number
  from?: number
  to?: number
  salesChannel?: number
  locale?: string
  translateArgs?: TranslateMessagesArgs
}

export interface UpstreamResponse<T = unknown> {
  data: T
  status: number
  headers: Record<string, unknown>
}

export interface CatalogProxyErrorBody {
  error: {
    code: string
    message: string
    correlationId: string
  }
}
