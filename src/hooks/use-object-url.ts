"use client";

import { useEffect, useState } from "react";

/** Creates a temporary URL for a blob and releases the memory when the blob changes or the component unmounts. */
export function useObjectUrl(blob: Blob | null) {
  const [entry, setEntry] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    // An object URL is an external resource: it has to be created and revoked in an effect, so it cannot
    // be derived during render. The entry is keyed by blob, so a stale URL is never returned.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setEntry({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return blob && entry?.blob === blob ? entry.url : null;
}
