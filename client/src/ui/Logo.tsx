import './logo.css'

/** The approved logo. A window without the height for it gets the same three parts beside each other. */
export function Logo() {
  return <picture className="logo">
    <source media="(min-width: 761px) and (max-height: 899px)" srcSet="/branding/logo-wide.svg" width={1642} height={292} />
    <img src="/branding/logo.svg" alt="Salimon: Echoes of Absenat" width={1054} height={568} />
  </picture>
}
