import { atom, read, update } from 'claude-code'
import type { Elements, EngineInterface, Register } from 'claude-code'

import type { Zoomable } from '../types'
import { blockCells, decodeBmp, drawsPictures } from './blocks'
import type { Thumb } from './blocks'

// Shows pictures as thumbnails you can click to enlarge in place:
// - images pasted into the prompt (gone once the prompt is sent)
// - image files Claude opens (Read), creates or changes (Write, Edit), or makes with a
//   command (a screenshot, a chart), only while that turn is running

const POLL_MS = 250
// A terminal cell is about twice as tall as it is wide.
const CELL_ASPECT = 2
const SMALL_ROWS = 6
const SMALL_COLUMNS = 32
const IMAGE_FILE = /\.(png|jpe?g|gif|webp|heic|tiff?|bmp|svg|pdf)$/i
// Not pictures themselves: macOS Quick Look draws a snapshot (a PDF's first page).
const SNAPSHOT_FILE = /\.(svg|pdf)$/i

const images = atom({ plugin: 'image-preview', key: 'images' } as const, [] as Zoomable[])
// The id of the one enlarged picture, e.g. "prompt-3", "sent-3", "read-<call>-0".
const open = atom({ plugin: 'image-preview', key: 'open' } as const, null as string | null)
// Read calls of the turn that is running now. Their pictures show only until the turn ends.
const live = atom({ plugin: 'image-preview', key: 'live' } as const, [] as string[])
// Image files each shell command of the running turn created, by tool call id.
const made = atom({ plugin: 'image-preview', key: 'made' } as const, {} as Record<string, string[]>)
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit'])
// Image-like paths in a command or its output: ./shot.png, ~/Desktop/a.jpg, /tmp/x.pdf
const PATH_IN_TEXT = /(?:^|[\s'"=(:])((?:~|\.{1,2})?\/?[\w@%+.,\/-]*\.(?:png|jpe?g|gif|webp|heic|tiff?|bmp|svg|pdf))(?=$|[\s'")\],;:])/gim

type Picture = { path: string; width: number; height: number }

// The session's temp folder, remembered per session id (a /clear or resume starts a new one).
let sessionFolder: { id: string; path: string } | undefined
let isWatching = false
// Whether this terminal shows real pictures; otherwise pictures are drawn in blocks.
let realPictures: boolean | undefined
const thumbs = new Map<string, Thumb | null>()
// Most cells a blocky picture uses, to keep each drawing small.
const MAX_BLOCK_CELLS = 5000
let lastKey = ''
let isChecking = false
const pictures = new Map<string, Picture | null>()
// Files this mod wrote (PNG copies of other formats), removed when the session ends.
const madeFiles = new Set<string>()

// ---------- finding files ----------

// Claude Code keeps this session's temp files in <tmp>/claude-<uid>/<project>/<session>/.
async function findSessionFolder($: EngineInterface): Promise<string | undefined> {
  const sessionId = await $.session.id()
  if (sessionFolder?.id === sessionId) return sessionFolder.path
  const base = ((await $.env.get('CLAUDE_CODE_TMPDIR')) ?? '/tmp').replace(/\/+$/, '')
  const uid = (await $.process.run(['id', '-u'])).stdout.trim()
  const root = `${base}/claude-${uid}`
  for (const entry of await $.fs.list(root).catch(() => [])) {
    const candidate = `${root}/${entry.name}/${sessionId}`
    if (entry.kind === 'dir' && (await $.fs.exists(candidate))) {
      sessionFolder = { id: sessionId, path: candidate }
      return candidate
    }
  }
  return undefined
}

function pngSize(base64: string): { width: number; height: number } | null {
  const head = Uint8Array.from(atob(base64.slice(0, 32)), c => c.charCodeAt(0))
  if (head.length < 24 || head[1] !== 0x50 || head[2] !== 0x4e || head[3] !== 0x47) return null
  const view = new DataView(head.buffer)
  return { width: view.getUint32(16), height: view.getUint32(20) }
}

function shortHash(text: string): string {
  let h = 0
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

// Quick Look writes <dir>/<file name>.png; the snapshot gets its own folder so two
// files with one name can't collide. The folder is removed when the session ends.
async function snapshot($: EngineInterface, source: string, folder: string, cacheName: string): Promise<string | undefined> {
  const dir = `${folder}/image-preview-${cacheName}`
  await $.process.run(['mkdir', '-p', dir]).catch(() => undefined)
  madeFiles.add(dir)
  const { exitCode } = await $.process
    .run(['qlmanage', '-t', '-s', '1200', '-o', dir, source])
    .catch(() => ({ exitCode: 1 }))
  const out = `${dir}/${source.split('/').pop()}.png`
  return exitCode === 0 && (await $.fs.exists(out)) ? out : undefined
}

// The terminal draws PNG only, so other formats are converted once with sips (macOS).
async function asPicture($: EngineInterface, source: string, cacheName: string, cacheKey = source): Promise<Picture | null> {
  if (pictures.has(cacheKey)) return pictures.get(cacheKey)!
  let path: string | undefined = source
  if (!/\.png$/i.test(source)) {
    const folder = await findSessionFolder($)
    path = undefined
    if (folder) {
      const out = `${folder}/image-preview-${cacheName}.png`
      if (await $.fs.exists(out)) path = out
      else if (SNAPSHOT_FILE.test(source)) {
        path = await snapshot($, source, folder, cacheName)
      } else {
        const { exitCode } = await $.process
          .run(['sips', '-s', 'format', 'png', source, '--out', out])
          .catch(() => ({ exitCode: 1 }))
        if (exitCode === 0) {
          path = out
          madeFiles.add(out)
        }
      }
    }
  }
  const bytes = path ? await $.fs.read(path, { as: 'bytes' }).then(r => r.base64, () => undefined) : undefined
  const size = bytes ? pngSize(bytes) : null
  // A file that's still being written gives no size yet: don't remember the miss.
  if (!path || !size) return null
  const picture = { path, ...size }
  pictures.set(cacheKey, picture)
  return picture
}

// A pasted image is cached as <session>/images/<n>.<ext>.
async function pastedPicture($: EngineInterface, n: number): Promise<Picture | null> {
  const folder = await findSessionFolder($)
  if (!folder) return null
  const files = await $.fs.list(`${folder}/images`).catch(() => [])
  const file = files.find(f => f.kind === 'file' && f.name.startsWith(`${n}.`))
  return file ? asPicture($, `${folder}/images/${file.name}`, `paste-${n}`) : null
}

function imageNumbers(text: string): number[] {
  const seen = new Set<number>()
  for (const m of text.matchAll(/\[Image #(\d+)\]/g)) seen.add(Number(m[1]))
  return [...seen]
}

// The image file a Read, Write or Edit call works on, if it is one.
function fileImagePath(tool: string, input: unknown): string | undefined {
  const path = (input as { file_path?: unknown } | null)?.file_path
  return FILE_TOOLS.has(tool) && typeof path === 'string' && IMAGE_FILE.test(path) ? path : undefined
}

// Image files a shell command created: paths named in the command or its output
// that exist and changed after the command started. A path without a folder is
// looked for in the session's folder and in each folder the command cd's into.
async function createdImages($: EngineInterface, command: string, output: string, since: number): Promise<string[]> {
  const home = (await $.env.get('HOME')) ?? ''
  const expand = (p: string) => (p.startsWith('~') ? home + p.slice(1) : p)
  const cwd = await $.session.cwd()
  const bases = [cwd]
  for (const m of command.matchAll(/(?:^|[;&|]\s*)cd\s+(['"]?)([^'"\s;&|]+)\1/g)) {
    const dir = expand(m[2]!)
    bases.unshift(dir.startsWith('/') ? dir : `${cwd}/${dir}`)
  }
  const found: string[] = []
  for (const m of `${command}\n${output}`.matchAll(PATH_IN_TEXT)) {
    const raw = expand(m[1]!)
    const candidates = raw.startsWith('/') ? [raw] : bases.map(b => `${b}/${raw.replace(/^\.\//, '')}`)
    for (const path of candidates) {
      if (found.includes(path)) break
      const stat = await $.fs.stat(path).catch(() => undefined)
      if (stat?.kind === 'file' && stat.mtimeMs >= since - 1000) {
        found.push(path)
        break
      }
    }
    if (found.length === 4) break
  }
  return found
}

// ---------- the prompt poll ----------

async function check($: EngineInterface) {
  if (isChecking) return
  isChecking = true
  try {
    const numbers = imageNumbers((await $.prompt.read()).text)
    const key = numbers.join(',')
    if (key === lastKey) return
    const list: Zoomable[] = []
    for (const n of numbers) {
      const p = await pastedPicture($, n)
      if (p) list.push({ n, ...p })
    }
    // Look again next poll while a pasted file is still being written.
    lastKey = list.length === numbers.length ? key : ''
    await update($, images, () => list)
  } finally {
    isChecking = false
  }
}

// ---------- blocky pictures ----------

async function canDrawPictures($: EngineInterface): Promise<boolean> {
  if (realPictures === undefined) {
    const env = {
      TERM: await $.env.get('TERM'),
      TERM_PROGRAM: await $.env.get('TERM_PROGRAM'),
      TMUX: await $.env.get('TMUX'),
      STY: await $.env.get('STY'),
      KITTY_WINDOW_ID: await $.env.get('KITTY_WINDOW_ID'),
      GHOSTTY_RESOURCES_DIR: await $.env.get('GHOSTTY_RESOURCES_DIR'),
      CLAUDE_CODE_FORCE_TERMINAL_IMAGES: await $.env.get('CLAUDE_CODE_FORCE_TERMINAL_IMAGES'),
      CLAUDE_CODE_SESSION_KIND: await $.env.get('CLAUDE_CODE_SESSION_KIND'),
      CLAUDE_IMAGE_PREVIEW_RENDERER: await $.env.get('CLAUDE_IMAGE_PREVIEW_RENDERER'),
    }
    realPictures = drawsPictures(env)
  }
  return realPictures
}

// A small BMP copy made with sips, read into pixels, then deleted straight away.
async function thumbFor($: EngineInterface, p: Picture): Promise<Thumb | null> {
  if (thumbs.has(p.path)) return thumbs.get(p.path)!
  const folder = await findSessionFolder($)
  if (!folder) return null
  const out = `${folder}/image-preview-blocks-${shortHash(p.path)}.bmp`
  const { exitCode } = await $.process
    .run(['sips', '-s', 'format', 'bmp', '-Z', '320', p.path, '--out', out])
    .catch(() => ({ exitCode: 1 }))
  let thumb: Thumb | null = null
  if (exitCode === 0) {
    const base64 = await $.fs.read(out, { as: 'bytes' }).then(r => r.base64, () => undefined)
    if (base64) thumb = decodeBmp(Uint8Array.from(atob(base64), c => c.charCodeAt(0)))
  }
  await $.process.run(['rm', '-f', out]).catch(() => undefined)
  thumbs.set(p.path, thumb)
  return thumb
}

// Adds the blocky copy to each tile when this terminal can't show real pictures.
async function withThumbs<T extends { picture: Picture; thumb?: Thumb | null }>($: EngineInterface, items: T[]): Promise<T[]> {
  if (await canDrawPictures($)) return items
  for (const item of items) item.thumb = await thumbFor($, item.picture)
  return items
}

// Watches the prompt for pasted images. Started once per load, from whichever comes first.
function startWatching($: EngineInterface) {
  if (isWatching) return
  isWatching = true
  $.clock.every(POLL_MS, () => check($))
}

// ---------- drawing ----------

// The biggest box of cells that fits the room and keeps the picture's shape.
function fit(p: Picture, columns: number, rows: number) {
  let r = Math.max(1, rows)
  let c = Math.round((r * CELL_ASPECT * p.width) / p.height)
  if (c > columns) {
    c = columns
    r = Math.max(1, Math.round((columns * p.height) / (CELL_ASPECT * p.width)))
  }
  return { columns: Math.max(4, c), rows: r }
}

type Ui = Pick<Elements['terminal'], 'Box' | 'Client' | 'Image' | 'Raster' | 'Text'>
type TileArgs = {
  id: string
  picture: Picture
  caption: string
  isBig: boolean
  room: { columns: number; rows: number }
  // Present when the picture is drawn in blocks instead.
  thumb?: Thumb | null
}

// One picture with an invisible click layer over it. Small: framed, with a caption.
// Big: no frame or caption, so the picture gets all the room.
function tile(ui: Ui, a: TileArgs) {
  const { Box, Client, Image, Raster, Text } = ui
  let box = a.isBig
    ? fit(a.picture, a.room.columns, a.room.rows)
    : fit(a.picture, SMALL_COLUMNS, Math.min(SMALL_ROWS, Math.max(1, a.room.rows - 3)))
  if (a.thumb && box.columns * box.rows > MAX_BLOCK_CELLS) {
    const scale = Math.sqrt(MAX_BLOCK_CELLS / (box.columns * box.rows))
    box = { columns: Math.max(4, Math.floor(box.columns * scale)), rows: Math.max(1, Math.floor(box.rows * scale)) }
  }
  return (
    <Box
      key={`tile-${a.id}`}
      flexDirection="column"
      alignItems="center"
      {...(a.isBig ? {} : { borderStyle: 'round' as const, borderDimColor: true })}
    >
      <Box flexDirection="column">
        {a.thumb ? (
          <Raster
            key={`${a.isBig ? 'big' : 'small'}-blocks-${a.id}`}
            columns={box.columns}
            rows={box.rows}
            cells={blockCells(a.thumb, box.columns, box.rows)}
          />
        ) : (
          <Image
            key={`${a.isBig ? 'big' : 'small'}-${a.id}`}
            source={{ file: a.picture.path, format: 'png' }}
            columns={box.columns}
            rows={box.rows}
            alt={`[${a.caption}]`}
          />
        )}
        <Box position="absolute" top={0} left={0} width={box.columns} height={box.rows}>
          <Client key={`click-${a.id}`} module="./click.tsx" props={{ id: a.id }} width={box.columns} height={box.rows} />
        </Box>
      </Box>
      {!a.isBig && <Text dimColor wrap="truncate">{a.caption}</Text>}
    </Box>
  )
}

// A row of tiles; while one of them is enlarged, it is drawn alone.
function tileRow(ui: Ui, items: Omit<TileArgs, 'isBig'>[], openId: string | null) {
  const { Box } = ui
  const big = items.find(i => i.id === openId)
  const shown = big ? [big] : items
  return (
    <Box flexDirection="row" columnGap={1} flexWrap="wrap">
      {shown.map(i => tile(ui, { ...i, isBig: i === big }))}
    </Box>
  )
}

type Call = { id: string; tool: string; input: unknown; isDone: boolean }

// Thumbnails for the image files the running turn's calls opened, wrote or made.
async function previewTiles($: EngineInterface, calls: Call[], viewport?: { columns: number; rows: number }) {
  const room = { columns: (viewport?.columns ?? 100) - 4, rows: Math.max(8, (viewport?.rows ?? 40) - 10) }
  const items: Omit<TileArgs, 'isBig'>[] = []
  const running = await read($, live)
  const byCommand = await read($, made)
  for (const call of calls) {
    if (!call.isDone || !running.includes(call.id)) continue
    const file = fileImagePath(call.tool, call.input)
    const paths = file ? [file] : (byCommand[call.id] ?? [])
    for (const path of paths) {
      // Keyed by call too: a file Claude edits again is a new picture.
      const key = `${call.id}|${path}`
      const p = await asPicture($, path, `file-${shortHash(key)}`, key)
      if (p) items.push({ id: `file-${shortHash(key)}`, picture: p, caption: `${path.split('/').pop()}`, room })
    }
  }
  return withThumbs($, items)
}

function mayHavePreview(call: { tool: string; input: unknown }): boolean {
  return call.tool === 'Bash' || fileImagePath(call.tool, call.input) !== undefined
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    realPictures = undefined
    startWatching($)
    await $.command.register({
      name: 'image-preview',
      description: 'Show what image-preview sees: terminal mode, image folder and pasted images',
    })
    return next(e)
  })

  // A fallback start, in case the mod joined a session in a way that skipped session.start.
  on('prompt.submit', async ($, e, next) => {
    startWatching($)
    return next(e)
  })

  on('command.run', { command: 'image-preview' }, async $ => {
    startWatching($)
    const folder = await findSessionFolder($)
    const pasted = folder ? (await $.fs.list(`${folder}/images`).catch(() => [])).filter(f => f.kind === 'file') : []
    const lines = [
      `pictures: ${(await canDrawPictures($)) ? 'real (this terminal draws them)' : 'blocks (this terminal does not draw pictures)'}`,
      `TERM_PROGRAM=${(await $.env.get('TERM_PROGRAM')) ?? '-'}  TMUX=${(await $.env.get('TMUX')) ? 'yes' : 'no'}`,
      `image folder: ${folder ?? 'not found yet (paste an image first)'}`,
      `pasted images this session: ${pasted.length}`,
      `images in the prompt now: ${(await read($, images)).map(i => '#' + i.n).join(' ') || 'none'}`,
      `watching the prompt: ${isWatching ? 'yes' : 'no'}`,
    ]
    return { text: lines.join('\n') }
  })

  // Leave nothing behind: remove the PNG copies this mod made.
  on('session.end', async ($, e, next) => {
    if (madeFiles.size > 0) await $.process.run(['rm', '-rf', ...madeFiles]).catch(() => undefined)
    madeFiles.clear()
    return next(e)
  })

  // Remember the calls of the running turn; for a shell command, look for the image
  // files it created once it has run.
  on('tool.call', async ($, e, next) => {
    await update($, live, ids => [...ids, e.tool_use_id].slice(-100))
    if (e.tool !== 'Bash') return next(e)
    const started = await $.clock.now()
    const ran = await next(e)
    const command = String((e as { command?: unknown }).command ?? '')
    const stdout = ran.result ? String((ran.result as { stdout?: unknown }).stdout ?? '') : ''
    const paths = await createdImages($, command, stdout, started).catch(() => [])
    if (paths.length > 0) await update($, made, m => ({ ...m, [e.tool_use_id]: paths }))
    return ran
  })

  // ...and hide their pictures once the turn is over.
  on('turn.complete', async ($, e, next) => {
    await update($, live, () => [])
    await update($, made, () => ({}))
    await update($, open, id => (id?.startsWith('file-') ? null : id))
    return next(e)
  })

  // A click on any picture arrives from its click layer: enlarge it, or shrink it back.
  on('ui.message', async ($, e, next) => {
    const id = (e.data as { id?: unknown } | null)?.id
    if (typeof id === 'string') await update($, open, now => (now === id ? null : id))
    return next(e)
  })

  // This mod draws the pasted thumbnails itself, so image-view's row would repeat them.
  on('ui.render', { component: 'AbovePromptList' }, async ($, e, next) => {
    if (!e.props.rows.some(r => r.plugin === 'image-preview')) return next(e)
    return next({ ...e, props: { ...e.props, rows: e.props.rows.filter(r => r.plugin !== 'image-view') } })
  })

  // 1. Pasted images above the prompt.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal' || e.props.hasSurvey) return next(e)
    const list = await read($, images)
    if (list.length === 0) return next(e)
    const ui = $.ui.resolve(e)
    const room = { columns: e.props.bodyColumns, rows: e.props.maxRows }
    const items = await withThumbs(
      $,
      list.map(i => ({ id: `prompt-${i.n}`, picture: i as Picture, caption: `#${i.n}`, room }) as Omit<TileArgs, 'isBig'>),
    )
    return tileRow(ui, items, await read($, open))
  })

  // 2. Image files from Claude's work, shown under the tool's row...
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const row = await next(e)
    if (e.surface !== 'terminal' || !mayHavePreview(e.props)) return row
    const items = await previewTiles(
      $,
      [{ id: e.props.tool_use_id, tool: e.props.tool, input: e.props.input, isDone: !e.props.isRunning && !e.props.isErrored }],
      e.viewport,
    )
    if (items.length === 0) return row
    const ui = $.ui.resolve(e)
    const { Box } = ui
    return (
      <Box flexDirection="column">
        {row}
        {tileRow(ui, items, await read($, open))}
      </Box>
    )
  })

  // ...and under a folded group line such as "Read 1 file, ran 1 shell command".
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const row = await next(e)
    if (e.surface !== 'terminal' || !e.props.calls.some(mayHavePreview)) return row
    const items = await previewTiles(
      $,
      e.props.calls.map((c, i) => ({
        id: c.tool_use_id ?? `${i}`,
        tool: c.tool,
        input: c.input,
        isDone: !c.isRunning && !c.isErrored,
      })),
      e.viewport,
    )
    if (items.length === 0) return row
    const ui = $.ui.resolve(e)
    const { Box } = ui
    return (
      <Box flexDirection="column">
        {row}
        {tileRow(ui, items, await read($, open))}
      </Box>
    )
  })
}
