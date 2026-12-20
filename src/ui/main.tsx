import { createRoot } from "react-dom/client";
import { lazy, Suspense } from "react";

import "./style.css";
import { Theme } from "./common";
import { Home } from "./home";
import { GuideRelease } from "./release";
const Admin = lazy(() => import("./admin").then((m) => ({ default: m.Admin })));
const Guest = lazy(() => import("./guest").then((m) => ({ default: m.Guest })));
const path =
  location.pathname.replace(/^\/it(?:\/|$)/, "/").replace(/\/$/, "") || "/";
const guideTheme = document.getElementById("guide-theme");
createRoot(guideTheme ?? document.getElementById("root")!).render(
  <Suspense>
    {guideTheme ? (
      <Theme />
    ) : path === "/" ? (
      <Home />
    ) : path === "/admin" ? (
      <Admin />
    ) : path === "/demo" ||
      path === "/manage" ||
      path === "/status" ||
      path.startsWith("/b/") ? (
      <Guest />
    ) : (
      <main>
        <h1>Page unavailable</h1>
        <a href="/">Overlap</a>
      </main>
    )}
  </Suspense>,
);

const guideRelease = document.getElementById("guide-release");
if (guideRelease) createRoot(guideRelease).render(<GuideRelease />);
