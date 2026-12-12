import { describe, expect, test } from "bun:test"
import type { Context } from "@opencode/plugin/promise/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import plugin from "../index.ts"

type ContextHook = (event: SessionContext) => Promise<void> | void

async function setup(
  models: readonly unknown[],
  options: Record<string, unknown> = {},
): Promise<{ event: SessionContext; registeredName?: string; dispose: () => Promise<void> }> {
  let hook: ContextHook | undefined
  let registeredName: string | undefined
  const context = {
    options,
    model: { list: async () => ({ data: models }) },
    session: {
      hook: async (name: string, fn: ContextHook) => {
        registeredName = name
        hook = fn
        return {}
      },
    },
  } as unknown as Context

  const cleanup = await plugin.setup(context)
  const event = {
    sessionID: "session1",
    model: { providerID: "opencode", id: "model1" },
    messages: [{ id: "m1", role: "user", content: [{ type: "text", text: "hello" }] }],
    system: [],
    options: {},
    agent: "agent1",
    tools: {},
  } as unknown as SessionContext

  if (hook === undefined) throw new Error("session context hook was not registered")
  await hook(event)
  return {
    event,
    registeredName,
    dispose: async () => {
      await cleanup?.()
    },
  }
}

function model(input: readonly string[] = ["text"], fields: Record<string, unknown> = {}) {
  return {
    providerID: "opencode",
    id: "model1",
    modelID: "model1",
    capabilities: { input, output: ["text"], tools: true },
    ...fields,
  }
}

describe("session model capability handling", () => {
  test("registers the context hook", async () => {
    const { registeredName, dispose } = await setup([])
    expect(registeredName).toBe("context")
    await dispose()
  })

  test("leaves messages unchanged for image-capable models", async () => {
    const { event, dispose } = await setup([model(["text", "image"])])
    expect(JSON.stringify(event.messages)).toContain("hello")
    expect(JSON.stringify(event.messages)).not.toContain("Image OCR")
    await dispose()
  })

  test("matches models by id or modelID", async () => {
    const byId = await setup([model(["image"], { id: "model1", modelID: "other" })])
    expect(JSON.stringify(byId.event.messages)).not.toContain("Image OCR")
    await byId.dispose()

    const byModelID = await setup([model(["image"], { id: "other", modelID: "model1" })])
    expect(JSON.stringify(byModelID.event.messages)).not.toContain("Image OCR")
    await byModelID.dispose()
  })

  test("leaves messages unchanged when the model cannot be resolved", async () => {
    const { event, dispose } = await setup([model(["text"], { id: "other", modelID: "other" })])
    expect(JSON.stringify(event.messages)).toContain("hello")
    expect(JSON.stringify(event.messages)).not.toContain("Image OCR")
    await dispose()
  })
})

describe("options validation", () => {
  test("accepts valid options and rejects invalid values", async () => {
    const { dispose } = await setup([], { language: "eng+ukr", maxImageBytes: 1024 })
    await dispose()

    await expect(setup([], { language: "" })).rejects.toThrow("options.language")
    await expect(setup([], { language: 123 })).rejects.toThrow("options.language")
    await expect(setup([], { maxImageBytes: 0 })).rejects.toThrow("options.maxImageBytes")
    await expect(setup([], { maxImageBytes: 1.5 })).rejects.toThrow("options.maxImageBytes")
    await expect(setup([], { maxImageBytes: "1024" })).rejects.toThrow("options.maxImageBytes")
  })
})
