import Chip from '@mui/material/Chip'

export const podStatuses = ['functional', 'disabled', 'destroyed'] as const
export const podStatusNames = { functional: 'Functional', disabled: 'Disabled', destroyed: 'Destroyed' } as const
const colors = { functional: 'success', disabled: 'warning', destroyed: 'default' } as const

export function PodStatus({ status }: { status: (typeof podStatuses)[number] }) {
  return <Chip component="span" size="small" variant="outlined" label={podStatusNames[status]} color={colors[status]} />
}
