import { expect, test } from 'claude-code/testing'

const PANE = {
  plugin: 'resume-pi',
  component: 'Pane',
  requestId: 'resume-pi',
  props: {
    title: 'Resume pi',
    isFocused: true,
    bodyColumns: 90,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 24 },
    view: {},
  },
} as const

const session = (n: number, cwd: string) => ({
  path: `/s/${n}.jsonl`, id: `id${n}`, cwd, name: '', first: `修复 bug number ${n}`, last: `last ${n}`,
  turns: n, model: 'gpt-6.1-sol', modified: 1_793_000_000 - n * 3600, parent: '',
})

const PI_CONTEXT = [
  { role: 'user', text: 'fix the bug', toolUses: [] },
  { role: 'assistant', text: 'looking', toolUses: [{ tool_use_id: 'toolu_a', tool: 'Read', input: { file_path: '/x' } }] },
  { role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: 'toolu_a', text: 'x', isError: false }] },
  { role: 'assistant', text: 'found it', toolUses: [] },
]

function harness($: any, on: any) {
  const calls: { args: string[]; stdin?: string }[] = []
  const store = new Map<string, unknown>()
  let transcript: any[] = [{ role: 'user', text: '/resume-pi', toolUses: [] }]
  const commands: string[] = []
  let tokens = 1_000
  let piLeaf = 'aa'
  let live: object = {}
  let elsewhere = ''
  on('command.register', () => ({ value: { command: 'resume-pi' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.focus', () => ({}))
  on('ui.status', () => ({ value: undefined }))
  on('session.cwd', () => ({ value: '/home/user/.pi' }))
  on('session.id', () => ({ value: 'claude-1' }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('session.messages', () => ({ value: transcript }))
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => { store.set(e.key, e.value); return { value: undefined } })
  on('clock.now', () => ({ value: 1_793_010_000_000 }))
  on('clock.sleep', () => ({ value: undefined }))
  let gone = false
  on('fs.exists', () => ({ value: !gone }))
  const toasts: string[] = []
  // As core does: a prompt nothing dropped enters as typed.
  on('prompt.submit', (_: any, e: any) => ({ text: e.text }))
  on('ui.copy', () => ({ value: { isCopied: true } }))
  on('ui.toast', (_: any, e: any) => { toasts.push(e.text ?? String(e)); return { value: undefined } })
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  // As the engine does: /compact raises session.compact through every plugin's hooks.
  on('command.run', async (_: any, e: any) => {
    commands.push(e.args ? `${e.command} ${e.args}` : e.command)
    if (e.command === 'clear') transcript = []
    if (e.command !== 'compact') return { text: '' }
    const done = await $.session.compact({ instructions: e.args, messages: transcript } as any)
    if (done.messages) transcript = [...done.messages]
    return { text: 'Compacted' }
  })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer }))
  on('session.usage', () => ({ value: { startedAt: 0, rateLimits: [], context: { window: 200_000, breakdown: { totalTokens: tokens, rawMaxTokens: 200_000, autoCompactThreshold: 160_000 } } } }))
  on('session.compact', () => ({ messages: [{ role: 'user', text: 'core summary', toolUses: [] }] }))
  on('process.run', (_: any, e: any) => {
    const args = e.argv.slice(3)
    calls.push({ args, stdin: e.init?.stdin })
    const reply = (value: unknown) => ({ value: { exitCode: 0, stdout: JSON.stringify(value), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } })
    if (args[0] === 'list' && args[1] === 'here') return reply({ home: '/home/user', sessions: [session(1, '/home/user/.pi'), { ...session(2, '/home/user/.pi'), ...live, ...(elsewhere ? { cwd: elsewhere } : {}) }] })
    if (args[0] === 'list') return reply({ home: '/home/user', sessions: Array.from({ length: 40 }, (_, i) => session(i + 1, i % 2 ? '/home/user/a' : '/tmp/b')) })
    if (args[0] === 'preview') return reply({ path: args[1], turns: [{ role: 'user', text: 'hello' }] })
    if (args[0] === 'context') return reply({ path: args[1], cwd: '/home/user/.pi', leaf: 'aa', title: 't', messages: PI_CONTEXT })
    if (args[0] === 'leaf') return reply({ leaf: piLeaf })
    if (args[0] === 'append' && gone) return { value: { exitCode: 0, stdout: JSON.stringify({ error: 'Cannot append to session: No such file' }), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
    if (args[0] === 'append') {
      // As the helper does: refuse when the file no longer ends where the caller last saw it.
      const want = JSON.parse(e.init?.stdin ?? '{}').leaf
      if (want && want !== piLeaf) return reply({ appended: 0, leaf: piLeaf, moved: true })
      piLeaf = `leaf${calls.length}`
      return reply({ appended: 1, leaf: piLeaf })
    }
    if (args[0] === 'worktree') return reply({ cwd: '/wt', session: '/wt.jsonl', branch: 'pi/fix-1', dirty: false })
    return reply({ via: 'herdr', command: 'pi' })
  })
  return { calls, store, commands, toasts, removePi: () => { gone = true }, setElsewhere: (cwd: string) => { elsewhere = cwd }, setLive: () => { live = { live: { pane: 'w2:p9', tab: 'w2:t9', label: 'pi-durable', status: 'idle' } } }, piMoves: () => { piLeaf = 'pi-own-turn' }, setTranscript: (t: any[]) => { transcript = t }, setTokens: (n: number) => { tokens = n } }
}

test('typing filters, Enter hands the session to Claude, turns are written back', async ($, on) => {
  const h = harness($, on)
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ key: 'search' })).toBeDefined()
  const rows = (await ui.findAll({ type: 'Button' })).filter(b => b.key?.startsWith('row:'))
  expect(rows.length).toBe(2)

  await ui.input({ key: 'search', text: ':number 2', kind: 'change' })
  expect(await ui.find({ key: 'row:/s/1.jsonl' })).toBeUndefined()

  // Enter: the compaction this mod answers installs pi's context.
  await ui.input({ key: 'search', text: ':number 2', kind: 'submit' })
  expect(h.calls.some(c => c.args[0] === 'context' && c.args[1] === '/s/2.jsonl')).toBe(true)
  expect((h.store.get('link:claude-1') as any)?.pi).toBe('/s/2.jsonl')
  // A fresh session first; pi's branch fits, so no real compaction follows.
  expect(h.commands.filter(c => c !== 'resume-pi')).toEqual(['clear', 'compact resume-pi takeover'])
  await ui.unmount()

  // One Claude turn later, only the new messages reach the pi file.
  h.setTranscript([...PI_CONTEXT, { role: 'user', text: 'now test it', toolUses: [] }, { role: 'assistant', text: 'tests pass', toolUses: [] }])
  await $.turn.complete({ reason: 'answer', answer: 'tests pass', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  const append = h.calls.filter(c => c.args[0] === 'append' && c.args[1] === '/s/2.jsonl').at(-1)
  expect(JSON.parse(append?.stdin ?? '{}').messages?.map((m: any) => m.text)).toEqual(['now test it', 'tests pass'])
})

test('p still opens the session in pi; history and worktree keep working', async ($, on) => {
  const h = harness($, on)
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // Outside `:` search a letter is a command: h switches to all history, the field stays empty.
  await ui.input({ key: 'search', text: 'h', kind: 'change' })
  expect(await ui.find({ type: 'Text', text: /Pi history/ })).toBeDefined()
  expect((await ui.find({ key: 'search' }))?.props.value).toBe('')
  await ui.input({ key: 'search', text: ':number 7', kind: 'change' })
  expect(await ui.find({ key: 'row:/s/8.jsonl' })).toBeUndefined()

  await ui.press({ key: 'open-pi' })
  expect(h.calls.some(c => c.args[0] === 'launch' && c.args[2] === '/s/7.jsonl')).toBe(true)

  await ui.press({ key: 'worktree' })
  expect(h.calls.some(c => c.args[0] === 'launch' && c.args[1] === '/wt' && c.args[2] === '/wt.jsonl')).toBe(true)
  await ui.unmount()
})

test('a pi branch past the compaction threshold is summarized once installed', async ($, on) => {
  const h = harness($, on)
  h.setTokens(170_000)
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: '', kind: 'submit' })
  expect(h.commands.filter(c => c !== 'resume-pi')).toEqual(['clear', 'compact resume-pi takeover', 'compact'])
  await ui.unmount()
})

test('once pi continues the session itself, Claude stops writing back', async ($, on) => {
  const h = harness($, on)
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: '', kind: 'submit' })
  await ui.unmount()
  const appends = () => h.calls.filter(c => c.args[0] === 'append').length

  h.piMoves()
  h.setTranscript([...PI_CONTEXT, { role: 'user', text: 'go on', toolUses: [] }, { role: 'assistant', text: 'done', toolUses: [] }])
  await $.turn.complete({ reason: 'answer', answer: 'done', durationMs: 1, isAborted: false, turnId: 't1' } as any)
  expect((h.store.get('link:claude-1') as any)?.moved).toBe(true)

  // Later turns no longer reach the pi file at all.
  const before = appends()
  h.setTranscript([...PI_CONTEXT, { role: 'user', text: 'more', toolUses: [] }, { role: 'assistant', text: 'ok', toolUses: [] }])
  await $.turn.complete({ reason: 'answer', answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2' } as any)
  expect(appends()).toBe(before)
})

test('a session open in a herdr pi pane takes a second Enter to take over', async ($, on) => {
  const h = harness($, on)
  h.setLive()
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: ':number 2', kind: 'change' })
  const contexts = () => h.calls.filter(c => c.args[0] === 'context').length

  await ui.input({ key: 'search', text: ':number 2', kind: 'submit' })
  expect(contexts()).toBe(0)
  expect(h.commands).not.toContain('clear')

  await ui.input({ key: 'search', text: ':number 2', kind: 'submit' })
  expect(contexts()).toBe(1)
  await ui.unmount()
})

test('after pi moved on, the pane offers that session again first', async ($, on) => {
  const h = harness($, on)
  h.store.set('link:claude-1', { pi: '/s/2.jsonl', title: 't', mark: '', leaf: 'x', moved: true })
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // Unfiltered, the newest session (/s/1) would be first; the stopped one is chosen instead.
  await ui.input({ key: 'search', text: '', kind: 'submit' })
  expect(h.calls.find(c => c.args[0] === 'context')?.args[1]).toBe('/s/2.jsonl')
  await ui.unmount()
})

test('a session from an unrelated folder gets a Claude started there; a subfolder stays here', async ($, on) => {
  const h = harness($, on)
  h.setElsewhere('/home/user/Projects/other')
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: ':number 2', kind: 'change' })
  await ui.input({ key: 'search', text: ':number 2', kind: 'submit' })
  const launched = h.calls.find(c => c.args[0] === 'launch-claude')
  expect(launched?.args.slice(1, 3)).toEqual(['/home/user/Projects/other', '/s/2.jsonl'])
  expect(h.commands).not.toContain('clear')
  await ui.unmount()

  h.setElsewhere('/home/user/.pi/agent')
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: ':number 2', kind: 'change' })
  await ui.input({ key: 'search', text: ':number 2', kind: 'submit' })
  expect(h.commands).toContain('clear')
  await ui.unmount()
})

test('a prompt after pi went on is held and the link stops', async ($, on) => {
  const h = harness($, on)
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: '', kind: 'submit' })
  await ui.unmount()

  // Nothing moved: the prompt enters.
  const entered = await $.prompt.submit({ text: 'keep going' } as any)
  expect((entered as any).drop).toBeUndefined()

  h.piMoves()
  const held = await $.prompt.submit({ text: 'and now?' } as any)
  expect((held as any).drop).toContain('/resume-pi')
  expect((held as any).drop).toContain('back in the box')
  expect((h.store.get('link:claude-1') as any)?.moved).toBe(true)
})

test('a pi file that is gone stops the write-back once, not a toast per turn', async ($, on) => {
  const h = harness($, on)
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: '', kind: 'submit' })
  await ui.unmount()

  h.removePi()
  for (const [i, text] of ['one', 'two'].entries()) {
    h.setTranscript([...PI_CONTEXT, { role: 'user', text, toolUses: [] }, { role: 'assistant', text: `${text}!`, toolUses: [] }])
    await $.turn.complete({ reason: 'answer', answer: 'x', durationMs: 1, isAborted: false, turnId: `t${i}` } as any)
  }
  expect((h.store.get('link:claude-1') as any)?.moved).toBe(true)
  expect(h.toasts.filter(t => t.includes('gone')).length).toBe(1)
  expect(h.toasts.some(t => t.includes('Could not write back'))).toBe(false)
})

test('/pi opens the taken-over session in pi beside Claude, and says so when there is none', async ($, on) => {
  const h = harness($, on)
  await $.session.start({ cwd: '/home/user/.pi', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'pi', args: '' } as any)
  expect(h.calls.some(c => c.args[0] === 'launch')).toBe(false)
  expect(h.toasts.some(t => t.includes('/resume-pi'))).toBe(true)

  await $.command.run({ command: 'resume-pi', args: '' } as any)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'search', text: '', kind: 'submit' })
  await ui.unmount()
  await $.command.run({ command: 'pi', args: '' } as any)
  const launched = h.calls.find(c => c.args[0] === 'launch')
  expect(launched?.args.at(-1)).toBe('--split')
  expect(launched?.args[2]).toBe((h.store.get('link:claude-1') as any)?.pi)
})
