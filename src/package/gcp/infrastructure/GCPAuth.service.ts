import { GoogleAuth } from "google-auth-library"
import type { ICacheService } from "@/Shared/domain"
import { CacheProviderService } from "@/Shared/infrastructure"

const TOKEN_TTL_SECONDS = 50 * 60
const CACHE_KEY_PREFIX = "gcp:id-token:"

type IdTokenAuth = Pick<GoogleAuth, "getIdTokenClient">

/**
 * Google-signed identity token for the Glória Assistance endpoint.
 * The audience is the protected service URL; tokens are cached per audience
 * so consecutive jobs reuse the same credential.
 */
export class GCPAuthService {
  private static readonly instances = new Map<string, GCPAuthService>()

  private readonly auth: IdTokenAuth
  private readonly cache: ICacheService
  private readonly cacheKey: string

  constructor(
    private readonly audience: string,
    auth: IdTokenAuth = new GoogleAuth(),
    cache: ICacheService = CacheProviderService.getInstance()
  ) {
    this.auth = auth
    this.cache = cache
    this.cacheKey = CACHE_KEY_PREFIX + audience
  }

  static getInstance(audience: string): GCPAuthService {
    const existing = GCPAuthService.instances.get(audience)
    if (existing) return existing
    const instance = new GCPAuthService(audience)
    GCPAuthService.instances.set(audience, instance)
    return instance
  }

  async getToken(): Promise<string> {
    const cached = await this.cache.get<string>(this.cacheKey)
    if (cached) return cached

    const client = await this.auth.getIdTokenClient(this.audience)
    const token = await client.idTokenProvider.fetchIdToken(this.audience)
    await this.cache.set(this.cacheKey, token, TOKEN_TTL_SECONDS)
    return token
  }
}
