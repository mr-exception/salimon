import { createContext, useContext } from 'react'
import type { ApiClient } from './client'

export const ApiContext = createContext<ApiClient | null>(null)

/** Core's admin API, as the application or a test provides it. */
export function useApi() {
  const api = useContext(ApiContext)
  if (!api) throw Error('The API client is missing')
  return api
}
