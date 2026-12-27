import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import type { Link, Mark, Preview, Session, Status, View } from '../types'

const PANE = 'resume-pi'
const ROW = 'row:'
const SEARCH = 'search'
const FOOTER = 'open-pi'
const LINK = 'link:'
const TAKEOVER = 'resume-pi takeover'

const view = atom({ plugin: 'resume-pi', key: 'view' } as const, { mode: 'here', cwd: '', query: '' } as View, { shape: 'view-1' })
const sessions = atom({ plugin: 'resume-pi', key: 'sessions' } as const, [] as Session[], { shape: 'sessions-1' })
const selected = atom({ plugin: 'resume-pi', key: 'selected' } as const, '')
const status = atom({ plugin: 'resume-pi', key: 'status' } as const, { kind: 'loading', text: '' } as Status, { shape: 'status-1' })
const preview = atom({ plugin: 'resume-pi', key: 'preview' } as const, { path: '', turns: [] } as Preview, { shape: 'preview-1' })
const home = atom({ plugin: 'resume-pi', key: 'home' } as const, '')
const action = atom({ plugin: 'resume-pi', key: 'action' } as const, 'claude')

type $ = EngineInterface

// ---------------------------------------------------------------- helper

async function helper($: $, args: string[], timeoutMs = 120_000, stdin?: string): Promise<any> {
  const script = `${$.plugin.root}/scripts/pi_sessions.py`
  const run = await $.process.run(['python3', '-I', script, ...args], { timeoutMs, stdin })
  let parsed: any
  try {
    parsed = JSON.parse(run.stdout)
  } catch {
    throw new Error((run.stderr || run.stdout || 'helper failed').trim().split('\n').pop())
  }
  if (parsed.error) throw new Error(parsed.error)
  return parsed
}

// ---------------------------------------------------------------- text

function cells(ch: string): number {
  const c = ch.codePointAt(0) ?? 0
  if (c < 0x1100) return 1
  return (c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x1f300 && c <= 0x1faff) || (c >= 0x20000 && c <= 0x3fffd) ? 2 : 1
}

function width(text: string): number {
  let n = 0
  for (const ch of text) n += cells(ch)
  return n
}

/** Cut to `max` cells with an ellipsis, then pad to exactly `max`. */
function fit(text: string, max: number): string {
  if (max <= 0) return ''
  let used = 0
  let outText = ''
  const isLong = width(text) > max
  const room = isLong ? max - 1 : max
  for (const ch of text) {
    const w = cells(ch)
    if (used + w > room) break
    outText += ch
    used += w
  }
  if (isLong) {
    outText += '…'
    used += 1
  }
  return outText + ' '.repeat(Math.max(0, max - used))
}

function ago(seconds: number, now: number): string {
  const s = Math.max(0, now / 1000 - seconds)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  if (s < 86400 * 30) return `${Math.floor(s / 86400)}d ago`
  const d = new Date(seconds * 1000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function tilde(path: string, homeDir: string): string {
  return homeDir && (path === homeDir || path.startsWith(homeDir + '/')) ? '~' + path.slice(homeDir.length) : path
}

/** The name pi shows splits at the badge write-back keeps after it (`<name> ⇄ claude*4t*2f`). */
const BADGE = ' ⇄ '

function title(s: Session): string {
  const name = s.name.split(BADGE)[0] ?? ''
  return name || s.first || '(untitled)'
}

/** How much Claude worked in the session, as the name's badge says; '' when it never took over. */
function badgeOf(s: Session): string {
  const at = s.name.indexOf(BADGE)
  return at < 0 ? '' : s.name.slice(at + BADGE.length)
}

function shortModel(model: string): string {
  return model.replace(/^auto\//, '')
}

function shellQuote(text: string): string {
  return /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, `'\\''`)}'`
}

/** The field holds `:words` while searching; anything else is a command key. */
function filterOf(field: string): string {
  return field.startsWith(':') ? field.slice(1) : ''
}

function visible(all: Session[], v: View): Session[] {
  const q = filterOf(v.query).trim().toLowerCase()
  if (!q) return all
  const words = q.split(/\s+/)
  return all.filter(s => {
    const hay = `${s.name} ${s.first} ${s.last} ${s.cwd} ${s.model} ${s.goal?.objective ?? ''}`.toLowerCase()
    return words.every(w => hay.includes(w))
  })
}

// ---------------------------------------------------------------- actions

async function load($: $, mode: View['mode'], cwd: string, prefer?: string, why = 'pi went on') {
  await update($, status, () => ({ kind: 'loading', text: mode === 'here' ? 'Reading sessions…' : 'Indexing every pi session on this machine…' }))
  try {
    const result = await helper($, mode === 'here' ? ['list', 'here', cwd] : ['list', 'all'])
    const list: Session[] = result.sessions
    // The session to offer again lives in another folder: look for it in all of history.
    if (prefer && mode === 'here' && !list.some(s => s.path === prefer)) {
      await update($, view, (old): View => ({ ...old, mode: 'all' }))
      return load($, 'all', cwd, prefer, why)
    }
    await update($, home, () => result.home)
    await update($, sessions, () => list)
    const first = list.find(s => s.path === prefer) ?? list[0]
    const again = first && first.path === prefer
    // One warning, one ⏎: offering it again already says pi went on, open in a pane or not.
    if (again && first.live) armed = first.path
    await update($, status, () => !again
      ? { kind: 'ready', text: '' }
      : { kind: 'warn', text: first.live ? `${why} (pane ${paneName(first.live)}) · ⏎ takes over again` : `${why} · ⏎ takes over again` })
    await update($, selected, () => first?.path ?? '')
    if (first) void showPreview($, first.path)
  } catch (error) {
    await update($, status, () => ({ kind: 'error', text: String((error as Error).message) }))
  }
}

async function showPreview($: $, path: string) {
  try {
    const result = await helper($, ['preview', path], 20_000)
    if ((await read($, selected)) === path) await update($, preview, () => result as Preview)
  } catch {
    await update($, preview, () => ({ path, turns: [] }))
  }
}

async function pick($: $): Promise<Session | undefined> {
  const path = await read($, selected)
  return (await read($, sessions)).find(s => s.path === path)
}

async function launch($: $, cwd: string, session: string, label: string, surface: any, beside = false): Promise<string> {
  const result = await helper($, ['launch', cwd, session, label, ...(beside ? ['--split'] : [])], 20_000)
  if (result.via === 'none') {
    await $.ui.copy({ text: result.command, surface })
    return 'No terminal to open; the command is on your clipboard'
  }
  if (result.via === 'herdr-focus') return 'already open in pi there; switched to its herdr tab'
  if (result.via === 'herdr-split') return 'opened in pi to the right'
  return result.via === 'herdr' ? 'opened in a new herdr tab' : result.via === 'tmux' ? 'opened in a new tmux window' : 'opened in a new terminal'
}

async function openInPi($: $, s: Session | undefined, surface: any) {
  if (!s) return
  await update($, status, () => ({ kind: 'busy', text: `Resuming “${fit(title(s), 40).trim()}”…` }))
  try {
    const how = await launch($, s.cwd, s.path, fit(title(s), 24).trim(), surface)
    $.ui.toast(`π Resumed “${fit(title(s), 40).trim()}” · ${how}`)
    await update($, status, () => ({ kind: 'ready', text: '' }))
    await $.ui.close({ id: PANE })
  } catch (error) {
    await update($, status, () => ({ kind: 'error', text: String((error as Error).message) }))
  }
}

async function worktree($: $, s: Session | undefined, surface: any) {
  if (!s) return
  await update($, status, () => ({ kind: 'busy', text: 'Creating an isolated worktree and forking the session…' }))
  try {
    const made = await helper($, ['worktree', s.path], 120_000)
    const how = await launch($, made.cwd, made.session, made.branch.replace(/^pi\//, ''), surface)
    const note = made.dirty ? ' (uncommitted changes stayed in the original checkout)' : ''
    $.ui.toast(`π Worktree ${made.branch} · ${how}${note}`)
    await update($, status, () => ({ kind: 'ready', text: '' }))
    await $.ui.close({ id: PANE })
  } catch (error) {
    await update($, status, () => ({ kind: 'error', text: String((error as Error).message) }))
  }
}

async function toggle($: $) {
  const v = await read($, view)
  const mode: View['mode'] = v.mode === 'here' ? 'all' : 'here'
  await update($, view, old => ({ ...old, mode, query: '' }))
  await update($, preview, () => ({ path: '', turns: [] }))
  await load($, mode, v.cwd)
}

// ---------------------------------------------------------------- claude bridge
//
// Takeover: a /clear starts a fresh session, and pi's branch fills it through a
// compaction this mod answers itself; a real one follows only if it overflows.
// Write-back: after each turn, the Claude messages past the last synced one are
// appended to the pi file, so pi resumes from there.

/** The messages a takeover compaction installs; set only while it runs. */
let installing: SessionMessage[] | undefined
/** Set by the compaction hook once it installed them. */
let installed = false
/** Serializes write-backs so two turn ends never append the same messages. */
let syncing: Promise<void> = Promise.resolve()

function mark(m: SessionMessage): Mark {
  return JSON.stringify([m.role, m.text, m.toolUses.map(u => u.tool_use_id), (m.toolResults ?? []).map(r => r.tool_use_id)])
}

/**
 * The messages after the one `last` marks: what the pi file has not seen yet.
 * Returns undefined when `last` is no longer in the transcript.
 */
function freshSince(all: readonly SessionMessage[], last: Mark): SessionMessage[] | undefined {
  const at = all.map(mark).lastIndexOf(last)
  return at < 0 ? [...all] : all.slice(at + 1)
}

async function linkOf($: $): Promise<[string, Link | undefined]> {
  const key = LINK + (await $.session.id())
  return [key, (await $.store.get(key)) as Link | undefined]
}

function sync($: $, all?: readonly SessionMessage[]): Promise<void> {
  syncing = syncing.then(async () => {
    const [key, link] = await linkOf($)
    if (!link || link.moved) return
    const messages = all ?? (await $.session.messages())
    const fresh = freshSince(messages, link.mark)
    let leaf = link.leaf
    if (fresh?.length) {
      const wrote = await helper($, ['append', link.pi], 20_000, JSON.stringify({ messages: fresh, model: await $.session.model(), leaf }))
      if (wrote.moved) {
        await $.store.set(key, { ...link, moved: true })
        $.ui.status(`π ⇸ pi moved on · ${fit(link.title, 24).trim()}`)
        $.ui.toast('π The pi session went on without Claude; write-back stopped. /resume-pi to take it over again.')
        return
      }
      leaf = wrote.leaf
    }
    const last = messages.at(-1)
    if (last) await $.store.set(key, { ...link, mark: mark(last), leaf })
  }).catch(async error => {
    // A pi file gone (deleted, moved) fails every turn: stop once instead of a toast per turn.
    const [key, link] = await linkOf($)
    if (link && !(await $.fs.exists(link.pi))) {
      await $.store.set(key, { ...link, moved: true, gone: true })
      $.ui.status(`π ⇸ pi session gone · ${fit(link.title, 24).trim()}`)
      $.ui.toast(`π ${link.pi} is gone; write-back stopped.`)
      return
    }
    $.ui.toast(`π Could not write back to pi: ${(error as Error).message}`)
  }).catch(() => undefined)
  return syncing
}

function remark($: $, tail: SessionMessage): Promise<void> {
  syncing = syncing.then(async () => {
    const [key, link] = await linkOf($)
    if (link) await $.store.set(key, { ...link, mark: mark(tail) })
  })
  return syncing
}

/** True when the context reached the point where Claude would compact anyway. */
async function overfull($: $): Promise<boolean> {
  const { context } = await $.session.usage({ breakdown: 'summary' })
  const b = context.breakdown
  if (!b) return false
  return b.totalTokens >= (b.autoCompactThreshold ?? b.rawMaxTokens * 0.8)
}

/** The live session one Enter already warned about; the next Enter on it takes over anyway. */
let armed: string | undefined
/** True from a takeover's start to its end: the pane is closed, and nothing starts another. */
let handing = false

/** True when one folder holds the other: Claude in either can work on the other's files. */
function related(a: string, b: string): boolean {
  const [x, y] = [a.replace(/\/+$/, ''), b.replace(/\/+$/, '')]
  return x === y || x.startsWith(y + '/') || y.startsWith(x + '/')
}

function paneName(live: NonNullable<Session['live']>): string {
  return live.label || live.pane
}

async function takeover($: $, s: Session | undefined) {
  if (!s || handing) return
  // pi still runs on it in a herdr pane: whichever side writes second stops the other's write-back.
  if (s.live && armed !== s.path) {
    armed = s.path
    await update($, status, () => ({ kind: 'warn', text: `Open in pi (pane ${paneName(s.live!)}) · ⏎ again takes over anyway · p goes there` }))
    return
  }
  armed = undefined
  // A session from another project gets a Claude of its own, started in its folder: tools,
  // paths and git there are what the pi turns refer to. Inside or around this one, stay.
  const here = await $.session.cwd()
  if (s.cwd && !related(s.cwd, here) && (await $.fs.exists(s.cwd))) {
    const name = fit(title(s), 24).trim()
    const started = await helper($, ['launch-claude', s.cwd, s.path, `claude ${name}`], 20_000)
    if (started.via !== 'none') {
      await $.ui.close({ id: PANE })
      $.ui.toast(`π Claude takes over “${name}” in ${s.cwd} · ${started.via === 'herdr' ? 'new herdr tab' : started.via === 'tmux' ? 'new tmux window' : 'new terminal'}`)
      return
    }
  }
  handing = true
  let cleared = false
  const name = fit(title(s), 40).trim()
  // Close first: what the person types meanwhile belongs in the prompt, not in the pane's
  // search, where a letter is a command key and a second ⏎ would start this over.
  await $.ui.close({ id: PANE })
  $.ui.status(`π ◌ handing “${fit(name, 24).trim()}” to Claude…`)
  try {
    // pi's branch may outgrow this model's window (a 1M session onto a 200k model): leave room
    // for the system prompt, tools and replies; the helper drops the oldest messages past it.
    const { context: room } = await $.session.usage()
    const ctx = await helper($, ['context', s.path, String(Math.floor(room.window * 0.7))], 60_000)
    // pi gets a session of its own; the one Claude was in stays whole for /resume.
    await $.command.run({ command: 'clear' })
    cleared = true
    // The engine compacts nothing in an empty conversation: give it one row to replace.
    if (!(await $.session.messages()).length) {
      await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: `[resume-pi] loading pi session ${s.path}` }] } })
    }
    installing = ctx.messages as SessionMessage[]
    installed = false
    // /compact as the person would run it: the compaction is core's event, so
    // this mod's own session.compact hook sees it (a $.session.compact would not).
    try {
      await $.command.run({ command: 'compact', args: TAKEOVER })
    } finally {
      installing = undefined
    }
    if (!installed) throw new Error('the compaction did not take the pi context')
    const sessionId = await $.session.id()
    const last = (await $.session.messages()).at(-1)
    const noted = await helper($, ['append', s.path], 20_000, JSON.stringify({ messages: [], note: { claudeSession: sessionId, cwd: await $.session.cwd() }, leaf: ctx.leaf }))
    if (noted.moved) throw new Error('pi wrote to this session while it loaded; take it over again')
    await $.store.set(LINK + sessionId, { pi: s.path, title: name, mark: last ? mark(last) : '', leaf: noted.leaf } satisfies Link)
    // pi's branch goes in whole; summarize it only when it would not fit.
    const squeezed = await overfull($)
    if (squeezed) await $.command.run({ command: 'compact' })
    const moved = ctx.cwd && ctx.cwd !== here ? ` · pi worked in ${ctx.cwd}, Claude runs in ${here}` : ''
    await $.session.append({
      message: { type: 'system', content: [{ type: 'text', text: `π Claude took over “${name}” (${ctx.messages.length} messages, no thinking${ctx.dropped ? `, ${ctx.dropped} oldest left out` : ''}${squeezed ? ', compacted to fit' : ''}). Each turn is written back to ${s.path}${moved}` }] },
    })
    $.ui.status(`π ⇄ ${fit(name, 24).trim()}`)
    // The notice above stays in the transcript but is not drawn: say what the person must know.
    const caveats = [
      ctx.dropped && `${ctx.dropped} oldest messages left out to fit`,
      squeezed && 'compacted to fit',
      ctx.cwd && ctx.cwd !== here && `pi worked in ${ctx.cwd}`,
    ].filter(Boolean)
    if (caveats.length) $.ui.toast(`π Took over “${fit(name, 24).trim()}” · ${caveats.join(' · ')}`)
  } catch (error) {
    // Past the /clear the conversation Claude was in is one /resume away; say so.
    const back = cleared ? ' · /resume returns to the conversation before' : ''
    $.ui.toast(`π Could not hand “${name}” to Claude: ${(error as Error).message}${back}`)
    await showLink($)
  } finally {
    handing = false
  }
}

/** The status line for this session's link: writing back, stopped, or none. */
async function showLink($: $) {
  const [, link] = await linkOf($)
  const why = link?.gone ? 'pi session gone' : 'pi moved on'
  $.ui.status(!link ? undefined : link.moved ? `π ⇸ ${why} · ${fit(link.title, 24).trim()}` : `π ⇄ ${fit(link.title, 24).trim()}`)
}

/** Drops a pending takeover warning once the selection leaves its session. */
async function disarm($: $) {
  if (!armed) return
  armed = undefined
  await update($, status, (old): Status => (old.kind === 'warn' ? { kind: 'ready', text: '' } : old))
}

async function move($: $, by: number) {
  const list = visible(await read($, sessions), await read($, view))
  const sel = await read($, selected)
  const index = list.findIndex(s => s.path === sel)
  const next = list[Math.max(0, Math.min(list.length - 1, (index < 0 ? 0 : index) + by))]
  if (next && next.path !== sel) {
    await disarm($)
    await update($, selected, () => next.path)
    void showPreview($, next.path)
  }
}

/** Which element of the pane holds the ring, as the last `ui.focus` left it. */
let ringAt: string | undefined

async function copyCmd($: $, s: Session | undefined, surface: any) {
  if (!s) return
  const text = `cd ${shellQuote(s.cwd)} && pi --session ${shellQuote(s.path)}`
  const copied = await $.ui.copy({ text, surface })
  $.ui.toast(copied.isCopied ? 'π Resume command copied' : `π ${text}`)
}

/** Each command key and its footer Button: typed outside `:` search, or pressed. */
const ACTIONS = [
  { hotkey: 'claude', key: 'claude', label: 'Claude takes over', short: 'Claude' },
  { hotkey: 'p', key: FOOTER, label: 'open in pi', short: 'pi' },
  { hotkey: 'w', key: 'worktree', label: 'worktree', short: 'tree' },
  { hotkey: 'h', key: 'history', label: 'all history', short: 'all' },
  { hotkey: 'c', key: 'copy', label: 'copy cmd', short: 'copy' },
  { hotkey: 'r', key: 'refresh', label: 'refresh', short: '↻' },
] as const

async function act($: $, hotkey: string, surface: any) {
  if (handing) return
  switch (hotkey) {
    case 'claude': return takeover($, await pick($))
    case 'p': return openInPi($, await pick($), surface)
    case 'w': return worktree($, await pick($), surface)
    case 'h': return toggle($)
    case 'c': return copyCmd($, await pick($), surface)
    case 'r': {
      const v = await read($, view)
      return load($, v.mode, v.cwd)
    }
  }
}

// ---------------------------------------------------------------- hooks

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'resume-pi',
      description: 'Hand a pi session to Claude (type to search, ⏎ take over, p open in pi, w worktree)',
    })
    await $.command.register({
      name: 'pi',
      description: 'Go on in pi: open the pi session this Claude took over beside this pane, its turns written back',
    })
    // Warm the index so the first open is instant.
    void helper($, ['list', 'all']).catch(() => undefined)
    // A resumed Claude session keeps writing back to the pi session it took over.
    await showLink($)
    // Started by launch-claude for a session of this folder: take it over once the start is done.
    void (async () => {
      const pending = await helper($, ['pending'])
      if (!pending.session) return
      await $.clock.sleep(500)
      await takeover($, pending.session as Session)
    })().catch(error => $.ui.toast(`π Could not take over the pi session: ${(error as Error).message}`))

    return next(e)
  })

  on('session.compact', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    if (installing && e.instructions === TAKEOVER) {
      installed = true
      return { messages: installing }
    }
    // Claude compacting its own context: flush what pi lacks while it is still whole.
    if (e.trigger === 'precompute') return next(e)
    await sync($, e.messages)
    const result = await next(e)
    // The summary stands in for what pi already has: resume from its new tail.
    const tail = result.messages?.at(-1)
    if (tail) await remark($, tail)

    return result
  }).catch(($, e, next) => next(e))

  // A prompt to a Claude whose pi session went on would be answered on a stale context and
  // never written back: hold it (the engine leaves the text in the box) and say how to take over again.
  on('prompt.submit', async ($, e, next) => {
    if (e.command || e.isMeta) return next(e)
    await syncing
    const [key, link] = await linkOf($)
    if (!link?.leaf || link.moved) return next(e)
    const now = await helper($, ['leaf', link.pi], 5_000)
    if (now.leaf === link.leaf) return next(e)
    await $.store.set(key, { ...link, moved: true })
    await showLink($)
    return { drop: 'π pi went on in this session since Claude last wrote back. /resume-pi takes it over again from there; your prompt is back in the box.' }
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined) await sync($)

    return result
  })

  // The way back: pi on the session this Claude writes to, beside it, from where Claude stopped.
  on('command.run', { command: 'pi' }, async $ => {
    const [, link] = await linkOf($)
    if (!link) {
      $.ui.toast('π This Claude session took over no pi session; /resume-pi picks one')
      return {}
    }
    await syncing
    const info = await helper($, ['info', link.pi]).catch(() => ({}))
    const name = fit(link.title, 24).trim()
    const how = await launch($, info.cwd || (await $.session.cwd()), link.pi, name, undefined, true)
    $.ui.toast(`π “${name}” · ${how}${link.moved ? '' : ' · Claude writes back until pi goes on'}`)
    return {}
  })

  on('command.run', { command: 'resume-pi' }, async $ => {
    const cwd = await $.session.cwd()
    const mode: View['mode'] = 'here'
    await update($, view, () => ({ mode, cwd, query: '' }))
    await update($, preview, () => ({ path: '', turns: [] }))
    await update($, sessions, () => [])
    ringAt = undefined
    armed = undefined
    await update($, action, () => 'claude')
    await $.ui.open({ id: PANE, title: 'Resume pi', focus: true, closeOnEscape: true, rows: 24 })
    // Write-back stopped because pi went on: offer that session again, from pi's latest.
    const [, link] = await linkOf($)
    void load($, mode, cwd, link?.moved ? link.pi : undefined, link?.gone ? 'write-back stopped' : 'pi went on')

    return {}
  })

  // The ring stays on the search field so typing always filters; ↑/↓ out of
  // it move the selection instead. Past the last row it reaches the footer.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const target = e.element
    if (e.origin.kind === 'person' && ringAt === SEARCH && target !== SEARCH) {
      const list = visible(await read($, sessions), await read($, view))
      const sel = await read($, selected)
      const index = list.findIndex(s => s.path === sel)
      // Shift+Tab is the one move that lands on the pane's close mark (no element).
      if (target === undefined) {
        await update($, action, current => {
          const at = ACTIONS.findIndex(a => a.hotkey === current)
          return ACTIONS[(at + 1) % ACTIONS.length]?.hotkey ?? 'claude'
        })
        return { deny: 'action cycled' }
      }
      // ↓ and Tab both land on the first row; neither leaves the field.
      if (target.startsWith(ROW)) {
        await move($, 1)
        return { deny: 'selection moved' }
      }
      if (list.length) {
        await move($, -1)
        return { deny: 'selection moved' }
      }
    } else if (e.origin.kind === 'person' && target?.startsWith(ROW)) {
      // Coming back up from the footer: return to the field.
      const moved = await next({ ...e, element: SEARCH })
      if (!moved.deny) ringAt = SEARCH
      return moved
    }
    const moved = await next(e)
    if (!moved.deny) ringAt = target

    return moved
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const Input = 'Input' in ui ? ui.Input : undefined
    const v = await read($, view)
    const st = await read($, status)
    const all = await read($, sessions)
    const sel = await read($, selected)
    const pv = await read($, preview)
    const homeDir = await read($, home)
    const picked = await read($, action)
    const chosen = ACTIONS.find(a => a.hotkey === picked) ?? ACTIONS[0]
    const now = await $.clock.now()

    const cols = Math.max(30, e.props.bodyColumns)
    const isAll = v.mode === 'all'
    const list = visible(all, v)
    const index = Math.max(0, list.findIndex(s => s.path === sel))
    const current = list[index]

    // A narrow pane (a split beside the chat) gets one-line header and search, so nothing wraps.
    const narrow = cols < 60
    // Full labels when they fit one row, else short ones (which wrap onto a second only when narrow).
    const labelOf = (a: typeof ACTIONS[number], short: boolean) =>
      a.hotkey === 'h' && isAll ? (short ? 'here' : 'this dir') : a.hotkey === 'claude' || short ? a.short : a.label
    const rowOf = (short: boolean) => ACTIONS.reduce((n, a) => n + width(labelOf(a, short)) + (a.hotkey.length === 1 ? 3 : 0) + 2, -2)
    const roomy = rowOf(false) <= cols

    // Rows go by priority, so a short split still shows what matters: the search always, the
    // status (it says why ⏎ waited), the selected row; then title, actions, rules, hint, rows, preview.
    const hasStatus = st.kind === 'busy' || st.kind === 'warn' || st.kind === 'error'
    let room = (e.props.scroll.bodyRows || 24) - 1
    const take = (n: number) => (room >= n ? ((room -= n), true) : false)
    const showStatus = hasStatus && take(1)
    const showList = take(1)
    const showTitle = take(1)
    const showActions = take(roomy || rowOf(true) <= cols ? 1 : 2)
    const showRules = take(2)
    const showHint = !narrow && take(1)
    const more = Math.min(Math.max(0, list.length - 1), 2, room)
    room -= more
    const previewRows = room >= 2 ? Math.min(5, room) : 0
    room -= previewRows
    const listRows = showList ? 1 + more + Math.min(Math.max(0, list.length - 1 - more), room) : 0
    const start = Math.max(0, Math.min(index - Math.floor(listRows / 2), list.length - listRows))
    const shown = list.slice(start, start + listRows)

    // Narrow rows keep only the age: the preview below names the folder and turns.
    const metaOf = (s: Session) => narrow
      ? ago(s.modified, now).padStart(8)
      : isAll
        ? `${fit(tilde(s.cwd, homeDir), Math.min(28, Math.floor(cols * 0.3)))}  ${ago(s.modified, now).padStart(8)}`
        : `${ago(s.modified, now).padStart(8)} · ${String(s.turns).padStart(3)} turns`
    const metaWidth = shown[0] ? width(metaOf(shown[0])) : 0
    const badgeWidth = Math.max(0, ...shown.map(s => width(badgeOf(s))))
    const titleWidth = Math.max(6, cols - metaWidth - 4 - (badgeWidth ? badgeWidth + 1 : 0))

    const count = list.length ? `${index + 1}/${list.length}` : '0'
    const heading = isAll ? 'Pi history' : 'Resume pi'
    const where = fit(isAll ? 'all projects' : tilde(v.cwd, homeDir), cols - width(`π ${heading}  ·    ·  ${count}`) - 1).trimEnd()

    const header = (
      <Box flexDirection="column">
        {showTitle && (
          <Box>
            <Text color="claude" bold>π </Text>
            <Text bold>{heading}</Text>
            <Text dimColor>{`  ·  ${where}  ·  ${count}`}</Text>
          </Box>
        )}
        {showRules && <Text dimColor>{'─'.repeat(cols)}</Text>}
      </Box>
    )

    const search = Input && (
      <Input
        key={SEARCH}
        label="⌕ "
        placeholder={narrow ? ': search' : ': to search · p w h c r act'}
        value={v.query}
        submitLabel={chosen.hotkey === 'h' && isAll ? 'this dir' : narrow ? chosen.label.split(' ')[0] : chosen.label}
        autoFocus
        onInput={async (value: string, input) => {
          if (value && !value.startsWith(':')) {
            // Command mode: run the key's action and give the field back empty.
            // Draw the typed text first: redrawing '' over a drawn '' leaves the field as typed.
            await update($, view, old => ({ ...old, query: value }))
            await $.clock.sleep(30)
            await update($, view, old => ({ ...old, query: '' }))
            await act($, value.slice(-1).toLowerCase(), input.surface)
            return
          }
          await update($, view, old => ({ ...old, query: value }))
          // Keep the selection inside what the filter leaves.
          const left = visible(all, { ...v, query: value })
          const top = left[0]
          if (top && !left.some(s => s.path === sel)) {
            await update($, selected, () => top.path)
            void showPreview($, top.path)
          }
        }}
        onSubmit={async (value: string, input) => {
          if (chosen.hotkey !== 'claude') return act($, chosen.hotkey, input.surface)
          const left = visible(all, { ...v, query: value })
          await takeover($, left.find(s => s.path === sel) ?? left[0])
        }}
      />
    )

    let body
    if (st.kind === 'loading') {
      body = <Text dimColor>{`  ${st.text}`}</Text>
    } else if (list.length === 0) {
      body = (
        <Box flexDirection="column">
          <Text dimColor>{v.query ? '  No session matches that filter.' : `  No pi sessions in ${where} yet.`}</Text>
          {!isAll && <Text dimColor>  Press h to browse every pi session on this machine.</Text>}
        </Box>
      )
    } else {
      body = (
        <Box flexDirection="column">
          {shown.map(s => (
            <Button
              key={ROW + s.path}
              plain
              onPress={() => takeover($, s)}
            >
              {s.path === sel ? '▸' : ' '}
              {s.live ? <Text color="success">●</Text> : ' '}
              {fit(title(s), titleWidth)}
              {badgeWidth > 0 && <Text color="claude">{' ' + badgeOf(s).padStart(badgeWidth)}</Text>}
              <Text dimColor>{'  ' + metaOf(s)}</Text>
            </Button>
          ))}
        </Box>
      )
    }

    const details = current && previewRows >= 2 && (
      <Box flexDirection="column">
        <Text dimColor>{'─'.repeat(cols)}</Text>
        <Text dimColor wrap="truncate">
          {[current.live && `● open in pi · pane ${paneName(current.live)}`, tilde(current.cwd, homeDir), shortModel(current.model), `${current.turns} turns`, ago(current.modified, now)].filter(Boolean).join('  ·  ')}
        </Text>
        {current.goal && previewRows > 2 && (
          <Text wrap="truncate">
            <Text color={current.goal.status === 'active' ? 'claude' : 'subtle'}>◎ </Text>
            <Text dimColor={current.goal.status !== 'active'}>{current.goal.objective}</Text>
            {current.goal.status !== 'active' && <Text dimColor>{`  · ${current.goal.status}`}</Text>}
          </Text>
        )}
        {(pv.path === current.path ? pv.turns.slice(-Math.min(3, previewRows - 2 - (current.goal ? 1 : 0))) : []).filter(() => previewRows > 2).map(t => (
          <Text wrap="truncate" dimColor={t.role !== 'user'}>
            <Text color={t.role === 'user' ? 'claude' : 'subtle'}>{t.role === 'user' ? '❯ ' : '  '}</Text>
            {t.text}
          </Text>
        ))}
        {pv.path !== current.path && previewRows > 2 && <Text dimColor>  …</Text>}
      </Box>
    )

    const statusLine = st.kind === 'busy'
      ? <Text color="warning">{`◌ ${st.text}`}</Text>
      : st.kind === 'warn'
        ? <Text color="warning" wrap="truncate">{`● ${st.text}`}</Text>
      : st.kind === 'error'
        ? <Text color="error" wrap="truncate">{`✗ ${st.text}`}</Text>
        : null

    const footer = (
      <Box flexDirection="column">
        {showRules && <Text dimColor>{'─'.repeat(cols)}</Text>}
        {showStatus && statusLine}
        {showHint && <Text dimColor wrap="truncate">{`${filterOf(v.query) || v.query === ':' ? 'searching · ⌫ past : to leave' : ': search'} · ↑↓ select · ⇧Tab action · ⏎ run`}</Text>}
        {showActions && <Box flexWrap="wrap" columnGap={2}>
          {ACTIONS.map(a => (
            <Button key={a.key} plain hotkey={a.hotkey.length === 1 ? a.hotkey : undefined} dimColor={a !== chosen} onPress={press => act($, a.hotkey, press.surface)}>
              <Text inverse={a === chosen}>{labelOf(a, !roomy)}</Text>
            </Button>
          ))}
        </Box>}
      </Box>
    )

    return (
      <Box flexDirection="column">
        {header}
        {search}
        {body}
        {details}
        {footer}
      </Box>
    )
  })
}
