import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import {
  applyOAuthSession,
  disconnectDeepSeekWeb,
  getDeepSeekWebState,
  refreshChromeProfiles,
  selectChromeProfile,
  updateDeepSeekWebSettings,
  type DeepSeekWebSettings,
  type DeepSeekWebState,
} from "@opencode/core/provider/deepseek-web/client"
import { Api } from "../api"

export const DeepSeekWebHandler = HttpApiBuilder.group(Api, "server.deepseek-web", (handlers) =>
  Effect.gen(function* () {
    return handlers
      .handle("experimental.deepseek-web.get", () => Effect.sync(() => project(getDeepSeekWebState())))
      .handle(
        "experimental.deepseek-web.oauth-callback",
        (ctx) => Effect.sync(() => project(applyOAuthSession(ctx.payload))),
      )
      .handle(
        "experimental.deepseek-web.refresh-chrome",
        () => Effect.promise(refreshChromeProfiles).pipe(Effect.map(project)),
      )
      .handle(
        "experimental.deepseek-web.select-profile",
        (ctx) => Effect.sync(() => project(selectChromeProfile(ctx.payload.profileDir))),
      )
      .handle(
        "experimental.deepseek-web.update-settings",
        (ctx) => Effect.sync(() => project(updateDeepSeekWebSettings(patch(ctx.payload)))),
      )
      .handle("experimental.deepseek-web.disconnect", () => Effect.sync(() => project(disconnectDeepSeekWeb())))
  }),
)

type DeepSeekWebPatch = {
  readonly selectedProfileDir?: string
  readonly manualToken?: string
  readonly cookies?: string
  readonly autoDeleteSession?: boolean
  readonly minimizeToTray?: boolean
  readonly searchEnabled?: boolean
  readonly enabledModels?: {
    readonly "deepseek-chat"?: boolean
    readonly "deepseek-reasoner"?: boolean
  }
}

function patch(input: DeepSeekWebPatch): Partial<DeepSeekWebSettings> {
  const saved = getDeepSeekWebState().settings
  return {
    ...(input.selectedProfileDir === undefined ? {} : { selectedProfileDir: input.selectedProfileDir }),
    ...(input.manualToken === undefined ? {} : { manualToken: input.manualToken }),
    ...(input.cookies === undefined ? {} : { cookies: input.cookies }),
    ...(input.autoDeleteSession === undefined ? {} : { autoDeleteSession: input.autoDeleteSession }),
    ...(input.minimizeToTray === undefined ? {} : { minimizeToTray: input.minimizeToTray }),
    ...(input.searchEnabled === undefined ? {} : { searchEnabled: input.searchEnabled }),
    ...(input.enabledModels === undefined
      ? {}
      : {
          enabledModels: {
            "deepseek-chat": input.enabledModels["deepseek-chat"] ?? saved.enabledModels["deepseek-chat"],
            "deepseek-reasoner": input.enabledModels["deepseek-reasoner"] ?? saved.enabledModels["deepseek-reasoner"],
          },
        }),
  }
}

function project(state: DeepSeekWebState) {
  return {
    connected: state.connected,
    source: state.source,
    ...(state.activeProfile === undefined ? {} : { activeProfile: profile(state.activeProfile) }),
    profiles: state.profiles.map(profile),
    settings: {
      ...(state.settings.selectedProfileDir === undefined
        ? {}
        : { selectedProfileDir: state.settings.selectedProfileDir }),
      autoDeleteSession: state.settings.autoDeleteSession,
      minimizeToTray: state.settings.minimizeToTray,
      searchEnabled: state.settings.searchEnabled,
      enabledModels: state.settings.enabledModels,
    },
    ...(state.lastSyncedAt === undefined ? {} : { lastSyncedAt: state.lastSyncedAt }),
  }
}

function profile(found: DeepSeekWebState["profiles"][number]) {
  return {
    profileDir: found.profileDir,
    profileName: found.profileName,
    email: found.email,
    updatedAt: found.updatedAt,
  }
}
