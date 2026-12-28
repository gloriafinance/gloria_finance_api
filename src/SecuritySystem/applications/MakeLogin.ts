import {
  InvalidPassword,
  type IPasswordAdapter,
  type IUserRepository,
  User,
  UserDisabled,
  UserNotFound,
} from "../domain"
import { Logger } from "@/Shared/adapter"
import { DateBR } from "@/Shared/helpers"

export class MakeLogin {
  private logger = Logger("MakeLogin")

  constructor(
    private readonly userRepository: IUserRepository,
    private readonly passwordAdapter: IPasswordAdapter
  ) {}

  async execute(emailUser: string, passUser: string): Promise<User> {
    const user: User | null = await this.userRepository.one({
      email: emailUser,
    })

    if (!user) {
      this.logger.error(`User with email ${emailUser} not found`)
      throw new UserNotFound(emailUser)
    }

    if (!user.isActive) {
      this.logger.error(`User with email ${emailUser} is disabled`)
      throw new UserDisabled(emailUser)
    }

    const passwordHash = user.getPassword()
    const recordId = user.getId()
    if (
      !recordId ||
      !(await this.passwordAdapter.check(passUser, passwordHash))
    ) {
      this.logger.error(`Invalid password for user with email ${emailUser}`)
      throw new InvalidPassword()
    }

    const authenticated =
      await this.userRepository.recordSuccessfulPasswordLogin({
        recordId,
        userId: user.getUserId(),
        email: user.getEmail(),
        passwordHash,
        lastLogin: DateBR(),
      })
    if (!authenticated) throw new InvalidPassword()
    return authenticated
  }
}
