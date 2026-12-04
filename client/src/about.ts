import { version } from '../package.json'
import './ui/tokens.css'
import './ui/primitives.css'
import './about.css'

const buildVersion = document.querySelector('[data-build-version]')
if (buildVersion) buildVersion.textContent = 'Browser build ' + version
