export const VIRA_PRODUCTION_URL = "https://vira.okejob.app";
export const VIRA_CONNECT_PREFIX = "/connect/v1";
export const VIRA_WIDGET_SCRIPT_PATH = "/widget/v1/vira.js";
export const VIRA_CONNECTION_SETTING_KEY = "vira.connection";

export const VIRA_TOKEN_ISSUER = "elorae";
export const VIRA_TOKEN_AUDIENCE = "vira-mcp";
export const VIRA_TOKEN_TTL_SECONDS = 600;
export const VIRA_CLOCK_SKEW_SECONDS = 30;
export const VIRA_LIST_DEFAULT_LIMIT = 20;
export const VIRA_LIST_MAX_LIMIT = 50;
export const VIRA_RATE_LIMIT_TOKEN_PER_MIN = 10;
export const VIRA_RATE_LIMIT_MCP_PER_MIN = 60;
export const VIRA_SERVICE_KEY_HEADER = "x-vira-service-key";
export const VIRA_USE_PERMISSION = "vira:use";
export const VIRA_WRITE_PERMISSION = "vira:write";
export const VIRA_MIN_SECRET_LENGTH = 32;

export const VIRA_DEFAULT_CHAT_LANGUAGE = "id" as const;
export const VIRA_DEFAULT_APPROVAL_MINUTES = 5;
export const VIRA_MIN_APPROVAL_MINUTES = 5;
export const VIRA_MAX_APPROVAL_MINUTES = 30;

export const VIRA_CONNECT_TIMEOUT_MS = 10_000;
export const VIRA_POLL_INTERVAL_MS = 2_000;
export const VIRA_POLL_MAX_MS = 60_000;

export const VIRA_PASSWORD_MAX_FAILURES = 5;
export const VIRA_PASSWORD_WINDOW_MS = 60_000;

export type ViraChatLanguage = "id" | "en";

/**
 * Fixed VIRA base URL (`https://vira.okejob.app`).
 * Outside production only, `VIRA_DEV_URL` may override it for local testing.
 * Ignored in production.
 */
export function getViraBaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  if (env.NODE_ENV !== "production") {
    const dev = env.VIRA_DEV_URL?.trim().replace(/\/+$/, "");
    if (dev) {
      try {
        const parsed = new URL(dev);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return dev;
        }
      } catch {
        // Invalid VIRA_DEV_URL falls back to the fixed production URL.
      }
    }
  }
  return VIRA_PRODUCTION_URL;
}

export function getViraWidgetUrl(env: NodeJS.ProcessEnv = process.env): string {
  return `${getViraBaseUrl(env)}${VIRA_WIDGET_SCRIPT_PATH}`;
}
