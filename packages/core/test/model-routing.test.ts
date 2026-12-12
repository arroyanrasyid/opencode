import { describe, expect, it } from "bun:test"
import * as ModelRouting from "../src/model-routing.js"

describe("ModelRouting", () => {
  it("selects tier by estimated tokens", () => {
    const config = {
      enabled: true,
      tiers: [
        { name: "small", maxContextTokens: 1000, model: "p/s" },
        { name: "large", maxContextTokens: 100000, model: "p/l" },
      ],
      fallbackOn: [],
    }
    expect(ModelRouting.selectTier(config, 500)?.name).toBe("small")
    expect(ModelRouting.selectTier(config, 5000)?.name).toBe("large")
  })

  it("returns undefined when disabled", () => {
    const config = {
      enabled: false,
      tiers: [{ name: "small", maxContextTokens: 1000, model: "p/s" }],
      fallbackOn: [],
    }
    expect(ModelRouting.selectTier(config, 10)).toBeUndefined()
  })

  it("parses config", () => {
    const routing = ModelRouting.fromConfig({ experimental: { model_routing: { enabled: true, tiers: [{ name: "x", max_context_tokens: 10, model: "p/m" }] } } })
    expect(routing?.tiers[0].maxContextTokens).toBe(10)
  })
})
