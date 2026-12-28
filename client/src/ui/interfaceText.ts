/** Complete English messages, independent of stored values and simulation IDs. */
export const interfaceLocale = 'en-US'

export const menuText = {
  title: 'Main menu',
  continue: 'Continue',
  newJourney: 'New journey',
  settings: 'Settings',
  credits: 'Credits',
  about: 'About Salimon',
  opening: 'Opening expedition…',
  noSave: 'No saved expedition. Start a new journey to begin.',
  storageUnavailable: 'Browser storage is unavailable.',
  exportSave: 'Export saved expedition',
  retry: 'Retry opening expedition',
  confirmTitle: 'Start a new journey?',
  keepSave: 'Keep saved expedition',
  replaceSave: 'Replace saved expedition',
  replaceWarning: 'This browser’s existing expedition will be replaced. Your settings will carry over.',
}

export const settingsText = {
  controls: 'Controls',
  surfaceControls: 'W A S D to move, E to interact, I for inventory and P to pause. Right-click ground to move or an object to open its actions.',
  cockpitControls: 'In the cockpit, drag or use W A S D to look. Arrow keys steer the ship during flight. Space zeros the throttle.',
  onlineControls: 'W A S D or right-click ground to walk, E to use the nearest thing, I for equipment, F1 for help and Esc to stop.',
  accessibility: 'Accessibility',
  interfaceScale: 'Interface scale',
  reducedMotion: 'Reduce motion',
  cockpitPulses: 'Show cockpit light pulses',
  general: 'General',
  contextualGuidance: 'Show first-use guidance',
  controlHints: 'Show surface shortcut hints',
}

export const scannerText = {
  noMatches: 'No detected contacts match this search.',
  noContacts: 'No contacts detected in scanner range.',
  awaitingPulse: 'Contacts appear after the first scanner pulse.',
  groupLost: 'Group no longer visible',
}

export const artworkText = {
  loading: 'Loading world artwork…',
  unavailable: 'Some world artwork could not load. The map uses fallback drawings where available.',
  retry: 'Retry artwork',
  navigationLoading: 'Loading navigation…',
  navigationUnavailable: 'Navigation artwork could not load.',
  navigationRetry: 'Retry navigation',
}

export const cockpitText = {
  leave: 'Leave the pilot chair',
  open: 'Look outside',
  inView: 'In view',
  live: 'Live scanner',
  known: 'Navigation chart',
  chart: 'The chart keeps where your scanner last measured planets and stars. These places are from the past, and the bodies have moved since. Ships and wrecks are only in the live scanner.',
  chartEmpty: 'Your chart is empty. A planet or star appears here once a paid pulse of your scanner finds it.',
  chartLoading: 'Reading your chart.',
  chartStale: 'Connection lost. This is the chart as last seen.',
  chartUnmeasured: 'Your scanner knew this before places were kept. The next pulse that finds it measures its place.',
  route: 'A route is a note about two measured places. It never moves your Scout.',
  noShipPath: 'Shown in orbit and in free flight.',
  noPlannedPath: 'Shown while a free program is planned. The dashed part is the lap after it.',
  noPlanet: 'The scanner has not found the planet yet.',
  noPulse: 'The scanner waits for power. It shows what it found before.',
  pick: 'Click the planet to choose a place, or press S for the place in the middle.',
  camera: 'Drag or use the arrow keys to orbit. Drag with the middle button or hold Shift to pan. Use the wheel, a pinch, + or − to zoom. Double-click something to focus it, and press Home to return to your Scout.',
}

export const onlineText = {
  title: 'Play Salimon',
  notConfigured: 'This build has no game server, so nobody can play here.',
  account: 'Account',
  leave: 'Leave world',
  help: 'Help',
  leaveTitle: 'Leave the world?',
  leaveWarning: 'You are not logging out through your pod. Everything your character carries and wears stays behind where it stands, and anyone can take it. To log out safely, do it in your pod.',
  leaveWithoutPod: 'You have no pod. Your character dies for good if you leave.',
  leaveAfterOffer: 'You offered your pod to another traveler. If they took it, your character dies for good when you leave.',
  leaveRefused: 'You could not leave the world. Try again.',
  stay: 'Stay in the world',
  openDoor: 'Open door',
  closeDoor: 'Close door',
  openOtherDoor: 'Open the other door',
  closeOtherDoor: 'Close the other door',
  routeFailed: 'There is no way to walk there. Choose another destination.',
  edge: 'The landing zone ends here.',
  connecting: 'Entering the world…',
  connectingDetail: 'Waiting for the server.',
  returning: 'Returning to the world…',
  lost: 'Connection lost',
  unavailable: 'The server is unavailable',
  retrying: 'Trying again automatically.',
  grace: 'Trying again automatically. Your character stays in the world for 60 seconds. After that it leaves, and everything it carries and wears is dropped. Without a working pod it dies.',
  retry: 'Try now',
  newCharacter: 'Create your character',
  died: 'Your character has died',
  diedOutside: 'It was exposed to the conditions outside for too long. You start with a new character and a new Scout.',
  diedUnassigned: 'Another traveler ended its right to the pod that it slept in. You start with a new character and a new Scout.',
  diedInPod: 'Another traveler took the pod that it slept in. You start with a new character and a new Scout.',
  newCharacterDetail: 'You start with a new character and a new Scout.',
  create: 'Create character',
  createRefused: 'The character could not be created. Try again later.',
  playHere: 'Play here',
  enterAgain: 'Enter again',
  reload: 'Reload',
  ended: {
    anonymous: ['Signed out', 'Sign in again to return to your character.'],
    ineligible: ['Gameplay access is unavailable', 'Your account cannot enter the world right now.'],
    replaced: ['Playing somewhere else', 'Your character is now controlled from another window or device.'],
    incompatible: ['A new version is needed', 'This page no longer matches the server. Reload to continue.'],
    asleep: ['You logged out safely', 'Your character sleeps in its pod with everything it carries, and rests there.'],
    left: ['You left the world', 'Your character returns at its pod.'],
  },
} as const

/** Where the content of a notebook record comes from. */
export const provenance = {
  'known-physical-source': 'known physical source',
  'personally-observed-estimate': 'personal estimate',
  'user-note': 'pilot note',
} as const
