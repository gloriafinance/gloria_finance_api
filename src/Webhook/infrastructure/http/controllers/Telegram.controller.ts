import { timingSafeEqual } from "node:crypto"
import {
  Body,
  Controller,
  Post,
  Req,
  Res,
  type ServerRequest,
  type ServerResponse,
} from "bun-platform-kit"
import { UserMongoRepository } from "@/SecuritySystem/infrastructure"
import { Logger } from "@/Shared/adapter"
import { HttpStatus } from "@/Shared/domain"
import { CacheProviderService } from "@/Shared/infrastructure"
import {
  getTelegramReplyCatalog,
  LinkTelegramAccount,
  TelegramChatBotService,
} from "@/package/chatbot"

import {
  toTelegramEvent,
  type TelegramUpdate,
} from "@/package/chatbot/types/TelegramUpdate.type"
import { getTelegramFlow } from "@/package/chatbot/services/TelegramFlow.factory"
import type { TelegramFlowService } from "@/package/chatbot/services/TelegramFlow.service"

type TelegramAccountLinker = Pick<LinkTelegramAccount, "execute">

@Controller("/webhooks/telegram")
export class TelegramController {
  private readonly logger = Logger(TelegramController.name)

  constructor(
    private readonly linkTelegramAccount?: TelegramAccountLinker,
    private readonly webhookSecret: string | undefined = process.env
      .TELEGRAM_WEBHOOK_SECRET,
    private readonly flow?: Pick<TelegramFlowService, "execute">
  ) {}

  @Post("/")
  async telegram(
    @Body() body: TelegramUpdate,
    @Req() req: ServerRequest,
    @Res() res: ServerResponse
  ) {
    if (!this.isAuthorizedSecret(req)) {
      this.logger.info("Rejected Telegram webhook with invalid secret token")
      res.status(HttpStatus.UNAUTHORIZED).send({ message: "Unauthorized." })
      return
    }

    const event = toTelegramEvent(body)
    if (!event) {
      res.status(HttpStatus.OK).send({ ok: true })
      return
    }

    // Only `/start <token>` links an account; every other private update
    // (menu labels, inline callbacks, receipts) belongs to the conversation.
    const linkToken = this.parseStartToken(body?.message?.text)
    if (!linkToken) {
      try {
        await (this.flow ?? getTelegramFlow()).execute(event)
        res.status(HttpStatus.OK).send({ ok: true })
      } catch (error) {
        this.logger.error("Telegram flow update failed", {
          updateId: body.update_id,
          chatId: event.chatId,
          kind: event.callback
            ? "callback"
            : event.attachment
              ? "attachment"
              : "text",
          error: error instanceof Error ? error.message : "unknown",
        })
        res
          .status(HttpStatus.INTERNAL_SERVER_ERROR)
          .send({ message: "Failed to process Telegram update." })
      }
      return
    }

    try {
      const linker =
        this.linkTelegramAccount ??
        new LinkTelegramAccount(
          UserMongoRepository.getInstance(),
          CacheProviderService.getInstance()
        )

      const linkResult = await linker.execute({
        token: linkToken,
        telegramId: event.telegramUserId,
        telegramChatId: event.chatId,
      })

      const replyCatalog = getTelegramReplyCatalog(linkResult.lang)

      if (linkResult.status === "LINKED") {
        await new TelegramChatBotService().sendMainMenu({
          message: replyCatalog.status[linkResult.status],
          chatId: event.chatId,
          lang: linkResult.lang ?? "pt-BR",
        })
      } else {
        await new TelegramChatBotService().sendTelegramMessage(
          event.chatId,
          replyCatalog.status[linkResult.status]
        )
      }

      res.status(HttpStatus.OK).send({ ok: true, status: linkResult.status })
    } catch (error) {
      this.logger.error("Failed to process Telegram account link", {
        updateId: body.update_id,
        chatId: event.chatId,
        error: error instanceof Error ? error.message : "unknown",
      })
      res
        .status(HttpStatus.INTERNAL_SERVER_ERROR)
        .send({ message: "Failed to process Telegram webhook." })
    }
  }

  private isAuthorizedSecret(req: ServerRequest): boolean {
    const expected = this.webhookSecret?.trim()
    if (!expected) {
      return false
    }

    const headerValue = req.headers?.["x-telegram-bot-api-secret-token"]
    const provided = Array.isArray(headerValue)
      ? headerValue[0]
      : typeof headerValue === "string"
        ? headerValue
        : ""

    if (!provided) {
      return false
    }

    const expectedBuffer = Buffer.from(expected, "utf8")
    const providedBuffer = Buffer.from(provided.trim(), "utf8")

    if (expectedBuffer.length !== providedBuffer.length) {
      return false
    }

    return timingSafeEqual(expectedBuffer, providedBuffer)
  }

  private parseStartToken(text: string | undefined): string | undefined {
    if (!text) return undefined

    const match = text.trim().match(/^\/start(?:@[A-Za-z0-9_]+)?\s+(\S+)$/i)
    return match?.[1]?.trim() || undefined
  }
}
