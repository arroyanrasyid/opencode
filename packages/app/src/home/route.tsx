import { ScrollView } from "@opencode/ui/scroll-view"
import { Icon } from "@opencode/ui/icon"
import { displayName } from "@opencode/ui/project-avatar"
import { createMediaQuery } from "@solid-primitives/media"
import { useLocation, useNavigate } from "@solidjs/router"
import { createMemo, createSignal, For, Show } from "solid-js"
// import { useLayout } from "@/shell/state/layout"
import { useSettings } from "@/settings/model"
// import { useProjectNavigation } from "@/shell/project-navigation"
import { createProviderTip, ProviderTip } from "@/providers/connect/tip"
import { ServerProvider } from "@/runtime/server/current"
import { useServers } from "@/runtime/server/registry"
// import { ProjectLanding } from "./projects/landing"
import { createHomeController } from "./model"
import { createHomeProjectsController } from "./projects/controller"
import { HomeUtilityNav } from "./projects/view"
import { HomeProjects } from "./projects/region"
import { createHomeScrollController } from "./scroll"
import { createHomeSessionSearchController } from "./sessions/search"
import { createHomeSessionsController } from "./sessions/controller"
import { HomeSessions } from "./sessions/region"

export function Home() {
  const settings = useSettings()
  const location = useLocation()

  return (
    <Show when={settings.ready()}>
      <Show when={location.pathname === "/projects"} fallback={<ClaudeWelcomeView />}>
        <ClaudeProjectsView />
      </Show>
    </Show>
  )
}

function ClaudeProjectsView() {
  const home = createHomeController()
  const navigate = useNavigate()

  const projects = createHomeProjectsController(home, {
    automations: { open: () => navigate("/automations") },
  })

  const [query, setQuery] = createSignal("")

  const entries = createMemo(() => {
    const q = query().trim().toLocaleLowerCase()

    const items = projects.server.list().flatMap((conn) =>
      projects.server.projects(conn).map((project) => ({
        conn,
        project,
        title: displayName(project),
      })),
    )

    if (!q) return items

    return items.filter(
      (item) =>
        item.title.toLocaleLowerCase().includes(q) ||
        item.project.worktree.toLocaleLowerCase().includes(q),
    )
  })

  const addProject = () => {
    const first = projects.server.list()[0]

    if (first) projects.project.choose(first)
  }

  return (
    <div class="claude-projects-screen">
      <div class="claude-projects-container">
        <div class="claude-projects-header">
          <div>
            <h1 class="claude-projects-title">Projects</h1>
            <p class="claude-projects-subtitle">
              Open a project workspace to start a focused coding session.
            </p>
          </div>
          <button
            type="button"
            class="claude-projects-add-btn"
            onClick={addProject}
            disabled={projects.server.list().length === 0}
          >
            <Icon name="plus" class="size-4" />
            <span>New project</span>
          </button>
        </div>

        <div class="claude-projects-search">
          <Icon name="magnifying-glass" class="size-4 text-v2-text-text-faint shrink-0" />
          <input
            type="search"
            class="claude-projects-search-input"
            placeholder="Search projects..."
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
          />
        </div>

        <Show
          when={entries().length > 0}
          fallback={
            <div class="claude-projects-empty">
              <div class="claude-projects-empty-icon">
                <Icon name="folder" class="size-5" />
              </div>
              <p class="claude-projects-empty-title">No projects yet</p>
              <p class="claude-projects-empty-desc">
                {projects.server.list().length === 0
                  ? "Start or connect an OpenCode server to load and add projects."
                  : "Add a project folder to begin working with OpenCode."}
              </p>
              <Show when={projects.server.list().length > 0}>
                <button type="button" class="claude-projects-add-btn" onClick={addProject}>
                  <Icon name="plus" class="size-4" />
                  <span>Add project</span>
                </button>
              </Show>
            </div>
          }
        >
          <div class="claude-projects-grid">
            <For each={entries()}>
              {(item) => (
                <button
                  type="button"
                  class="claude-project-card"
                  onClick={() => projects.project.openNewSession(item.conn, item.project.worktree)}
                >
                  <div class="claude-project-card-top">
                    <span class="claude-project-card-icon">
                      <Icon name="folder" class="size-4" />
                    </span>
                    <span class="claude-project-card-name">{item.title}</span>
                  </div>
                  <p class="claude-project-card-path">{item.project.worktree}</p>
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </div>
  )
}

function ClaudeWelcomeView() {
  const navigate = useNavigate()
  const [prompt, setPrompt] = createSignal("")
  const [mode, setMode] = createSignal<"chat" | "cowork">("chat")
  let inputRef: HTMLTextAreaElement | undefined

  const greeting = () => {
    const hour = new Date().getHours()

    if (hour < 12) return "Good morning"

    if (hour < 18) return "Good afternoon"

    return "Good evening"
  }

  const handleSubmit = () => {
    if (!prompt().trim()) return
    // Without an active project/server, direct user to Projects to pick/connect a workspace.
    navigate("/projects")
  }

  return (
    <div class="claude-welcome-screen">
      <div class="claude-welcome-center">
        <div class="claude-greeting">
          <div class="claude-greeting-row">
            <svg
              class="claude-starburst"
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M12 2L13.8 8.4L19.6 5.2L16.2 10.9L22.5 12.5L16.2 14.1L19.6 19.8L13.8 16.6L12 23L10.2 16.6L4.4 19.8L7.8 14.1L1.5 12.5L7.8 10.9L4.4 5.2L10.2 8.4L12 2Z" />
            </svg>
            <h1 class="claude-greeting-title">{greeting()}</h1>
          </div>
          <p class="claude-greeting-subtitle">OpenCode · Ready when you are</p>
        </div>

        <div class="claude-welcome-composer" data-component="composer">
          <textarea
            ref={inputRef}
            class="claude-welcome-textarea"
            placeholder="How can I help you today?"
            rows={2}
            value={prompt()}
            onInput={(e) => setPrompt(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault()
                handleSubmit()
              }
            }}
          />
          <div class="claude-welcome-toolbar">
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="claude-welcome-icon-btn"
                aria-label="Add project or context"
                onClick={() => navigate("/projects")}
              >
                <Icon name="plus" class="size-4" />
              </button>
              <div class="claude-mode-toggle" role="group" aria-label="Mode">
                <button
                  type="button"
                  class="claude-mode-btn"
                  data-active={mode() === "chat"}
                  onClick={() => setMode("chat")}
                >
                  Chat
                </button>
                <button
                  type="button"
                  class="claude-mode-btn"
                  data-active={mode() === "cowork"}
                  onClick={() => setMode("cowork")}
                >
                  Cowork
                </button>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <button
                type="button"
                class="claude-welcome-model-btn"
                onClick={() => navigate("/projects")}
              >
                <span>OpenCode</span>
                <Icon name="chevron-down" class="size-3.5 opacity-60" />
              </button>
              <button
                type="button"
                data-action="composer-submit"
                class="claude-welcome-submit"
                disabled={!prompt().trim()}
                aria-label="Send message"
                onClick={handleSubmit}
              >
                <Icon name="arrow-up" class="size-4" />
              </button>
            </div>
          </div>
        </div>

        <div class="claude-quick-chips" aria-label="Quick prompts">
          {(
            [
              { label: "Write", prompt: "Help me write " },
              { label: "Learn", prompt: "Explain how " },
              { label: "Code", prompt: "Write code to " },
              { label: "Debug", prompt: "Help me debug " },
              { label: "Plan", prompt: "Create an architecture plan for " },
            ] as const
          ).map((chip) => (
            <button
              type="button"
              class="claude-quick-chip"
              onClick={() => {
                setPrompt(chip.prompt)
                inputRef?.focus()
              }}
            >
              {chip.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// function HomeOverview() {
//   const layout = useLayout()
//   const settings = useSettings()
//   const home = createHomeController()
//   const navigate = useNavigate()

//   const projects = createHomeProjectsController(home, {
//     automations: { open: () => navigate("/automations") },
//   })

//   const sessions = createHomeSessionsController(home)
//   const search = createHomeSessionSearchController(home, sessions, settings.appearance.homeSearch)

//   onMount(() => {
//     // Without a search dialog, Home's search field starts focused.
//     if (layout.home.searchFocus.take() || settings.appearance.homeSearch()) search.query.focus()
//   })

//   return (
//     <HomeView
//       projects={projects}
//       sessions={sessions}
//       search={search}
//       searchInline={settings.appearance.homeSearch()}
//       // The sidebar already lists sessions in side tabs, List and Sessions, so Home drops its project column and picks
//       // the project from the search field instead. Top tabs have no sidebar and keep Home's column.
//       projectScope={settings.appearance.homeSearch() && settings.appearance.tabLayout() === "vertical"}
//       providerTip
//     />
//   )
// }

export function HomeView(props: {
  projects: ReturnType<typeof createHomeProjectsController>
  sessions: ReturnType<typeof createHomeSessionsController>
  search: ReturnType<typeof createHomeSessionSearchController>
  /** The navigation prototype's project picker, at the end of the search field in place of the projects column. */
  projectScope?: boolean
  /** Search filters the list in place rather than opening a results panel. */
  searchInline?: boolean
  providerTip?: boolean
}) {
  const mobile = createMediaQuery("(max-width: 767px)")
  // Between md and lg the projects column has no room beside the sessions, so the picker moves into the search field.
  const tablet = createMediaQuery("(min-width: 768px) and (max-width: 1023px)")
  const scoped = () => props.projectScope || tablet()

  const scroll = createHomeScrollController(props.search.result.groups)

  return (
    <div
      data-slot="home-panel"
      class={`
        mx-[var(--shell-inline-inset,8px)] mb-[var(--shell-bottom-inset,8px)] mt-[var(--shell-top-inset,8px)] flex min-h-0 flex-1 flex-col self-stretch overflow-hidden rounded-[10px]
        bg-v2-background-bg-base shadow-[var(--v2-elevation-raised)]
      `}
    >
      <Show when={mobile() && !props.projectScope}>
        <div class="relative z-40 -mb-3 shrink-0 px-3 pt-3">
          <HomeProjects projects={props.projects} scroll={scroll} dropdown />
        </div>
      </Show>
      <div class="relative flex min-h-0 flex-1 flex-col">
        <ScrollView
          class="isolate min-h-0 flex-1 [container-type:size]"
          thumbContainer={scroll.viewport.thumbTrack()}
          thumbHoverTarget={scroll.viewport.hoverTarget()}
          viewportRef={scroll.viewport.setViewport}
          onScroll={(event) => scroll.viewport.update(event.currentTarget.scrollTop)}
        >
          <div
            class={
              scoped()
                ? "mx-auto grid min-h-full w-full max-w-[768px] grid-rows-[minmax(0,1fr)] px-3 lg:px-6"
                : `
            mx-auto grid min-h-full w-full max-w-[1056px] grid-rows-[auto_minmax(0,1fr)] gap-4 px-3
            max-md:grid-rows-[minmax(0,1fr)] lg:grid-cols-[256px_minmax(0,720px)] lg:grid-rows-1 lg:gap-8 lg:px-6
          `
            }
          >
            <Show when={!mobile() && !scoped()}>
              <HomeProjects projects={props.projects} scroll={scroll} />
            </Show>
            <HomeSessions
              sessions={props.sessions}
              search={props.search}
              scroll={scroll}
              searchScope={
                scoped() ? (
                  <HomeProjects
                    projects={props.projects}
                    dropdown
                    scope
                    // A pick from the column clears the search by pressing outside it, but this picker is inside the
                    // field. Inline search filters the list in place, so the query carries over to the new project.
                    onPick={props.searchInline ? undefined : props.search.query.close}
                  />
                ) : undefined
              }
              searchInline={props.searchInline}
            />
          </div>
        </ScrollView>
        <Show when={props.providerTip}>
          <HomeProviderTip />
        </Show>
      </div>
      <div class="hidden shrink-0 px-3 py-2 md:block lg:hidden" classList={{ "!hidden": props.projectScope }}>
        <HomeUtilityNav
          class="flex"
          onOpenSettings={props.projects.utility.settings}
          onOpenHelp={props.projects.utility.help}
          automations={props.projects.utility.automations}
          language={props.projects.copy.language}
        />
      </div>
    </div>
  )
}

// Home sits outside any server's context, so the tip reads the current server's default Location.
function HomeProviderTip() {
  const servers = useServers()
  const server = createMemo(() => servers.list.find(servers.current))

  return (
    <Show when={server()} keyed>
      {(conn) => (
        <ServerProvider conn={conn}>
          <HomeProviderTipContent />
        </ServerProvider>
      )}
    </Show>
  )
}

function HomeProviderTipContent() {
  const tip = createProviderTip(() => undefined)

  return (
    <>
      <div
        aria-hidden="true"
        data-visible={tip.visible()}
        class="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-v2-background-bg-base from-40% to-transparent opacity-0 transition-opacity duration-[250ms] ease-[cubic-bezier(0.215,0.61,0.355,1)] data-[visible=true]:opacity-100 motion-reduce:transition-none"
      />
      <ProviderTip tip={tip} />
    </>
  )
}
