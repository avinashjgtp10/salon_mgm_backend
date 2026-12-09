import { RateLimiterRedis } from "rate-limiter-flexible"
import redis from "../../config/redis"
import { AppError } from "../../middleware/error.middleware"

// Test sends go to any address typed in, from the platform's own mail account: capped per salon.
const limiter = new RateLimiterRedis({ storeClient: redis, keyPrefix: "notif_test_send", points: 10, duration: 3600 })

export async function assertTestSendAllowed(salonId: unknown): Promise<void> {
  try {
    await limiter.consume(String(salonId))
  } catch (err: any) {
    if (err instanceof Error) return // Redis is down: don't block the test
    throw new AppError(429, "Too many test messages. Try again in an hour.", "RATE_LIMITED")
  }
}
