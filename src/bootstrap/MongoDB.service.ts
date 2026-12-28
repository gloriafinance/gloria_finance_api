import { BaseServerService, type ServerInstance } from "bun-platform-kit"
import { MongoClientFactory } from "@abejarano/ts-mongodb-criteria"

export class MongoDBService extends BaseServerService {
  name: string = "MongoDBService"
  #initialized = false

  async initialize(): Promise<void> {
    if (this.#initialized) return
    await MongoClientFactory.createClient()
    this.#initialized = true
  }

  async start(_server: ServerInstance): Promise<void> {
    await this.initialize()
  }

  override async stop(): Promise<void> {
    if (!this.#initialized) return
    try {
      await MongoClientFactory.closeClient()
      this.#initialized = false
      console.log("MongoDBService connection closed")
    } catch (error) {
      console.error("Error closing MongoDBService connection:", error)
      throw error
    }
  }
}
