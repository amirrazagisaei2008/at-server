import { onRequest } from "./api.js";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      return onRequest({ request, env });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    let res = await env.ASSETS.fetch(request);

    // Fallback: extensionless paths like /admin → try /admin.html
    // (covers deployments whose asset layer does not map .html automatically)
    if (res.status === 404 && request.method === "GET") {
      const path = url.pathname;
      const last = path.split("/").pop();
      if (path !== "/" && !path.endsWith("/") && !last.includes(".")) {
        const alt = await env.ASSETS.fetch(new Request(new URL(path + ".html", request.url), request));
        if (alt.status !== 404) res = alt;
      }
    }

    return res;
  },
};
