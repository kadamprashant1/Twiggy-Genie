// Small code-drawn square dish illustrations (no external photos). Deterministic per dish name/cuisine.
function variantFor(name: string, cuisine: string): "pizza" | "dosa" | "noodles" | "rice" | "curry" {
  const key = `${name} ${cuisine}`.toLowerCase();
  if (key.includes("pizza")) return "pizza";
  if (/dosa|idli|vada|uttapam|south indian/.test(key)) return "dosa";
  if (/noodle|manchurian|chilli|chinese|wok|schezwan|momo|spring roll/.test(key)) return "noodles";
  if (/biryani|pulao|rice|chawal|pongal|sambar|fried rice/.test(key)) return "rice";
  return "curry";
}

export function DishThumbnail({ name, cuisine }: { name: string; cuisine: string }) {
  const variant = variantFor(name, cuisine);

  if (variant === "pizza") {
    return (
      <svg viewBox="0 0 100 100" aria-hidden="true" className="h-full w-full">
        <circle cx="50" cy="50" r="35" fill="#e8b06a" />
        <circle cx="50" cy="50" r="29" fill="#d64a31" />
        <circle cx="50" cy="50" r="25" fill="#f6d67a" />
        <circle cx="41" cy="42" r="5" fill="#c7301c" />
        <circle cx="59" cy="39" r="4.5" fill="#c7301c" />
        <circle cx="54" cy="57" r="4.5" fill="#c7301c" />
        <circle cx="39" cy="57" r="4" fill="#c7301c" />
        <path d="M44 34 C48 31 54 31 58 34 C55 38 47 38 44 34 Z" fill="#3f7d4c" />
        <path d="M62 50 C66 47 71 48 73 52 C69 54 64 54 62 50 Z" fill="#5c9a5f" />
        <path d="M50 50 L78 32" stroke="#fffdf8" strokeWidth="3" strokeLinecap="round" />
      </svg>
    );
  }

  if (variant === "dosa") {
    return (
      <svg viewBox="0 0 100 100" aria-hidden="true" className="h-full w-full">
        <ellipse cx="50" cy="56" rx="38" ry="30" fill="#fffdf8" stroke="#ead8c4" strokeWidth="2.5" />
        <ellipse cx="50" cy="54" rx="29" ry="21" fill="#f3e3cc" />
        <path d="M24 56 C28 38 52 30 70 38 C76 41 79 46 76 51 C64 45 42 47 32 62 C27 61 24 59 24 56 Z" fill="#e3b05f" />
        <path d="M31 55 C38 43 55 39 69 44" fill="none" stroke="#c98a3c" strokeWidth="3" strokeLinecap="round" />
        <circle cx="70" cy="66" r="9" fill="#fffdf8" stroke="#ead8c4" strokeWidth="2" />
        <circle cx="70" cy="66" r="5.5" fill="#5c9a5f" />
        <circle cx="79" cy="58" r="7" fill="#fffdf8" stroke="#ead8c4" strokeWidth="2" />
        <circle cx="79" cy="58" r="4" fill="#d64a31" />
      </svg>
    );
  }

  if (variant === "noodles") {
    return (
      <svg viewBox="0 0 100 100" aria-hidden="true" className="h-full w-full">
        <ellipse cx="50" cy="66" rx="36" ry="12" fill="#ead8c4" opacity="0.55" />
        <circle cx="50" cy="50" r="34" fill="#fffdf8" stroke="#ead8c4" strokeWidth="2.5" />
        <circle cx="50" cy="50" r="26" fill="#f3e3cc" />
        <path d="M31 48 C38 38 50 44 44 52 C39 59 50 63 58 54 C64 47 71 50 68 58" fill="none" stroke="#e0ad5f" strokeWidth="4.5" strokeLinecap="round" />
        <path d="M33 57 C41 51 49 59 43 64 M55 39 C61 43 66 41 68 45" fill="none" stroke="#edc37d" strokeWidth="3.5" strokeLinecap="round" />
        <circle cx="40" cy="43" r="3.2" fill="#5c9a5f" />
        <circle cx="60" cy="59" r="3.2" fill="#d64a31" />
        <circle cx="62" cy="42" r="2.8" fill="#5c9a5f" />
        <rect x="35" y="63" width="8" height="5" rx="1.5" fill="#e98d4b" transform="rotate(-18 39 65)" />
      </svg>
    );
  }

  if (variant === "rice") {
    return (
      <svg viewBox="0 0 100 100" aria-hidden="true" className="h-full w-full">
        <ellipse cx="50" cy="66" rx="36" ry="12" fill="#ead8c4" opacity="0.55" />
        <circle cx="50" cy="50" r="34" fill="#fffdf8" stroke="#ead8c4" strokeWidth="2.5" />
        <circle cx="50" cy="50" r="27" fill="#f3e3cc" />
        <ellipse cx="50" cy="51" rx="23" ry="18" fill="#f6e7c8" />
        <circle cx="42" cy="46" r="3" fill="#e9b45c" />
        <circle cx="56" cy="45" r="2.6" fill="#e9b45c" />
        <circle cx="49" cy="56" r="2.8" fill="#e9b45c" />
        <circle cx="59" cy="55" r="2.6" fill="#5c9a5f" />
        <circle cx="38" cy="55" r="2.6" fill="#5c9a5f" />
        <rect x="46" y="39" width="6" height="6" rx="1.5" fill="#d64a31" transform="rotate(14 49 42)" />
        <rect x="56" y="49" width="6" height="6" rx="1.5" fill="#d64a31" transform="rotate(-12 59 52)" />
        <path d="M42 36 C46 33 52 33 55 36 C51 39 45 39 42 36 Z" fill="#3f7d4c" />
        <path d="M28 50 C32 44 38 44 41 48" fill="none" stroke="#e8b06a" strokeWidth="2" strokeLinecap="round" />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 100 100" aria-hidden="true" className="h-full w-full">
      <ellipse cx="50" cy="66" rx="36" ry="12" fill="#ead8c4" opacity="0.55" />
      <circle cx="50" cy="50" r="35" fill="#fffdf8" stroke="#ead8c4" strokeWidth="2.5" />
      <circle cx="50" cy="50" r="27" fill="#f3e3cc" />
      <circle cx="50" cy="50" r="24" fill="#e9b45c" />
      <path d="M34 55 C40 45 58 42 67 50 C58 61 42 63 34 55 Z" fill="#f5d492" />
      <path d="M45 44 C50 41 56 42 60 45" fill="none" stroke="#c27f33" strokeWidth="3" strokeLinecap="round" opacity="0.7" />
      <rect x="43" y="48" width="8" height="8" rx="2" fill="#f6e7c8" stroke="#d8b98e" strokeWidth="1.5" transform="rotate(12 47 52)" />
      <rect x="55" y="55" width="8" height="8" rx="2" fill="#f6e7c8" stroke="#d8b98e" strokeWidth="1.5" transform="rotate(-10 59 59)" />
      <circle cx="61" cy="43" r="3.2" fill="#3f7d4c" />
      <circle cx="39" cy="58" r="2.8" fill="#5c9a5f" />
      <circle cx="50" cy="64" r="2.8" fill="#d64a31" />
      <path d="M33 45 C36 41 42 40 45 42" fill="none" stroke="#f8e7bf" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}
