import {
  InvalidSocialToken,
  type ISocialTokenAdapter,
  type IUserRepository,
  User,
  UserDisabled,
  UserNotFound,
} from "../domain"
import { Logger } from "@/Shared/adapter"
import { DateBR } from "@/Shared/helpers"

export class MakeSocialLogin {
  private logger = Logger("MakeSocialLogin")

  constructor(
    private readonly userRepository: IUserRepository,
    private readonly socialTokenAdapter: ISocialTokenAdapter
  ) {}

  async execute(idToken: string): Promise<User> {
    let payload
    try {
      payload = await this.socialTokenAdapter.verifyIdToken(idToken)
    } catch (error: any) {
      this.logger.error(`Social token verification failed`, error)
      throw new InvalidSocialToken()
    }

    const email = payload?.email?.trim()
    if (!email) {
      this.logger.error(`Social token missing email`)
      throw new InvalidSocialToken()
    }

    const user = await this.userRepository.one({ email })

    if (!user) {
      this.logger.error(`User with email ${email} not found`)
      throw new UserNotFound(email)
    }

    if (!user.isActive) {
      this.logger.error(`User with email ${email} is disabled`)
      throw new UserDisabled(email)
    }

    const recordId = user.getId()
    if (!recordId) throw new InvalidSocialToken()

    const authenticated =
      await this.userRepository.recordSuccessfulSocialLogin({
        recordId,
        userId: user.getUserId(),
        email,
        lastLogin: DateBR(),
      })
    if (!authenticated) throw new InvalidSocialToken()
    return authenticated
  }
}
