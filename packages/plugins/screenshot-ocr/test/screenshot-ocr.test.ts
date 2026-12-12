import { describe, expect, test } from "bun:test"
import type { SessionRequestMessage } from "@opencode/plugin/effect/session"
import { rewriteScreenshotMessages } from "../index.ts"

const pngBase64 = Buffer.from("not really a png, injected OCR").toString("base64")
const recognize = async () => "screenshot text"

function userWithMedia(mime: string, source: "base64" | "remote" = "base64"): SessionRequestMessage {
  const mediaSource =
    source === "base64"
      ? { type: "base64", data: pngBase64, mediaType: mime }
      : { type: "url", url: "https://example.com/screenshot.png", mediaType: mime }
  return {
    id: "msg1",
    role: "user",
    content: [
      { type: "text", text: "before" },
      { type: "media", media: { source: mediaSource, mediaType: mime }, filename: "screenshot.png" },
      { type: "text", text: "after" },
    ],
  } as unknown as SessionRequestMessage
}

function toolMessage(uri: string, mime = "image/png"): SessionRequestMessage {
  return {
    id: "msg2",
    role: "tool",
    content: [
      {
        type: "tool-result",
        id: "call1",
        name: "read",
        result: { type: "content", value: [{ type: "file", uri, mime }] },
      },
    ],
  } as unknown as SessionRequestMessage
}

describe("rewriteScreenshotMessages", () => {
  test("rewrites inline screenshot media and leaves siblings and source message unchanged", async () => {
    const original = userWithMedia("image/png")
    const result = await rewriteScreenshotMessages([original], recognize, 1024)

    expect(result[0]?.content.map((part) => part.type)).toEqual(["text", "text", "text"])
    expect(result[0]?.content[0]).toMatchObject({ type: "text", text: "before" })
    const output = result[0]?.content[1]
    if (output?.type !== "text") throw new Error("expected OCR text")
    expect(output.text).toContain("screenshot text")
    expect(output.text).toContain('name="screenshot.png"')
    expect(result[0]?.content[2]).toMatchObject({ type: "text", text: "after" })
    expect(original.content[1]?.type).toBe("media")
  })

  test("rewrites supported image tool-result files in place and preserves other content", async () => {
    const message = {
      id: "msg2",
      role: "tool",
      content: [
        {
          type: "tool-result",
          id: "call1",
          name: "read",
          result: {
            type: "content",
            value: [
              { type: "text", text: "Image read successfully" },
              { type: "file", uri: `data:image/png;base64,${pngBase64}`, mime: "image/png", name: "screenshot-uk.png" },
              {
                type: "file",
                uri: "data:application/pdf;base64,JVBERi0=",
                mime: "application/pdf",
                name: "document.pdf",
              },
              { type: "text", text: "after image" },
            ],
          },
        },
      ],
    } as unknown as SessionRequestMessage

    const result = await rewriteScreenshotMessages([message], recognize, 1024)
    const part = result[0]?.content[0]
    expect(part?.type).toBe("tool-result")
    if (part?.type !== "tool-result" || part.result.type !== "content") throw new Error("expected tool content")
    expect(part.result.value.map((item) => item.type)).toEqual(["text", "text", "file", "text"])
    const output = part.result.value[1]
    if (output?.type !== "text") throw new Error("expected OCR text")
    expect(output.text).toContain("screenshot text")
    expect(output.text).toContain("screenshot-uk.png")
    expect(part.result.value[2]).toMatchObject({ type: "file", mime: "application/pdf" })
  })

  test("renders empty OCR without dropping the image", async () => {
    const result = await rewriteScreenshotMessages([userWithMedia("image/png")], async () => "  \n", 1024)
    expect(result[0]?.content[1]).toMatchObject({ type: "text", text: expect.stringContaining("status=empty") })
    expect(JSON.stringify(result)).not.toContain(pngBase64)
  })

  test("renders OCR failure without rethrowing or dropping the image", async () => {
    const result = await rewriteScreenshotMessages(
      [userWithMedia("image/png")],
      async () => {
        throw new Error("OCR worker failed")
      },
      1024,
    )
    const output = result[0]?.content[1]
    if (output?.type !== "text") throw new Error("expected OCR error")
    expect(output.text).toContain("status=error")
    expect(output.text).toContain("OCR worker failed")
    expect(output.text).not.toContain(pngBase64)
  })

  test("renders unsupported and remote images explicitly without invoking OCR", async () => {
    let calls = 0
    const countingRecognize = async () => {
      calls++
      return "nope"
    }
    const unsupported = await rewriteScreenshotMessages([userWithMedia("image/svg+xml")], countingRecognize, 1024)
    const remote = await rewriteScreenshotMessages([userWithMedia("image/png", "remote")], countingRecognize, 1024)

    expect(unsupported[0]?.content[1]).toMatchObject({
      type: "text",
      text: expect.stringContaining("status=unsupported"),
    })
    expect(remote[0]?.content[1]).toMatchObject({ type: "text", text: expect.stringContaining("status=remote") })
    expect(calls).toBe(0)
  })

  test("renders invalid and oversized inline images explicitly", async () => {
    const invalidMessage = userWithMedia("image/png")
    const invalidPart = invalidMessage.content[1]
    if (invalidPart?.type !== "media") throw new Error("expected media")
    const source = (invalidPart.media as { source: { type: string; data?: string } }).source
    if (source.type !== "base64") throw new Error("expected base64")
    source.data = "not base64!"

    const invalid = await rewriteScreenshotMessages([invalidMessage], recognize, 1024)
    expect(invalid[0]?.content[1]).toMatchObject({ type: "text", text: expect.stringContaining("status=invalid") })

    const oversized = await rewriteScreenshotMessages([userWithMedia("image/png")], recognize, 4)
    expect(oversized[0]?.content[1]).toMatchObject({ type: "text", text: expect.stringContaining("status=oversized") })
  })

  test("rewrites supported screenshot formats", async () => {
    for (const mime of ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"]) {
      const result = await rewriteScreenshotMessages([userWithMedia(mime)], recognize, 1024)
      expect(result[0]?.content[1]).toMatchObject({ type: "text", text: expect.stringContaining("status=ok") })
    }
  })

  test("accepts image data URLs with extra parameters and matching case", async () => {
    const result = await rewriteScreenshotMessages(
      [toolMessage(`data:IMAGE/PNG;name=x;base64,${pngBase64}`, "IMAGE/PNG;name=x")],
      recognize,
      1024,
    )
    const part = result[0]?.content[0]
    if (part?.type !== "tool-result" || part.result.type !== "content") throw new Error("expected tool content")
    expect(part.result.value[0]).toMatchObject({ type: "text", text: expect.stringContaining("status=ok") })
  })

  test("renders explicit error for mismatched, malformed, and non-inline tool data URLs", async () => {
    async function run(uri: string, mime = "image/png") {
      const result = await rewriteScreenshotMessages([toolMessage(uri, mime)], recognize, 1024)
      const part = result[0]?.content[0]
      if (part?.type !== "tool-result" || part.result.type !== "content") throw new Error("expected tool content")
      return part.result.value[0]
    }

    expect(await run(`data:image/jpeg;base64,${pngBase64}`)).toMatchObject({
      type: "text",
      text: expect.stringContaining("status=invalid"),
    })
    expect(await run("data:image/png;base64,not base64!")).toMatchObject({
      type: "text",
      text: expect.stringContaining("status=invalid"),
    })
    expect(await run("https://example.com/x.png")).toMatchObject({
      type: "text",
      text: expect.stringContaining("status=remote"),
    })
    expect(await run("file:///tmp/x.png")).toMatchObject({
      type: "text",
      text: expect.stringContaining("status=remote"),
    })
  })
})
