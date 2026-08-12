import { method } from '@vtex/api'

import {
  CATALOG_READ_SCOPE,
  type CatalogProxyOperation,
  TRANSLATIONS_READ_SCOPE,
} from '../../contracts/catalogProxy'
import { CatalogProxyError } from '../../contracts/proxyError'
import { authenticateCatalogProxy } from './authenticate'
import { catalogProxyBoundary } from './boundary'
import { guardCatalogProxy } from './guard'
import {
  getMessageLanguages,
  getProduct,
  getProductOffers,
  getProducts,
  getProductTranslations,
  getSku,
  getSkuTranslations,
  translateMessages,
} from './handlers'
import {
  validateNoQuery,
  validateProductId,
  validateProductOffers,
  validateProductRange,
  validateProductTranslation,
  validateSku,
  validateSkuTranslation,
} from './entityValidation'
import { validateMessageTranslation } from './messageValidation'

type ProxyMethod = 'GET' | 'POST'
type ProxyMiddleware = (
  ctx: Context,
  next: () => Promise<unknown>
) => Promise<void>

const rejectUnsupportedMethod = (allowedMethod: ProxyMethod) =>
  async function rejectUnsupportedMethodMiddleware(
    ctx: Context
  ): Promise<void> {
    ctx.set('Allow', allowedMethod)

    throw new CatalogProxyError(
      405,
      'method_not_allowed',
      'This HTTP method is not supported for this catalog operation.'
    )
  }

const catalogProxyRoute = (
  operation: CatalogProxyOperation,
  allowedMethod: ProxyMethod,
  middleware: ProxyMiddleware[]
) => {
  const boundary = catalogProxyBoundary(operation)
  const allowed = [boundary, ...middleware]
  const unsupported = [boundary, rejectUnsupportedMethod(allowedMethod)]

  return allowedMethod === 'GET'
    ? method({ GET: allowed, DEFAULT: unsupported })
    : method({ POST: allowed, DEFAULT: unsupported })
}

export const catalogProxyServiceRoutes = {
  catalogProducts: catalogProxyRoute('products.list', 'GET', [
    authenticateCatalogProxy(CATALOG_READ_SCOPE),
    validateProductRange,
    guardCatalogProxy('products.list'),
    getProducts,
  ]),
  catalogProduct: catalogProxyRoute('products.get', 'GET', [
    authenticateCatalogProxy(CATALOG_READ_SCOPE),
    validateProductId,
    guardCatalogProxy('products.get'),
    getProduct,
  ]),
  catalogSku: catalogProxyRoute('skus.get', 'GET', [
    authenticateCatalogProxy(CATALOG_READ_SCOPE),
    validateSku,
    guardCatalogProxy('skus.get'),
    getSku,
  ]),
  catalogProductOffers: catalogProxyRoute('products.offers', 'GET', [
    authenticateCatalogProxy(CATALOG_READ_SCOPE),
    validateProductOffers,
    guardCatalogProxy('products.offers'),
    getProductOffers,
  ]),
  catalogProductTranslations: catalogProxyRoute(
    'translations.products.get',
    'GET',
    [
      authenticateCatalogProxy(TRANSLATIONS_READ_SCOPE),
      validateProductTranslation,
      guardCatalogProxy('translations.products.get'),
      getProductTranslations,
    ]
  ),
  catalogSkuTranslations: catalogProxyRoute('translations.skus.get', 'GET', [
    authenticateCatalogProxy(TRANSLATIONS_READ_SCOPE),
    validateSkuTranslation,
    guardCatalogProxy('translations.skus.get'),
    getSkuTranslations,
  ]),
  catalogMessageLanguages: catalogProxyRoute(
    'translations.messages.languages',
    'GET',
    [
      authenticateCatalogProxy(TRANSLATIONS_READ_SCOPE),
      validateNoQuery,
      guardCatalogProxy('translations.messages.languages'),
      getMessageLanguages,
    ]
  ),
  catalogMessageTranslate: catalogProxyRoute(
    'translations.messages.translate',
    'POST',
    [
      authenticateCatalogProxy(TRANSLATIONS_READ_SCOPE),
      validateMessageTranslation,
      guardCatalogProxy('translations.messages.translate'),
      translateMessages,
    ]
  ),
}
