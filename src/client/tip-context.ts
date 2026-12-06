/** Owner-provided popup/visibility gate shared by the panel's hover surfaces. */
import { createContext } from 'react'

export const TipSuppressedContext = createContext(false)

/** Native full-screen descendants must keep their bubbles in the top layer. */
export const TipPortalContext = createContext(true)
