import { splitMatches } from "@/lib/search";

/** Eşleşen parçaları işaretler. `active` yalnızca o an seçili arama sonucunda verilir. */
export function Highlight({ text, term, active }: { text: string; term: string; active?: boolean }) {
  if (!term) return text;
  return splitMatches(text, term).map((part, index) =>
    part.match ? (
      <mark className={active ? "mark--active" : undefined} key={index}>
        {part.text}
      </mark>
    ) : (
      part.text
    ),
  );
}
