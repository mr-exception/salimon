import { useId, type ReactNode, type Ref } from 'react'
import type { usePlayerPreferences } from '../PlayerSettings.tsx'
import type { useWorldGraphics } from '../rendering/WorldGraphicsSettings.tsx'
import '../ui/primitives.tsx'
import { menuBackgrounds, type MenuBackground } from './backgrounds.ts'
import './menu.css'

/** One full page of the online menu: an approved picture, the wordmark and the content on its dark side. */
export function MenuLayout({ background, graphics, player, children }: {
  /** Left out while the page does not know yet which screen it will show, so that it loads no picture for nothing. */
  background: MenuBackground | undefined
  graphics: Pick<ReturnType<typeof useWorldGraphics>, 'preferences'>
  player: Pick<ReturnType<typeof usePlayerPreferences>, 'preferences' | 'reducedMotion'>
  children: ReactNode
}) {
  const { image, position } = background ? menuBackgrounds[background] : {}
  return <main className="expedition-ui menu-page" data-menu-background={background} data-ui-scale={player.preferences.uiScale}
    data-interface-motion={player.reducedMotion ? 'off' : graphics.preferences.interfaceMotion}>
    <div className="menu-page__picture" aria-hidden="true" style={image && { backgroundImage: `url("${image}")`, backgroundPosition: position }} />
    <div className="menu-page__content">
      <h1><img src="/branding/wordmark.svg" alt="Salimon" width={510} height={120} /></h1>
      {children}
    </div>
  </main>
}

/** A framed part of a menu page. Its heading names it, and can take the focus when the page changes. */
export function MenuSection({ title, eyebrow, headingRef, headingClass, className = '', children }: {
  title: string
  eyebrow?: string
  headingRef?: Ref<HTMLHeadingElement>
  headingClass?: string
  className?: string
  children: ReactNode
}) {
  const id = useId()
  return <section className={`ui-panel menu-section ${className}`} aria-labelledby={id}>
    {eyebrow && <p className="ui-eyebrow">{eyebrow}</p>}
    <h2 id={id} className={headingClass} ref={headingRef} tabIndex={-1}>{title}</h2>
    {children}
  </section>
}

/** The entries of a menu page, one below the other. `row` puts minor ones side by side. */
export function MenuNav({ label, row = false, children }: { label: string; row?: boolean; children: ReactNode }) {
  return <nav className={row ? 'menu-nav menu-nav--row' : 'menu-nav'} aria-label={label}>{children}</nav>
}
