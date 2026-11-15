"use client";

import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import type { useMessageSearch } from "@/hooks/use-message-search";
import { SEARCH_SCAN_LIMIT } from "@/lib/validation";

export function MessageSearchBar({
  search,
  scanning,
  scanFailed,
  truncated,
  onClose,
}: {
  search: ReturnType<typeof useMessageSearch>;
  /** Eski mesajlar hâlâ indirilip çözülüyor. */
  scanning: boolean;
  scanFailed: boolean;
  /** SEARCH_SCAN_LIMIT'e ulaşıldı, daha eski mesajlar taranmadı. */
  truncated: boolean;
  onClose: () => void;
}) {
  const { input, setInput, term, matches, position, step } = search;

  let status = "";
  if (term) {
    const incomplete = scanning || scanFailed || truncated;
    if (matches.length > 0) status = `${position + 1} / ${matches.length}${incomplete ? "+" : ""}`;
    else if (scanFailed) status = "Arama başarısız";
    else if (scanning) status = "Aranıyor…";
    else if (truncated) status = `Son ${SEARCH_SCAN_LIMIT} mesajda sonuç yok`;
    else status = "Sonuç yok";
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
        placeholder="Bu sohbette ara"
        aria-label="Bu sohbette ara"
        maxLength={100}
        autoFocus
      />
      <span className="search-bar__status" role="status">
        {status}
      </span>
      <button
        className="icon-btn"
        aria-label="Önceki sonuç (daha eski)"
        title="Daha eski"
        disabled={matches.length === 0}
        onClick={() => step(1)}
      >
        <ChevronUp size={20} aria-hidden="true" />
      </button>
      <button
        className="icon-btn"
        aria-label="Sonraki sonuç (daha yeni)"
        title="Daha yeni"
        disabled={matches.length === 0}
        onClick={() => step(-1)}
      >
        <ChevronDown size={20} aria-hidden="true" />
      </button>
      <button className="icon-btn" aria-label="Aramayı kapat" title="Kapat" onClick={onClose}>
        <X size={20} aria-hidden="true" />
      </button>
    </div>
  );
}
