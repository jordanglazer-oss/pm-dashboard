"use client";

/**
 * A small read-only GET hook. On main this file carries ONLY what the
 * Strategists page needs; the redesign branch's version adds the market-facts
 * hooks and replaces this file when that work is merged.
 */

import { useEffect, useState } from "react";

type State<T> = { data: T | null; loading: boolean };

export function useGet<T>(url: string | null, pick?: (raw: unknown) => T | null): State<T> {
  const [state, setState] = useState<State<T>>({ data: null, loading: Boolean(url) });
  useEffect(() => {
    if (!url) return;
    let alive = true;
    fetch(url, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((raw) => {
        if (!alive) return;
        setState({ data: raw == null ? null : pick ? pick(raw) : (raw as T), loading: false });
      })
      .catch(() => alive && setState({ data: null, loading: false }));
    return () => {
      alive = false;
    };
    // `pick` is a stable inline projector at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);
  return state;
}
