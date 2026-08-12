import { json } from 'co-body'

import type {
  IndexedMessagesInput,
  MessageTranslationInput,
  TranslateMessagesArgs,
} from '../../contracts/catalogProxy'
import { getCatalogProxyState } from './state'
import {
  assertExactKeys,
  canonicalLocale,
  invalid,
  isRecord,
  queryParams,
} from './validationCommon'

const MAX_BODY_BYTES = 64 * 1024
const MAX_MESSAGE_GROUPS = 16
const MAX_MESSAGES = 256
const MAX_MESSAGE_CONTENT_LENGTH = 4096
const MAX_MESSAGE_CONTEXT_LENGTH = 256
const MAX_DEPENDENCY_TREE_LENGTH = 8192

const parseMessage = (value: unknown): MessageTranslationInput => {
  if (!isRecord(value)) {
    throw invalid('Each message must be an object.')
  }

  assertExactKeys(value, ['content', 'context', 'behavior'], 'message')

  if (
    typeof value.content !== 'string' ||
    value.content.length === 0 ||
    value.content.length > MAX_MESSAGE_CONTENT_LENGTH
  ) {
    throw invalid('message.content must contain 1 to 4096 characters.')
  }

  if (
    value.context !== undefined &&
    (typeof value.context !== 'string' ||
      value.context.length === 0 ||
      value.context.length > MAX_MESSAGE_CONTEXT_LENGTH)
  ) {
    throw invalid('message.context must contain 1 to 256 characters.')
  }

  const { behavior } = value

  if (
    behavior !== undefined &&
    behavior !== 'USER_ONLY' &&
    behavior !== 'USER_AND_APP' &&
    behavior !== 'FULL'
  ) {
    throw invalid('message.behavior is not supported.')
  }

  return {
    content: value.content,
    ...(typeof value.context === 'string' ? { context: value.context } : {}),
    ...(behavior ? { behavior } : {}),
  }
}

const parseIndexedMessages = (value: unknown): IndexedMessagesInput[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_MESSAGE_GROUPS
  ) {
    throw invalid('indexedByFrom must contain 1 to 16 locale groups.')
  }

  let totalMessages = 0
  const sourceLocales = new Set<string>()

  return value.map((group) => {
    if (!isRecord(group)) {
      throw invalid('Each indexedByFrom entry must be an object.')
    }

    assertExactKeys(group, ['from', 'messages'], 'indexedByFrom entry')
    const from = canonicalLocale(group.from, 'indexedByFrom.from')

    if (sourceLocales.has(from)) {
      throw invalid('indexedByFrom source locales must not be repeated.')
    }

    sourceLocales.add(from)

    const { messages } = group

    if (!Array.isArray(messages) || messages.length === 0) {
      throw invalid('Each indexedByFrom entry must contain messages.')
    }

    totalMessages += messages.length

    if (totalMessages > MAX_MESSAGES) {
      throw invalid('A translation request may contain at most 256 messages.')
    }

    return { from, messages: messages.map(parseMessage) }
  })
}

export const parseTranslateArgs = (value: unknown): TranslateMessagesArgs => {
  if (!isRecord(value)) {
    throw invalid('Request body must be a JSON object.')
  }

  assertExactKeys(
    value,
    ['indexedByFrom', 'to', 'depTree', 'encoding'],
    'request body'
  )

  if (
    value.depTree !== undefined &&
    (typeof value.depTree !== 'string' ||
      value.depTree.length > MAX_DEPENDENCY_TREE_LENGTH)
  ) {
    throw invalid('depTree must be a string no longer than 8192 characters.')
  }

  if (typeof value.depTree === 'string') {
    try {
      JSON.parse(value.depTree)
    } catch {
      throw invalid('depTree must contain valid JSON.')
    }
  }

  const { encoding } = value

  if (
    encoding !== undefined &&
    encoding !== 'ICU' &&
    encoding !== 'HANDLEBARS'
  ) {
    throw invalid('encoding must be ICU or HANDLEBARS.')
  }

  return {
    indexedByFrom: parseIndexedMessages(value.indexedByFrom),
    to: canonicalLocale(value.to, 'to'),
    ...(typeof value.depTree === 'string' ? { depTree: value.depTree } : {}),
    ...(encoding ? { encoding } : {}),
  }
}

export const parseJsonBody = async (ctx: Context): Promise<unknown> => {
  const contentType = ctx
    .get('content-type')
    .split(';', 1)[0]
    .trim()
    .toLowerCase()

  if (contentType !== 'application/json') {
    throw invalid('Content-Type must be application/json.')
  }

  try {
    return await json(ctx.req, {
      limit: MAX_BODY_BYTES,
      strict: true,
      onProtoPoisoning: 'error',
    })
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'type' in error &&
      error.type === 'entity.too.large'
    ) {
      throw invalid('Request body exceeds 64 KiB.')
    }

    throw invalid('Request body must be valid JSON.')
  }
}

export const validateMessageTranslation = async (
  ctx: Context,
  next: () => Promise<unknown>
): Promise<void> => {
  queryParams(ctx, [])
  getCatalogProxyState(ctx).translateArgs = parseTranslateArgs(
    await parseJsonBody(ctx)
  )
  await next()
}
