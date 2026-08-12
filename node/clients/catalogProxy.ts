import type { IOContext, InstanceOptions } from '@vtex/api'
import { JanusClient } from '@vtex/api'

import type { UpstreamResponse } from '../contracts/catalogProxy'
import { withSanitizedClientTelemetry } from './sanitizedClientOptions'

const CATALOG_TIMEOUT_MS = 10_000
const CATALOG_MAX_RESPONSE_BYTES = 8 * 1024 * 1024

type QueryValue = string | number

export default class CatalogProxyClient extends JanusClient {
  constructor(context: IOContext, options?: InstanceOptions) {
    super(
      context,
      withSanitizedClientTelemetry({
        ...options,
        retries: 0,
        timeout: CATALOG_TIMEOUT_MS,
        headers: {
          ...options?.headers,
          Accept: 'application/json',
          VtexIdclientAutCookie: context.authToken,
        },
      })
    )
  }

  private getRaw<T>(
    path: string,
    metric: string,
    params?: Record<string, QueryValue>
  ): Promise<UpstreamResponse<T>> {
    return this.http.getRaw<T>(path, {
      maxContentLength: CATALOG_MAX_RESPONSE_BYTES,
      metric,
      ...(params ? { params } : {}),
    })
  }

  public getProductsAndSkus(
    from: number,
    to: number
  ): Promise<UpstreamResponse> {
    return this.getRaw(
      '/api/catalog_system/pvt/products/GetProductAndSkuIds',
      'catalog-proxy-products-list',
      { _from: from, _to: to }
    )
  }

  public getProduct(productId: number): Promise<UpstreamResponse> {
    return this.getRaw(
      `/api/catalog_system/pvt/products/productget/${productId}`,
      'catalog-proxy-product-get'
    )
  }

  public getSku(
    skuId: number,
    salesChannel: number
  ): Promise<UpstreamResponse> {
    return this.getRaw(
      `/api/catalog_system/pvt/sku/stockkeepingunitbyid/${skuId}`,
      'catalog-proxy-sku-get',
      { sc: salesChannel }
    )
  }

  public getProductOffers(productId: number): Promise<UpstreamResponse> {
    return this.getRaw(
      `/api/catalog_system/pub/products/offers/${productId}`,
      'catalog-proxy-product-offers'
    )
  }

  public getProductTranslations(
    productId: number,
    locale?: string
  ): Promise<UpstreamResponse> {
    return this.getRaw(
      `/api/catalog/pvt/product/${productId}/language`,
      'catalog-proxy-product-translations',
      locale ? { locale } : undefined
    )
  }

  public getSkuTranslations(
    skuId: number,
    locale?: string
  ): Promise<UpstreamResponse> {
    return this.getRaw(
      `/api/catalog/pvt/stockkeepingunit/${skuId}/language`,
      'catalog-proxy-sku-translations',
      locale ? { locale } : undefined
    )
  }
}
