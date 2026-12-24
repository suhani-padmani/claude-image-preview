export type Zoomable = { n: number; path: string; width: number; height: number }

declare module 'claude-code' {
  interface PluginState {
    'image-preview': { images: Zoomable[]; open: string | null; live: string[]; made: Record<string, string[]> }
  }
}
