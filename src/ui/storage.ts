// Access to the Storage object itself can be denied. Keep the current tab usable.
export function optionalStorage(kind: "localStorage" | "sessionStorage") {
  const memory = new Map<string, string>();
  let unavailable = false;
  return {
    getItem(key: string) {
      if (!unavailable) {
        try {
          const value = window[kind].getItem(key);
          if (value === null) memory.delete(key);
          else memory.set(key, value);
          return value;
        } catch {
          unavailable = true;
        }
      }
      return memory.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      memory.set(key, value);
      if (!unavailable)
        try {
          window[kind].setItem(key, value);
        } catch {
          unavailable = true;
        }
    },
    removeItem(key: string) {
      memory.delete(key);
      if (!unavailable)
        try {
          window[kind].removeItem(key);
        } catch {
          unavailable = true;
        }
    },
  };
}
