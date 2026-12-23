import { describe, expect, it } from "vitest";
import {
  getViraBaseUrl,
  getViraWidgetUrl,
  VIRA_DEFAULT_APPROVAL_MINUTES,
  VIRA_DEFAULT_CHAT_LANGUAGE,
  VIRA_MAX_APPROVAL_MINUTES,
  VIRA_MIN_APPROVAL_MINUTES,
  VIRA_PRODUCTION_URL,
  VIRA_WIDGET_SCRIPT_PATH,
} from "./config";

function envOf(vars: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...vars } as NodeJS.ProcessEnv;
}

describe("getViraBaseUrl", () => {
  it("defaults to https://vira.okejob.app when VIRA_DEV_URL is unset", () => {
    expect(getViraBaseUrl(envOf({ NODE_ENV: "development" }))).toBe(VIRA_PRODUCTION_URL);
    expect(getViraBaseUrl(envOf({ NODE_ENV: "production" }))).toBe(VIRA_PRODUCTION_URL);
    expect(getViraBaseUrl(envOf())).toBe("https://vira.okejob.app");
  });

  it("allows VIRA_DEV_URL outside production and strips trailing slashes", () => {
    expect(
      getViraBaseUrl(envOf({ NODE_ENV: "development", VIRA_DEV_URL: "  http://localhost:8788///  " })),
    ).toBe("http://localhost:8788");
    expect(
      getViraBaseUrl(envOf({ NODE_ENV: "test", VIRA_DEV_URL: "https://vira.staging.test/" })),
    ).toBe("https://vira.staging.test");
  });

  it("ignores VIRA_DEV_URL in production", () => {
    expect(
      getViraBaseUrl(envOf({ NODE_ENV: "production", VIRA_DEV_URL: "http://localhost:8788" })),
    ).toBe(VIRA_PRODUCTION_URL);
  });

  it("falls back to production URL when VIRA_DEV_URL is invalid or non-http(s)", () => {
    expect(getViraBaseUrl(envOf({ NODE_ENV: "development", VIRA_DEV_URL: "not-a-url" }))).toBe(
      VIRA_PRODUCTION_URL,
    );
    expect(
      getViraBaseUrl(envOf({ NODE_ENV: "development", VIRA_DEV_URL: "javascript:alert(1)" })),
    ).toBe(VIRA_PRODUCTION_URL);
  });
});

describe("getViraWidgetUrl & defaults", () => {
  it("derives the widget script URL from the base URL", () => {
    expect(getViraWidgetUrl(envOf({ NODE_ENV: "production" }))).toBe(
      `${VIRA_PRODUCTION_URL}${VIRA_WIDGET_SCRIPT_PATH}`,
    );
    expect(
      getViraWidgetUrl(envOf({ NODE_ENV: "development", VIRA_DEV_URL: "http://localhost:8788/" })),
    ).toBe(`http://localhost:8788${VIRA_WIDGET_SCRIPT_PATH}`);
  });

  it("uses Elorae defaults (id, 5 min, range 5-30)", () => {
    expect(VIRA_DEFAULT_CHAT_LANGUAGE).toBe("id");
    expect(VIRA_DEFAULT_APPROVAL_MINUTES).toBe(5);
    expect(VIRA_MIN_APPROVAL_MINUTES).toBe(5);
    expect(VIRA_MAX_APPROVAL_MINUTES).toBe(30);
  });
});
