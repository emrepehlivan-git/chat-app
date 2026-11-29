import { initials } from "@/lib/format";

const TONE_COUNT = 6;

/** The same name always gets the same colour. */
function toneOf(name: string) {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) | 0;
  return Math.abs(hash) % TONE_COUNT;
}

export function Avatar({
  name,
  online,
  small,
  large,
}: {
  name: string;
  online?: boolean;
  small?: boolean;
  large?: boolean;
}) {
  return (
    <span
      className={`avatar${small ? " avatar--sm" : ""}${large ? " avatar--lg" : ""}`}
      data-tone={toneOf(name)}
      aria-hidden="true"
    >
      {initials(name)}
      {online && <span className="avatar__dot" />}
    </span>
  );
}
