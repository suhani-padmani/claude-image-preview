# image-preview

See pictures right in Claude Code, and click any of them to enlarge it in place.

## Install

This repository is private: you need access to it on GitHub, and your computer needs a git login for github.com (an SSH key, or `gh auth login` then `gh auth setup-git`).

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

## Requirements

- A terminal that draws pictures: Ghostty, kitty or cmux. Other terminals show `[Image #N]` text instead.
- macOS for JPG, WebP, HEIC, SVG and PDF (it uses the built-in `sips` and Quick Look tools). PNG works anywhere.
- A recent Claude Code version with mods support.
