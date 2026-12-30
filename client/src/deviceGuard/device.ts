/** What a browser says about its device. Read once at the start, never stored and never sent. */
export interface DeviceSignals {
  readonly userAgent: string
  /** `navigator.userAgentData.mobile`, where the browser has it. */
  readonly mobile?: boolean
  readonly maxTouchPoints: number
  /** Whether the main pointer is a finger. A laptop with a touchscreen keeps its touchpad or mouse as the main one. */
  readonly touchFirst: boolean
}

/** Phones and tablets that say so themselves. The brackets are HarmonyOS. */
const named = /Android|iPhone|iPad|iPod|Mobi|\((?:Phone|Tablet);/
/** What iPads, and Android tablets that ask for desktop sites, claim to be. Real Macs and Linux computers say the same. */
const disguise = /Macintosh|X11;(?: [^;)]+;)? Linux/

/**
 * Whether the device is a phone or a tablet, which cannot play yet. This is a best guess for a friendly page and no security boundary.
 * Neither the size of the window nor a touchscreen alone decides, and an unclear device counts as a computer.
 */
export function isPhoneOrTablet({ userAgent, mobile, maxTouchPoints, touchFirst }: DeviceSignals) {
  return mobile === true || named.test(userAgent) || disguise.test(userAgent) && maxTouchPoints > 1 && touchFirst
}

export const deviceSignals = (): DeviceSignals => ({
  userAgent: navigator.userAgent,
  mobile: (navigator as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile,
  maxTouchPoints: navigator.maxTouchPoints,
  touchFirst: matchMedia('(pointer: coarse)').matches,
})
