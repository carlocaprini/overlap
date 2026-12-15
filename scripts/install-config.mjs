import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export function installationConfig(
  template,
  origin,
  name,
  release = {},
  zone = "",
) {
  const url = new URL(origin);
  if (
    url.protocol !== "https:" ||
    url.origin !== origin ||
    !/^[a-z0-9][a-z0-9-]{0,62}$/.test(name ?? "")
  )
    throw Error(
      "Set PUBLIC_ORIGIN and WORKER_NAME to the intended HTTPS installation",
    );
  const config = {
    ...template,
    name,
    main: resolve(".build/worker.js"),
    assets: { ...template.assets, directory: resolve("dist") },
    vars: { PUBLIC_ORIGIN: origin, ...release },
    keep_vars: true,
  };
  if (zone) {
    const domain =
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
    if (
      url.port ||
      !domain.test(zone) ||
      !domain.test(url.hostname) ||
      (zone !== url.hostname && !url.hostname.endsWith("." + zone)) ||
      url.hostname.endsWith(".workers.dev") ||
      url.hostname === "workers.dev"
    )
      throw Error("CUSTOM_DOMAIN_ZONE must contain the HTTPS origin hostname");
    delete config.route;
    config.routes = [
      {
        pattern: url.hostname,
        custom_domain: true,
        zone_name: zone,
        previews_enabled: false,
      },
    ];
    config.workers_dev = false;
    config.preview_urls = false;
  }
  return config;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const config = installationConfig(
    JSON.parse(readFileSync("wrangler.json", "utf8")),
    process.env.PUBLIC_ORIGIN,
    process.env.WORKER_NAME,
    {},
    process.env.CUSTOM_DOMAIN_ZONE,
  );
  const html = readFileSync("dist/index.html", "utf8");
  if (
    !html.includes(
      '<link rel="canonical" href="' + config.vars.PUBLIC_ORIGIN + '/">',
    )
  )
    throw Error("Build the static pages with this PUBLIC_ORIGIN first");
  writeFileSync(".build/install.json", JSON.stringify(config));
}
