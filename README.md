# pdf-replace-text

English | [简体中文](README.zh-CN.md)

Replace specific text in a PDF while preserving its **position, size, font, and color**.

The original text is removed from the content stream (not covered with a white box), so after replacement, copying, searching, or extracting text yields only the new content. Layout, lines, images, QR codes, and watermarks are left untouched.

Two ways to use it:

- **Interactive wizard** — question-by-question, handy for the occasional edit;
- **Command line** — scriptable and batch-friendly.

## Features

- Matches a complete text run, so neighbouring content is left alone;
- Detects the original font and uses the same font locally, so glyph shapes and spacing stay consistent;
- Multiple replacements in one run, done entirely in memory, with a single output file;
- Works with mixed Chinese, English, numbers, and symbols;
- Never overwrites the input file, and never leaves a partial output behind on failure;
- Pure Node.js — no Python, Office, or browser required.

## Requirements

- Node.js 18 or newer;
- Windows: font auto-matching works out of the box;
- macOS / Linux: pass `--font` explicitly (see below).

> The wizard prompts and console messages are currently in Chinese. Command-line flags are English.

## Installation

```bash
git clone https://github.com/gnehzdnim/pdf-replace-text.git
cd pdf-replace-text
npm install
```

## Quick start (interactive)

Run without arguments:

```bash
node replace-text.mjs
```

On Windows you can also double-click `start.cmd`, or run:

```bash
npm start
```

Wizard flow:

1. **Input file** — drag the PDF into the window or paste a path;
2. **Page** — choose which page to edit for multi-page files;
3. **Text run** — lists every text run on the page with its size and position; enter the index, or `0` to type it manually;
4. **New text**;
5. **Preview** — original font, size and width, plus the estimated width of the new text; warns when it becomes noticeably wider;
6. **Keep going** — asks whether to edit another run in the same file; changes stay in memory and the list refreshes;
7. **Write once** — after all edits, choose the output path (defaults to `<name>_已替换.pdf`); the input file is never overwritten;
8. Optionally continue with another file.

## Command line

```bash
node replace-text.mjs <input.pdf> <output.pdf> --old "Old text" --new "New text"
```

Example:

```bash
node replace-text.mjs ./input.pdf ./output.pdf --old "Old title" --new "New title"
```

### Multiple replacements

Repeat `--old` / `--new`. Replacements run in the order given and produce a single output file:

```bash
node replace-text.mjs ./input.pdf ./output.pdf \
  --old "Alice" --new "Bob" \
  --old "2024-01-01" --new "2026-12-31" \
  --old "Old note" --new "New note"
```

```text
[1] Alice -> Bob  1 处 10.0pt  Arial -> Arial
[2] 2024-01-01 -> 2026-12-31  1 处 10.0pt  SimSun -> 宋体 SimSun
[3] Old note -> New note  1 处 9.0pt  SimSun -> 宋体 SimSun
完成：output.pdf  共 3 处，3 组替换
```

Notes:

- Each `--old` is looked up in the text **after** the previous replacements, so chained edits work (A→B, then B→C);
- If any pair is not found (exit code 2/3), the whole run aborts: no partial file is written and the input is untouched;
- `--dry-run` applies the replacements in memory and reports each match without writing anything.

## Options

| Option | Description | Default |
|---|---|---|
| `--old "text"` | Text to replace; must match one complete text run; repeatable | required |
| `--new "text"` | Replacement text, paired with the preceding `--old`; repeatable | required |
| `--page N` | Process only page N | `1` |
| `--font <path or auto>` | Font for the new text; `auto` follows the original font | `auto` |
| `--font-index N` | Index inside a TTC font collection (e.g. SimSun 0, NSimSun 1) | `0` |
| `--size N` | Force a font size (defaults to the original) | original |
| `--color r,g,b` | Text color, values 0–1 | `0,0,0` (black) |
| `--dry-run` | Report matches only, write nothing | off |
| `-h, --help` | Show help | — |

## Font auto-matching

With the default `--font auto`, the tool reads the font actually used by the original text and picks the same font installed locally, so the replacement blends in.

| Font in the PDF | Local file used (Windows) |
|---|---|
| Courier New | `cour.ttf` / `courbd.ttf` |
| SimSun | `simsun.ttc` (index 0) |
| NSimSun | `simsun.ttc` (index 1) |
| KaiTi | `simkai.ttf` |
| STKaiti | `STKAITI.TTF` |
| SimHei | `simhei.ttf` |
| FangSong | `simfang.ttf` |
| DengXian | `Deng.ttf` |
| Microsoft YaHei | `msyh.ttc` |
| Arial / Times New Roman | `arial*.ttf` / `times*.ttf` |

- Bold is preserved (font name contains `Bold`, or `FontWeight ≥ 600`);
- Unrecognized fonts fall back to SimSun with a warning; use `--font` to override;
- `.ttc` collections are extracted to a single `.ttf` automatically.

## Output

```text
[1] Old ID -> New ID  1 处 12.0pt  CourierNew -> Courier New
完成：output.pdf  共 1 处，1 组替换
```

Each line reports the original font, the local font actually used, the size, and the number of matches.

## Exit codes

| Code | Meaning |
|---|---|
| 0 | Success |
| 1 | Invalid arguments |
| 2 | The text run was not found on the page |
| 3 | The text object exists, but the run cannot be located in the content stream (split or specially encoded) |

## How it works

1. `pdfjs` reads each text run's position, size, and transform matrix (including runs inside Form XObjects);
2. `pdf-lib` decompresses the page content stream and all Form XObjects, then maps glyph codes back to text via the font's `ToUnicode` CMap;
3. The `Tj` / `TJ` whose decoded text equals `--old` is replaced with an empty string, and its font is recorded;
4. A local font is chosen from the recorded name, and `--new` is drawn at the original baseline with `drawText`;
5. The page content is wrapped in `q … Q` so any page-level scaling matrix does not affect the new text;
6. After each edit the document is re-saved and re-parsed in memory; the file is written to disk only once at the end, so no temporary files are produced.

## Limitations

- **Exact text-run matching**: PDFs often split a sentence into several display runs (a label and its value, for example). `--old` must equal exactly one run, otherwise the tool exits with code 2/3;
- The wizard lists up to 120 runs; use `0` to type one manually. Long runs are truncated in the list but used in full;
- One page per invocation — run it again for other pages;
- New text is not auto-scaled; if it is much longer than the original, use `--size` to shrink it;
- Rotated or specially transformed text may end up slightly mispositioned;
- Only the text layer is modified; the tool does not validate context and cannot handle text inside images;
- Use it legally. **Do not use it to forge or tamper with certificates, contracts, or any other legally binding document.**

## Project structure

```text
pdf-replace-text/
├── replace-text.mjs   main program (wizard + CLI)
├── start.cmd          double-click launcher for Windows
├── package.json
├── LICENSE
├── README.md          English
├── README.zh-CN.md    Chinese
└── .gitignore
```

## Development

```bash
# See what would change without writing a file
node replace-text.mjs ./input.pdf ./output.pdf --old "Old text" --new "New text" --dry-run
```

If matching fails, run with `--dry-run` and check that `--old` matches one full text run exactly (watch for full-width vs. half-width brackets and spacing).

## License

[MIT](LICENSE)
