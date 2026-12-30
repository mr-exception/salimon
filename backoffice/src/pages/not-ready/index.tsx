import Typography from '@mui/material/Typography'
import { Page } from '@/shared/ui'

/** Stands where a later issue puts the real page. It says so and shows no example values. */
export default function NotReadyPage({ title }: { title: string }) {
  return <Page title={title}><Typography color="textSecondary">This page is not built yet.</Typography></Page>
}
