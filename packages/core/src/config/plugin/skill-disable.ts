export * as ConfigSkillDisablePlugin from "./skill-disable.js"

import { define } from "@opencode/plugin/effect/plugin"
import { Effect, Stream } from "effect"
import { Config } from "../../config.js"

/**
 * Marks skills disabled by config without unregistering them: they stay in the catalog, with a switch the UI can
 * show, while agent-facing readers skip them. Runs after every source of skills has contributed and before policy
 * removes any that are denied outright.
 */
export const Plugin = define({
  id: "opencode.config.skill-disable",
  effect: Effect.fn(function* (ctx) {
    const config = yield* Config.Service
    const state = { disabled: new Set<string>() }

    const refresh = Effect.fn("ConfigSkillDisablePlugin.refresh")(function* () {
      state.disabled = new Set(Config.latest(yield* config.entries(), "disabled_skills") ?? [])
    })

    yield* refresh()
    yield* ctx.event.subscribe({ types: ["config.updated"] }).pipe(
      Stream.runForEach(() => refresh().pipe(Effect.andThen(ctx.skill.reload()))),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* ctx.skill.transform((editor) => {
      for (const skill of editor.list()) {
        editor.update(skill.id, (info) => {
          info.disabled = state.disabled.has(skill.id) ? true : undefined
        })
      }
    })
  }),
})
