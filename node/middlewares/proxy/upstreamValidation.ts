const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isSafeNonNegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

const isSafePositiveInteger = (value: unknown): value is number =>
  isSafeNonNegativeInteger(value) && value > 0

const isFiniteNonNegativeNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const isPositiveIntegerKey = (value: string): boolean =>
  /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value))

const matchesEntityId = (value: unknown, expectedId: number): boolean =>
  value === expectedId || value === String(expectedId)

const isPositiveEntityId = (value: unknown): boolean =>
  isSafePositiveInteger(value) ||
  (typeof value === 'string' && isPositiveIntegerKey(value))

const hasNoGraphQLErrors = (response: Record<string, unknown>): boolean =>
  !('errors' in response) ||
  (Array.isArray(response.errors) && response.errors.length === 0)

export type UpstreamPayloadValidator = (value: unknown) => boolean

const isSalesChannelOffer = (value: unknown): boolean =>
  isRecord(value) &&
  isSafePositiveInteger(value.SaleChannel) &&
  isFiniteNonNegativeNumber(value.AvailableQuantity) &&
  isFiniteNonNegativeNumber(value.Price) &&
  isFiniteNonNegativeNumber(value.ListPrice) &&
  isFiniteNonNegativeNumber(value.PriceWithoutDiscount) &&
  typeof value.IsAvailable === 'boolean'

const isSellerOffer = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.SellerId === 'string' &&
  value.SellerId.length > 0 &&
  typeof value.SellerSkuId === 'string' &&
  value.SellerSkuId.length > 0 &&
  Array.isArray(value.OffersPerSalesChannel) &&
  value.OffersPerSalesChannel.every(isSalesChannelOffer)

export const isProductListPayload: UpstreamPayloadValidator = (value) => {
  if (!isRecord(value) || !isRecord(value.data) || !isRecord(value.range)) {
    return false
  }

  const validProducts = Object.entries(value.data).every(
    ([productId, skuIds]) =>
      isPositiveIntegerKey(productId) &&
      Array.isArray(skuIds) &&
      skuIds.every(isSafePositiveInteger)
  )

  return (
    validProducts &&
    isSafeNonNegativeInteger(value.range.total) &&
    isSafeNonNegativeInteger(value.range.from) &&
    isSafeNonNegativeInteger(value.range.to)
  )
}

export const isProductPayload = (
  value: unknown,
  expectedProductId: number
): boolean => isRecord(value) && matchesEntityId(value.Id, expectedProductId)

export const isSkuPayload = (value: unknown, expectedSkuId: number): boolean =>
  isRecord(value) && matchesEntityId(value.Id, expectedSkuId)

export const isOffersPayload = (
  value: unknown,
  expectedProductId: number
): boolean =>
  Array.isArray(value) &&
  value.every(
    (sku) =>
      isRecord(sku) &&
      matchesEntityId(sku.ProductId, expectedProductId) &&
      isPositiveEntityId(sku.SkuId) &&
      Array.isArray(sku.Offers) &&
      sku.Offers.every(isSellerOffer)
  )

export const isTranslationsPayload = (
  value: unknown,
  expectedEntityId: number,
  expectedLocale?: string
): boolean =>
  Array.isArray(value) &&
  value.every(
    (translation) =>
      isRecord(translation) &&
      matchesEntityId(translation.Id, expectedEntityId) &&
      typeof translation.Locale === 'string' &&
      translation.Locale.length > 0 &&
      (expectedLocale === undefined || translation.Locale === expectedLocale)
  )

export const isMessagesLanguagesResponse: UpstreamPayloadValidator = (
  value
) => {
  if (!isRecord(value) || !hasNoGraphQLErrors(value) || !isRecord(value.data)) {
    return false
  }

  const { languages } = value.data

  return (
    isRecord(languages) &&
    typeof languages.default === 'string' &&
    languages.default.length > 0 &&
    Array.isArray(languages.supported) &&
    languages.supported.every(
      (language) => typeof language === 'string' && language.length > 0
    )
  )
}

export const isMessagesTranslationResponse = (
  value: unknown,
  expectedTranslationCount: number
): boolean => {
  if (!isRecord(value) || !hasNoGraphQLErrors(value) || !isRecord(value.data)) {
    return false
  }

  const { translate } = value.data

  return (
    Array.isArray(translate) &&
    translate.length === expectedTranslationCount &&
    translate.every((translation) => typeof translation === 'string')
  )
}
