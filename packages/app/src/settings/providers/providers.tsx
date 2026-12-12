import { Button } from "@opencode/ui/button"
import { Badge } from "@opencode/ui/badge"
import { useDialog } from "@opencode/ui/context/dialog"
import { Dialog, DialogFooter, DialogHeader, DialogTitleGroup } from "@opencode/ui/dialog"
import { Icon } from "@opencode/ui/icon"
import { IconButton } from "@opencode/ui/icon-button"
import { Menu } from "@opencode/ui/menu"
import { showToast } from "@/shell/notifications/toast"
import { popularProviders, useProviders } from "@/providers/catalog/providers"
import { useIntegrations } from "@/providers/catalog/integrations"
import { createEffect, createMemo, createSignal, on, onMount, untrack, type Component, For, type JSX, Show } from "solid-js"
import { createStore } from "solid-js/store"
import { useLanguage } from "@/runtime/i18n/language"
import { usePlatform } from "@/runtime/platform/platform"
import { useServerSDK } from "@/runtime/server/client"
import { useData } from "@/runtime/server/current"
import { formatServerError } from "@/runtime/server/errors"
import { CONSOLE_INTEGRATION } from "@/providers/connect/dialog-machine"
import { DialogConnectProvider, useProviderConnectController } from "@/providers/connect/dialog"
import { ProviderModelIcon } from "@/providers/models/provider-group"
import { SettingsList } from "@/settings/list"
import { Option, Schema } from "effect"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { Persistence } from "@/runtime/persistence/schema"
import { uuid } from "@opencode/util/uuid"
import { activeProviderAccount, providerAccounts, type ProviderAccount } from "./accounts"
import { AccountNameInput } from "./account-name"
import { useProviderAccountActions } from "./account-actions"
import { busy, transition, type DeepSeekWebEvent, type DeepSeekWebPhase } from "./deepseek-web-machine"
import {
  availableProviders,
  connectedProviders,
  createSettingsProvidersState,
  providerAccountView,
  transitionSettingsProviders,
  type SettingsProvidersEffect,
  type SettingsProvidersEvent,
} from "./machine"
import "@/settings/settings.css"

type ProviderSource = "env" | "api" | "account" | "config" | "custom"

type ProviderItem = ReturnType<ReturnType<typeof useProviders>["connected"]>[number]

const PROVIDER_NOTES = [
  { match: (id: string) => id === "opencode-go", key: "dialog.provider.opencodeGo.tagline" },
  { match: (id: string) => id === "anthropic", key: "dialog.provider.anthropic.note" },
  { match: (id: string) => id === "claude-agent", key: "dialog.provider.claudeAgent.note" },
  { match: (id: string) => id.startsWith("github-copilot"), key: "dialog.provider.copilot.note" },
  { match: (id: string) => id === "openai", key: "dialog.provider.openai.note" },
  { match: (id: string) => id === "google", key: "dialog.provider.google.note" },
  { match: (id: string) => id === "openrouter", key: "dialog.provider.openrouter.note" },
  { match: (id: string) => id === "vercel", key: "dialog.provider.vercel.note" },
] as const

const CustomEndpointSchema = Persistence.struct({
  id: Schema.String,
  name: Schema.String,
  baseURL: Schema.String,
  apiKey: Schema.String,
  apiFormat: Persistence.optional(Schema.Literals(["openai-compatible", "anthropic", "google"])),
  model: Persistence.optional(Schema.String),
  maxTokens: Persistence.optional(Schema.Number),
  temperature: Persistence.optional(Schema.Number),
  customHeaders: Persistence.optional(Schema.String),
})

const CustomEndpointsStoreSchema = Persistence.struct({
  items: Persistence.array(CustomEndpointSchema),
})

export const SettingsProviders: Component<{
  directory: string | undefined
  activeDirectory?: string | undefined
  onSelectProvider?: (providerID: string) => void
  headerAction?: JSX.Element
}> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const serverSdk = useServerSDK()
  const data = useData()
  const providers = useProviders(() => props.directory)
  const integrations = useIntegrations(() => props.directory)
  const providerConnect = useProviderConnectController()
  const accountActions = useProviderAccountActions(() => props.directory)

  const [pageState, setPageState] = createSignal(createSettingsProvidersState<ProviderItem>())
  const accountView = createMemo(() => providerAccountView(pageState()))

  const dispatch = (event: SettingsProvidersEvent<ProviderItem>) => {
    const result = transitionSettingsProviders(untrack(pageState), event)
    setPageState(result.state)
    result.effects.forEach(
      (effect) => void Promise.try(() => run(effect)).catch((cause: unknown) => console.error(cause)),
    )
  }

  // Results that arrive after Settings closes still report through a toast, as the user asked for the change.
  const run = (effect: SettingsProvidersEffect) => {
    if (effect.type === "dialog.open") {
      providerConnect.select(effect.provider)
      void dialog.show(
        () => (
          <DialogConnectProvider
            directory={props.directory}
            defaultLocation={props.directory === undefined}
            controller={providerConnect}
            onConnected={(providerID) => dispatch({ type: "provider.reconnected", providerID })}
          />
        ),
        () => dispatch({ type: "dialog.closed", attempt: effect.attempt }),
      )

      return
    }

    if (effect.type === "catalog.refresh") {
      void accountActions
        .refresh()
        .catch(() => undefined)
        .finally(() => dispatch({ type: "dialog.refresh.settled", attempt: effect.attempt }))

      return
    }

    // The actions toast their own request failures; anything else they throw still settles the menus.
    if (effect.type === "account.activate.run" || effect.type === "account.remove.run") {
      const input = { integrationID: effect.integrationID, provider: effect.providerName, account: effect.account }
      void Promise.try(() =>
        effect.type === "account.activate.run"
          ? accountActions.activate(input)
          : accountActions.remove({ ...input, final: effect.final }),
      )
        .catch((error) =>
          showToast({ title: language.t("common.requestFailed"), description: formatServerError(error, language.t) }),
        )
        .finally(() => dispatch({ type: "account.settled", attempt: effect.attempt }))

      return
    }

    if (effect.type === "disconnect.run") {
      void serverSdk.api.integration
        .get({
          integrationID: effect.integrationID,
          location: props.directory ? { directory: props.directory } : undefined,
        })
        .then(async (integration) => {
          const credentials = integration.data?.connections.filter((item) => item.type === "credential") ?? []

          if (credentials.length === 0) {
            dispatch({ type: "disconnect.failed", attempt: effect.attempt, reason: { kind: "no-credentials" } })

            return
          }

          await Promise.all(
            credentials.map((credential) => serverSdk.api.credential.remove({ credentialID: credential.id })),
          )
          dispatch({ type: "disconnect.succeeded", attempt: effect.attempt })
        })
        .catch((error) =>
          dispatch({ type: "disconnect.failed", attempt: effect.attempt, reason: { kind: "request", error } }),
        )

      return
    }

    if (effect.type === "toast.disconnected") {
      showToast({
        variant: "success",
        icon: "circle-check",
        title: language.t("provider.disconnect.toast.disconnected.title", { provider: effect.providerName }),
        description: language.t("provider.disconnect.toast.disconnected.description", {
          provider: effect.providerName,
        }),
      })

      return
    }

    showToast({
      title: language.t("common.requestFailed"),
      description:
        effect.reason.kind === "no-credentials"
          ? language.t("provider.disconnect.toast.noCredentials.description", { provider: effect.providerName })
          : language.tDynamic(
              "provider.disconnect.toast.failed.description",
              formatServerError(effect.reason.error, language.t),
              { provider: effect.providerName },
            ),
    })
  }

  // Console-managed providers (`opencode-go`, `console-*`) connect through the `opencode`
  // integration, so the lookup must follow `integrationID` rather than the provider id.
  const integration = (item: ProviderItem) => {
    const id = item.integrationID ?? item.id

    return integrations.list().find((entry) => entry.id === id)
  }

  // The list stays as it was while the dialog connects, so a new sign-in that briefly drops the
  // Console workspace providers from the catalog can't flash rows behind the dialog.
  const connect = (provider?: string) => dispatch({ type: "dialog.opened", provider, catalog: untrack(available) })

  const liveAvailable = createMemo(() => {
    const connected = providers.connected()

    const consoleConnected = integrations
      .list()
      .find((item) => item.id === CONSOLE_INTEGRATION)
      ?.connections.some((connection) => connection.type === "credential" || connection.type === "env")

    return connected
      .filter(
        (provider) =>
          provider.id !== "opencode" ||
          consoleConnected ||
          Object.values(provider.models).some((model) => model.cost.input > 0),
      )
      .toSorted((a, b) => Number(b.id === "opencode-go") - Number(a.id === "opencode-go"))
  })

  const available = createMemo(() => availableProviders(pageState(), liveAvailable()))

  // Tells the machine which providers the server catalog lists, so a confirmed removal stops hiding a
  // provider once the server drops it and shows it again if it is later reconnected.
  createEffect(
    on(
      () => available().map((item) => item.id),
      (providerIDs) => dispatch({ type: "catalog.synced", providerIDs }),
    ),
  )

  const connected = createMemo(() => connectedProviders(pageState(), available()))

  // The signed-in Console workspace's own providers connect through its sign-in: the `opencode` row manages and
  // disconnects them, so their rows lead to their models instead. OpenCode Go keeps its own row.
  const workspaceOwned = (item: ProviderItem) =>
    item.integrationID === CONSOLE_INTEGRATION && item.id !== CONSOLE_INTEGRATION && item.id !== "opencode-go"

  const popular = createMemo(() => {
    const connectedIDs = new Set(connected().map((p) => p.id))
    // The Console account (integration `opencode`) shares its id with the Zen provider. A stored API
    // key, including one imported from a v1 auth.json, makes Zen "connected" without any account, so
    // the Popular list keeps the sign-in row until the active credential is an OAuth grant. Until the
    // integration list arrives the row is still the models.dev Zen provider, so dedupe it as before.
    // OpenCode Go connects through OpenCode, so it's only listed for people who already saved a Go key.
    const account = integrations.list().find((entry) => entry.id === CONSOLE_INTEGRATION)
    const go = integrations.list().find((entry) => entry.id === "opencode-go")

    const items = providers
      .popular()
      .filter((p) => p.id !== "opencode-go" || !!go?.connections.some((connection) => connection.type === "credential"))
      .filter((p) => {
        if (p.id !== CONSOLE_INTEGRATION || !account) return !connectedIDs.has(p.id)

        return account.connections.find((connection) => connection.type === "credential")?.method !== "oauth"
      })
      .slice()

    items.sort((a, b) => popularProviders.indexOf(a.id) - popularProviders.indexOf(b.id))

    return items
  })

  // Connection state comes from the integration list like the TUI: credential
  // connections mean an API key or an account login, env connections mean detected
  // environment variables, and a connectionless integration is config-provided.
  const source = (item: ProviderItem): ProviderSource | undefined => {
    const current = integration(item)
    const credential = current?.connections.find((connection) => connection.type === "credential")

    if (credential) return credential.method === "key" ? "api" : "account"

    if (current?.connections.some((connection) => connection.type === "env")) return "env"

    if (current) return "config"

    if (!("source" in item)) return
    const value = item.source

    if (value === "env" || value === "api" || value === "config" || value === "custom") return value

    return
  }

  const type = (item: ProviderItem) => {
    const current = source(item)

    if (current === "env") return language.t("settings.providers.tag.environment")

    if (current === "api") return language.t("provider.connect.method.apiKey")

    if (current === "account") return language.t("settings.providers.tag.account")

    if (current === "config") return language.t("settings.providers.tag.config")

    if (current === "custom") return language.t("settings.providers.tag.custom")

    return language.t("settings.providers.tag.other")
  }

  const canDisconnect = (item: ProviderItem) => {
    const current = integration(item)

    if (current) return current.connections.some((connection) => connection.type === "credential")
    const currentSource = source(item)

    return currentSource !== "env" && currentSource !== "config"
  }

  const canManageAccounts = (item: ProviderItem) => providerAccounts(integration(item)).length > 0

  const note = (id: string) => PROVIDER_NOTES.find((item) => item.match(id))?.key

  const editConfiguredProvider = (item: ProviderItem) => {
    void dialog.show(() => (
      <DialogEditProviderConfig
        provider={item}
        onSaved={async () => {
          const refs: Array<{ directory: string } | undefined> = [undefined]

          if (props.directory) refs.push({ directory: props.directory })

          if (props.activeDirectory && props.activeDirectory !== props.directory) {
            refs.push({ directory: props.activeDirectory })
          }

          await new Promise((resolve) => setTimeout(resolve, 250))

          for (const ref of refs) {
            data.location.integration.invalidate(ref)
            data.location.provider.invalidate(ref)
            data.location.model.invalidate(ref)
          }

          await Promise.all(
            refs.flatMap((ref) => [
              data.location.integration.sync(ref),
              data.location.provider.sync(ref),
              data.location.model.sync(ref),
            ]),
          ).catch(() => undefined)
        }}
      />
    ))
  }

  const disconnect = (item: ProviderItem, name: string) => {
    // Signing out of the Console removes every provider its sign-in brought.
    const bound =
      item.id === CONSOLE_INTEGRATION && item.integrationID === CONSOLE_INTEGRATION
        ? available().filter((provider) => provider.integrationID === CONSOLE_INTEGRATION)
        : [item]

    const account = activeProviderAccount(integration(item))

    void dialog.push(() => (
      <DialogConfirmProviderRemoval
        title={language.t("settings.providers.disconnect.title", { provider: name })}
        description={
          bound.length > 1 && account?.method === "oauth"
            ? language.plural("settings.providers.disconnect.consoleDescription", bound.length, {
                count: bound.length,
                workspace: account.label,
              })
            : language.t("settings.providers.disconnect.description")
        }
        action={language.t("common.disconnect")}
        onConfirm={() =>
          dispatch({
            type: "disconnect.requested",
            providerIDs: bound.map((provider) => provider.id),
            integrationID: item.integrationID ?? item.id,
            providerName: name,
          })
        }
      />
    ))
  }

  const activate = (provider: ProviderItem, providerName: string, account: ProviderAccount) =>
    dispatch({
      type: "account.activate.requested",
      integrationID: provider.integrationID ?? provider.id,
      providerName,
      account,
      activeCredentialID: activeProviderAccount(integration(provider))?.id,
      catalog: untrack(available),
    })

  const remove = (provider: ProviderItem, providerName: string, account: ProviderAccount) =>
    void dialog.push(() => (
      <DialogConfirmProviderRemoval
        title={language.t("settings.providers.account.remove.title", { account: account.label })}
        description={language.t(
          providerAccounts(integration(provider)).length === 1
            ? "settings.providers.account.remove.finalDescription"
            : "settings.providers.account.remove.description",
          { provider: providerName },
        )}
        action={language.t("dialog.provider.accounts.remove")}
        // The account list can change while the dialog is open, so whether this is the last one is read on confirm.
        onConfirm={() =>
          dispatch({
            type: "account.remove.requested",
            integrationID: provider.integrationID ?? provider.id,
            providerName,
            account,
            final: providerAccounts(integration(provider)).length === 1,
            catalog: untrack(available),
          })
        }
      />
    ))

  // The accounts belong to the integration, so the menu and its toasts name the integration.
  function AccountMenu(menuProps: { provider: ProviderItem }) {
    const accounts = () => providerAccounts(integration(menuProps.provider))
    const active = () => activeProviderAccount(integration(menuProps.provider))
    const name = () => integration(menuProps.provider)?.name ?? menuProps.provider.name
    const renaming = () => accounts().find((account) => account.id === accountView().renaming)

    return (
      <Show
        when={renaming()}
        fallback={
          <AccountMenuTrigger provider={menuProps.provider} name={name()} accounts={accounts()} active={active()} />
        }
      >
        {(account) => (
          <AccountNameInput
            value={account().label}
            class="settings-provider-account-input"
            onSave={(label) => accountActions.rename(account(), label)}
            onClose={() => dispatch({ type: "account.rename.closed" })}
          />
        )}
      </Show>
    )
  }

  function AccountMenuTrigger(menuProps: {
    provider: ProviderItem
    name: string
    accounts: ProviderAccount[]
    active: ProviderAccount | undefined
  }) {
    const accounts = () => menuProps.accounts
    const active = () => menuProps.active
    const name = () => menuProps.name

    return (
      <div class="settings-provider-account-actions">
        <Menu placement="bottom-end" gutter={6}>
          <Menu.Trigger
            as={Button}
            size="normal"
            variant="ghost-muted"
            class="settings-provider-account-trigger"
            aria-label={language.t("settings.providers.account.manage", { provider: name() })}
          >
            <span>{active()?.label}</span>
            <Icon name="chevron-down" />
          </Menu.Trigger>
          <Menu.Portal>
            <Menu.Content class="settings-provider-account-menu" onEscapeKeyDown={(event) => event.stopPropagation()}>
              <Menu.Group>
                <Menu.GroupLabel>{language.t("settings.providers.account.group")}</Menu.GroupLabel>
                <Menu.RadioGroup
                  class="settings-provider-account-list"
                  value={active()?.id}
                  onChange={(credentialID) => {
                    const account = accounts().find((item) => item.id === credentialID)

                    if (account) activate(menuProps.provider, name(), account)
                  }}
                >
                  <For each={accounts()}>
                    {(account) => (
                      <Menu.RadioItem value={account.id} closeOnSelect disabled={accountView().busy}>
                        <span class="settings-provider-account-label">{account.label}</span>
                      </Menu.RadioItem>
                    )}
                  </For>
                </Menu.RadioGroup>
              </Menu.Group>
              <Menu.Separator />
              <Menu.Item disabled={accountView().busy} onSelect={() => connect(menuProps.provider.id)}>
                <Icon name="plus" class="shrink-0" />
                {language.t("settings.providers.account.add")}
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>
        <Menu placement="bottom-end" gutter={6}>
          <Menu.Trigger
            as={IconButton}
            variant="ghost-muted"
            size="large"
            icon={<Icon name="outline-dots" />}
            disabled={accountView().busy || !active()}
            aria-label={language.t("dialog.provider.accounts.options", { account: active()?.label ?? "" })}
          />
          <Menu.Portal>
            <Menu.Content onCloseAutoFocus={(event) => accountView().renaming && event.preventDefault()}>
              <Menu.Item
                onSelect={() => {
                  const account = active()

                  if (account) dispatch({ type: "account.rename.started", credentialID: account.id })
                }}
              >
                {language.t("common.rename")}
              </Menu.Item>
              <Menu.Item
                onSelect={() => {
                  const account = active()

                  if (account) remove(menuProps.provider, name(), account)
                }}
              >
                {language.t("dialog.provider.accounts.remove")}
              </Menu.Item>
            </Menu.Content>
          </Menu.Portal>
        </Menu>
      </div>
    )
  }

  return (
    <>
      <div class="settings-tab-header">
        <div class="settings-tab-header-row">
          <div class="flex min-w-0 flex-col gap-1">
            <h2 class="settings-tab-title">{language.t("settings.providers.title")}</h2>
            <span class="text-11-regular text-v2-text-text-muted">{language.t("settings.providers.description")}</span>
          </div>
          <div class="settings-tab-header-actions">{props.headerAction}</div>
        </div>
      </div>

      <div class="settings-tab-body settings-tab-body--sectioned settings-providers">
        <DeepSeekWebSection />

        <CustomApiEndpointsSection directory={props.activeDirectory ?? props.directory} />

        <div class="settings-section" data-component="connected-providers-section">
          <h3 class="settings-section-title">{language.t("settings.providers.section.connected")}</h3>
          <SettingsList variant="catalog">
            <Show
              when={connected().length > 0}
              fallback={<div class="settings-provider-empty">{language.t("settings.providers.connected.empty")}</div>}
            >
              <For each={connected()}>
                {(item) => (
                  <div class="settings-provider-row group">
                    <div class="settings-provider-lead">
                      <ProviderModelIcon provider={item} class="settings-provider-icon shrink-0" />

                      <div class="settings-provider-main">
                        <span class="settings-provider-name truncate">{item.name}</span>
                        <Badge>{type(item)}</Badge>
                      </div>
                    </div>
                    <Show
                      when={!workspaceOwned(item)}
                      fallback={
                        <Show when={props.onSelectProvider}>
                          {(select) => (
                            <Button size="normal" variant="ghost-muted" onClick={() => select()(item.id)}>
                              {language.t("settings.models.title")}
                            </Button>
                          )}
                        </Show>
                      }
                    >
                      <Show
                        when={canManageAccounts(item)}
                        fallback={
                          <Show
                            when={canDisconnect(item)}
                            fallback={
                              <div class="flex items-center gap-2 shrink-0">
                                <span class="settings-provider-env-hint">
                                  {language.t("settings.providers.connected.environmentDescription")}
                                </span>
                                <Button size="normal" variant="ghost-muted" onClick={() => editConfiguredProvider(item)}>
                                  Edit
                                </Button>
                              </div>
                            }
                          >
                            <Button size="normal" variant="ghost-muted" onClick={() => disconnect(item, item.name)}>
                              {language.t("common.disconnect")}
                            </Button>
                          </Show>
                        }
                      >
                        <Show when={activeProviderAccount(integration(item))?.status}>
                          {(status) => (
                            <Button
                              size="normal"
                              variant="ghost-muted"
                              class="text-[var(--v2-state-fg-warning)]"
                              title={status().message}
                              onClick={() => connect(item.id)}
                            >
                              {language.t("dialog.provider.needsSignIn")}
                            </Button>
                          )}
                        </Show>
                        <AccountMenu provider={item} />
                      </Show>
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </SettingsList>
        </div>

        <div class="settings-section">
          <h3 class="settings-section-title">{language.t("settings.providers.section.popular")}</h3>
          <SettingsList variant="catalog">
            <For each={popular()}>
              {(item) => (
                <div class="settings-provider-row">
                  <div class="settings-provider-lead">
                    <ProviderModelIcon provider={item} class="settings-provider-icon shrink-0" />

                    <div class="settings-provider-copy">
                      <div class="settings-provider-main">
                        <span class="settings-provider-name">{item.name}</span>
                        <Show when={item.id === "opencode" || item.id === "opencode-go"}>
                          <Badge>{language.t("dialog.provider.tag.recommended")}</Badge>
                        </Show>
                      </div>
                      <Show when={note(item.id)}>
                        {(key) => <p class="settings-provider-description">{language.t(key())}</p>}
                      </Show>
                    </div>
                  </div>
                  <Button size="normal" variant="neutral" icon="plus" onClick={() => connect(item.id)}>
                    {language.t("common.connect")}
                  </Button>
                </div>
              )}
            </For>
          </SettingsList>

          <button type="button" class="settings-providers-view-all" onClick={() => connect()}>
            {language.t("dialog.provider.viewAll")}
          </button>
        </div>
      </div>
    </>
  )
}

// The row leaves the list as soon as the removal starts, so the dialog closes before the request settles.
function DialogConfirmProviderRemoval(props: {
  title: string
  description: string
  action: string
  onConfirm: () => void
}) {
  const dialog = useDialog()
  const language = useLanguage()

  const confirm = () => {
    if (dialog.closing) return
    dialog.close()
    props.onConfirm()
  }

  return (
    <Dialog fit>
      <DialogHeader hideClose>
        <DialogTitleGroup title={props.title} description={props.description} />
      </DialogHeader>
      <DialogFooter>
        <Button variant="ghost" autofocus disabled={dialog.closing} onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button variant="danger" disabled={dialog.closing} onClick={confirm}>
          {props.action}
        </Button>
      </DialogFooter>
    </Dialog>
  )
}

const HeaderValueMapSchema = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]))

const HeaderMapSchema = Schema.Record(Schema.String, Schema.String)

type RawModel = Schema.Schema.Type<typeof RawModelItemSchema>

type RawModelsPayload = Schema.Schema.Type<typeof RawModelsPayloadSchema>

function parseHeaders(raw: string): Record<string, string> | undefined {
  const trimmed = raw.trim()

  if (!trimmed) return {}

  if (trimmed.startsWith("{")) {
    const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(HeaderValueMapSchema))(trimmed)

    if (Option.isNone(decoded)) return undefined

    return Object.fromEntries(Object.entries(decoded.value).map(([key, value]) => [key, String(value)]))
  }

  const result: Record<string, string> = {}

  for (const line of trimmed.split(/\r?\n/)) {
    const idx = line.indexOf(":")

    if (idx <= 0) continue
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()

    if (key) result[key] = val
  }

  return result
}

type ApiFormat = "openai-compatible" | "anthropic" | "google"

function packageForFormat(format: ApiFormat) {
  if (format === "anthropic") return "@opencode/ai/providers/anthropic-compatible"

  if (format === "google") return "@opencode/ai/providers/google"

  return "@opencode/ai/providers/openai-compatible"
}

function formatFromPackage(pkg: string | undefined): ApiFormat {
  if (!pkg) return "openai-compatible"

  if (pkg.includes("anthropic")) return "anthropic"

  if (pkg.includes("google")) return "google"

  return "openai-compatible"
}

function buildRequestHeaders(format: ApiFormat, key: string, extra: Record<string, string>) {
  if (format === "anthropic") return { ...extra, "x-api-key": key, "anthropic-version": "2023-06-01" }

  if (format === "google") return { ...extra, "x-goog-api-key": key }

  return { ...extra, Authorization: `Bearer ${key}` }
}

const RawModelObjectSchema = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  display_name: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
})

const RawModelItemSchema = Schema.Union([Schema.String, RawModelObjectSchema])

const RawModelsPayloadSchema = Schema.Union([
  Schema.Array(RawModelItemSchema),
  Schema.Struct({ data: Schema.Array(RawModelItemSchema) }),
  Schema.Struct({ models: Schema.Array(RawModelItemSchema) }),
])

function parseDiscoveredModels(payload: RawModelsPayload): Array<{ id: string; name: string }> {
  // SAFETY: the union's non-array variants are struct payloads holding `data` or `models`.
  const record = payload as { data?: readonly RawModel[]; models?: readonly RawModel[] }
  const items: readonly RawModel[] = Array.isArray(payload) ? payload : (record.data ?? record.models ?? [])
  const result: Array<{ id: string; name: string }> = []
  const seen = new Set<string>()

  for (const raw of items) {
    if (Schema.is(Schema.String)(raw)) {
      const id = raw.trim()

      if (id && !seen.has(id)) {
        seen.add(id)
        result.push({ id, name: id })
      }

      continue
    }

    const rawId = raw.id ?? raw.name ?? ""
    const id = rawId.replace(/^models\//, "").trim()

    if (!id || seen.has(id)) continue
    seen.add(id)

    const label =
      (raw.display_name && raw.display_name.trim()) ||
      (raw.displayName && raw.displayName.trim()) ||
      (raw.name && raw.name.trim() && !raw.name.startsWith("models/") ? raw.name.trim() : id)

    result.push({ id, name: label })
  }

  return result
}

type DiscoverModelsPayload = {
  baseURL: string
  apiKey?: string
  apiFormat: ApiFormat
  headers?: Record<string, string>
}

async function fetchEndpointModels(
  rawURL: string,
  rawKey: string,
  format: ApiFormat,
  extra: Record<string, string>,
  serverSdk?: ReturnType<typeof useServerSDK>,
): Promise<{
  ok: boolean
  status: number
  statusText: string
  cleanURL: string
  models: Array<{ id: string; name: string }>
  error?: string
}> {
  const cleanURL = rawURL
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/(chat\/completions|messages|responses|models)$/i, "")

  if (serverSdk) {
    try {
      const payload: DiscoverModelsPayload = {
        baseURL: cleanURL,
        apiFormat: format,
      }

      if (rawKey.trim()) payload.apiKey = rawKey.trim()

      if (Object.keys(extra).length > 0) payload.headers = extra
      const discovered = await serverSdk.api.experimental.config.discoverModels(payload)

      return {
        ok: discovered.ok,
        status: discovered.status,
        statusText: discovered.statusText,
        cleanURL,
        models: [...discovered.models],
        error: discovered.error,
      }
    } catch {
      // Fall back to direct browser fetch if the connected server does not expose discoverModels.
    }
  }

  const headers = rawKey.trim() ? buildRequestHeaders(format, rawKey.trim(), extra) : { ...extra }
  const res = await fetch(`${cleanURL}/models`, { method: "GET", headers })
  let models: Array<{ id: string; name: string }> = []

  if (res.ok) {
    const json = await res.json().catch(() => undefined)
    const decoded = Schema.decodeUnknownOption(RawModelsPayloadSchema)(json)

    if (Option.isSome(decoded)) models = parseDiscoveredModels(decoded.value)
  }

  return { ok: res.ok, status: res.status, statusText: res.statusText, cleanURL, models }
}

const ModelSpecSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  modelID: Schema.optional(Schema.String),
  capabilities: Schema.optional(
    Schema.Struct({
      tools: Schema.optional(Schema.Boolean),
      input: Schema.optional(Schema.Array(Schema.String)),
      output: Schema.optional(Schema.Array(Schema.String)),
    }),
  ),
  limit: Schema.optional(Schema.Struct({ output: Schema.optional(Schema.Number) })),
  body: Schema.optional(Schema.Struct({ temperature: Schema.optional(Schema.Number) })),
})

type ModelSpec = Schema.Schema.Type<typeof ModelSpecSchema>

const ProviderConfigDocSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  package: Schema.optional(Schema.String),
  settings: Schema.optional(
    Schema.Struct({
      baseURL: Schema.optional(Schema.String),
      apiKey: Schema.optional(Schema.String),
      provider: Schema.optional(Schema.String),
    }),
  ),
  headers: Schema.optional(HeaderMapSchema),
  models: Schema.optional(Schema.Record(Schema.String, ModelSpecSchema)),
})

type ProviderConfigDoc = Schema.Schema.Type<typeof ProviderConfigDocSchema>

type ProviderSettingsDraft = { provider: string; baseURL?: string; apiKey?: string }

function DialogEditProviderConfig(props: {
  provider: ProviderItem
  onSaved: () => Promise<void>
}) {
  const dialog = useDialog()
  const serverSdk = useServerSDK()
  const [loading, setLoading] = createSignal(true)
  const [saving, setSaving] = createSignal(false)
  const [fetchingModels, setFetchingModels] = createSignal(false)
  const [inConfig, setInConfig] = createSignal(false)
  const [name, setName] = createSignal(props.provider.name)
  const initialPkg = Object.values(props.provider.models ?? {})[0]?.api?.npm
  const [apiFormat, setApiFormat] = createSignal<ApiFormat>(formatFromPackage(initialPkg))
  const [originalPackage, setOriginalPackage] = createSignal<string | undefined>(initialPkg)
  const [formatChanged, setFormatChanged] = createSignal(false)
  const [baseURL, setBaseURL] = createSignal("")
  const [apiKey, setApiKey] = createSignal("")
  const [showKey, setShowKey] = createSignal(false)
  const [customHeaders, setCustomHeaders] = createSignal("")
  const [modelsText, setModelsText] = createSignal(Object.keys(props.provider.models ?? {}).join("\n"))
  const [existingModels, setExistingModels] = createSignal<Record<string, ModelSpec>>({})

  onMount(async () => {
    try {
      const entries = await serverSdk.api.config.get()
      let merged: ProviderConfigDoc | undefined
      const mergedSettings: NonNullable<ProviderConfigDoc["settings"]> = {}
      const mergedHeaders: Record<string, string> = {}
      const mergedModels: Record<string, ModelSpec> = {}

      for (const entry of entries) {
        if (entry.type !== "document") continue
        // SAFETY: config documents carry an untyped info record; the provider field is read defensively.
        const providers = (entry.info as { providers?: Record<string, ProviderConfigDoc> }).providers
        const p = providers?.[props.provider.id]

        if (!p) continue

        if (p.settings) Object.assign(mergedSettings, p.settings)

        if (p.headers) Object.assign(mergedHeaders, p.headers)

        if (p.models) Object.assign(mergedModels, p.models)
        merged = {
          name: p.name ?? merged?.name,
          package: p.package ?? merged?.package,
          settings: mergedSettings,
          headers: mergedHeaders,
          models: mergedModels,
        }
      }

      if (merged) {
        setInConfig(true)

        if (merged.name?.trim()) setName(merged.name)

        if (merged.package) {
          setOriginalPackage(merged.package)
          setApiFormat(formatFromPackage(merged.package))
        }

        const settings = merged.settings ?? {}

        if (settings.baseURL) setBaseURL(settings.baseURL)

        if (settings.apiKey) setApiKey(settings.apiKey)
        const headers = merged.headers ?? {}

        if (Object.keys(headers).length > 0) setCustomHeaders(JSON.stringify(headers, null, 2))
        const models = merged.models ?? {}
        setExistingModels(models)
        const modelIDs = Object.keys(models)

        if (modelIDs.length > 0) setModelsText(modelIDs.join("\n"))
      }
    } catch {
      // Fall back to catalog defaults when config entries cannot be loaded
    } finally {
      setLoading(false)
    }
  })

  const fetchModels = async () => {
    const cleanURL = baseURL().trim().replace(/\/+$/, "")
    const cleanKey = apiKey().trim()

    if (!cleanURL) {
      showToast({
        variant: "error",
        title: "Base URL required",
        description: "Enter Base URL before fetching models.",
      })

      return
    }

    const extra = parseHeaders(customHeaders())

    if (extra === undefined) {
      showToast({
        variant: "error",
        title: "Invalid Custom Headers",
        description: "Use valid JSON or 'Header-Name: value' lines.",
      })

      return
    }

    setFetchingModels(true)

    try {
      const result = await fetchEndpointModels(cleanURL, cleanKey, apiFormat(), extra, serverSdk)

      if (!result.ok) {
        showToast({
          variant: "error",
          title: result.status ? `Failed to fetch models (HTTP ${result.status})` : "Failed to fetch models",
          description: result.error || result.statusText || "Check Base URL and API Key.",
        })

        return
      }

      if (result.models.length === 0) {
        showToast({
          variant: "error",
          title: "No models returned",
          description: "Endpoint responded OK, but no models were found.",
        })

        return
      }

      setModelsText(result.models.map((m) => m.id).join("\n"))
      showToast({
        variant: "success",
        icon: "circle-check",
        title: "Models fetched",
        description: `Loaded ${result.models.length} model${result.models.length === 1 ? "" : "s"} from ${result.cleanURL}/models.`,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "Failed to fetch models",
        description: error instanceof Error ? error.message : "Network error.",
      })
    } finally {
      setFetchingModels(false)
    }
  }

  const save = async (event: SubmitEvent) => {
    event.preventDefault()
    const extra = parseHeaders(customHeaders())

    if (extra === undefined) {
      showToast({
        variant: "error",
        title: "Invalid Custom Headers",
        description: "Use valid JSON or 'Header-Name: value' lines.",
      })

      return
    }

    const modelIDs = modelsText()
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)

    const nextModels: Record<string, ModelSpec> = {}
    const prevModels = existingModels()

    for (const id of modelIDs) {
      nextModels[id] = prevModels[id] ?? {
        name: id,
        modelID: id,
        capabilities: {
          tools: true,
          input: ["text"],
          output: ["text"],
        },
      }
    }

    const settings: ProviderSettingsDraft = {
      provider: props.provider.id,
    }

    if (baseURL().trim()) settings.baseURL = baseURL().trim().replace(/\/+$/, "")

    if (apiKey().trim()) settings.apiKey = apiKey().trim()

    const pkg = formatChanged()
      ? packageForFormat(apiFormat())
      : (originalPackage() ?? packageForFormat(apiFormat()))

    setSaving(true)

    try {
      const providerPatch = {
        name: name().trim() || props.provider.name,
        package: pkg,
        settings,
        headers: Object.keys(extra).length > 0 ? extra : undefined,
        models: Object.keys(nextModels).length > 0 ? nextModels : undefined,
      }

      // SAFETY: experimental.config.update accepts partial Provider.Info records validated on the server.
      await serverSdk.api.experimental.config.update({
        providers: {
          [props.provider.id]: providerPatch,
        },
      } as never)
      await props.onSaved()
      showToast({
        variant: "success",
        icon: "circle-check",
        title: "Provider configuration saved",
        description: `${name().trim() || props.provider.name} updated in global config.`,
      })
      dialog.close()
    } catch (error) {
      showToast({
        variant: "error",
        title: "Failed to save provider configuration",
        description: formatServerError(error, (k) => k),
      })
    } finally {
      setSaving(false)
    }
  }

  const removeFromConfig = async () => {
    setSaving(true)

    try {
      // SAFETY: null removes the provider entry from global config per Config.Patch schema.
      await serverSdk.api.experimental.config.update({
        providers: {
          [props.provider.id]: null,
        },
      } as never)
      await props.onSaved()
      showToast({
        variant: "success",
        title: "Provider config removed",
        description: `${props.provider.name} removed from global config.`,
      })
      dialog.close()
    } catch (error) {
      showToast({
        variant: "error",
        title: "Failed to remove provider config",
        description: formatServerError(error, (k) => k),
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog size="large">
      <DialogHeader>
        <DialogTitleGroup
          title={`Edit ${props.provider.name}`}
          description={`Provider ID: ${props.provider.id} — changes are saved directly to global config (opencode.jsonc).`}
        />
      </DialogHeader>
      <form class="claude-custom-provider-form px-6 pb-6" onSubmit={(e) => void save(e)}>
        <Show
          when={!loading()}
          fallback={<div class="py-4 text-sm text-v2-text-text-muted">Loading provider configuration...</div>}
        >
          <div class="claude-custom-provider-grid">
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">Provider Name</span>
              <span class="claude-custom-provider-input-wrap">
                <input
                  type="text"
                  class="claude-custom-provider-input"
                  value={name()}
                  onInput={(e) => setName(e.currentTarget.value)}
                />
              </span>
            </label>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">API Format</span>
              <span class="claude-custom-provider-input-wrap">
                <select
                  class="claude-custom-provider-input"
                  value={apiFormat()}
                  onChange={(e) => {
                    // SAFETY: select options are restricted to ApiFormat union literals.
                    setApiFormat(e.currentTarget.value as ApiFormat)
                    setFormatChanged(true)
                  }}
                >
                  <option value="openai-compatible">OpenAI-Compatible (/v1/chat/completions)</option>
                  <option value="anthropic">Anthropic (/v1/messages)</option>
                  <option value="google">Google Gemini</option>
                </select>
              </span>
            </label>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">Base URL</span>
              <span class="claude-custom-provider-input-wrap">
                <input
                  type="url"
                  class="claude-custom-provider-input"
                  placeholder="https://api.example.com/v1"
                  value={baseURL()}
                  onInput={(e) => setBaseURL(e.currentTarget.value)}
                />
              </span>
            </label>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">API Key</span>
              <span class="claude-custom-provider-input-wrap">
                <input
                  type={showKey() ? "text" : "password"}
                  class="claude-custom-provider-input"
                  placeholder="sk-... or {env:API_KEY}"
                  value={apiKey()}
                  onInput={(e) => setApiKey(e.currentTarget.value)}
                />
                <button
                  type="button"
                  class="text-xs text-v2-text-text-muted hover:text-v2-text-text-base shrink-0"
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey() ? "Hide" : "Show"}
                </button>
              </span>
            </label>
          </div>
          <label class="claude-custom-provider-field">
            <span class="claude-custom-provider-label">Custom Headers (optional, JSON or Header: Value)</span>
            <textarea
              rows={2}
              class="claude-custom-provider-textarea"
              placeholder={'{"X-Title": "OpenCode"} or X-Title: OpenCode'}
              value={customHeaders()}
              onInput={(e) => setCustomHeaders(e.currentTarget.value)}
            />
          </label>
          <label class="claude-custom-provider-field">
            <div class="flex items-center justify-between gap-2">
              <span class="claude-custom-provider-label">Models (one ID per line or comma-separated)</span>
              <Button
                type="button"
                size="normal"
                variant="ghost-muted"
                disabled={fetchingModels()}
                onClick={() => void fetchModels()}
              >
                {fetchingModels() ? "Fetching..." : "Fetch Models"}
              </Button>
            </div>
            <textarea
              rows={4}
              class="claude-custom-provider-textarea"
              placeholder="gpt-4o&#10;claude-sonnet-4-5"
              value={modelsText()}
              onInput={(e) => setModelsText(e.currentTarget.value)}
            />
          </label>
          <DialogFooter>
            <Show when={inConfig()}>
              <Button
                type="button"
                variant="danger"
                disabled={saving()}
                onClick={() => void removeFromConfig()}
              >
                Remove from Config
              </Button>
            </Show>
            <Button type="button" variant="ghost" disabled={saving()} onClick={() => dialog.close()}>
              Cancel
            </Button>
            <button type="submit" class="claude-projects-add-btn" disabled={saving()}>
              {saving() ? "Saving..." : "Save Changes"}
            </button>
          </DialogFooter>
        </Show>
      </form>
    </Dialog>
  )
}

function DeepSeekWebSection() {
  const serverSdk = useServerSDK()
  const platform = usePlatform()
  const language = useLanguage()
  const api = () => serverSdk.api.experimental["server.deepseek-web"]

  const [store, setStore] = createStore<{
    state?: DeepSeekState
    token: string
    phase: DeepSeekWebPhase
    attempt: number
  }>({ token: "", phase: { type: "idle" }, attempt: 0 })

  const dispatch = (event: DeepSeekWebEvent) => setStore("phase", (phase) => transition(phase, event))

  const settle = (attempt: number, request: Promise<DeepSeekState>) => {
    void request.then(
      (state) => {
        if (store.attempt !== attempt) return
        setStore("state", state)
        dispatch({ type: "settled", attempt })
      },
      (error: Error) => {
        if (store.attempt !== attempt) return
        const message = formatServerError(error, language.t)
        dispatch({ type: "failed", attempt, message })
        showToast({ title: language.t("common.requestFailed"), description: message })
      },
    )
  }

  const run = (request: Promise<DeepSeekState>) => {
    const attempt = store.attempt + 1
    setStore("attempt", attempt)
    dispatch({ type: "start", attempt })
    settle(attempt, request)
  }

  onMount(() => run(api().get()))

  const setting = (patch: Parameters<DeepSeekApi["update-settings"]>[0]) => run(api()["update-settings"](patch))

  const connect = () => {
    if (platform.openDeepSeekOAuthPopup) {
      const attempt = store.attempt + 1
      setStore("attempt", attempt)
      dispatch({ type: "start", attempt })
      settle(
        attempt,
        Promise.resolve()
          .then(() => platform.openDeepSeekOAuthPopup?.())
          .then(() => api().get()),
      )

      return
    }

    const token = store.token.trim()

    if (token) {
      setting({ manualToken: token })

      return
    }

    platform.openExternal("https://chat.deepseek.com")
    showToast({
      title: language.t("settings.providers.deepseekWeb.title"),
      description: language.t("settings.providers.deepseekWeb.browserHint"),
    })
  }

  const toggle = (labelKey: string, key: "autoDeleteSession" | "minimizeToTray" | "searchEnabled") => (
    <Button
      size="normal"
      variant={store.state?.settings[key] ? "neutral" : "ghost-muted"}
      disabled={busy(store.phase)}
      onClick={() => setting({ [key]: !store.state?.settings[key] })}
    >
      {language.t(labelKey)}:{" "}
      {language.t(
        store.state?.settings[key] ? "settings.providers.deepseekWeb.on" : "settings.providers.deepseekWeb.off",
      )}
    </Button>
  )

  return (
    <div class="settings-section" data-component="deepseek-web-section">
      <h3 class="settings-section-title">{language.t("settings.providers.deepseekWeb.title")}</h3>
      <SettingsList variant="catalog">
        <div class="settings-provider-row">
          <div class="settings-provider-lead">
            <span class="settings-provider-name">{language.t("settings.providers.deepseekWeb.title")}</span>
            <Badge>
              {language.t(
                store.state?.connected
                  ? "settings.providers.deepseekWeb.connected"
                  : "settings.providers.deepseekWeb.notConnected",
              )}
            </Badge>
            <Show when={store.state?.source}>
              {(source) => <span class="settings-provider-env-hint">{source()}</span>}
            </Show>
          </div>
          <div class="flex items-center gap-2 shrink-0">
            <Button
              size="normal"
              variant="neutral"
              disabled={busy(store.phase)}
              onClick={connect}
            >
              {language.t("settings.providers.deepseekWeb.connect")}
            </Button>
            <Button
              size="normal"
              variant="ghost-muted"
              disabled={busy(store.phase)}
              onClick={() => run(api()["refresh-chrome"]())}
            >
              {language.t("settings.providers.deepseekWeb.refreshChrome")}
            </Button>
            <Button
              size="normal"
              variant="ghost-muted"
              disabled={busy(store.phase) || !store.state?.connected}
              onClick={() => run(api().disconnect())}
            >
              {language.t("settings.providers.deepseekWeb.disconnect")}
            </Button>
          </div>
        </div>

        <div class="claude-custom-provider-form px-6 pb-6">
          <label class="claude-custom-provider-field">
            <span class="claude-custom-provider-label">
              {language.t("settings.providers.deepseekWeb.tokenLabel")}
            </span>
            <span class="claude-custom-provider-input-wrap">
              <input
                type="password"
                class="claude-custom-provider-input"
                placeholder={language.t("settings.providers.deepseekWeb.tokenPlaceholder")}
                value={store.token}
                onInput={(event) => setStore("token", event.currentTarget.value)}
              />
              <Button
                size="normal"
                variant="ghost-muted"
                disabled={busy(store.phase)}
                onClick={() => setting({ manualToken: store.token.trim() })}
              >
                {language.t("settings.providers.deepseekWeb.save")}
              </Button>
            </span>
          </label>
          <Show when={(store.state?.profiles.length ?? 0) > 0}>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">
                {language.t("settings.providers.deepseekWeb.chromeProfile")}
              </span>
              <span class="claude-custom-provider-input-wrap">
                <select
                  class="claude-custom-provider-input"
                  value={store.state?.settings.selectedProfileDir}
                  onChange={(event) => run(api()["select-profile"]({ profileDir: event.currentTarget.value }))}
                >
                  <For each={store.state?.profiles}>
                    {(profile) => (
                      <option value={profile.profileDir}>
                        {profile.profileName || profile.email || profile.profileDir}
                      </option>
                    )}
                  </For>
                </select>
              </span>
            </label>
          </Show>
          <div class="flex flex-wrap items-center gap-2">
            {toggle("settings.providers.deepseekWeb.toggle.deleteSession", "autoDeleteSession")}
            {toggle("settings.providers.deepseekWeb.toggle.minimizeToTray", "minimizeToTray")}
            {toggle("settings.providers.deepseekWeb.toggle.webSearch", "searchEnabled")}
          </div>
        </div>
      </SettingsList>
    </div>
  )
}

type DeepSeekApi = ReturnType<typeof useServerSDK>["api"]["experimental"]["server.deepseek-web"]

type DeepSeekState = Awaited<ReturnType<DeepSeekApi["get"]>>

export function CustomApiEndpointsSection(props: { directory?: string }) {
  const serverSdk = useServerSDK()
  const data = useData()

  const [store, setStore] = persisted(
    Persist.global("custom-api-providers"),
    CustomEndpointsStoreSchema,
    { items: [] },
  )

  const [editingId, setEditingId] = createSignal<string | undefined>(undefined)
  const [name, setName] = createSignal("")
  const [apiFormat, setApiFormat] = createSignal<"openai-compatible" | "anthropic" | "google">("openai-compatible")
  const [baseURL, setBaseURL] = createSignal("")
  const [apiKey, setApiKey] = createSignal("")
  const [model, setModel] = createSignal("")
  const [maxTokens, setMaxTokens] = createSignal("")
  const [temperature, setTemperature] = createSignal("")
  const [customHeaders, setCustomHeaders] = createSignal("")
  const [showKey, setShowKey] = createSignal(false)
  const [testing, setTesting] = createSignal(false)
  const [fetchingModels, setFetchingModels] = createSignal(false)
  const [fetchedModelsText, setFetchedModelsText] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [syncingId, setSyncingId] = createSignal<string | undefined>(undefined)
  const autoSynced = new Set<string>()

  const resetForm = () => {
    setEditingId(undefined)
    setName("")
    setApiFormat("openai-compatible")
    setBaseURL("")
    setApiKey("")
    setModel("")
    setMaxTokens("")
    setTemperature("")
    setCustomHeaders("")
    setFetchedModelsText("")
    setShowKey(false)
  }

  const startEdit = (item: (typeof store.items)[number]) => {
    setEditingId(item.id)
    setName(item.name)
    setApiFormat(item.apiFormat ?? "openai-compatible")
    setBaseURL(item.baseURL)
    setApiKey(item.apiKey)
    setModel(item.model ?? "")
    setMaxTokens(item.maxTokens !== undefined ? String(item.maxTokens) : "")
    setTemperature(item.temperature !== undefined ? String(item.temperature) : "")
    setCustomHeaders(item.customHeaders ?? "")
    const ref = props.directory ? { directory: props.directory } : undefined

    const modelIds = (data.location.model.list(ref) ?? [])
      .filter((m) => m.providerID === customProviderID(item.id))
      .map((m) => m.id)

    setFetchedModelsText(modelIds.join("\n"))
  }

  const customProviderID = (id: string) => `custom-${id}`

  const refreshCatalog = async (expectedProviderID?: string, expectPresent = true) => {
    const refs: Array<{ directory: string } | undefined> = [undefined]

    if (props.directory) refs.push({ directory: props.directory })

    const syncAll = async () => {
      for (const ref of refs) {
        data.location.integration.invalidate(ref)
        data.location.provider.invalidate(ref)
        data.location.model.invalidate(ref)
      }

      await Promise.all(
        refs.flatMap((ref) => [
          data.location.integration.sync(ref),
          data.location.provider.sync(ref),
          data.location.model.sync(ref),
        ]),
      ).catch(() => undefined)
    }

    // ConfigEntryObserver reloads ConfigProviderPlugin asynchronously after PATCH /api/experimental/config.
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 150 : 250))
      await syncAll()

      if (!expectedProviderID) break
      const primaryRef = props.directory ? { directory: props.directory } : undefined
      const list = data.location.provider.list(primaryRef) ?? []
      const present = list.some((p) => p.id === expectedProviderID)

      if (present === expectPresent) break
    }
  }

  const syncEndpointToServer = async (entry: (typeof store.items)[number]) => {
    const format = entry.apiFormat ?? "openai-compatible"
    const extra = parseHeaders(entry.customHeaders ?? "") ?? {}
    let discovered: Array<{ id: string; name: string }> = []

    try {
      const result = await fetchEndpointModels(entry.baseURL, entry.apiKey, format, extra, serverSdk)
      discovered = result.models
    } catch {
      discovered = []
    }

    const models: Record<string, ModelSpec> = {}

    const makeModelSpec = (id: string, label: string): ModelSpec => {
      const spec: ModelSpec = {
        name: label,
        modelID: id,
        capabilities: {
          tools: true,
          input: ["text"],
          output: ["text"],
        },
      }

      if (entry.maxTokens !== undefined) Object.assign(spec, { limit: { output: entry.maxTokens } })

      if (entry.temperature !== undefined) Object.assign(spec, { body: { temperature: entry.temperature } })

      return spec
    }

    for (const m of discovered) {
      models[m.id] = makeModelSpec(m.id, m.name)
    }

    for (const id of fetchedModelsText()
      .split(/[\r\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (!models[id]) models[id] = makeModelSpec(id, id)
    }

    if (entry.model && !models[entry.model]) {
      models[entry.model] = makeModelSpec(entry.model, entry.model)
    }

    const providerID = customProviderID(entry.id)
    const cleanURL = entry.baseURL.trim().replace(/\/+$/, "")

    const providerPayload = {
      name: entry.name,
      package: packageForFormat(format),
      settings: {
        baseURL: cleanURL,
        apiKey: entry.apiKey,
        provider: providerID,
      },
      models,
      headers: Object.keys(extra).length > 0 ? extra : undefined,
    }// SAFETY: experimental.config.update accepts partial Provider.Info records validated on the server.

    await serverSdk.api.experimental.config.update({
      providers: {
        [providerID]: providerPayload,
      },
    } as never)
    await refreshCatalog(providerID, true)

    return Object.keys(models).length
  }

  createEffect(() => {
    const providerList = data.location.provider.list()

    if (!providerList || store.items.length === 0) return
    const existingIds = new Set(providerList.map((p) => p.id))

    for (const item of store.items) {
      const pid = customProviderID(item.id)

      if (existingIds.has(pid) || autoSynced.has(pid)) continue
      autoSynced.add(pid)
      void syncEndpointToServer(item).catch(() => undefined)
    }
  })

  const testConnection = async () => {
    const cleanURL = baseURL().trim().replace(/\/+$/, "")
    const cleanKey = apiKey().trim()

    if (!cleanURL) {
      showToast({
        variant: "error",
        title: "Cannot test connection",
        description: "Please enter Base URL first.",
      })

      return
    }

    const extraHeaders = parseHeaders(customHeaders())

    if (extraHeaders === undefined) {
      showToast({
        variant: "error",
        title: "Invalid Custom Headers",
        description: "Use valid JSON or 'Header-Name: value' lines.",
      })

      return
    }

    setTesting(true)

    try {
      const result = await fetchEndpointModels(cleanURL, cleanKey, apiFormat(), extraHeaders, serverSdk)

      if (result.ok) {
        if (result.models.length > 0) setFetchedModelsText(result.models.map((m) => m.id).join("\n"))
        showToast({
          variant: "success",
          icon: "circle-check",
          title: "Connection successful",
          description: `${result.cleanURL}/models responded with HTTP ${result.status} (${result.models.length} models found).`,
        })
      } else {
        showToast({
          variant: "error",
          title: result.status ? `Connection returned HTTP ${result.status}` : "Connection failed",
          description: result.error || result.statusText || "Check your Base URL or API Key.",
        })
      }
    } catch (error) {
      showToast({
        variant: "error",
        title: "Connection failed",
        description: error instanceof Error ? error.message : "Network error.",
      })
    } finally {
      setTesting(false)
    }
  }

  const fetchFormModels = async () => {
    const cleanURL = baseURL().trim().replace(/\/+$/, "")
    const cleanKey = apiKey().trim()

    if (!cleanURL) {
      showToast({
        variant: "error",
        title: "Cannot fetch models",
        description: "Please enter Base URL first.",
      })

      return
    }

    const extraHeaders = parseHeaders(customHeaders())

    if (extraHeaders === undefined) {
      showToast({
        variant: "error",
        title: "Invalid Custom Headers",
        description: "Use valid JSON or 'Header-Name: value' lines.",
      })

      return
    }

    setFetchingModels(true)

    try {
      const result = await fetchEndpointModels(cleanURL, cleanKey, apiFormat(), extraHeaders, serverSdk)

      if (!result.ok) {
        showToast({
          variant: "error",
          title: result.status ? `Failed to fetch models (HTTP ${result.status})` : "Failed to fetch models",
          description: result.error || result.statusText || "Check your Base URL and API Key.",
        })

        return
      }

      if (result.models.length === 0) {
        showToast({
          variant: "error",
          title: "No models returned",
          description: `${result.cleanURL}/models responded OK, but returned 0 models.`,
        })

        return
      }

      setFetchedModelsText(result.models.map((m) => m.id).join("\n"))

      if (!model().trim()) setModel(result.models[0].id)
      showToast({
        variant: "success",
        icon: "circle-check",
        title: "Models fetched",
        description: `Loaded ${result.models.length} model${result.models.length === 1 ? "" : "s"} from ${result.cleanURL}/models.`,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "Failed to fetch models",
        description: error instanceof Error ? error.message : "Network error.",
      })
    } finally {
      setFetchingModels(false)
    }
  }

  const saveEndpoint = async (event: SubmitEvent) => {
    event.preventDefault()
    const cleanName = name().trim()
    const cleanURL = baseURL().trim()
    const cleanKey = apiKey().trim()
    const cleanModel = model().trim()
    const parsedTokens = maxTokens().trim() ? Number(maxTokens().trim()) : undefined
    const parsedTemp = temperature().trim() ? Number(temperature().trim()) : undefined
    const cleanHeaders = customHeaders().trim()

    if (!cleanName || !cleanURL || !cleanKey) {
      showToast({
        variant: "error",
        title: "Missing required fields",
        description: "Please fill in Provider Name, Base URL, and API Key.",
      })

      return
    }

    if (cleanHeaders && parseHeaders(cleanHeaders) === undefined) {
      showToast({
        variant: "error",
        title: "Invalid Custom Headers",
        description: "Use valid JSON or 'Header-Name: value' lines.",
      })

      return
    }

    const id = editingId()

    const entry: (typeof store.items)[number] = {
      id: id ?? uuid(),
      name: cleanName,
      baseURL: cleanURL,
      apiKey: cleanKey,
      apiFormat: apiFormat(),
    }

    if (cleanModel) entry.model = cleanModel

    if (parsedTokens !== undefined && Number.isFinite(parsedTokens)) entry.maxTokens = parsedTokens

    if (parsedTemp !== undefined && Number.isFinite(parsedTemp)) entry.temperature = parsedTemp

    if (cleanHeaders) entry.customHeaders = cleanHeaders

    setStore(
      "items",
      id
        ? store.items.map((item) => (item.id === id ? entry : item))
        : [...store.items, entry],
    )
    setSaving(true)

    try {
      const count = await syncEndpointToServer(entry)
      showToast({
        variant: "success",
        icon: "circle-check",
        title: id ? "Endpoint updated" : "Endpoint added",
        description: `${cleanName} — ${count} model${count === 1 ? "" : "s"} synced to Models.`,
      })
      resetForm()
    } catch (error) {
      showToast({
        variant: "error",
        title: "Endpoint saved locally, but model sync failed",
        description: formatServerError(error, (k) => k),
      })
    } finally {
      setSaving(false)
    }
  }

  const syncExistingEndpoint = async (entry: (typeof store.items)[number]) => {
    setSyncingId(entry.id)

    try {
      const count = await syncEndpointToServer(entry)
      showToast({
        variant: "success",
        icon: "circle-check",
        title: "Models synced",
        description: `${entry.name} — ${count} model${count === 1 ? "" : "s"} available in Models.`,
      })
    } catch (error) {
      showToast({
        variant: "error",
        title: "Failed to sync models",
        description: formatServerError(error, (k) => k),
      })
    } finally {
      setSyncingId(undefined)
    }
  }

  const removeEndpoint = async (id: string, label: string) => {
    setStore(
      "items",
      store.items.filter((item) => item.id !== id),
    )

    if (editingId() === id) resetForm()

    try {
      // SAFETY: null removes the provider entry from global config per Config.Patch schema.
      await serverSdk.api.experimental.config.update({
        providers: {
          [customProviderID(id)]: null,
        },
      } as never)
      await refreshCatalog(customProviderID(id), false)
    } catch {
      // Best-effort cleanup in server config
    }

    showToast({
      variant: "success",
      title: "Endpoint removed",
      description: label,
    })
  }

  return (
    <div class="settings-section" data-component="custom-api-endpoints-section">
      <h3 class="settings-section-title">Custom API Endpoints (URL &amp; API Key)</h3>
      <SettingsList variant="catalog">
        <form class="claude-custom-provider-form" onSubmit={saveEndpoint}>
          <div class="claude-custom-provider-grid">
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">Provider Name</span>
              <span class="claude-custom-provider-input-wrap">
                <input
                  type="text"
                  class="claude-custom-provider-input"
                  placeholder="e.g. Local LLM / Proxy AI"
                  value={name()}
                  onInput={(e) => setName(e.currentTarget.value)}
                />
              </span>
            </label>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">API Format</span>
              <span class="claude-custom-provider-input-wrap">
                <select
                  class="claude-custom-provider-input"
                  value={apiFormat()}
                  onChange={(e) => {
                    // SAFETY: select options are restricted to ApiFormat union literals.
                    setApiFormat(e.currentTarget.value as ApiFormat)
                  }}
                >
                  <option value="openai-compatible">OpenAI-Compatible (/v1/chat/completions)</option>
                  <option value="anthropic">Anthropic (/v1/messages)</option>
                  <option value="google">Google Gemini</option>
                </select>
              </span>
            </label>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">Base URL</span>
              <span class="claude-custom-provider-input-wrap">
                <input
                  type="url"
                  class="claude-custom-provider-input"
                  placeholder="https://api.example.com/v1"
                  value={baseURL()}
                  onInput={(e) => setBaseURL(e.currentTarget.value)}
                />
              </span>
            </label>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">API Key</span>
              <span class="claude-custom-provider-input-wrap">
                <input
                  type={showKey() ? "text" : "password"}
                  class="claude-custom-provider-input"
                  placeholder="sk-..."
                  value={apiKey()}
                  onInput={(e) => setApiKey(e.currentTarget.value)}
                />
                <button
                  type="button"
                  class="text-xs text-v2-text-text-muted hover:text-v2-text-text-base shrink-0"
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey() ? "Hide" : "Show"}
                </button>
              </span>
            </label>
            <label class="claude-custom-provider-field">
              <span class="claude-custom-provider-label">Default Model (optional)</span>
              <span class="claude-custom-provider-input-wrap">
                <input
                  type="text"
                  class="claude-custom-provider-input"
                  placeholder="e.g. gpt-4o / claude-sonnet-4-5"
                  value={model()}
                  onInput={(e) => setModel(e.currentTarget.value)}
                />
              </span>
            </label>
            <div class="claude-custom-provider-pair">
              <label class="claude-custom-provider-field">
                <span class="claude-custom-provider-label">Max Tokens (optional)</span>
                <span class="claude-custom-provider-input-wrap">
                  <input
                    type="number"
                    min="1"
                    class="claude-custom-provider-input"
                    placeholder="8192"
                    value={maxTokens()}
                    onInput={(e) => setMaxTokens(e.currentTarget.value)}
                  />
                </span>
              </label>
              <label class="claude-custom-provider-field">
                <span class="claude-custom-provider-label">Temperature (optional)</span>
                <span class="claude-custom-provider-input-wrap">
                  <input
                    type="number"
                    min="0"
                    max="2"
                    step="0.1"
                    class="claude-custom-provider-input"
                    placeholder="0.7"
                    value={temperature()}
                    onInput={(e) => setTemperature(e.currentTarget.value)}
                  />
                </span>
              </label>
            </div>
          </div>
          <label class="claude-custom-provider-field">
            <span class="claude-custom-provider-label">Custom Headers (optional, JSON or Header: Value)</span>
            <textarea
              rows={2}
              class="claude-custom-provider-textarea"
              placeholder={'{"X-Title": "OpenCode"} or X-Title: OpenCode'}
              value={customHeaders()}
              onInput={(e) => setCustomHeaders(e.currentTarget.value)}
            />
          </label>
          <label class="claude-custom-provider-field">
            <span class="claude-custom-provider-label">Models (auto-populated by Fetch Models, or enter one per line)</span>
            <textarea
              rows={3}
              class="claude-custom-provider-textarea"
              placeholder="Click 'Fetch Models' to load available models..."
              value={fetchedModelsText()}
              onInput={(e) => setFetchedModelsText(e.currentTarget.value)}
            />
          </label>
          <div class="claude-custom-provider-actions">
            <Button type="button" size="normal" variant="ghost-muted" disabled={testing()} onClick={testConnection}>
              {testing() ? "Testing..." : "Test Connection"}
            </Button>
            <Button
              type="button"
              size="normal"
              variant="ghost-muted"
              disabled={fetchingModels()}
              onClick={() => void fetchFormModels()}
            >
              {fetchingModels() ? "Fetching..." : "Fetch Models"}
            </Button>
            <Show when={editingId()}>
              <Button type="button" size="normal" variant="ghost-muted" onClick={resetForm}>
                Cancel
              </Button>
            </Show>
            <button type="submit" class="claude-projects-add-btn" disabled={saving()}>
              {saving() ? "Syncing..." : editingId() ? "Update Endpoint" : "Add Endpoint"}
            </button>
          </div>
        </form>

        <For each={store.items}>
          {(item) => (
            <div class="settings-provider-row group">
              <div class="settings-provider-lead">
                <div class="settings-provider-main">
                  <span class="settings-provider-name truncate">{item.name}</span>
                  <Badge>{item.apiFormat ?? "openai-compatible"}</Badge>
                  <Badge>{item.baseURL}</Badge>
                  <Show when={item.model}>
                    {(m) => <Badge>{m()}</Badge>}
                  </Show>
                </div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <Button
                  size="normal"
                  variant="ghost-muted"
                  disabled={syncingId() === item.id}
                  onClick={() => void syncExistingEndpoint(item)}
                >
                  {syncingId() === item.id ? "Syncing..." : "Sync Models"}
                </Button>
                <Button size="normal" variant="ghost-muted" onClick={() => startEdit(item)}>
                  Edit
                </Button>
                <Button size="normal" variant="ghost-muted" onClick={() => void removeEndpoint(item.id, item.name)}>
                  Remove
                </Button>
              </div>
            </div>
          )}
        </For>
      </SettingsList>
    </div>
  )
}
