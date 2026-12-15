/**
 * Retires the pre-v4 Telegram Assistance result cache.
 *
 * Run this migration before deploying the v4 state contract, with the
 * Assistance and notification workers paused. The v3 envelope does not carry
 * the recipient, locale, action or historical catalog required to reconstruct
 * a safe notification, so v3 keys are explicitly retired and queued jobs keep
 * their existing IDs. Jobs that are still available will regenerate v4 state.
 *
 * Usage:
 *   bun scripts/migrate-telegram-assistance-state-v3.ts
 *
 * The migration is idempotent: a second run finds no v3 keys.
 */

import Redis from "ioredis"
import { readRedisConnectionOptions } from "../src/Shared/helpers/ReadRedisConnectionOptions.helper"

export const LEGACY_TELEGRAM_ASSISTANCE_STATE_KEY_PREFIX =
  "telegram:assistance:state:v3:"

export async function retireTelegramAssistanceStateV3(
  redis: Pick<Redis, "scan" | "del">
): Promise<number> {
  let cursor = "0"
  let retired = 0

  do {
    const [nextCursor, keys] = await redis.scan(
      cursor,
      "MATCH",
      LEGACY_TELEGRAM_ASSISTANCE_STATE_KEY_PREFIX + "*",
      "COUNT",
      "100"
    )
    cursor = nextCursor
    if (keys.length > 0) {
      retired += await redis.del(...keys)
    }
  } while (cursor !== "0")

  return retired
}

async function main(): Promise<void> {
  const redis = new Redis({
    ...readRedisConnectionOptions(),
    maxRetriesPerRequest: 1,
  })
  try {
    const retired = await retireTelegramAssistanceStateV3(redis)
    console.log(
      `[TelegramAssistanceStateV3] retired=${retired} prefix=${LEGACY_TELEGRAM_ASSISTANCE_STATE_KEY_PREFIX}`
    )
  } finally {
    await redis.quit()
  }
}

if (import.meta.main) void main()
