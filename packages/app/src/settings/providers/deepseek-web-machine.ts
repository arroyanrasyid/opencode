export type DeepSeekWebPhase =
  | { readonly type: "idle" }
  | { readonly type: "working"; readonly attempt: number }
  | { readonly type: "failed"; readonly attempt: number; readonly message: string }

export type DeepSeekWebEvent =
  | { readonly type: "start"; readonly attempt: number }
  | { readonly type: "settled"; readonly attempt: number }
  | { readonly type: "failed"; readonly attempt: number; readonly message: string }

/** The section has one serialized action at a time; a stale result never moves the phase. */
export function transition(phase: DeepSeekWebPhase, event: DeepSeekWebEvent): DeepSeekWebPhase {
  if (event.type === "start") return { type: "working", attempt: event.attempt }

  if (!("attempt" in phase) || phase.attempt !== event.attempt) return phase

  if (event.type === "settled") return { type: "idle" }

  return { type: "failed", attempt: event.attempt, message: event.message }
}

export function busy(phase: DeepSeekWebPhase) {
  return phase.type === "working"
}
