// Lightweight animated cooking SVG shown while Genie is working (searching menus / calling tools).
export function CookingLoader() {
  return (
    <svg
      role="img"
      aria-label="Cooking"
      viewBox="0 0 96 84"
      className="h-16 w-16 shrink-0 sm:h-[72px] sm:w-[72px]"
      xmlns="http://www.w3.org/2000/svg"
    >
      {/* flames tucked under the pan */}
      <g className="cook-flame">
        <path d="M38 80 C30 72 36 64 44 58 C44 64 48 64 50 56 C58 63 64 72 57 80 Z" fill="#e58a3a" />
        <path d="M45 80 C41 75 45 70 48 66 C51 70 55 75 51 80 Z" fill="#f2b44c" />
      </g>

      {/* pan */}
      <path d="M78 36 L93 30" stroke="#221b16" strokeWidth="5" strokeLinecap="round" />
      <path d="M14 38 C14 53 29 62 48 62 C67 62 82 53 82 38 Z" fill="#3b332c" />
      <ellipse cx="48" cy="38" rx="34" ry="11" fill="#221b16" />
      <ellipse cx="48" cy="38" rx="28" ry="8" fill="#f0c37a" />

      {/* food */}
      <g className="cook-toss">
        <circle cx="37" cy="36" r="4.2" fill="#d64a31" />
        <circle cx="45" cy="34.5" r="3.2" fill="#f6dc7a" />
        <path d="M52 33 C56 30 61 31 63 34 C59 37 54 37 52 33 Z" fill="#3f7d4c" />
        <circle cx="58" cy="38.5" r="3" fill="#e98d4b" />
        <circle cx="42" cy="40.5" r="2.6" fill="#5c9a5f" />
      </g>

      {/* steam */}
      <g fill="none" stroke="#9c8a7a" strokeWidth="3" strokeLinecap="round">
        <path className="cook-steam cook-steam-1" d="M35 27 C31 23 39 21 35 16 C32 13 37 11 36 8" />
        <path className="cook-steam cook-steam-2" d="M48 24 C44 20 52 18 48 13 C45 10 50 8 49 5" />
        <path className="cook-steam cook-steam-3" d="M61 27 C57 23 65 21 61 16 C58 13 63 11 62 8" />
      </g>
    </svg>
  );
}
