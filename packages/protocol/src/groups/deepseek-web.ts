import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"

/** A Chrome profile that holds a DeepSeek Web session. The token never leaves the server. */
export const Profile = Schema.Struct({
  profileDir: Schema.String,
  profileName: Schema.String,
  email: Schema.String,
  updatedAt: Schema.Number,
})
export type Profile = typeof Profile.Type

export const Settings = Schema.Struct({
  selectedProfileDir: Schema.optionalKey(Schema.String),
  autoDeleteSession: Schema.Boolean,
  minimizeToTray: Schema.Boolean,
  searchEnabled: Schema.Boolean,
  enabledModels: Schema.Struct({
    "deepseek-chat": Schema.Boolean,
    "deepseek-reasoner": Schema.Boolean,
  }),
})
export type Settings = typeof Settings.Type

export const State = Schema.Struct({
  connected: Schema.Boolean,
  source: Schema.Literals(["oauth-tray", "chrome", "manual", "none"]),
  activeProfile: Schema.optionalKey(Profile),
  profiles: Schema.Array(Profile),
  settings: Settings,
  lastSyncedAt: Schema.optionalKey(Schema.Number),
})
export type State = typeof State.Type

const SettingsPatch = Schema.Struct({
  selectedProfileDir: Schema.optionalKey(Schema.String),
  manualToken: Schema.optionalKey(Schema.String),
  cookies: Schema.optionalKey(Schema.String),
  autoDeleteSession: Schema.optionalKey(Schema.Boolean),
  minimizeToTray: Schema.optionalKey(Schema.Boolean),
  searchEnabled: Schema.optionalKey(Schema.Boolean),
  enabledModels: Schema.optionalKey(
    Schema.Struct({
      "deepseek-chat": Schema.optionalKey(Schema.Boolean),
      "deepseek-reasoner": Schema.optionalKey(Schema.Boolean),
    }),
  ),
})

const annotation = (identifier: string, summary: string, description: string) =>
  OpenApi.annotations({
    identifier,
    summary,
    description: `Experimental: may change without compatibility guarantees. ${description}`,
  })

export const DeepSeekWebGroup = HttpApiGroup.make("server.deepseek-web")
  .add(
    HttpApiEndpoint.get("experimental.deepseek-web.get", "/api/experimental/deepseek-web", {
      success: State,
    }).annotateMerge(
      annotation("experimental.deepseek-web.get", "Get DeepSeek Web state", "Return the current DeepSeek Web connection."),
    ),
  )
  .add(
    HttpApiEndpoint.post("experimental.deepseek-web.oauth-callback", "/api/experimental/deepseek-web/oauth-callback", {
      payload: Schema.Struct({
        userToken: Schema.String,
        cookies: Schema.optionalKey(Schema.String),
        email: Schema.optionalKey(Schema.String),
      }),
      success: State,
    }).annotateMerge(
      annotation(
        "experimental.deepseek-web.oauth-callback",
        "Store a DeepSeek Web OAuth session",
        "Store the userToken and cookies captured by the Desktop OAuth popup.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("experimental.deepseek-web.refresh-chrome", "/api/experimental/deepseek-web/refresh-chrome", {
      success: State,
    }).annotateMerge(
      annotation(
        "experimental.deepseek-web.refresh-chrome",
        "Refresh Chrome DeepSeek profiles",
        "Rescan local Google Chrome profiles for a chat.deepseek.com session.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("experimental.deepseek-web.select-profile", "/api/experimental/deepseek-web/select-profile", {
      payload: Schema.Struct({ profileDir: Schema.String }),
      success: State,
    }).annotateMerge(
      annotation(
        "experimental.deepseek-web.select-profile",
        "Select Chrome profile",
        "Use the DeepSeek session found in one detected Chrome profile.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.patch("experimental.deepseek-web.update-settings", "/api/experimental/deepseek-web/settings", {
      payload: SettingsPatch,
      success: State,
    }).annotateMerge(
      annotation(
        "experimental.deepseek-web.update-settings",
        "Update DeepSeek Web settings",
        "Update session handling, search and model toggles, or connect with a manual userToken.",
      ),
    ),
  )
  .add(
    HttpApiEndpoint.post("experimental.deepseek-web.disconnect", "/api/experimental/deepseek-web/disconnect", {
      success: State,
    }).annotateMerge(
      annotation(
        "experimental.deepseek-web.disconnect",
        "Disconnect DeepSeek Web",
        "Drop the stored DeepSeek Web session.",
      ),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "deepseek-web",
      description: "Experimental DeepSeek Web session routes.",
    }),
  )
