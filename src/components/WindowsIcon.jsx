/** Simple Windows mark — matches current dark UI accents. */
export default function WindowsIcon({ size = 18, className = '' }) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fill="currentColor"
        d="M3 5.5 11 4.3v7.2H3V5.5zm0 13 8 1.3v-7.3H3v6zm9.2-14.2L21 3v8.5h-8.8V4.3zM12.2 20.7 21 22V13.5h-8.8v7.2z"
      />
    </svg>
  );
}
