import { mkdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin"
import type { SessionRequestMessage } from "@opencode/plugin/effect/session"
import { createWorker } from "tesseract.js"

const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024
const SUPPORTED_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"])
const SUPPORTED_FORMATS = "PNG, JPEG, GIF, WEBP, BMP"

type ContentPart = SessionRequestMessage["content"][number]
type ToolResultPart = Extract<ContentPart, { type: "tool-result" }>
type ToolContentResult = Extract<ToolResultPart["result"], { type: "content" }>
type ToolContent = ToolContentResult["value"][number]
type OcrStatus = "ok" | "empty" | "error" | "unsupported" | "remote" | "invalid" | "oversized"
type RecognizeImage = (image: Uint8Array) => Promise<string>
type Options = { language: string; maxImageBytes: number }

const mimeEssence = (mime: string) => mime.split(";", 1)[0]?.trim().toLowerCase() ?? ""
const isImageMime = (mime: string) => mimeEssence(mime).startsWith("image/")
const isSupportedImageMime = (mime: string) => SUPPORTED_IMAGE_MIMES.has(mimeEssence(mime))

function renderImageOcr(status: OcrStatus, mime: string, name: string | undefined, detail = "") {
  const safeName = name?.replace(/[\r\n\[\]]/g, " ").slice(0, 120)
  const safeMime = (mimeEssence(mime) || "unknown").replace(/[\r\n\[\]]/g, " ").slice(0, 120)
  const metadata = [`status=${status}`, `mime=${safeMime}`, safeName ? `name=${JSON.stringify(safeName)}` : undefined]
    .filter((item): item is string => item !== undefined)
    .join(" ")
  const prefix = `[Image OCR ${metadata}; visible text only; no visual understanding.]`
  if (status === "ok") return `${prefix}\n\n${detail}\n\n[End image OCR]`
  if (status === "empty") return `${prefix}\nReason: No readable text was extracted.`
  return `${prefix}${detail ? `\nReason: ${detail}` : ""}`
}

function safeReason(error: unknown) {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "Unknown OCR error"
  return raw
    .replace(/[A-Za-z0-9+/]{32,}={0,2}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .slice(0, 300)
}

function renderRecognized(text: string, mime: string, name: string | undefined) {
  if (text.trim() === "") return renderImageOcr("empty", mime, name)
  return renderImageOcr("ok", mime, name, text)
}

function recognizeRendered(recognize: RecognizeImage, image: Uint8Array, mime: string, name: string | undefined) {
  return recognize(image).then(
    (text) => renderRecognized(text, mime, name),
    (error: unknown) => renderImageOcr("error", mime, name, safeReason(error)),
  )
}

const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/

function decodeBase64(value: string, maxBytes: number): Buffer | "invalid" | "oversized" {
  const compact = value.replace(/\s+/g, "")
  if (compact.length === 0) return "invalid"
  if (compact.length > Math.ceil(maxBytes / 3) * 4 + 4) return "oversized"
  if (!base64Pattern.test(compact)) return "invalid"
  const bytes = Buffer.from(compact, "base64")
  if (bytes.length === 0) return "invalid"
  if (bytes.length > maxBytes) return "oversized"
  return bytes
}

function dataUrl(uri: string): { mime: string; payload: string; base64: boolean } | undefined {
  if (!uri.toLowerCase().startsWith("data:")) return undefined
  const comma = uri.indexOf(",")
  if (comma === -1) return { mime: "", payload: "", base64: false }
  const header = uri.slice(5, comma)
  const parts = header.split(";")
  const mime = parts[0]?.trim() ?? ""
  const base64 = parts.slice(1).some((part) => part.toLowerCase() === "base64")
  return { mime, payload: uri.slice(comma + 1), base64 }
}

async function transformImagePart(
  mimeInput: string,
  source: { type: string; data?: Uint8Array | string; url?: string; id?: string },
  name: string | undefined,
  recognize: RecognizeImage,
  maxImageBytes: number,
): Promise<ContentPart> {
  const mime = mimeEssence(mimeInput)
  const render = (status: OcrStatus, detail = "") => ({
    type: "text" as const,
    text: renderImageOcr(status, mime, name, detail),
  })

  if (!isSupportedImageMime(mime)) return render("unsupported", `supported formats: ${SUPPORTED_FORMATS}`)
  if (source.type === "url" || source.type === "ref") {
    return render(
      "remote",
      "only inline image data can be read; remote or provider-referenced images are not downloaded",
    )
  }

  let bytes: Uint8Array | undefined
  if (source.type === "bytes" && source.data instanceof Uint8Array) bytes = source.data
  if (source.type === "base64" && typeof source.data === "string") {
    const decoded = decodeBase64(source.data, maxImageBytes)
    if (decoded === "invalid") return render("invalid", "image data is empty or malformed base64")
    if (decoded === "oversized") return render("oversized", `image exceeds ${maxImageBytes} byte limit`)
    bytes = decoded
  }
  if (bytes === undefined) return render("invalid", "image source has no inline image data")
  if (bytes.byteLength > maxImageBytes) return render("oversized", `image exceeds ${maxImageBytes} byte limit`)

  return { type: "text", text: await recognizeRendered(recognize, bytes, mime, name) }
}

async function transformToolContent(
  item: ToolContent,
  recognize: RecognizeImage,
  maxImageBytes: number,
): Promise<ToolContent> {
  if (item.type !== "file" || !isImageMime(item.mime)) return item

  const mime = mimeEssence(item.mime)
  const name = item.name
  const render = (status: OcrStatus, detail = "") => ({
    type: "text" as const,
    text: renderImageOcr(status, mime, name, detail),
  })

  if (!isSupportedImageMime(mime)) return render("unsupported", `supported formats: ${SUPPORTED_FORMATS}`)

  const data = dataUrl(item.uri)
  if (data === undefined)
    return render("remote", "only inline base64 data URLs can be read; remote or local references are not downloaded")
  if (!data.base64) return render("invalid", "image data URL must contain base64 data")
  if (mimeEssence(data.mime) !== mime) return render("invalid", "data URL MIME type does not match file MIME type")
  if (!isSupportedImageMime(data.mime)) return render("unsupported", `supported formats: ${SUPPORTED_FORMATS}`)

  const decoded = decodeBase64(data.payload, maxImageBytes)
  if (decoded === "invalid") return render("invalid", "image data is empty or malformed base64")
  if (decoded === "oversized") return render("oversized", `image exceeds ${maxImageBytes} byte limit`)
  if (decoded.byteLength > maxImageBytes) return render("oversized", `image exceeds ${maxImageBytes} byte limit`)

  return { type: "text", text: await recognizeRendered(recognize, decoded, mime, name) }
}

async function transformContent(
  content: readonly ContentPart[],
  recognize: RecognizeImage,
  maxImageBytes: number,
): Promise<ContentPart[]> {
  const output: ContentPart[] = []
  for (const part of content) {
    if (part.type === "media" && isImageMime(part.media.mediaType)) {
      const replacement = await transformImagePart(
        part.media.mediaType,
        part.media.source,
        part.filename,
        recognize,
        maxImageBytes,
      )
      output.push(replacement)
      continue
    }

    if (part.type === "tool-result" && part.result.type === "content") {
      const value: ToolContent[] = []
      for (const item of part.result.value) value.push(await transformToolContent(item, recognize, maxImageBytes))
      output.push({ ...part, result: { ...part.result, value } })
      continue
    }

    output.push(part)
  }
  return output
}

export async function rewriteScreenshotMessages(
  messages: readonly SessionRequestMessage[],
  recognize: RecognizeImage,
  maxImageBytes = DEFAULT_MAX_IMAGE_BYTES,
): Promise<SessionRequestMessage[]> {
  const output: SessionRequestMessage[] = []
  for (const message of messages) {
    const content = await transformContent(message.content, recognize, maxImageBytes)
    output.push({ ...message, content } as SessionRequestMessage)
  }
  return output
}

function readOptions(options: Readonly<Record<string, unknown>>): Options {
  const rawLanguage = options["language"]
  if (rawLanguage !== undefined && (typeof rawLanguage !== "string" || rawLanguage.trim() === ""))
    throw new TypeError("screenshot-ocr: options.language must be a non-empty string")

  const rawMaxImageBytes = options["maxImageBytes"]
  if (
    rawMaxImageBytes !== undefined &&
    (typeof rawMaxImageBytes !== "number" || !Number.isInteger(rawMaxImageBytes) || rawMaxImageBytes <= 0)
  )
    throw new TypeError("screenshot-ocr: options.maxImageBytes must be a positive integer")

  return {
    language: typeof rawLanguage === "string" ? rawLanguage.trim() : "eng",
    maxImageBytes: typeof rawMaxImageBytes === "number" ? rawMaxImageBytes : DEFAULT_MAX_IMAGE_BYTES,
  }
}

export default Plugin.define({
  id: "opencode.screenshot-ocr",
  async setup(ctx) {
    const options = readOptions(ctx.options)
    let workerPromise: ReturnType<typeof createWorker> | undefined
    let disposed = false
    let queue: Promise<void> = Promise.resolve()

    async function recognizeWithWorker(image: Uint8Array): Promise<string> {
      if (disposed) throw new Error("screenshot OCR worker is shutting down")

      if (workerPromise === undefined) {
        workerPromise = (async () => {
          const cacheDirectory = join(tmpdir(), "opencode-screenshot-ocr")
          await mkdir(cacheDirectory, { recursive: true })
          return createWorker(options.language, undefined, {
            cacheMethod: "write",
            cachePath: cacheDirectory,
            logger: () => {},
          })
        })()
      }

      const pendingWorker = workerPromise
      const worker = await pendingWorker.catch((error: unknown) => {
        workerPromise = undefined
        throw error
      })
      if (disposed) throw new Error("screenshot OCR worker is shutting down")
      const result = await worker.recognize(Buffer.from(image))
      return result.data.text
    }

    function recognize(image: Uint8Array): Promise<string> {
      const run = queue.then(() => recognizeWithWorker(image))
      queue = run.then(
        () => undefined,
        () => undefined,
      )
      return run
    }

    await ctx.session.hook("context", async (event) => {
      const models = (await ctx.model.list()).data
      const providerModels = models.filter((model) => model.providerID === event.model.providerID)
      const current =
        providerModels.find((model) => model.id === event.model.id) ??
        providerModels.find((model) => model.modelID === event.model.id)
      if (current?.capabilities.input.some((item) => item.startsWith("image")) !== false) return

      event.messages = await rewriteScreenshotMessages(event.messages, recognize, options.maxImageBytes)
    })

    return async () => {
      disposed = true
      await queue

      const pendingWorker = workerPromise
      workerPromise = undefined
      if (pendingWorker === undefined) return

      const worker = await pendingWorker.catch(() => undefined)
      await worker?.terminate()
    }
  },
})
