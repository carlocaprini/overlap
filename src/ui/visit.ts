import { useEffect, useRef } from "react";
type Visit = { link: string; id: string; generation: number; expires: number };

let current: Visit | undefined;

// History entries survive refresh and back navigation. An ordinary new navigation
// (including a link opened in another tab) starts its own entry.
function visitFor(link: string, generation: number): Visit | undefined {
  try {
    const saved = history.state?.overlapVisit as Visit | undefined;
    if (current?.link === link)
      return current.generation === generation && current.expires > Date.now()
        ? current
        : undefined;
    const nav = performance.getEntriesByType("navigation")[0] as
      PerformanceNavigationTiming | undefined;
    if (nav?.type === "reload" || nav?.type === "back_forward") {
      if (
        saved?.link !== link ||
        saved.generation !== generation ||
        saved.expires <= Date.now()
      )
        return undefined;
      current = saved;
      return current;
    }
    const visit = {
      link,
      generation,
      id: crypto.randomUUID(),
      expires: Math.floor(Date.now() / 3600000) * 3600000 + 86400000,
    };
    history.replaceState({ ...history.state, overlapVisit: visit }, "");
    current = visit;
    return visit;
  } catch {
    return undefined;
  }
}

export function useVisit(
  link: string | undefined,
  base: string,
  details: boolean,
  generation: number | undefined,
) {
  const sent = useRef(new Set<string>());
  useEffect(() => {
    if (!link || !generation) return;
    let live = true;
    const send = () => {
      if (!live || document.visibilityState !== "visible") return;
      const visit = visitFor(link, generation);
      if (!visit) return;
      const step = details ? "details" : "visit",
        key = visit.id + step;
      if (sent.current.has(key)) return;
      sent.current.add(key);
      // A missed observation must never delay navigation or a reservation.
      void fetch("/api/v1" + base + "/activity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ visit: visit.id, step, generation }),
        referrerPolicy: "no-referrer",
      }).then(
        (r) => {
          if (!r.ok) sent.current.delete(key);
        },
        () => sent.current.delete(key),
      );
    };
    send();
    document.addEventListener("visibilitychange", send);
    window.addEventListener("online", send);
    return () => {
      live = false;
      document.removeEventListener("visibilitychange", send);
      window.removeEventListener("online", send);
    };
  }, [link, base, details, generation]);
}
