import { expect, type Page, type TestInfo } from '@playwright/test'

// Mirror the post-master output into a recording stream while leaving the
// production speaker connection and the world clock intact.
export async function installAtmosphereRecording(page: Page) {
  await page.addInitScript(() => {
    const connect = AudioNode.prototype.connect
    let recorder: MediaRecorder | undefined
    let chunks: Blob[] = []
    AudioNode.prototype.connect = function (...args: unknown[]) {
      const result = Reflect.apply(connect, this, args)
      if (!recorder && this.context instanceof AudioContext && args[0] === this.context.destination) {
        const stream = this.context.createMediaStreamDestination()
        Reflect.apply(connect, this, [stream])
        recorder = new MediaRecorder(stream.stream, { mimeType: 'audio/webm;codecs=opus' })
        recorder.addEventListener('dataavailable', event => chunks.push(event.data))
        recorder.start()
      }
      return result
    }
    Reflect.set(window, 'finishAtmosphereRecording', async () => {
      if (!recorder || recorder.state !== 'recording') return null
      await new Promise<void>(resolve => {
        recorder!.addEventListener('stop', () => resolve(), { once: true })
        recorder!.stop()
      })
      return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()))
    })
  })
}

export async function captureAtmosphereScene(page: Page, info: TestInfo, name: string) {
  await info.attach(`${name}.png`, {
    body: await page.screenshot({ animations: 'disabled', timeout: 25_000 }),
    contentType: 'image/png',
  })
}

export async function saveAtmosphereRecording(page: Page, info: TestInfo, name: string) {
  const recording = await page.evaluate(async () => {
    const finish = Reflect.get(window, 'finishAtmosphereRecording') as () => Promise<number[] | null>
    return finish()
  })
  expect(recording?.length ?? 0, 'Chromium produced a post-master audio recording').toBeGreaterThan(500)
  await info.attach(`${name}.webm`, { body: Buffer.from(recording!), contentType: 'audio/webm' })
}
