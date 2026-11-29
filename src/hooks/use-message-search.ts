"use client";

import { useMemo, useState } from "react";
import { foldText } from "@/lib/search";
import type { ChatMessage } from "@/lib/types";
import { useDebouncedValue } from "./use-debounced-value";

const EMPTY_MATCHES: number[] = [];

/**
 * In-conversation search state. Messages are end-to-end encrypted, so it runs in the browser over decrypted messages.
 * Matches are ordered newest to oldest; the selection is tracked by id, not position.
 */
export function useMessageSearch(messages: ChatMessage[]) {
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);

  const debounced = useDebouncedValue(input.trim().normalize("NFC"), 250);
  const term = open ? debounced : "";

  const matches = useMemo(() => {
    if (!term) return EMPTY_MATCHES;
    const needle = foldText(term);
    const ids: number[] = [];
    for (let i = messages.length - 1; i >= 0; i--) {
      if (foldText(messages[i].body).includes(needle)) ids.push(messages[i].id);
    }
    return ids;
  }, [messages, term]);

  const activeId = selectedId !== null && matches.includes(selectedId) ? selectedId : (matches[0] ?? null);
  const position = activeId === null ? -1 : matches.indexOf(activeId);

  /** +1 is older, -1 is newer; wraps around at the ends. */
  const step = (direction: 1 | -1) => {
    if (matches.length === 0) return;
    setSelectedId(matches[(position + direction + matches.length) % matches.length]);
  };

  const close = () => {
    setOpen(false);
    setInput("");
    setSelectedId(null);
  };

  return {
    open,
    input,
    setInput,
    term,
    matches,
    activeId,
    position,
    openSearch: () => setOpen(true),
    close,
    step,
  };
}
