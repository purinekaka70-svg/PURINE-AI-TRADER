export function BrandMark({ className = "" }: { className?: string }) {
  return <svg className={className} viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id="purine-logo-gold" x1="9" y1="7" x2="41" y2="43" gradientUnits="userSpaceOnUse"><stop stopColor="#fff4a6"/><stop offset=".36" stopColor="#f2bf45"/><stop offset=".72" stopColor="#c48616"/><stop offset="1" stopColor="#ffe477"/></linearGradient>
      <filter id="purine-logo-glow" x="0" y="2" width="50" height="50" filterUnits="userSpaceOnUse"><feGaussianBlur stdDeviation="1.2" result="blur"/><feComposite in="SourceGraphic" in2="blur" operator="over"/></filter>
    </defs>
    <g fill="url(#purine-logo-gold)" filter="url(#purine-logo-glow)">
      <path fillRule="evenodd" d="M8 6h23.2C39 6 44 11.2 44 18.4c0 6.8-5.4 11.5-13.5 11.5H20v12H8V6Zm12 8v8h9.1c2.9 0 4.4-1.2 4.4-4s-1.5-4-4.4-4H20Z"/>
      <path d="M3 41c6.4-7.2 13.2-11.1 22.1-14.1 6.1-2.1 10.4-4.7 14.2-9l-3.5-2.4L46 13l-3.1 11.5-2.3-3.7c-4.9 5.8-10 8.9-16.7 11.1-7.9 2.7-13.6 6.1-18.5 13L3 41Z"/>
    </g>
  </svg>;
}
