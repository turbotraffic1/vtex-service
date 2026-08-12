import {
  CATALOG_PROXY_ROUTE_BY_OPERATION,
  type UpstreamResponse,
} from '../../contracts/catalogProxy'
import { CatalogProxyError, mapUpstreamError } from '../../contracts/proxyError'
import {
  observeVtexDependency,
  type DependencyCallResult,
} from '../../observability'
import { getCatalogProxyState } from './state'
import {
  isMessagesLanguagesResponse,
  isMessagesTranslationResponse,
  isOffersPayload,
  isProductListPayload,
  isProductPayload,
  isSkuPayload,
  isTranslationsPayload,
  type UpstreamPayloadValidator,
} from './upstreamValidation'

const requiredNumber = (value: number | undefined, field: string): number => {
  if (value === undefined) {
    throw new Error(`Missing validated catalog proxy field: ${field}`)
  }

  return value
}

const readHeader = (
  headers: Record<string, unknown>,
  name: string
): string | undefined => {
  const value = headers[name] ?? headers[name.toLowerCase()]

  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value) && typeof value[0] === 'string') return value[0]

  return undefined
}

const isJsonContentType = (contentType: string | undefined): boolean =>
  Boolean(
    contentType &&
      /^(?:application\/json|application\/[A-Za-z0-9!#$&^_.+-]+\+json)(?:\s*;|$)/i.test(
        contentType
      )
  )

const validRawContentType = (
  response: UpstreamResponse,
  validatePayload: UpstreamPayloadValidator
): string | undefined => {
  if (
    !response ||
    !Number.isSafeInteger(response.status) ||
    response.status < 200 ||
    response.status >= 300 ||
    !response.headers ||
    typeof response.headers !== 'object' ||
    Array.isArray(response.headers) ||
    !validatePayload(response.data)
  ) {
    return undefined
  }

  const contentType = readHeader(response.headers, 'content-type')

  return isJsonContentType(contentType) ? contentType : undefined
}

type ProxyDependency = 'catalog' | 'messages'

interface UpstreamCall<T> {
  dependency: ProxyDependency
  execute: () => Promise<T>
  classifyResult?: (value: T) => DependencyCallResult
}

const callUpstream = async <T>(
  ctx: Context,
  upstream: UpstreamCall<T>
): Promise<T> => {
  const { operation } = getCatalogProxyState(ctx)

  try {
    return await observeVtexDependency(
      ctx,
      {
        route: CATALOG_PROXY_ROUTE_BY_OPERATION[operation],
        operation,
        dependency: upstream.dependency,
        classifyResult: upstream.classifyResult,
      },
      upstream.execute
    )
  } catch (error) {
    throw mapUpstreamError(error)
  }
}

const classifyRawResponse =
  (validatePayload: UpstreamPayloadValidator) =>
  (response: UpstreamResponse): DependencyCallResult => {
    if (response.status === 429) {
      return {
        status: 429,
        outcome: 'upstream_rate_limited',
        errorKind: 'rate_limit',
      }
    }

    if (validRawContentType(response, validatePayload)) {
      return { status: response.status, outcome: 'success', errorKind: 'none' }
    }

    return {
      status: response.status,
      outcome: 'upstream_error',
      errorKind: 'upstream',
    }
  }

const forwardRaw = (
  ctx: Context,
  response: UpstreamResponse,
  validatePayload: UpstreamPayloadValidator
): void => {
  const contentType = validRawContentType(response, validatePayload)

  if (!contentType) {
    if (response?.status === 429) {
      throw new CatalogProxyError(429, 'upstream_rate_limited', {
        message: 'VTEX rate limited this operation.',
        retryAfter: response.headers
          ? readHeader(response.headers, 'retry-after')
          : undefined,
      })
    }

    throw new CatalogProxyError(
      502,
      'invalid_upstream_response',
      'VTEX returned an invalid upstream response.'
    )
  }

  ctx.status = response.status
  ctx.body = response.data
  ctx.set('Content-Type', contentType)
}

const classifyGraphQLResponse =
  (validatePayload: UpstreamPayloadValidator) =>
  (response: unknown): DependencyCallResult =>
    validatePayload(response)
      ? { status: 200, outcome: 'success', errorKind: 'none' }
      : {
          status: 502,
          outcome: 'upstream_error',
          errorKind: 'upstream',
        }

const forwardGraphQL = (
  ctx: Context,
  response: unknown,
  validatePayload: UpstreamPayloadValidator
): void => {
  if (!validatePayload(response)) {
    throw new CatalogProxyError(
      502,
      'invalid_upstream_response',
      'VTEX Messages returned an invalid upstream response.'
    )
  }

  ctx.status = 200
  ctx.type = 'application/json'
  ctx.body = response
}

export const getProducts = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const state = getCatalogProxyState(ctx)
  const response = await callUpstream(ctx, {
    dependency: 'catalog',
    execute: () =>
      ctx.clients.catalogProxy.getProductsAndSkus(
        requiredNumber(state.from, 'from'),
        requiredNumber(state.to, 'to')
      ),
    classifyResult: classifyRawResponse(isProductListPayload),
  })

  forwardRaw(ctx, response, isProductListPayload)
  await next()
}

export const getProduct = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const productId = requiredNumber(
    getCatalogProxyState(ctx).productId,
    'productId'
  )

  const response = await callUpstream(ctx, {
    dependency: 'catalog',
    execute: () => ctx.clients.catalogProxy.getProduct(productId),
    classifyResult: classifyRawResponse((value) =>
      isProductPayload(value, productId)
    ),
  })

  forwardRaw(ctx, response, (value) => isProductPayload(value, productId))
  await next()
}

export const getSku = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const state = getCatalogProxyState(ctx)
  const skuId = requiredNumber(state.skuId, 'skuId')
  const response = await callUpstream(ctx, {
    dependency: 'catalog',
    execute: () =>
      ctx.clients.catalogProxy.getSku(
        skuId,
        requiredNumber(state.salesChannel, 'salesChannel')
      ),
    classifyResult: classifyRawResponse((value) => isSkuPayload(value, skuId)),
  })

  forwardRaw(ctx, response, (value) => isSkuPayload(value, skuId))
  await next()
}

export const getProductOffers = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const state = getCatalogProxyState(ctx)
  const productId = requiredNumber(state.productId, 'productId')
  const validateResponse: UpstreamPayloadValidator = (value) =>
    isOffersPayload(value, productId)

  const response = await callUpstream(ctx, {
    dependency: 'catalog',
    execute: () => ctx.clients.catalogProxy.getProductOffers(productId),
    classifyResult: classifyRawResponse(validateResponse),
  })

  forwardRaw(ctx, response, validateResponse)
  await next()
}

export const getProductTranslations = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const state = getCatalogProxyState(ctx)
  const productId = requiredNumber(state.productId, 'productId')
  const validateResponse: UpstreamPayloadValidator = (value) =>
    isTranslationsPayload(value, productId, state.locale)

  const response = await callUpstream(ctx, {
    dependency: 'catalog',
    execute: () =>
      ctx.clients.catalogProxy.getProductTranslations(productId, state.locale),
    classifyResult: classifyRawResponse(validateResponse),
  })

  forwardRaw(ctx, response, validateResponse)
  await next()
}

export const getSkuTranslations = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const state = getCatalogProxyState(ctx)
  const skuId = requiredNumber(state.skuId, 'skuId')
  const validateResponse: UpstreamPayloadValidator = (value) =>
    isTranslationsPayload(value, skuId, state.locale)

  const response = await callUpstream(ctx, {
    dependency: 'catalog',
    execute: () =>
      ctx.clients.catalogProxy.getSkuTranslations(skuId, state.locale),
    classifyResult: classifyRawResponse(validateResponse),
  })

  forwardRaw(ctx, response, validateResponse)
  await next()
}

export const getMessageLanguages = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const response = await callUpstream(ctx, {
    dependency: 'messages',
    execute: () => ctx.clients.messagesProxy.getLanguages(),
    classifyResult: classifyGraphQLResponse(isMessagesLanguagesResponse),
  })

  forwardGraphQL(ctx, response, isMessagesLanguagesResponse)
  await next()
}

export const translateMessages = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const args = getCatalogProxyState(ctx).translateArgs

  if (!args) {
    throw new Error('Missing validated catalog proxy field: translateArgs')
  }

  const expectedTranslationCount = args.indexedByFrom.reduce(
    (total, group) => total + group.messages.length,
    0
  )

  const validateResponse: UpstreamPayloadValidator = (value) =>
    isMessagesTranslationResponse(value, expectedTranslationCount)

  const response = await callUpstream(ctx, {
    dependency: 'messages',
    execute: () => ctx.clients.messagesProxy.translate(args),
    classifyResult: classifyGraphQLResponse(validateResponse),
  })

  forwardGraphQL(ctx, response, validateResponse)
  await next()
}
