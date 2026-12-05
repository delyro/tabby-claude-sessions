/**
 * API list prices (USD per million tokens) used for an *API-equivalent* estimate.
 * On a Claude Pro/Max subscription you are not billed per token; the figure shows
 * what the same traffic would cost on the Claude API.
 * Source: Anthropic first-party rates as of 2026-11. Cache writes are 1.25x input
 * (5-minute TTL) and 2x input (1-hour TTL) on every model.
 */
export interface ModelPrice {
    input: number
    output: number
    cacheRead: number
    /** Context window in tokens, used for the context gauge. */
    context: number
    /** Haiku 5.5 bills a higher rate once a prompt exceeds this many tokens. */
    longPromptThreshold?: number
    longPrompt?: { input: number, output: number, cacheRead: number }
}

const M = 1_000_000

/** Ordered most specific first; matched as prefixes of the transcript's model id. */
const PRICES: [string, ModelPrice][] = [
    ['claude-fable-5-2', { input: 8, output: 40, cacheRead: 0.20, context: M }],
    ['claude-mythos-5-2', { input: 8, output: 40, cacheRead: 0.20, context: M }],
    ['claude-fable-5-1', { input: 10, output: 50, cacheRead: 0.25, context: M }],
    ['claude-mythos-5-1', { input: 10, output: 50, cacheRead: 0.25, context: M }],
    ['claude-fable-5', { input: 10, output: 50, cacheRead: 1, context: M }],
    ['claude-mythos-5', { input: 10, output: 50, cacheRead: 1, context: M }],
    ['claude-opus-5-5', { input: 4, output: 20, cacheRead: 0.20, context: M }],
    ['claude-opus-5', { input: 5, output: 25, cacheRead: 0.50, context: M }],
    ['claude-opus-4-8', { input: 5, output: 25, cacheRead: 0.50, context: M }],
    ['claude-opus-4-7', { input: 5, output: 25, cacheRead: 0.50, context: M }],
    ['claude-opus-4-6', { input: 5, output: 25, cacheRead: 0.50, context: M }],
    ['claude-opus-4-5', { input: 5, output: 25, cacheRead: 0.50, context: 200_000 }],
    ['claude-opus-4', { input: 15, output: 75, cacheRead: 1.50, context: 200_000 }],
    ['claude-sonnet-5-5', { input: 2, output: 10, cacheRead: 0.10, context: M }],
    ['claude-sonnet-5', { input: 2, output: 10, cacheRead: 0.20, context: M }],
    ['claude-sonnet-4-6', { input: 3, output: 15, cacheRead: 0.30, context: M }],
    ['claude-sonnet-4', { input: 3, output: 15, cacheRead: 0.30, context: 200_000 }],
    ['claude-haiku-5-5', {
        input: 0.10, output: 0.50, cacheRead: 0.01, context: M,
        longPromptThreshold: 100_000, longPrompt: { input: 0.50, output: 2.50, cacheRead: 0.05 },
    }],
    ['claude-haiku-4-5', { input: 1, output: 5, cacheRead: 0.10, context: 200_000 }],
    ['claude-3-5-haiku', { input: 0.80, output: 4, cacheRead: 0.08, context: 200_000 }],
]

/** Unknown future models are priced like the current Opus rather than silently as zero. */
const FALLBACK: ModelPrice = { input: 4, output: 20, cacheRead: 0.20, context: M }

const WEB_SEARCH_PER_REQUEST = 10 / 1000
const FAST_MULTIPLIER = 2

export function priceFor (model: string | null | undefined): { price: ModelPrice, known: boolean } {
    const id = (model ?? '').toLowerCase().replace(/^(?:us\.|global\.)?anthropic\./, '').replace(/\[.*\]$/, '')
    for (const [prefix, price] of PRICES) {
        if (id.startsWith(prefix)) {
            return { price, known: true }
        }
    }
    return { price: FALLBACK, known: false }
}

export interface Usage {
    input_tokens?: number
    output_tokens?: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
    cache_creation?: { ephemeral_5m_input_tokens?: number, ephemeral_1h_input_tokens?: number }
    server_tool_use?: { web_search_requests?: number }
    speed?: string
}

export interface CostBreakdown {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    other: number
}

export function emptyBreakdown (): CostBreakdown {
    return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, other: 0 }
}

export function totalOf (b: CostBreakdown): number {
    return b.input + b.output + b.cacheRead + b.cacheWrite + b.other
}

/** Cost of one API response's usage block, in USD. */
export function costOf (model: string | null | undefined, usage: Usage): CostBreakdown {
    const { price } = priceFor(model)
    const input = usage.input_tokens ?? 0
    const output = usage.output_tokens ?? 0
    const cacheRead = usage.cache_read_input_tokens ?? 0
    const write1h = usage.cache_creation?.ephemeral_1h_input_tokens ?? 0
    const write5m = usage.cache_creation?.ephemeral_5m_input_tokens ?? Math.max(0, (usage.cache_creation_input_tokens ?? 0) - write1h)

    let rate: { input: number, output: number, cacheRead: number } = price
    if (price.longPromptThreshold && price.longPrompt && input + cacheRead + write5m + write1h > price.longPromptThreshold) {
        rate = price.longPrompt
    }
    const speed = usage.speed === 'fast' ? FAST_MULTIPLIER : 1
    return {
        input: input * rate.input / M * speed,
        output: output * rate.output / M * speed,
        cacheRead: cacheRead * rate.cacheRead / M * speed,
        cacheWrite: (write5m * rate.input * 1.25 + write1h * rate.input * 2) / M * speed,
        other: (usage.server_tool_use?.web_search_requests ?? 0) * WEB_SEARCH_PER_REQUEST,
    }
}

export function contextWindowFor (model: string | null | undefined): number {
    return priceFor(model).price.context
}
