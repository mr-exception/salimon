/** A physical marker in the ground, drawn in pixels around its foot. */
export const MarkerFlag = () => <g strokeLinejoin="round">
  <path d="M-5 4H5L3 -1H-3Z M0 -1V-24L13 -21V-15L0 -17" fill="#e9b76c" stroke="#242c29" strokeWidth="2" />
  <path d="M4 -21V-17 M8 -20V-16" fill="none" stroke="#68522e" strokeWidth="1.4" />
</g>

const diamond = 'M0 -13 L10 0 L0 13 L-10 0 Z M-4 0 L4 0 M0 -4 L0 4'
/** A record of the player's own notebook. */
export const FieldMarkCue = () => <g fill="none">
  <path d={diamond} stroke="#242c29" strokeWidth="5" />
  <path d={diamond} stroke="#f4ebd4" strokeWidth="2" />
</g>
