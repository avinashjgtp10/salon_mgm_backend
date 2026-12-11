import { pacedSend, runInParallel } from './send-pace'

jest.mock('../../../../config/logger', () => ({ __esModule: true, default: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }))

const metaError = (code: number) => Object.assign(new Error('meta'), { response: { data: { error: { code } } } })

describe('campaign send pace', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('spaces sends to about 22 a second', async () => {
    let done = 0
    const all = Promise.all(Array.from({ length: 100 }, () => pacedSend(async () => { done++ })))
    await jest.advanceTimersByTimeAsync(1000)
    expect(done).toBeGreaterThanOrEqual(20)
    expect(done).toBeLessThanOrEqual(24)
    await jest.advanceTimersByTimeAsync(5000)
    await all
    expect(done).toBe(100)
  })

  it('tries again when Meta says too fast, but not for any other error', async () => {
    const slow = jest.fn().mockRejectedValueOnce(metaError(130429)).mockResolvedValue('ok')
    const result = pacedSend(slow)
    await jest.advanceTimersByTimeAsync(10_000)
    await expect(result).resolves.toBe('ok')
    expect(slow).toHaveBeenCalledTimes(2)

    const bad = jest.fn().mockRejectedValue(metaError(131009))
    const failed = expect(pacedSend(bad)).rejects.toThrow('meta')
    await jest.advanceTimersByTimeAsync(10_000)
    await failed
    expect(bad).toHaveBeenCalledTimes(1)
  })

  it('stops starting new contacts once told to', async () => {
    const seen: number[] = []
    await runInParallel([1, 2, 3, 4, 5, 6], 1, async (n) => {
      seen.push(n)
      return n === 2 ? false : undefined
    })
    expect(seen).toEqual([1, 2])
  })
})
