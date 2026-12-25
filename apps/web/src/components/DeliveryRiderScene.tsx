// Code-drawn delivery-rider scene for the order tracking page (owner requested the
// rider, delivery box and street background). Inline SVG only, no external assets.
export function DeliveryRiderScene({ running }: { running: boolean }) {
  return (
    <div className={`track-scene ${running ? "is-running" : "is-done"}`} aria-hidden="true">
      <svg className="track-skyline" viewBox="0 0 800 120" preserveAspectRatio="none">
        <rect x="0" y="62" width="86" height="58" fill="#f3e3cf" />
        <rect x="98" y="40" width="62" height="80" fill="#f0dcc2" />
        <rect x="176" y="70" width="104" height="50" fill="#f3e3cf" />
        <rect x="300" y="28" width="54" height="92" fill="#f0dcc2" />
        <rect x="372" y="58" width="96" height="62" fill="#f3e3cf" />
        <rect x="488" y="36" width="70" height="84" fill="#f0dcc2" />
        <rect x="576" y="66" width="112" height="54" fill="#f3e3cf" />
        <rect x="708" y="46" width="92" height="74" fill="#f0dcc2" />
      </svg>
      <div className="track-road">
        <div className="track-lane" />
      </div>
      <div className="track-rider">
        <div className="track-rider-bob">
          <svg viewBox="0 0 260 150" className="h-auto w-full" role="presentation">
            <ellipse cx="128" cy="140" rx="100" ry="6" fill="#221b16" opacity="0.12" />

            {/* Rear wheel */}
            <g className="track-wheel">
              <circle cx="58" cy="112" r="23" fill="#221b16" />
              <circle cx="58" cy="112" r="15" fill="#fff8f1" />
              <circle cx="58" cy="112" r="4" fill="#221b16" />
              <path
                d="M58 93v38M39 112h38M45 98l26 28M71 98L45 126"
                fill="none"
                stroke="#221b16"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </g>

            {/* Front wheel */}
            <g className="track-wheel">
              <circle cx="198" cy="112" r="23" fill="#221b16" />
              <circle cx="198" cy="112" r="15" fill="#fff8f1" />
              <circle cx="198" cy="112" r="4" fill="#221b16" />
              <path
                d="M198 93v38M179 112h38M185 98l26 28M211 98l-26 28"
                fill="none"
                stroke="#221b16"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </g>

            {/* Delivery box with food icon on the rear rack */}
            <path d="M60 84h20" stroke="#221b16" strokeWidth="4" strokeLinecap="round" />
            <rect x="4" y="44" width="58" height="44" rx="10" fill="#c7301c" />
            <rect x="4" y="44" width="58" height="11" rx="5.5" fill="#a82412" />
            <path d="M19 75c0-12 7-20 14-20s14 8 14 20Z" fill="#fff8f1" />
            <path d="M14 75h38" stroke="#fff8f1" strokeWidth="3" strokeLinecap="round" />
            <path
              d="M28 50c-3-4 3-6 0-10M39 50c-3-4 3-6 0-10"
              fill="none"
              stroke="#fff8f1"
              strokeWidth="2"
              strokeLinecap="round"
            />
            <circle cx="33" cy="36" r="3" fill="#157a47" />

            {/* Bike frame, seat and handlebar */}
            <path
              d="M58 112 94 82h48l34-6 22 36"
              fill="none"
              stroke="#c7301c"
              strokeWidth="8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M94 82 116 112h40l-14-30"
              fill="none"
              stroke="#a82412"
              strokeWidth="5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <rect x="78" y="70" width="46" height="12" rx="6" fill="#221b16" />
            <path d="M176 76 168 58" stroke="#221b16" strokeWidth="4" strokeLinecap="round" />
            <path d="M154 55h32" stroke="#221b16" strokeWidth="5" strokeLinecap="round" />
            <circle cx="183" cy="74" r="5" fill="#fff0ea" stroke="#221b16" strokeWidth="2" />

            {/* Rider: bent leg, green jacket, arm to handlebar, helmeted head */}
            <path
              d="M130 86 145 104h15"
              fill="none"
              stroke="#221b16"
              strokeWidth="10"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path d="M155 104h17" stroke="#221b16" strokeWidth="8" strokeLinecap="round" />
            <path
              d="M118 76c8-15 24-21 36-20l13 22-16 17h-26Z"
              fill="#157a47"
            />
            <path
              d="M153 65c10 5 20 4 27-3"
              fill="none"
              stroke="#157a47"
              strokeWidth="10"
              strokeLinecap="round"
            />
            <circle cx="181" cy="61" r="5" fill="#d99a6c" />
            <circle cx="159" cy="34" r="15" fill="#d99a6c" />
            <path
              d="M142 35c0-15 12-23 24-21 12 2 19 12 16 24l-7 1c0-9-7-15-16-13-6 1-9 6-9 12Z"
              fill="#c7301c"
            />
            <path d="M165 32h17" stroke="#221b16" strokeWidth="3" strokeLinecap="round" />
            <path
              d="M0 77h24M8 90h16"
              fill="none"
              stroke="#a3917f"
              strokeWidth="3"
              strokeLinecap="round"
              opacity="0.5"
            />
          </svg>
        </div>
      </div>
    </div>
  );
}
