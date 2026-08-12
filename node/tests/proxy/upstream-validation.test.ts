import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  isMessagesLanguagesResponse,
  isMessagesTranslationResponse,
  isOffersPayload,
  isProductListPayload,
  isProductPayload,
  isSkuPayload,
  isTranslationsPayload,
} from '../../middlewares/proxy/upstreamValidation'

describe('catalog proxy upstream success predicates', () => {
  it('recognizes product-list envelopes without rejecting a valid empty page', () => {
    assert.equal(
      isProductListPayload({
        data: { '42': [100, 101] },
        range: { from: 0, to: 249, total: 1 },
      }),
      true
    )
    assert.equal(
      isProductListPayload({
        data: {},
        range: { from: 0, to: 249, total: 0 },
      }),
      true
    )
    assert.equal(isProductListPayload({ data: {}, error: 'blocked' }), false)
    assert.equal(
      isProductListPayload({
        data: { '42': ['not-a-sku'] },
        range: { from: 0, to: 249, total: 1 },
      }),
      false
    )
  })

  it('binds product and SKU responses to the requested entity', () => {
    assert.equal(isProductPayload({ Id: 42, Name: 'Shoe' }, 42), true)
    assert.equal(isProductPayload({ Id: '42', Name: 'Shoe' }, 42), true)
    assert.equal(isProductPayload({ Id: 41 }, 42), false)
    assert.equal(isProductPayload({ error: 'blocked' }, 42), false)
    assert.equal(isSkuPayload({ Id: 100 }, 100), true)
    assert.equal(isSkuPayload({}, 100), false)
  })

  it('accepts valid offer and translation collections while rejecting envelopes', () => {
    assert.equal(isOffersPayload([], 42), true)
    assert.equal(
      isOffersPayload(
        [
          {
            Offers: [
              {
                SellerId: '1',
                SellerSkuId: '100',
                OffersPerSalesChannel: [
                  {
                    AvailableQuantity: 10,
                    SaleChannel: 1,
                    Price: 90,
                    ListPrice: 100,
                    PriceWithoutDiscount: 100,
                    IsAvailable: true,
                  },
                ],
              },
            ],
            ProductId: '42',
            SkuId: '100',
          },
        ],
        42
      ),
      true
    )
    assert.equal(isOffersPayload({ error: 'blocked' }, 42), false)
    assert.equal(
      isOffersPayload([{ Offers: [], ProductId: '41', SkuId: '100' }], 42),
      false
    )
    assert.equal(
      isOffersPayload(
        [
          {
            Offers: [{ SellerId: '1', SellerSkuId: '100' }],
            ProductId: '42',
            SkuId: '100',
          },
        ],
        42
      ),
      false
    )
    assert.equal(isTranslationsPayload([], 42, 'es-CO'), true)
    assert.equal(
      isTranslationsPayload(
        [{ Id: 42, Locale: 'es-CO', Name: 'Zapato' }],
        42,
        'es-CO'
      ),
      true
    )
    assert.equal(
      isTranslationsPayload([{ Id: 41, Locale: 'es-CO' }], 42, 'es-CO'),
      false
    )
    assert.equal(
      isTranslationsPayload([{ Id: 42, Locale: 'pt-BR' }], 42, 'es-CO'),
      false
    )
    assert.equal(
      isTranslationsPayload([{ Id: 42, Name: 'Missing locale' }], 42),
      false
    )
  })

  it('requires the complete Languages result and no GraphQL errors', () => {
    const valid = {
      data: {
        languages: { default: 'en-US', supported: ['en-US', 'es-CO'] },
      },
    }

    assert.equal(isMessagesLanguagesResponse(valid), true)
    assert.equal(isMessagesLanguagesResponse({ data: {} }), false)
    assert.equal(
      isMessagesLanguagesResponse({
        ...valid,
        errors: [{ message: 'partial failure' }],
      }),
      false
    )
  })

  it('requires one string result per requested message and no GraphQL errors', () => {
    assert.equal(
      isMessagesTranslationResponse(
        { data: { translate: ['zapato', 'camisa'] } },
        2
      ),
      true
    )
    assert.equal(
      isMessagesTranslationResponse({ data: { translate: [] } }, 1),
      false
    )
    assert.equal(
      isMessagesTranslationResponse({ data: { translate: ['zapato'] } }, 2),
      false
    )
    assert.equal(
      isMessagesTranslationResponse(
        {
          data: { translate: ['zapato'] },
          errors: [{ message: 'partial failure' }],
        },
        1
      ),
      false
    )
  })
})
