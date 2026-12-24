import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

// A generated 16x4 BMP (32-bit, top-down, with channel masks, as sips writes them):
// a left-to-right gradient, so nothing private travels with the tests.
function gradientBmp(width = 16, height = 4): string {
  const offset = 138
  const bytes = new Uint8Array(offset + width * height * 4)
  const view = new DataView(bytes.buffer)
  bytes[0] = 0x42
  bytes[1] = 0x4d
  view.setUint32(2, bytes.length, true)
  view.setUint32(10, offset, true)
  view.setUint32(14, 124, true)
  view.setInt32(18, width, true)
  view.setInt32(22, -height, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 32, true)
  view.setUint32(30, 3, true)
  view.setUint32(54, 0xff0000, true)
  view.setUint32(58, 0xff00, true)
  view.setUint32(62, 0xff, true)
  view.setUint32(66, 0xff000000, true)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) view.setUint32(offset + (y * width + x) * 4, 0xff000000 | ((x * 16) << 16) | 0x4080, true)
  return btoa(String.fromCharCode(...bytes))
}
const BMP = gradientBmp()
// A PNG header (1418x158) is all the mod reads of a pasted image to size it.
const PNG_HEAD = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x05, 0x8a, 0, 0, 0, 0x9e))

const BAND = {
  plugin: 'image-preview',
  component: 'AbovePrompt',
  requestId: 'band',
  surface: 'terminal',
  props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 12, bodyColumns: 100, scroll: { offset: 0, bodyRows: 12 }, view: {} },
} as const

function engine(on: On, env: Record<string, string>, open: string | null = null) {
  mock.env(on, env)
  const stored: Record<string, unknown> = {
    images: [{ n: 7, path: '/tmp/claude-1/p/s/images/7.png', width: 1418, height: 158 }],
    open,
    live: [],
    made: {},
  }
  on('state.get', (_, e) => ({ value: { value: stored[e.key as string] ?? null, version: 1 } }))
  on('session.id', () => ({ value: 's' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: '1\n', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('fs.list', () => ({ value: [{ name: 'p', kind: 'dir', size: 0, mtimeMs: 0, isLink: false }] }))
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_, e) => ({ value: { base64: String(e.path).endsWith('.bmp') ? BMP : PNG_HEAD } }))
}

test('Ghostty and cmux get the real picture, exactly as before', async ($, on) => {
  engine(on, { TERM_PROGRAM: 'ghostty' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Image' })).toBeTruthy()
  expect(await ui.find({ type: 'Raster' })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /#7/ }))?.text).toBe('#7')
  await ui.unmount()
})

test('a terminal without pictures gets a blocky one', async ($, on) => {
  engine(on, { TERM_PROGRAM: 'iTerm.app' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Raster' })).toBeTruthy()
  expect(await ui.find({ type: 'Image' })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /#7/ }))?.text).toBe('#7')
  await ui.unmount()
})

test('inside tmux, even in Ghostty, it falls back to blocks', async ($, on) => {
  engine(on, { TERM_PROGRAM: 'ghostty', TMUX: '/tmp/tmux-501/default,1,0' })
  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Raster' })).toBeTruthy()
  await ui.unmount()
})

test('an enlarged blocky picture fills the band, within the size limit, with no caption', async ($, on) => {
  engine(on, { TERM_PROGRAM: 'iTerm.app' }, 'prompt-7')
  const ui = await $.ui.mount(BAND)
  const raster = (await ui.find({ type: 'Raster' })) as { props?: { columns: number; rows: number } } | undefined
  expect(raster).toBeTruthy()
  const { columns, rows } = raster!.props!
  expect(columns).toBeGreaterThan(32)
  expect(columns * rows).toBeLessThanOrEqual(5000)
  expect(await ui.find({ type: 'Text', text: /#7/ })).toBeFalsy()
  await ui.unmount()
})
