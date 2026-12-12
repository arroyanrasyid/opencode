import { Config } from "@opencode/core/config"
import { ShellSelect } from "@opencode/core/shell/select"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { Api } from "../api"

export const ConfigHandler = HttpApiBuilder.group(Api, "server.config", (handlers) =>
  handlers
    .handle("config.get", () => Config.Service.use((config) => config.entries()))
    .handle(
      "config.update",
      Effect.fnUntraced(function* (ctx) {
        const config = yield* Config.Service
        if (!config.update) return yield* Effect.die(new Error("Config updates are unavailable"))
        return yield* config.update(ctx.payload).pipe(Effect.orDie)
      }),
    )
    .handle(
      "config.shells",
      Effect.fnUntraced(function* () {
        const shell = yield* ShellSelect.Service
        if (!shell.list) return yield* Effect.die(new Error("Shell discovery is unavailable"))
        return yield* shell.list()
      }),
    )
    .handle(
      "config.discoverModels",
      Effect.fnUntraced(function* (ctx) {
        return yield* Effect.promise(() => discoverEndpointModels(ctx.payload))
      }),
    ),
)

function parseDiscoveredModels(payload: unknown): Array<{ id: string; name: string }> {
  const items = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : payload && typeof payload === "object" && Array.isArray((payload as { models?: unknown }).models)
        ? (payload as { models: unknown[] }).models
        : []
  const result: Array<{ id: string; name: string }> = []
  const seen = new Set<string>()
  for (const raw of items) {
    if (typeof raw === "string") {
      const id = raw.trim()
      if (id && !seen.has(id)) {
        seen.add(id)
        result.push({ id, name: id })
      }
      continue
    }
    if (!raw || typeof raw !== "object") continue
    const obj = raw as { id?: unknown; name?: unknown; display_name?: unknown; displayName?: unknown }
    const rawId = typeof obj.id === "string" ? obj.id : typeof obj.name === "string" ? obj.name : ""
    const id = rawId.replace(/^models\//, "").trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    const label =
      typeof obj.display_name === "string" && obj.display_name.trim()
        ? obj.display_name.trim()
        : typeof obj.displayName === "string" && obj.displayName.trim()
          ? obj.displayName.trim()
          : typeof obj.name === "string" && obj.name.trim() && !obj.name.startsWith("models/")
            ? obj.name.trim()
            : id
    result.push({ id, name: label })
  }
  return result
}

async function discoverEndpointModels(input: {
  baseURL: string
  apiKey?: string
  apiFormat?: "openai-compatible" | "anthropic" | "google"
  headers?: Record<string, string>
}) {
  const cleanURL = input.baseURL
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|messages|responses|models)$/i, "")

  let parsedURL: URL
  try {
    parsedURL = new URL(cleanURL)
  } catch {
    return { ok: false, status: 0, statusText: "Invalid URL", models: [], error: "Invalid Base URL." }
  }
  if (parsedURL.protocol !== "http:" && parsedURL.protocol !== "https:") {
    return {
      ok: false,
      status: 0,
      statusText: "Unsupported protocol",
      models: [],
      error: "Only http:// and https:// URLs are supported.",
    }
  }

  const format = input.apiFormat ?? "openai-compatible"
  const key = input.apiKey?.trim() ?? ""
  const headers: Record<string, string> = { ...(input.headers ?? {}) }
  if (key) {
    if (format === "anthropic") {
      headers["x-api-key"] = key
      headers["anthropic-version"] ??= "2023-06-01"
    } else if (format === "google") {
      headers["x-goog-api-key"] = key
    } else {
      headers["Authorization"] = `Bearer ${key}`
    }
  }

  const candidates = [`${cleanURL}/models`]
  if (!/\/v\d+(beta)?$/i.test(cleanURL)) {
    candidates.push(`${cleanURL}/v1/models`)
  }

  let lastStatus = 0
  let lastStatusText = ""
  let lastError: string | undefined
  for (const url of candidates) {
    try {
      const res = await fetch(url, { method: "GET", headers, signal: AbortSignal.timeout(15_000) })
      lastStatus = res.status
      lastStatusText = res.statusText
      if (!res.ok) continue
      const json = await res.json().catch(() => undefined)
      const models = parseDiscoveredModels(json)
      return { ok: true, status: res.status, statusText: res.statusText, models }
    } catch (error) {
      lastError = error instanceof Error ? error.message : "Network error"
    }
  }

  return {
    ok: false,
    status: lastStatus,
    statusText: lastStatusText || lastError || "Request failed",
    models: [],
    error: lastError,
  }
}
