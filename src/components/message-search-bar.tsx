"use client";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import type { useMessageSearch } from "@/hooks/use-message-search";
import { SEARCH_SCAN_LIMIT } from "@/lib/validation";
import { t } from "@/lib/i18n";

export function MessageSearchBar({
  search,
  scanning,
  scanFailed,
  truncated,
  onClose,
}: {
  search: ReturnType<typeof useMessageSearch>;
  /** Older messages are still being downloaded and decrypted. */
  scanning: boolean;
  scanFailed: boolean;
  /** SEARCH_SCAN_LIMIT reached; older messages were not scanned. */
  truncated: boolean;
  onClose: () => void;
}) {
  const { input, setInput, term, matches, position, step } = search;

  let status = "";
  if (term) {
    const incomplete = scanning || scanFailed || truncated;
    if (matches.length > 0) status = `${position + 1} / ${matches.length}${incomplete ? "+" : ""}`;
    else if (scanFailed) status = t.messageSearch.failed;
    else if (scanning) status = t.messageSearch.searching;
    else if (truncated) status = t.messageSearch.noResultsInLast(SEARCH_SCAN_LIMIT);
    else status = t.messageSearch.noResults;
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    }
  };

  return (
    <div className="search-bar" role="search">
      <input
        className="input input--sm search-bar__input"
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={t.messageSearch.placeholder}
        aria-label={t.messageSearch.placeholder}
        maxLength={100}
        autoFocus
      />
      <span className="search-bar__status" role="status">
        {status}
      </span>
      <button
        className="icon-btn"
        aria-label={t.messageSearch.previous}
        title={t.messageSearch.previousShort}
        disabled={matches.length === 0}
        onClick={() => step(1)}
      >
        <ChevronUp size={20} aria-hidden="true" />
      </button>
      <button
        className="icon-btn"
        aria-label={t.messageSearch.next}
        title={t.messageSearch.nextShort}
        disabled={matches.length === 0}
        onClick={() => step(-1)}
      >
        <ChevronDown size={20} aria-hidden="true" />
      </button>
      <button className="icon-btn" aria-label={t.messageSearch.close} title={t.messageSearch.closeShort} onClick={onClose}>
        <X size={20} aria-hidden="true" />
      </button>
    </div>
  );
}
