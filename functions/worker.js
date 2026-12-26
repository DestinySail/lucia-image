import { jsonResponse } from "./_shared/http.js";
import * as authRoute from "./api/auth.js";
import * as collectionsRoute from "./api/collections.js";
import * as healthRoute from "./api/health.js";
import * as imageByIdRoute from "./api/images/[id].js";
import * as imagesRoute from "./api/images/index.js";
import * as largeByIdRoute from "./api/large/[id].js";
import * as rawByIdRoute from "./api/raw/[id].js";
import * as backfillRoute from "./api/tags/backfill.js";
import * as thumbByIdRoute from "./api/thumb/[id].js";
import * as pageByIdRoute from "./i/[id].js";

/**
 * @typedef {{
 *   request: Request;
 *   env: any;
 *   params: Record<string, string>;
 *   waitUntil: (promise: Promise<unknown>) => void;
 * }} RouteContext
 * @typedef {(context: RouteContext) => Promise<Response> | Response} RouteHandler
 * @typedef {Record<string, RouteHandler>} MethodHandlers
 */

/** @type {Map<string, MethodHandlers>} */
const STATIC_ROUTES = new Map([
  ["/api/auth", {
    GET: authRoute.onRequestGet,
    POST: authRoute.onRequestPost,
    DELETE: authRoute.onRequestDelete,
  }],
  ["/api/collections", {
    GET: collectionsRoute.onRequestGet,
    POST: collectionsRoute.onRequestPost,
    PATCH: collectionsRoute.onRequestPatch,
    DELETE: collectionsRoute.onRequestDelete,
  }],
  ["/api/health", {
    GET: healthRoute.onRequestGet,
  }],
  ["/api/images", {
    GET: imagesRoute.onRequestGet,
    POST: imagesRoute.onRequestPost,
  }],
  ["/api/tags/backfill", {
    POST: backfillRoute.onRequestPost,
  }],
]);

/** @type {Array<{ pattern: RegExp; handlers: MethodHandlers }>} */
const DYNAMIC_ROUTES = [
  {
    pattern: /^\/api\/images\/([^/]+)$/,
    handlers: {
      GET: imageByIdRoute.onRequestGet,
      PATCH: imageByIdRoute.onRequestPatch,
      DELETE: imageByIdRoute.onRequestDelete,
    },
  },
  {
    pattern: /^\/api\/raw\/([^/]+)$/,
    handlers: { GET: rawByIdRoute.onRequestGet },
  },
  {
    pattern: /^\/api\/large\/([^/]+)$/,
    handlers: { GET: largeByIdRoute.onRequestGet },
  },
  {
    pattern: /^\/api\/thumb\/([^/]+)$/,
    handlers: { GET: thumbByIdRoute.onRequestGet },
  },
  {
    pattern: /^\/i\/([^/]+)$/,
    handlers: { GET: pageByIdRoute.onRequestGet },
  },
];

/** @param {string} pathname */
function normalizePathname(pathname) {
  return pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
}

/** @param {MethodHandlers} handlers */
function allowHeader(handlers) {
  const methods = Object.keys(handlers);
  if (Object.hasOwn(handlers, "GET") && !methods.includes("HEAD")) {
    methods.splice(methods.indexOf("GET") + 1, 0, "HEAD");
  }
  return methods.join(", ");
}

/**
 * @param {string} pathname
 * @returns {{ handlers: MethodHandlers; params: Record<string, string> } | { badEncoding: true } | null}
 */
function matchRoute(pathname) {
  const staticHandlers = STATIC_ROUTES.get(pathname);
  if (staticHandlers) return { handlers: staticHandlers, params: {} };

  for (const route of DYNAMIC_ROUTES) {
    const match = route.pattern.exec(pathname);
    if (!match) continue;
    try {
      return { handlers: route.handlers, params: { id: decodeURIComponent(match[1]) } };
    } catch (error) {
      if (error instanceof URIError) return { badEncoding: true };
      throw error;
    }
  }

  return null;
}

export default {
  /**
   * @param {Request} request
   * @param {any} env
   * @param {{ waitUntil: (promise: Promise<unknown>) => void }} ctx
   * @returns {Promise<Response>}
   */
  async fetch(request, env, ctx) {
    const pathname = normalizePathname(new URL(request.url).pathname);
    const matched = matchRoute(pathname);

    if (matched) {
      if ("badEncoding" in matched) {
        return jsonResponse({ error: "Invalid path encoding" }, 400);
      }

      const method = request.method.toUpperCase();
      const lookupMethod = method === "HEAD" ? "GET" : method;
      const handler = Object.hasOwn(matched.handlers, lookupMethod) ? matched.handlers[lookupMethod] : undefined;
      if (!handler) {
        return jsonResponse({ error: "Method Not Allowed" }, 405, { allow: allowHeader(matched.handlers) });
      }

      const response = await handler({
        request,
        env,
        params: matched.params,
        waitUntil: (promise) => ctx.waitUntil(promise),
      });

      if (method === "HEAD") {
        const headResponse = new Response(null, response);
        response.body?.cancel?.().catch(() => null);
        return headResponse;
      }

      return response;
    }

    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return jsonResponse({ error: "Not Found" }, 404);
    }

    return env.ASSETS.fetch(request);
  },
};
