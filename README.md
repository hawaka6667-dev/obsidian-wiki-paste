# Wiki Paste — Better Paste for Obsidian

> A smarter **copy-paste toolkit for Obsidian**: paste clean LaTeX from AI chats and webpages, copy images as image data, automatically shrink oversized pasted images, and move Canvas content without breaking formatting.

![Obsidian 1.5.7+](https://img.shields.io/badge/Obsidian-1.5.7%2B-7c3aed?style=flat-square&logo=obsidian&logoColor=white)
![License: MIT](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)
![GitHub Issues](https://img.shields.io/github/issues/hawaka6667-dev/obsidian-wiki-paste?style=flat-square)

**Looking for a better paste experience in Obsidian?** Wiki Paste keeps useful formatting when you paste from ChatGPT, DeepSeek, Claude, Gemini, Wikipedia, and other websites, while making image and Canvas workflows faster.

---

## Features at a Glance

### 1. Copy & Paste LaTeX from Webpages and AI Chats

Copy rendered equations or Markdown responses directly from **ChatGPT, DeepSeek, Claude, Gemini, Wikipedia, Zhihu, GitHub, MathJax, or KaTeX** and paste them straight into Obsidian — no broken symbols, no duplicated text, and no escaped `$` signs.

![Web and AI LaTeX Paste into Obsidian](docs/images/feature-latex-paste.jpg)

- **Rendered Web Math → Obsidian**: Extracts KaTeX, MathJax v2/v3 (with pure MathML fallback), Wikipedia `.mwe-math-element`, Zhihu `data-tex`, and Gemini formulas into clean `$...$` and `$$...$$`.
- **AI Chat Delimiters**: Automatically converts `\(...\)` → `$...$` (trimmed for Obsidian) and `\[...\]` → `$$...$$` while skipping code blocks and inline code.
- **Internal Copy Safe**: Copying and pasting inside Obsidian stays untouched.

---

### 2. Canvas Auto-Expand & Card-to-Markdown / Card-to-Card

Work faster in **Obsidian Canvas** without manual resizing or clipboard loss.

![Obsidian Canvas Auto-Expand and Card-to-Card](docs/images/feature-canvas-workflow.jpg)

- **Auto-Expand Pasted Cards**: Automatically measures rendered Markdown and expands pasted Canvas text cards so content fits cleanly without inner scrollbars.
- **Card-to-Markdown & Card-to-Card**: Copy or cut one or multiple Canvas cards (text, image/file embeds as `![[...]]`, or link cards) with `Ctrl+C` / `Ctrl+X` and paste their Markdown (separated by blank lines) directly into a **Markdown note** or **another Canvas card's editor**.
- **Markdown-to-Cards Split (Opt-in)**: Enable **Split pasted Markdown into multiple Canvas cards** in settings to automatically split blank-line-separated Markdown blocks into separate Canvas cards on paste.

---

### 3. Smart Editor Shortcuts (`Ctrl+A` & `Alt + ↑ / ↓`)

Familiar editing ergonomics for both Markdown notes and Canvas text cards.

![Smart Editor Shortcuts](docs/images/feature-editor-shortcuts.jpg)

- **OneNote-Style `Ctrl+A`** (`Cmd+A` on macOS):
  - **1st press**: Selects the current line.
  - **2nd press**: Selects the entire note.
- **Move Selected Lines (`Alt + ↑` / `Alt + ↓`)**: Moves and swaps the current line or multi-line selection up or down while keeping your cursor/selection intact.
- **Auto-Complete `%%` Comments**: Typing `%%` automatically completes `%%%%` with your cursor centered (`%%|%%`), just like native `**` bold pairing.

---

### 4. Better Image Copy & Paste

Copy images as actual clipboard image data, or keep attachments small enough for mobile Git sync.

- **Copy Image Source**: Copy a single embedded or rendered image as PNG for chat, screenshot, design, and image-editor apps. Pasting back inside Obsidian restores the original `![[...]]` link.
- **Shrink Oversized Pasted Images**: Images above the configurable limit (30 MiB by default) are automatically recompressed before they are saved as vault attachments.
- **Transparent and Mixed Image Pastes**: Supports PNG, JPEG, WebP, BMP, and AVIF. Animation formats such as GIF are left to Obsidian's native paste behavior.

---

## Settings Overview

| Setting | Default | Description |
| --- | :---: | --- |
| **Convert and preserve pasted LaTeX** | ON | Converts web/AI math HTML and `\(...\)` / `\[...\]` to `$...$` / `$$...$$`. |
| **Copy image source instead of filename** | ON | Copies the selected image pixels while preserving its Obsidian embed link for internal paste. |
| **Shrink oversized pasted images** | ON | Recompresses raster image pastes above the configured size limit before creating attachments. |
| **Pasted image size limit (MiB)** | 30 | Adjustable threshold for automatic pasted-image compression, from 1 to 200 MiB. |
| **Auto-expand pasted Canvas cards** | ON | Resizes Canvas text cards after pasting so content is visible. |
| **Paste copied or cut Canvas cards to Markdown / Canvas card** | ON | Pastes copied/cut Canvas text cards (blank-line separated) into a note or another Canvas card. |
| **Split pasted Markdown into multiple Canvas cards** | OFF | Splits blank-line-separated Markdown blocks into multiple Canvas cards when pasting onto Canvas. |
| **OneNote-style Ctrl+A (select line, then all)** | ON | Progressive `Ctrl+A` / `Cmd+A` selection in Markdown & Canvas editors. |
| **Move selected lines with Alt+Up/Down** | ON | Swap the current line or selected lines up/down with `Alt+ArrowUp` / `Alt+ArrowDown`. |
| **Auto-complete %% comments (%% → %%%%)** | ON | Automatically inserts closing `%%` when typing `%%`, placing the cursor in the middle. |
| **[Hack] Escape pasted Markdown syntax** | OFF | Legacy opt-in: escapes Markdown/Obsidian syntax in plain-text pastes. |
| **[Hack] Show paste options popup** | OFF | Prototype opt-in: shows a Word-style visual paste options menu. |
| **[Hack] Paste web content as raw HTML** | OFF | Experimental opt-in: inserts raw clipboard HTML unchanged. |

---

## Installation

1. Open **Settings → Community plugins → Browse** in Obsidian and search for **Wiki Paste**.
2. Click **Install**, then **Enable**.
3. Or download `main.js`, `manifest.json`, and `styles.css` from [GitHub Releases](https://github.com/hawaka6667-dev/obsidian-wiki-paste/releases) into `<vault>/.obsidian/plugins/wiki-paste/`.

---

## Feedback & Issue Reporting

Found a bug or want to request a feature?

- **Inside Obsidian**: Open **Settings → Wiki Paste → Support & feedback → Report issue**, or run the command **`Wiki Paste: Submit issue / feedback on GitHub`** from the Command Palette (`Ctrl+P`). Your plugin version, platform, and enabled options are pre-filled automatically.
- **On GitHub**: [Open an Issue](https://github.com/hawaka6667-dev/obsidian-wiki-paste/issues/new).
