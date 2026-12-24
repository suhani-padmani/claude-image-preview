// Blocky pictures for terminals where Claude Code doesn't draw real ones.
// macOS's sips writes a small BMP copy (plain, uncompressed pixels), this file reads
// it, and each terminal cell becomes an upper half block "▀": the top pixel is its
// text color and the bottom pixel its background.

export type Thumb = { width: number; height: number; rgb: Uint8Array }

// What transparent pixels are drawn over (the dark of most terminal themes).
const BACKDROP = 0x1e

/** Pixels of a BMP file as RGB; null for anything this reader doesn't handle. */
export function decodeBmp(bytes: Uint8Array): Thumb | null {
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const offset = view.getUint32(10, true)
  const header = view.getUint32(14, true)
  const width = view.getInt32(18, true)
  const rawHeight = view.getInt32(22, true)
  const bpp = view.getUint16(28, true)
  const compression = view.getUint32(30, true)
  const height = Math.abs(rawHeight)
  // Uncompressed (0) or with channel masks (3), 24 or 32 bits a pixel.
  if (width <= 0 || height === 0 || (bpp !== 24 && bpp !== 32) || (compression !== 0 && compression !== 3)) return null
  let masks = { r: 0xff0000, g: 0xff00, b: 0xff, a: bpp === 32 ? 0xff000000 : 0 }
  if (compression === 3 && header >= 56 && bytes.length >= 70) {
    masks = {
      r: view.getUint32(54, true),
      g: view.getUint32(58, true),
      b: view.getUint32(62, true),
      a: view.getUint32(66, true),
    }
  }
  const shiftOf = (mask: number) => (mask === 0 ? 0 : 31 - Math.clz32(mask & -mask))
  const channel = (pixel: number, mask: number) => (mask === 0 ? 255 : ((pixel & mask) >>> shiftOf(mask)) & 0xff)
  const stride = Math.ceil((width * bpp) / 32) * 4
  if (offset + stride * height > bytes.length) return null
  const rgb = new Uint8Array(width * height * 3)
  for (let y = 0; y < height; y++) {
    // A positive height stores the bottom row first.
    const row = rawHeight > 0 ? height - 1 - y : y
    for (let x = 0; x < width; x++) {
      const at = offset + row * stride + x * (bpp / 8)
      const pixel = bpp === 32 ? view.getUint32(at, true) : bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16)
      const alpha = bpp === 32 ? channel(pixel, masks.a) / 255 : 1
      const out = (y * width + x) * 3
      rgb[out] = Math.round(channel(pixel, masks.r) * alpha + BACKDROP * (1 - alpha))
      rgb[out + 1] = Math.round(channel(pixel, masks.g) * alpha + BACKDROP * (1 - alpha))
      rgb[out + 2] = Math.round(channel(pixel, masks.b) * alpha + BACKDROP * (1 - alpha))
    }
  }
  return { width, height, rgb }
}

/** The cells of a Raster that draws `thumb` in `columns` x `rows`, as base64. */
export function blockCells(thumb: Thumb, columns: number, rows: number): string {
  const pixelRows = rows * 2
  // The average color of the source pixels under one output pixel.
  const sample = (px: number, py: number): number => {
    const x0 = Math.floor((px * thumb.width) / columns)
    const x1 = Math.max(x0 + 1, Math.floor(((px + 1) * thumb.width) / columns))
    const y0 = Math.floor((py * thumb.height) / pixelRows)
    const y1 = Math.max(y0 + 1, Math.floor(((py + 1) * thumb.height) / pixelRows))
    let r = 0
    let g = 0
    let b = 0
    let n = 0
    for (let y = y0; y < y1 && y < thumb.height; y++) {
      for (let x = x0; x < x1 && x < thumb.width; x++, n++) {
        const at = (y * thumb.width + x) * 3
        r += thumb.rgb[at]!
        g += thumb.rgb[at + 1]!
        b += thumb.rgb[at + 2]!
      }
    }
    n = n || 1
    return (Math.round(r / n) << 16) | (Math.round(g / n) << 8) | Math.round(b / n)
  }
  const words = new Uint32Array(columns * rows * 3)
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const at = (row * columns + column) * 3
      words[at] = 0x2580 // ▀
      words[at + 1] = sample(column, row * 2)
      words[at + 2] = sample(column, row * 2 + 1)
    }
  }
  return toBase64(new Uint8Array(words.buffer))
}

function toBase64(bytes: Uint8Array): string {
  const native = bytes as Uint8Array & { toBase64?: () => string }
  if (typeof native.toBase64 === 'function') return native.toBase64()
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

type Env = Readonly<Record<string, string | undefined>>

/**
 * Whether Claude Code will draw an Image as a real picture. It decides that itself and
 * doesn't tell mods, so this follows the same signals: forced on, never in tmux or
 * screen or a background session, otherwise only in kitty and Ghostty (cmux included).
 * CLAUDE_IMAGE_PREVIEW_RENDERER=image or =blocks overrides the guess.
 */
export function drawsPictures(env: Env): boolean {
  const forced = env.CLAUDE_IMAGE_PREVIEW_RENDERER
  if (forced === 'image' || forced === 'blocks') return forced === 'image'
  if (env.CLAUDE_CODE_FORCE_TERMINAL_IMAGES) return true
  if (env.TMUX || env.STY || env.CLAUDE_CODE_SESSION_KIND === 'bg') return false
  return (
    Boolean(env.KITTY_WINDOW_ID || env.GHOSTTY_RESOURCES_DIR) ||
    /kitty|ghostty/i.test(env.TERM ?? '') ||
    /^ghostty$/i.test(env.TERM_PROGRAM ?? '')
  )
}
