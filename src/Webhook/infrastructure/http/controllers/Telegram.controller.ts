import {
  Body,
  Controller,
  Post,
  Res,
  type ServerResponse,
} from "bun-platform-kit"
import { HttpStatus } from "@/Shared/domain"
import { Logger } from "@/Shared/adapter"

@Controller("/webhooks/telegram")
export class TelegramController {
  private logger = Logger(TelegramController.name)

  @Post("/")
  async receive(@Body() body: any, @Res() res: ServerResponse) {
    this.logger.info("Received webhook telegram", body)
    res.status(HttpStatus.OK).send({ message: "ok" })
  }
}
