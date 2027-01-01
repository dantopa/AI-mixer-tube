const PATHS = {
  play: <path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l11-6.8a.8.8 0 0 0 0-1.4l-11-6.8a.8.8 0 0 0-1.2.7Z" fill="currentColor" stroke="none" />,
  pause: (
    <g fill="currentColor" stroke="none">
      <rect x="6" y="5" width="4.4" height="14" rx="1.2" />
      <rect x="13.6" y="5" width="4.4" height="14" rx="1.2" />
    </g>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="m6 6 12 12M18 6 6 18" />,
  hook: <path d="M15 3v11.5a4.5 4.5 0 0 1-9 0V13l3 2.6M15 3a1.4 1.4 0 1 0 0-.01" />,
  grip: <path d="M5 9.5h14M5 14.5h14" />,
  dials: (
    <>
      <path d="M4 8h9M18.5 8H20M4 16h1.5M11 16h9" />
      <circle cx="15.8" cy="8" r="2.6" />
      <circle cx="8.2" cy="16" r="2.6" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5 5" />
    </>
  ),
  folder: <path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2Z" />,
  save: <path d="M12 4v11m0 0-4.2-4.2M12 15l4.2-4.2M4.5 19.5h15" />,
  share: <path d="M12 15.5V4m0 0L8 8m4-4 4 4M6 12H5v8h14v-8h-1" />,
  back: <path d="M9 7 4.5 11.5 9 16M5 11.5h9a5 5 0 0 1 0 10h-2" />,
  again: <path d="M19 12a7 7 0 1 1-2.2-5.1M19 4v4.5h-4.5" />,
  out: <path d="M5 12h14" />,
  jump: <path d="M5 6v12l8.5-6ZM17.5 6v12" />,
  left: <path d="m14.5 6-6 6 6 6" />,
  right: <path d="m9.5 6 6 6-6 6" />,
  up: <path d="m6 14 6-6 6 6" />,
  down: <path d="m6 10 6 6 6-6" />,
  hand: (
    <path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11m0-5.5v-1a1.5 1.5 0 0 1 3 0V11m0-5a1.5 1.5 0 0 1 3 0v8a6 6 0 0 1-6 6c-3 0-4.4-1.6-5.7-4.2L4 13.2a1.5 1.5 0 0 1 2.6-1.4L8 14" />
  ),
  ear: <path d="M7 9.5a5 5 0 0 1 10 0c0 3.5-3.5 4-3.5 7.2a3 3 0 0 1-5.5 1.6M9.8 9.8a2.2 2.2 0 0 1 4.4 0c0 1.3-1 1.7-1.7 2.4" />,
  radio: (
    <>
      <circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" />
      <path d="M8.5 15.5a5 5 0 0 1 0-7m7 0a5 5 0 0 1 0 7M5.6 18.4a9 9 0 0 1 0-12.8m12.8 0a9 9 0 0 1 0 12.8" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
} as const

export type IconName = keyof typeof PATHS

/** One set of icons: 24 px, two-pixel strokes, round ends. Always beside words or inside something that has a name. */
export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg
      class="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {PATHS[name]}
    </svg>
  )
}
