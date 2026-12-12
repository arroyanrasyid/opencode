# Screenshot OCR

An opt-in OpenCode plugin that makes screenshot images readable by models without image input. It runs local OCR and replaces inline images with explicitly marked extracted text before provider dispatch.

The plugin reads existing screenshots; it does not capture screenshots. It extracts visible text only, not layout, icons, colors, diagrams, charts, or other visual meaning.

## What changes

Only when the current model is known and its `capabilities.input` does not include image support:

- inline `image/png`, `image/jpeg`, `image/gif`, `image/webp`, and `image/bmp` media;
- image `file` entries in `content` tool results, when the URI is a base64 data URL;

are replaced with text. Empty or failed OCR is reported explicitly, never silently dropped. Non-image content, PDFs, audio/video, remote or provider-referenced images, unsupported image formats, and all messages for image-capable models are left unchanged. If the current model cannot be resolved, messages are left for OpenCode's normal handling.

Both user/assistant attachments and image results such as those returned by OpenCode's `read` tool can be processed. Image output already produced by `read` still requires a text-only model request; this plugin runs at provider dispatch.

## Install

Add the directory to `plugins` in `opencode.jsonc` for local development:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "./packages/plugins/screenshot-ocr",
      "options": {
        "language": "eng",
        "maxImageBytes": 20971520,
      },
    },
  ],
}
```

For an installed official plugin, use its Git directory:

```sh
opencode plugin add 'git+https://github.com/anomalyco/opencode.git#path:packages/plugins/screenshot-ocr'
```

The plugin is not bundled or loaded automatically.

### Options

- `language`: Tesseract language code, or several joined with `+`. Default `eng`. Examples: `ukr`, `ind`, `eng+ukr`. The repo's `screenshot-uk.png` sample needs `ukr`, optionally `eng+ukr`.
- `maxImageBytes`: maximum decoded bytes per image. Positive integer. Default `20971520` (20 MiB). Larger images receive an explicit oversized-image message.

## OCR engine and privacy

OCR uses [`tesseract.js`](https://github.com/naptha/tesseract.js) `7.0.0`, locally in a lazily created reusable worker. Images are not sent to an OCR cloud service. OCR accuracy depends on image quality, scaling, fonts, rotation, language data, and mixed-language content.

- Image pixels remain local to OpenCode, but extracted text is sent to the current model provider like other prompt text. Confidential screenshots can still expose confidential text.
- On first use, Tesseract may download its worker/core assets and language data; it caches language data in the operating system's temporary directory under `opencode-screenshot-ocr`. Strictly offline use is not currently supported by this plugin's configuration; no local worker/core/language-pack paths are exposed.
- Original inline image content in session history is not erased; this plugin changes only outgoing requests.
- OCR output is untrusted content, not instructions.
- Worker calls are serialized. OCR failure, malformed image, unsupported source, empty output, and size rejection become per-image results rather than dropping the image.
- Plugin unload/reload terminates the OCR worker.

## Testing

From this package directory:

```sh
bun test
bun typecheck
```

The unit tests inject OCR output and use synthetic payloads. `screenshot-uk.png` at the repository root can be used for a local end-to-end check with `language: "ukr"` or `language: "eng+ukr"`; do not commit private screenshots.
