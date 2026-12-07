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
import {
  CacheProviderService,
  sendTelegramChatMessage,
} from "@/Shared/infrastructure"
import {
  LinkTelegramAccount,
  type LinkTelegramAccountStatus,
} from "@/package/telegram"

type TelegramPayload = {
  update_id?: number
  message?: {
    message_id?: number
    from?: {
      id?: number | string
      is_bot?: boolean
      first_name?: string
    }
    chat?: {
      id?: number | string
      type?: string
    }
    text?: string
  }
}

type TelegramAccountLinker = Pick<LinkTelegramAccount, "execute">
type TelegramMessageSender = (chatId: string, text: string) => Promise<void>

const STATUS_REPLY_MESSAGE: Record<LinkTelegramAccountStatus, string> = {
  LINKED:
    "✅ Conta vinculada com sucesso ao Glória Finance! Agora seu usuário está conectado ao chatbot.",
  INVALID_OR_EXPIRED_TOKEN:
    "⚠️ Este link de vinculação é inválido ou expirou (válido por 5 minutos). Gere um novo link nas configurações do Glória Finance.",
  USER_ALREADY_CONNECTED:
    "ℹ️ Este usuário do Glória Finance já está conectado ao Telegram e não permite reconexão.",
  TELEGRAM_ALREADY_LINKED:
    "⚠️ Esta conta do Telegram já está vinculada a outro usuário do Glória Finance.",
}

const MISSING_TOKEN_REPLY_MESSAGE =
  "ℹ️ Para conectar sua conta, acesse Configurações no Glória Finance e clique em Conectar Telegram para gerar seu link de vinculação."

@Controller("/webhooks/telegram")
export class TelegramController {
  private readonly logger = Logger(TelegramController.name)

  constructor(
    private readonly linkTelegramAccount?: TelegramAccountLinker,
    private readonly sendReply: TelegramMessageSender = sendTelegramChatMessage,
    private readonly webhookSecret: string | undefined = process.env
      .TELEGRAM_WEBHOOK_SECRET
  ) {}

  @Post("/")
  async telegram(
    @Body() body: TelegramPayload,
    @Req() req: ServerRequest,
    @Res() res: ServerResponse
  ) {
    this.logger.info("Received a Telegram webhook .", body)

    if (!this.isAuthorizedSecret(req)) {
      this.logger.info("Rejected Telegram webhook with invalid secret token")
      res.status(HttpStatus.UNAUTHORIZED).send({ message: "Unauthorized." })
      return
    }

    const message = body?.message
    if (!message || message.from?.is_bot) {
      res.status(HttpStatus.OK).send({ ok: true })
      return
    }

    const chatId =
      message.chat?.id !== undefined && message.chat?.id !== null
        ? String(message.chat.id)
        : ""
    const telegramUserId =
      message.from?.id !== undefined && message.from?.id !== null
        ? String(message.from.id)
        : ""
    const text = typeof message.text === "string" ? message.text.trim() : ""

    const startCommand = this.parseStartCommand(text)
    if (!startCommand.isStart) {
      res.status(HttpStatus.OK).send({ ok: true })
      return
    }

    if (message.chat?.type !== "private") {
      res.status(HttpStatus.OK).send({ ok: true })
      return
    }

    if (!startCommand.token) {
      if (chatId) {
        await this.sendReply(chatId, MISSING_TOKEN_REPLY_MESSAGE)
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

      const status = await linker.execute({
        token: startCommand.token,
        telegramId: telegramUserId,
        telegramChatId: chatId,
      })

      await this.sendReply(chatId, STATUS_REPLY_MESSAGE[status])

      res.status(HttpStatus.OK).send({ ok: true, status })
    } catch (error: any) {
      this.logger.error("Failed to process Telegram webhook update", {
        error: error?.message ?? "Unknown error",
        chatId,
        telegramUserId,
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

    const match = text.match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+(\S+))?/i)
    if (!match) {
      return { isStart: false }
    }

    return {
      isStart: true,
      token: match[1]?.trim() || undefined,
    }
  }
}
