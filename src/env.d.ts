// biome-ignore lint/style/noNamespace: Cloudflare Worker environment augmentation.
declare namespace Cloudflare {
  interface Env {
    ADMIN_LIMITER: RateLimit;
    BETTER_AUTH_SECRET?: string;
    IMAGE_STORAGE_LIMIT_BYTES?: string;
    MCP_LIMITER: RateLimit;
    PUBLIC_READ_LIMITER: RateLimit;
    TURNSTILE_SECRET_KEY?: string;
    TURNSTILE_SITE_KEY?: string;
    ZENSHI_OAUTH_CLIENT_ID?: string;
    ZENSHI_OAUTH_CLIENT_SECRET?: string;
    ZENSHI_OAUTH_ISSUER?: string;
  }
}

interface ImportMetaEnv {
  readonly IMAGENATION_ALLOW_MOCK_UI: boolean;
}
