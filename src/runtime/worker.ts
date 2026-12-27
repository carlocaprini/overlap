import { HostObject } from "./host";
import type { Settings } from "./connections";
export { HostObject };
export interface Env extends Settings {
  VERSION_METADATA?: { id: string };
  RELEASE_COMMIT?: string;
  RELEASE_VERSION?: string;
  HOST: DurableObjectNamespace<HostObject>;
  ASSETS: Fetcher;
}
export const securityHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
};
const escape = (s: string) =>
  s.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );
export default {
  async fetch(req: Request, env: Env) {
    const url = new URL(req.url),
      path = url.pathname;
    if (url.origin !== env.PUBLIC_ORIGIN)
      return new Response("Unknown origin", { status: 421 });
    if (
      ["/", "/it/", "/demo", "/demo/", "/it/demo", "/it/demo/"].includes(path)
    ) {
      const demo = path.includes("demo");
      const legacy = url.searchParams.get("lang");
      if (legacy === "en" || legacy === "it") {
        url.pathname =
          (legacy === "it" ? "/it" : "") +
          (path.includes("demo") ? "/demo" : "") +
          "/";
        url.searchParams.delete("lang");
        return new Response(null, {
          status: 302,
          headers: {
            Location: url.toString(),
            ...(demo ? { "X-Robots-Tag": "noindex" } : {}),
          },
        });
      }
      const response = await env.ASSETS.fetch(req);
      if (!demo) return response;
      const headers = new Headers(response.headers);
      headers.set("X-Robots-Tag", "noindex");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    }
    if (path === "/api/v1/version" && req.method === "GET")
      return Response.json(
        {
          commit: env.RELEASE_COMMIT ?? null,
          version: env.RELEASE_VERSION ?? null,
          deployment: env.VERSION_METADATA?.id ?? null,
        },
        { headers: securityHeaders },
      );
    if (
      !path.startsWith("/api/") &&
      path !== "/mcp" &&
      !path.startsWith("/card/") &&
      !path.startsWith("/b/") &&
      path !== "/admin" &&
      !path.startsWith("/admin/") &&
      path !== "/manage" &&
      path !== "/status"
    )
      return env.ASSETS.fetch(req);
    const host = env.HOST.get(env.HOST.idFromName("installation"));
    if (
      path.startsWith("/api/") ||
      path === "/mcp" ||
      path.startsWith("/card/")
    )
      return host.fetch(req);
    const html = await env.ASSETS.fetch(new Request(url.origin + "/", req));
    if (!["GET", "HEAD"].includes(req.method))
      return new Response(null, { status: 405 });
    const headers = new Headers(html.headers);
    for (const [k, v] of Object.entries(securityHeaders)) headers.set(k, v);
    let head = "<title>Overlap</title>",
      lang = "en",
      fallback = "";
    if (path.startsWith("/b/")) {
      const key = path.split("/")[2];
      const lookup = new URL("/api/v1/invites/" + encodeURIComponent(key), url);
      lookup.search = url.search;
      const r = await host.fetch(
        new Request(lookup, { method: "GET", headers: req.headers }),
      );
      const p = r.ok
        ? ((await r.json()) as {
            paused: boolean;
            canonical: string;
            preview: boolean;
            lang: string;
            socialTitle: string;
            socialDescription: string;
            alt: string;
            image: string;
          })
        : {
            paused: true,
            canonical: url.origin + "/",
            preview: false,
            lang: url.searchParams.get("lang") === "it" ? "it" : "en",
            socialTitle: "Overlap",
            socialDescription: "",
            alt: "Overlap",
            image: url.origin + "/project.png",
          };
      lang = p.lang;
      if (r.status === 404)
        fallback =
          lang === "it"
            ? "Questo invito non è più disponibile. Chiedi un link aggiornato all’organizzatore."
            : "This invitation is no longer available. Ask the host for a current link.";
      else if (!r.ok || p.paused)
        fallback =
          lang === "it"
            ? "Prenotazioni temporaneamente non disponibili. Riprova più tardi."
            : "Booking is temporarily unavailable. Try again later.";
      else
        fallback =
          lang === "it"
            ? "Abilita JavaScript per scegliere un orario e prenotare."
            : "Enable JavaScript to choose a time and book.";
      const title = p.preview ? p.socialTitle : "Overlap",
        description = p.preview ? p.socialDescription : "",
        image = p.preview ? p.image : url.origin + "/project.png";
      const canonical = p.canonical;
      head =
        "<title>" +
        escape(title) +
        '</title><link rel="canonical" href="' +
        escape(canonical) +
        '">';
      for (const [name, value] of Object.entries({
        description,
        "og:type": "website",
        "og:title": title,
        "og:description": description,
        "og:locale": lang === "it" ? "it_IT" : "en_US",
        "og:locale:alternate": lang === "it" ? "en_US" : "it_IT",
        "og:url": canonical,
        "og:site_name": "Overlap",
        "og:image": image,
        "og:image:type": "image/png",
        "og:image:alt": p.preview ? p.alt : "Overlap",
        "og:image:width": p.preview ? "600" : "1200",
        "og:image:height": p.preview ? "315" : "630",
        "twitter:card": "summary_large_image",
        "twitter:title": title,
        "twitter:description": description,
        "twitter:image": image,
        "twitter:image:alt": p.preview ? p.alt : "Overlap",
      }))
        head +=
          "<meta " +
          (name.startsWith("og:") ? "property" : "name") +
          '="' +
          name +
          '" content="' +
          escape(value) +
          '">';
    }
    const body = (await html.text())
      .replace(/<!--overlap-meta-->[\s\S]*?<!--end-meta-->/, () => head)
      .replace(
        /<div id="root">[\s\S]*?<!--end-overlap-root-->/,
        path.startsWith("/b/")
          ? '<div id="root"></div><noscript><main><p>' +
              fallback +
              '</p><a href="' +
              (lang === "it" ? "/it/privacy/" : "/privacy/") +
              '">Privacy</a></main></noscript>'
          : '<div id="root"></div>',
      )
      .replace('<html lang="en">', '<html lang="' + lang + '">');
    headers.delete("Content-Length");
    headers.delete("Location");
    return new Response(req.method === "HEAD" ? null : body, { headers });
  },
};
