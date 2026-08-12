import { getCatalogProxyState } from './state'
import {
  MAX_CATALOG_ID,
  canonicalLocale,
  invalid,
  parsePositiveInteger,
  queryParams,
} from './validationCommon'

const MAX_ENUMERATION_WINDOW = 250

const parseNonNegativeInteger = (value: string, field: string): number => {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw invalid(`${field} must be a non-negative integer.`)
  }

  const parsed = Number(value)

  if (!Number.isSafeInteger(parsed) || parsed > MAX_CATALOG_ID) {
    throw invalid(`${field} is outside the supported range.`)
  }

  return parsed
}

const routeParam = (ctx: Context, name: string): unknown =>
  ctx.vtex.route.params[name]

export const validateNoQuery = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  queryParams(ctx, [])
  await next()
}

export const validateProductRange = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const params = queryParams(ctx, ['from', 'to'])
  const from = params.has('from')
    ? parseNonNegativeInteger(params.get('from') ?? '', 'from')
    : 0

  const to = params.has('to')
    ? parseNonNegativeInteger(params.get('to') ?? '', 'to')
    : 249

  if (from > to || to - from + 1 > MAX_ENUMERATION_WINDOW) {
    throw invalid(
      'from/to must define an inclusive window of at most 250 items.'
    )
  }

  Object.assign(getCatalogProxyState(ctx), { from, to })
  await next()
}

export const validateProductId = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  queryParams(ctx, [])
  getCatalogProxyState(ctx).productId = parsePositiveInteger(
    routeParam(ctx, 'productId'),
    'productId'
  )
  await next()
}

const validateEntityTranslation = async (
  ctx: Context,
  next: () => Promise<unknown>,
  entity: 'product' | 'sku'
): Promise<void> => {
  const params = queryParams(ctx, ['locale'])
  const locale = params.has('locale')
    ? canonicalLocale(params.get('locale'), 'locale')
    : undefined

  const state = getCatalogProxyState(ctx)

  if (entity === 'product') {
    state.productId = parsePositiveInteger(
      routeParam(ctx, 'productId'),
      'productId'
    )
  } else {
    state.skuId = parsePositiveInteger(routeParam(ctx, 'skuId'), 'skuId')
  }

  state.locale = locale
  await next()
}

export const validateProductTranslation = (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => validateEntityTranslation(ctx, next, 'product')

export const validateSkuTranslation = (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => validateEntityTranslation(ctx, next, 'sku')

export const validateSku = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  const params = queryParams(ctx, ['sc'])
  const salesChannel = params.has('sc')
    ? parsePositiveInteger(params.get('sc'), 'sc')
    : 1

  const state = getCatalogProxyState(ctx)

  state.skuId = parsePositiveInteger(routeParam(ctx, 'skuId'), 'skuId')
  state.salesChannel = salesChannel
  await next()
}

export const validateProductOffers = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  queryParams(ctx, [])
  getCatalogProxyState(ctx).productId = parsePositiveInteger(
    routeParam(ctx, 'productId'),
    'productId'
  )
  await next()
}
