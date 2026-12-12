import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3FunctionTool,
  LanguageModelV3StreamPart,
  LanguageModelV3StreamResult,
  LanguageModelV3Usage,
} from "@ai-sdk/provider"
import type { Context } from "@opencode/plugin/effect/plugin"
import { define } from "@opencode/plugin/effect/plugin"
import { Effect } from "effect"
import { Integration } from "../../integration.js"
import { Model } from "../../model.js"
import { Provider } from "../../provider.js"
import type { PluginInternal } from "../internal.js"
import { activeCredential } from "./credential-settings.js"
import {
  DEEPSEEK_WEB_MODELS,
  buildToolSystemPrompt,
  parseToolCalls,
  streamDeepSeekCompletion,
  updateDeepSeekWebSettings,
  type DeepSeekToolDefinition,
} from "../../provider/deepseek-web/client.js"

export const ID = Provider.ID.deepseekWeb
export const PACKAGE = "@opencode/deepseek-web"

const INTEGRATION_ID = Integration.ID.make("deepseek-web")
const CHROME_METHOD_ID = Integration.MethodID.make("chrome-sync")
const CONTEXT_WINDOW = 128_000
const OUTPUT_LIMIT = 8_192

export const DeepSeekWebPlugin = define({
  id: "opencode.provider.deepseek-web",
  effect: Effect.fn("DeepSeekWeb.Plugin")(function* (ctx) {
    const context = yield* Effect.context<never>()
    const run = Effect.runPromiseWith(context)

    yield* ctx.provider.transform((editor) => {
      editor.add({
        info: {
          id: ID,
          name: "DeepSeek Web",
          activation: "auto",
          package: Provider.aisdk(PACKAGE),
          integrationID: INTEGRATION_ID,
        },
        models: DEEPSEEK_WEB_MODELS.map(toModel),
      })
    })

    yield* ctx.integration.transform((editor) => {
      editor.update(INTEGRATION_ID, (integration) => {
        integration.name = "DeepSeek Web"
      })
      editor.method.update({
        integrationID: INTEGRATION_ID,
        method: {
          id: CHROME_METHOD_ID,
          type: "external",
          label: "DeepSeek Web",
          form: [
            {
              key: "deepseek-login",
              type: "external",
              url: "https://chat.deepseek.com",
              title: "DeepSeek Web",
              description: "Sign in to DeepSeek Web, then come back to finish connecting.",
            },
          ],
        },
      })
      editor.method.update({
        integrationID: INTEGRATION_ID,
        method: { type: "key", label: "Tempel DeepSeek userToken" },
      })
    })

    yield* ctx.aisdk.hook(
      "sdk",
      (evt) =>
        Effect.sync(() => {
          if (evt.package !== PACKAGE) return
          evt.sdk = {
            languageModel: (modelID: string) =>
              new DeepSeekWebLanguageModel(modelID, () => run(applyCredential(ctx))),
          }
        }),
      { providerID: ID },
    )
  }),
} satisfies PluginInternal.InternalPlugin)

// The key method stores the pasted userToken as a credential; the client keeps its own state, so bridge it per call.
const applyCredential = Effect.fnUntraced(function* (ctx: Context) {
  const { credential } = yield* activeCredential(ctx, INTEGRATION_ID)
  const token = credential?.type === "key" ? credential.key : undefined
  updateDeepSeekWebSettings({ manualToken: token })
})

function toModel(model: (typeof DEEPSEEK_WEB_MODELS)[number]): Model.Info {
  return {
    ...Model.Info.default(ID, Model.ID.make(model.id)),
    name: model.name,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    limit: { context: CONTEXT_WINDOW, output: OUTPUT_LIMIT },
  }
}

class DeepSeekWebLanguageModel implements LanguageModelV3 {
  readonly specificationVersion = "v3"
  readonly provider = ID
  readonly supportedUrls = {}

  constructor(
    readonly modelId: string,
    readonly prepare: () => Promise<void>,
  ) {}

  async doGenerate(_options: LanguageModelV3CallOptions): Promise<never> {
    throw new Error("DeepSeek Web models only support streaming")
  }

  async doStream(options: LanguageModelV3CallOptions): Promise<LanguageModelV3StreamResult> {
    const abort = new AbortController()
    const signal = options.abortSignal ? AbortSignal.any([abort.signal, options.abortSignal]) : abort.signal
    let cancelled = false
    let task: Promise<void>
    const stream = new ReadableStream<LanguageModelV3StreamPart>({
      start: (controller) => {
        controller.enqueue({ type: "stream-start", warnings: [] })
        task = this.run(controller, options, signal).then(
          () => {
            if (!cancelled) controller.close()
          },
          (error) => {
            if (!cancelled) controller.error(error)
          },
        )
      },
      cancel: () => {
        cancelled = true
        abort.abort()
        return task
      },
    })
    return { stream }
  }

  private async run(
    controller: ReadableStreamDefaultController<LanguageModelV3StreamPart>,
    options: LanguageModelV3CallOptions,
    signal: AbortSignal,
  ) {
    await this.prepare()
    const tools =
      options.toolChoice?.type === "none"
        ? []
        : (options.tools ?? []).filter(isFunctionTool).map(
            (tool): DeepSeekToolDefinition => ({
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
            }),
          )
    const instructions = buildToolSystemPrompt(tools)
    const prompt = [renderPrompt(options.prompt), instructions].filter((part) => part.length > 0).join("\n\n")

    let reasoning = false
    const result = await streamDeepSeekCompletion({
      model: this.modelId === "deepseek-reasoner" ? "deepseek-reasoner" : "deepseek-chat",
      prompt,
      onThinking: (delta) => {
        if (signal.aborted) return
        if (!reasoning) {
          reasoning = true
          controller.enqueue({ type: "reasoning-start", id: "reasoning-0" })
        }
        controller.enqueue({ type: "reasoning-delta", id: "reasoning-0", delta })
      },
    })
    if (reasoning) controller.enqueue({ type: "reasoning-end", id: "reasoning-0" })
    if (signal.aborted) return

    const { cleanText, toolCalls } = parseToolCalls(result.text)
    controller.enqueue({ type: "text-start", id: "text-0" })
    if (cleanText.length > 0) controller.enqueue({ type: "text-delta", id: "text-0", delta: cleanText })
    controller.enqueue({ type: "text-end", id: "text-0" })
    for (const call of toolCalls) {
      controller.enqueue({
        type: "tool-call",
        toolCallId: call.id,
        toolName: call.name,
        input: JSON.stringify(call.arguments),
      })
    }
    controller.enqueue({
      type: "finish",
      finishReason: { unified: toolCalls.length > 0 ? "tool-calls" : "stop", raw: undefined },
      usage: usage(),
    })
  }
}

function isFunctionTool(
  tool: NonNullable<LanguageModelV3CallOptions["tools"]>[number],
): tool is LanguageModelV3FunctionTool {
  return tool.type === "function"
}

function renderPrompt(prompt: LanguageModelV3CallOptions["prompt"]): string {
  return prompt
    .flatMap((message) => {
      if (message.role === "system") return [`System: ${message.content}`]
      if (message.role === "user") {
        return message.content.map((part) => `User: ${part.type === "text" ? part.text : "[file]"}`)
      }
      if (message.role === "assistant") {
        return message.content.flatMap((part) => {
          if (part.type === "text") return [`Assistant: ${part.text}`]
          if (part.type === "reasoning") return [`Assistant reasoning: ${part.text}`]
          if (part.type === "tool-call")
            return [`Assistant tool call: ${JSON.stringify({ name: part.toolName, arguments: part.input })}`]
          return []
        })
      }
      return message.content.flatMap((part) => {
        if (part.type !== "tool-result") return []
        const output =
          part.output.type === "text" || part.output.type === "error-text"
            ? part.output.value
            : JSON.stringify(part.output.type === "json" || part.output.type === "error-json" ? part.output.value : "")
        return [`Tool result (${part.toolName}): ${output}`]
      })
    })
    .join("\n\n")
}

function usage(): LanguageModelV3Usage {
  return {
    inputTokens: { total: undefined, noCache: undefined, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: undefined, text: undefined, reasoning: undefined },
  }
}
