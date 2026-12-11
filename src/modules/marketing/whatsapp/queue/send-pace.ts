import logger from '../../../../config/logger'

// How fast campaigns send. The limits are for this server as a whole, shared by every salon's campaigns: Meta allows far more
// per number, but each message costs database work here (and 2-3 status webhooks afterwards).
const SENDS_PER_SECOND = Math.min(Math.max(Number(process.env.WA_CAMPAIGN_SEND_RATE) || 22, 1), 60)
const MAX_IN_FLIGHT = 25
/** How many contacts of one batch are worked on at the same time. */
export const BATCH_PARALLEL = 10

// Meta refused the message because we are sending too fast. It was NOT accepted, so sending it again cannot duplicate it.
const TOO_FAST_CODES = new Set([4, 80007, 130429])
const RETRY_WAITS_MS = [2_000, 5_000, 15_000]

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))

let nextSlot = 0
let inFlight = 0
const queued: Array<() => void> = []

async function enter(): Promise<void> {
  if (inFlight < MAX_IN_FLIGHT) { inFlight++; return }
  await new Promise<void>(resolve => queued.push(resolve))   // the leaving send hands its place over
}

function leave(): void {
  const next = queued.shift()
  if (next) next()
  else inFlight--
}

async function nextTurn(): Promise<void> {
  const now = Date.now()
  const at = Math.max(now, nextSlot)
  nextSlot = at + 1000 / SENDS_PER_SECOND
  if (at > now) await sleep(at - now)
}

/** Runs one send within the speed limit, waiting and trying again when Meta says it is too fast. */
export async function pacedSend<T>(send: () => Promise<T>): Promise<T> {
  await enter()
  try {
    for (let attempt = 0; ; attempt++) {
      await nextTurn()
      try {
        return await send()
      } catch (err: any) {
        const code = Number(err?.response?.data?.error?.code)
        if (!TOO_FAST_CODES.has(code) || attempt >= RETRY_WAITS_MS.length) throw err
        // Every other send slows down too, not just this one.
        nextSlot = Math.max(nextSlot, Date.now() + RETRY_WAITS_MS[attempt])
        logger.warn(`[WA-CAMPAIGN] Meta says too fast (${code}), waiting ${RETRY_WAITS_MS[attempt]}ms`)
      }
    }
  } finally {
    leave()
  }
}

/**
 * Works through the items a few at a time. `work` returning false stops new items from being started (campaign paused).
 * An error stops them too, and is thrown once the ones already running have finished.
 */
export async function runInParallel<T>(items: T[], width: number, work: (item: T) => Promise<void | false>): Promise<void> {
  let next = 0
  let stopped = false
  let failure: { error: unknown } | null = null

  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    while (!stopped && next < items.length) {
      const item = items[next++]
      try {
        if (await work(item) === false) stopped = true
      } catch (error) {
        stopped = true
        failure = failure ?? { error }
      }
    }
  }))

  if (failure) throw (failure as { error: unknown }).error
}
