/**
 * The approved pictures behind the menu, and which part of each one stays visible when the window crops it.
 * The page asks only for the picture that it shows. A picture that does not load leaves the dark color of the menu.
 */
export const menuBackgrounds = {
  /** Sign-in, registration and recovery: the planet is on the right and the form is on the dark left. */
  authentication: { image: '/assets/menu/authentication.webp', position: '30% 40%' },
  /** The signed-in main menu: the ship is on the right and has to stay in view. */
  lobby: { image: '/assets/menu/lobby.webp', position: '100% 60%' },
  /** Dense pages: account, settings and credits. */
  'account-settings': { image: '/assets/menu/account-settings.webp', position: '100% 50%' },
} as const

export type MenuBackground = keyof typeof menuBackgrounds
