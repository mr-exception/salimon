// Commercial AWS regions approved for Salimon mail deployments.
export const defaultMailRegion = 'eu-central-1'
export type MailRegion = typeof defaultMailRegion | 'us-east-1'

export function resolveMailRegion(value = defaultMailRegion): MailRegion {
  if (value !== defaultMailRegion && value !== 'us-east-1') throw new Error('Invalid AWS mail region')
  return value
}
