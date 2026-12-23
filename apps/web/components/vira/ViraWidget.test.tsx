import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * VIRA chat embed: settings come from the server layout (no NEXT_PUBLIC_*),
 * `app` is the connected app id, the host bridge mints a same-origin token and
 * never persists it, the script tag is injected at most once and kept, and
 * unmount withdraws ViraHost only.
 */

type FakeScript = {
  id: string;
  src: string;
  async: boolean;
  tagName: string;
  remove: () => void;
};

const dom = vi.hoisted(() => {
  const scripts: FakeScript[] = [];
  const document = {
    body: {
      appendChild(el: FakeScript) {
        scripts.push(el);
        return el;
      },
    },
    getElementById(id: string) {
      return scripts.find((s) => s.id === id) ?? null;
    },
    createElement(tag: string) {
      const el: FakeScript = {
        id: "",
        src: "",
        async: false,
        tagName: tag.toUpperCase(),
        remove() {
          const i = scripts.indexOf(el);
          if (i >= 0) scripts.splice(i, 1);
        },
      };
      return el;
    },
  };
  const windowObj: {
    ViraHost?: unknown;
    ViraWidget?: { unmount?: () => void };
    dispatchEvent: ReturnType<typeof vi.fn>;
  } = {
    dispatchEvent: vi.fn(),
  };
  return { scripts, document, windowObj };
});

vi.stubGlobal("document", dom.document);
vi.stubGlobal("window", dom.windowObj);
vi.stubGlobal(
  "Event",
  class Event {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  },
);

const {
  VIRA_SCRIPT_ID,
  ViraWidget,
  appendViraScriptOnce,
  fetchViraToken,
  installViraHost,
  teardownViraWidget,
} = await import("./ViraWidget");

beforeEach(() => {
  dom.scripts.splice(0, dom.scripts.length);
  delete dom.windowObj.ViraHost;
  delete dom.windowObj.ViraWidget;
  dom.windowObj.dispatchEvent.mockClear();
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("ViraWidget — render gate", () => {
  it("renders nothing when config is null", () => {
    expect(renderToStaticMarkup(createElement(ViraWidget, { config: null }))).toBe("");
    expect(dom.scripts).toHaveLength(0);
  });

  it("renders no DOM of its own when config is provided", () => {
    expect(
      renderToStaticMarkup(
        createElement(ViraWidget, {
          config: {
            app: "app_custom_42",
            runtimeUrl: "https://vira.okejob.app",
            widgetUrl: "https://vira.okejob.app/widget/v1/vira.js",
            locale: "en",
          },
        }),
      ),
    ).toBe("");
  });
});

describe("fetchViraToken", () => {
  it("POSTs /api/vira/token with same-origin credentials", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ token: "t1", expiresAt: "2099-01-01T00:00:00.000Z" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(fetchViraToken()).resolves.toEqual({
      token: "t1",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/vira/token", {
      method: "POST",
      credentials: "same-origin",
    });
  });

  it("throws token <status> on non-200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })),
    );
    await expect(fetchViraToken()).rejects.toThrow("token 403");
  });
});

describe("script mount / cleanup", () => {
  it("adds the script once across repeated mounts", () => {
    const url = "https://vira.okejob.app/widget/v1/vira.js";
    appendViraScriptOnce(url);
    appendViraScriptOnce(url);
    expect(dom.scripts).toHaveLength(1);
    expect(dom.scripts[0]).toMatchObject({
      id: VIRA_SCRIPT_ID,
      src: url,
      async: true,
    });
  });

  it("installViraHost sets connected app id (not literal elorae) and configured locale", () => {
    installViraHost({
      app: "app_real_99",
      runtimeUrl: "https://vira.okejob.app",
      locale: "en",
    });
    expect(dom.windowObj.ViraHost).toMatchObject({
      app: "app_real_99",
      runtimeUrl: "https://vira.okejob.app",
      locale: "en",
      getToken: fetchViraToken,
    });
    expect(dom.windowObj.dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "vira:host-ready" }),
    );
  });

  it("cleanup unmounts and removes ViraHost but keeps the one script tag", () => {
    const unmount = vi.fn();
    installViraHost({
      app: "app_real_99",
      runtimeUrl: "https://vira.okejob.app",
      locale: "id",
    });
    appendViraScriptOnce("https://vira.okejob.app/widget/v1/vira.js");
    dom.windowObj.ViraWidget = { unmount };

    teardownViraWidget();

    expect(unmount).toHaveBeenCalledOnce();
    expect(dom.scripts).toHaveLength(1);
    expect(dom.windowObj.ViraHost).toBeUndefined();
  });
});
