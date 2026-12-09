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
} from "@/package/telegram"

import {
  toTelegramEvent,
  type TelegramUpdate,
} from "@/package/telegram/types/TelegramUpdate.type"
import { buildTelegramFlow } from "@/package/telegram/services/TelegramFlow.factory"
import type { TelegramFlowService } from "@/package/telegram/services/TelegramFlow.service"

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

    const message = body?.message
    const text = typeof message?.text === "string" ? message.text.trim() : ""
    const startCommand = this.parseStartCommand(text)

    const event = toTelegramEvent(body)
    if (
      !startCommand.isStart ||
      body?.callback_query ||
      (!startCommand.token && event)
    ) {
      if (!event) {
        res.status(HttpStatus.OK).send({ ok: true })
        return
      }
      try {
        await (this.flow ?? buildTelegramFlow()).execute(event)
        res.status(HttpStatus.OK).send({ ok: true })
      } catch {
        this.logger.error("Telegram flow update failed", {
          updateId: body.update_id,
        })
        res
          .status(HttpStatus.INTERNAL_SERVER_ERROR)
          .send({ message: "Failed to process Telegram update." })
      }
      return
    }

    if (!message || message.from?.is_bot || message.chat?.type !== "private") {
      res.status(HttpStatus.OK).send({ ok: true })
      return
    }

    const chatId = message.chat.id == null ? "" : String(message.chat.id)
    const telegramUserId =
      message.from?.id == null ? "" : String(message.from.id)

    if (!startCommand.token) {
      if (chatId) {
        await new TelegramChatBotService().sendTelegramMessage(
          chatId,
          getTelegramReplyCatalog().missingToken
        )
      }
      res.status(HttpStatus.OK).send({ ok: true })
      return
    }

    if (!chatId || !telegramUserId) {
      res.status(HttpStatus.OK).send({ ok: true })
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
        token: startCommand.token,
        telegramId: telegramUserId,
        telegramChatId: chatId,
      })

      const replyCatalog = getTelegramReplyCatalog(linkResult.lang)

      if (linkResult.status === "LINKED") {
        await new TelegramChatBotService().sendMainMenu({
          message: replyCatalog.status[linkResult.status],
          chatId,
          lang: linkResult.lang ?? "pt-BR",
        })
      } else {
        await new TelegramChatBotService().sendTelegramMessage(
          chatId,
          replyCatalog.status[linkResult.status]
        )
      }

      res.status(HttpStatus.OK).send({ ok: true, status: linkResult.status })
    } catch {
      this.logger.error("Failed to process Telegram account link", {
        updateId: body.update_id,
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

  private parseStartCommand(text: string): {
    isStart: boolean
    token?: string
  } {
    if (!text) {
      return { isStart: false }
    }

    const match = text.match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S+))?$/i)
    if (!match) {
      return { isStart: false }
    }

    return {
      isStart: true,
      token: match[1]?.trim() || undefined,
    }
  }
}
