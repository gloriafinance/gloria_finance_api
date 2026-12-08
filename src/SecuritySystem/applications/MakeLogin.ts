import {
  InvalidPassword,
  type IPasswordAdapter,
  type IUserRepository,
  User,
  UserDisabled,
  UserNotFound,
} from "../domain"
import { Logger } from "@/Shared/adapter"

export class MakeLogin {
  private logger = Logger("MakeLogin")

  constructor(
    private readonly userRepository: IUserRepository,
    private readonly passwordAdapter: IPasswordAdapter
  ) {}

  async execute(emailUser: string, passUser: string) {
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

    if (!(await this.passwordAdapter.check(passUser, user.getPassword()))) {
      this.logger.error(`Invalid password for user with email ${emailUser}`)
      throw new InvalidPassword()
    }

    user.updateLastLogin()

    await this.userRepository.upsert(user)

    return user
  }
}
