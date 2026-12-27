export type Session = {
  path: string
  id: string
  cwd: string
  name: string
  first: string
  last: string
  turns: number
  model: string
  modified: number
  parent: string
  /** The pi-agent-goal objective the session last recorded, and its status (active, complete, …). */
  goal?: { objective: string; status: string } | null
  /** The herdr pane running pi on this session right now, when there is one. */
  live?: { pane: string; tab: string; label: string; status: string }
}
export type Turn = { role: string; text: string }
export type Preview = { path: string; turns: Turn[] }
export type View = { mode: 'here' | 'all'; cwd: string; query: string }
export type Status = { kind: 'loading' | 'ready' | 'busy' | 'warn' | 'error'; text: string }
/** One Claude message reduced to what identifies it: role, text, tool-call ids. */
export type Mark = string
/**
 * A Claude session that took over a pi session: where its turns go and how far
 * they went. `leaf` is the pi entry its last write ended on (absent in links
 * made before it was kept); `moved` is set once something else continued the
 * file, which stops the write-back; `gone` with it when the file itself went.
 */
export type Link = { pi: string; title: string; mark: Mark; leaf?: string; moved?: boolean; gone?: boolean }

declare module 'claude-code' {
  interface PluginState {
    'resume-pi': {
      view: Shaped<View>
      sessions: Shaped<Session[]>
      selected: string
      status: Shaped<Status>
      preview: Shaped<Preview>
      home: string
      /** The highlighted action Enter runs: `claude` or a command key. */
      action: string
    }
  }
}
