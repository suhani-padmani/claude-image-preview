# image-preview

See pictures right in Claude Code, and click any of them to enlarge it in place.

## Install

Inside Claude Code, run:

```
/plugin marketplace add suhani-padmani/claude-image-preview
/plugin install image-preview
/reload-plugins
```

Or from a terminal:

```
claude plugin install image-preview --marketplace suhani-padmani/claude-image-preview
```

## What it shows

- **Pasted images:** thumbnails above the prompt while you write. They go away when you send.
- **Images from Claude's work:** while Claude is working, a preview appears under the tool line when Claude opens, creates or edits an image file, or runs a command that saves one (a screenshot, a chart). Previews go away when Claude finishes.

Click a picture to make it bigger. Click it again to shrink it back.

Supported files: PNG, JPG, WebP, GIF (first frame), HEIC, TIFF, BMP, SVG and PDF (first page).

## Good to know

- It only changes what you see. Claude receives your images exactly as it would without the mod, so token usage is the same.
- Copies it makes to draw a picture (for example a PDF page) are deleted when the session ends.
- If you also have the image-view mod, image-preview hides its row so pictures don't show twice.

## If pictures don't appear

Run `/image-preview` in Claude Code. It shows whether your terminal draws real pictures, where the mod looks for pasted images, and what it currently sees.

## Settings

Set `CLAUDE_IMAGE_PREVIEW_RENDERER` to `image` or `blocks` (in the `env` block of `~/.claude/settings.json`) to choose the picture style yourself instead of letting the mod decide.

## Requirements

- Any terminal. Ghostty, kitty and cmux show real pictures. Other terminals, and any terminal inside tmux, show a lower-resolution picture drawn with colored blocks.
- macOS for JPG, WebP, HEIC, SVG and PDF, and for the block pictures (it uses the built-in `sips` and Quick Look tools). Real PNG pictures work anywhere.
- A recent Claude Code version with mods support.
