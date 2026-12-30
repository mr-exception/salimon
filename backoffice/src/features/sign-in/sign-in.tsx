import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Paper from '@mui/material/Paper'
import Typography from '@mui/material/Typography'
import { useQueryClient } from '@tanstack/react-query'
import { QRCodeSVG } from 'qrcode.react'
import { useState } from 'react'
import { z } from 'zod'
import { startSession } from '@/entities/session'
import { useApi } from '@/shared/api'
import { Failure, Page } from '@/shared/ui'
import { StepForm } from './form'

type Step =
  | { at: 'password' }
  | { at: 'factor'; csrf: string; recovery: boolean }
  | { at: 'enroll' }
  | { at: 'authenticator'; csrf: string; name: string; secret: string; uri: string }
  | { at: 'recovery-codes'; codes: readonly string[] }
  | { at: 'opening' }

const csrf = z.object({ csrf: z.string() })
const enrollment = z.object({ csrf: z.string(), name: z.string(), secret: z.string(), uri: z.string().startsWith('otpauth://') })
const confirmed = z.object({ recoveryCodes: z.array(z.string()).min(1) })

const required = z.string().min(1, 'Fill this in')
const sixDigits = z.object({ code: z.string().transform(text => text.replaceAll(' ', '')).pipe(z.string().regex(/^\d{6}$/, 'Enter the 6 digits')) })
const passwordForm = z.object({ name: required, password: required })
const recoveryForm = z.object({ recoveryCode: required })
// Core counts in the same way, and also refuses passwords from known leaks.
const enrollForm = z.object({ code: z.string().trim().min(1, 'Fill this in'), password: z.string()
  .refine(text => [...text].length >= 15, 'Use at least 15 characters').refine(text => [...text].length <= 128, 'Use at most 128 characters'), again: z.string() })
  .refine(({ password, again }) => password === again, { path: ['again'], message: 'The two passwords are different' })

const titles: Record<Step['at'], string> = { password: 'Sign in', factor: 'Second step', enroll: 'Set up your access', authenticator: 'Connect your authenticator app',
  'recovery-codes': 'Save your recovery codes', opening: 'Sign in' }
const code = { name: 'code', label: 'Code from the app', autoComplete: 'one-time-code', help: '6 digits', numeric: true } as const

/** The way into the site for staff, and the first setup with a code from the operator of Core. Nobody can register here. */
export function SignIn({ ended }: { ended: boolean }) {
  const api = useApi(), queries = useQueryClient()
  const [step, setStep] = useState<Step>({ at: 'password' })
  const [failure, setFailure] = useState<unknown>()
  const restart = <Button onClick={() => setStep({ at: 'password' })}>Back to the start</Button>

  async function enter() {
    setFailure(undefined)
    setStep({ at: 'opening' })
    try { if (!await startSession(queries)) setStep({ at: 'password' }) } catch (error) { setFailure(error) }
  }

  function content() {
    switch (step.at) {
      case 'password': return <>
        {ended && <Alert severity="info" role="status">Your session has ended. Sign in again.</Alert>}
        <StepForm key="password" schema={passwordForm} button="Next" refused="Name or password is wrong." invalid="Name or password is wrong." fields={[
          { name: 'name', label: 'Staff name', autoComplete: 'username' }, { name: 'password', label: 'Password', type: 'password', autoComplete: 'current-password' },
        ]} onSend={async body => setStep({ at: 'factor', recovery: false, ...await api.post('auth/login', { body, schema: csrf }) })} />
        <Button onClick={() => setStep({ at: 'enroll' })}>I have an enrollment code</Button>
      </>
      case 'factor': {
        const send = async (body: object) => { await api.post('auth/mfa', { body, csrf: step.csrf, schema: csrf }); await enter() }
        const refused = 'This code was not accepted. Each code works once, and this step ends after 5 minutes.'
        return <>
          {step.recovery
            ? <StepForm key="recovery" schema={recoveryForm} button="Sign in" refused={refused} onSend={send}
                fields={[{ name: 'recoveryCode', label: 'Recovery code', autoComplete: 'off', help: 'Each one works once' }]} />
            : <StepForm key="code" schema={sixDigits} button="Sign in" refused={refused} onSend={send} fields={[code]} />}
          <Button onClick={() => setStep({ ...step, recovery: !step.recovery })}>{step.recovery ? 'Use the authenticator app' : 'Use a recovery code'}</Button>
          {restart}
        </>
      }
      case 'enroll': return <>
        <Typography>Whoever runs Core gives you a code. It works once, for 30 minutes.</Typography>
        <StepForm schema={enrollForm} button="Next" refused="This enrollment code is not valid. Ask for a new one." invalid="Core did not accept this password. It may be known from a leak. Choose another one."
          fields={[{ name: 'code', label: 'Enrollment code', autoComplete: 'off' },
            { name: 'password', label: 'New password', type: 'password', autoComplete: 'new-password', help: 'At least 15 characters' },
            { name: 'again', label: 'New password again', type: 'password', autoComplete: 'new-password' }]}
          onSend={async ({ code, password }) => setStep({ at: 'authenticator', ...await api.post('auth/enroll', { body: { code, password }, schema: enrollment }) })} />
        {restart}
      </>
      case 'authenticator': return <>
        <Typography>Scan this with an authenticator app, then enter the code that it shows for <strong>{step.name}</strong>.</Typography>
        {/* Always dark on white, because not every camera reads the reverse. */}
        <Box sx={{ justifySelf: 'center', bgcolor: 'common.white', p: 1, lineHeight: 0 }}><QRCodeSVG value={step.uri} size={200} marginSize={2} title="Setup code for the authenticator app" /></Box>
        <Typography variant="body2">Or enter this key: <Box component="code" sx={{ overflowWrap: 'anywhere', userSelect: 'all' }}>{step.secret.match(/.{1,4}/g)?.join(' ')}</Box></Typography>
        <StepForm schema={sixDigits} button="Finish" refused="This code was not accepted. Wait for the next one, or start again if the enrollment code is older than 30 minutes." fields={[code]}
          onSend={async body => {
            const { recoveryCodes } = await api.post('auth/enroll/confirm', { body, csrf: step.csrf, schema: confirmed })
            setStep({ at: 'recovery-codes', codes: recoveryCodes })
          }} />
        {restart}
      </>
      case 'recovery-codes': return <>
        <Typography>Each of these codes replaces the app for one sign-in. They are shown only now. Keep them apart from your password.</Typography>
        <Box component="ul" aria-label="Recovery codes" sx={{ m: 0, p: 2, listStyle: 'none', bgcolor: 'action.hover', borderRadius: 1, fontFamily: 'monospace',
          display: 'grid', gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' }, gap: 1 }}>
          {step.codes.map(one => <li key={one}>{one}</li>)}
        </Box>
        <Button variant="contained" size="large" onClick={() => void enter()}>I have saved them</Button>
      </>
      case 'opening': return failure === undefined ? null : <Failure error={failure} onRetry={() => void enter()} />
    }
  }

  return (
    <Box component="main" sx={{ minHeight: '100vh', display: 'grid', placeItems: { sm: 'center' }, p: { xs: 2, sm: 3 } }}>
      <Paper variant="outlined" sx={{ width: '100%', maxWidth: 480, p: { xs: 2, sm: 4 } }}>
        <Typography color="textSecondary" sx={{ mb: 1 }}>Salimon Backoffice</Typography>
        <Page title={titles[step.at]} focus={step.at === 'recovery-codes' || step.at === 'opening'}><Box sx={{ display: 'grid', gap: 2 }}>{content()}</Box></Page>
      </Paper>
    </Box>
  )
}
