import { describe, expect, mock, test } from 'claude-code/testing'

type Registered = { name: string; description: string; isDeferred?: boolean }
type Test = Parameters<typeof test>[1]
type Engine = Parameters<Test>[0]
type On = Parameters<Test>[1]

const PROGRESS = 'mcp__tqdm-claude__progress'
const BRIEF = 'Read these five files, summarise each one, then write a ten-line report.'

/** The engine beneath the plugin, with what a session start needs. */
function world(on: On) {
  mock.clock(on, { now: 1_000_000 })
  mock.env(on, { WT_SESSION: 'test', OS: 'Windows_NT' })
}

/** What the plugin registers when a session starts: the only text every subagent reads about `progress`. */
async function registeredTools($: Engine, on: On) {
  const registered: Registered[] = []

  world(on)
  on('tool.register', ($, e) => {
    registered.push(e as never)

    return { value: undefined } as never
  })
  on('command.register', () => ({ value: undefined }) as never)
  on('session.start', () => ({ cwd: 'C:\\work' }) as never)
  await ($ as never as { session: { start(input: object): Promise<unknown> } }).session.start({ cwd: 'C:\\work' })

  return registered
}

/**
 * The prompts subagents start with, once every hook has had its say: one per brief, in order.
 * `traits` is what the main conversation's prompt was composed with (`bare`: no plugin section in it).
 */
async function promptsReaching($: Engine, on: On, briefs: string[], traits: string[] = []): Promise<string[]> {
  const reached: string[] = []

  world(on)
  on('prompt.compose', () => ({ sections: [] }))
  on('agent.spawn' as never, (($: unknown, e: { prompt: string }) => {
    reached.push(e.prompt)

    return { model: 'claude-opus-5-5' }
  }) as never)
  await $.prompt.compose({ model: 'claude-opus-5-5', promptModel: 'claude-opus-5-5', surfaces: ['terminal'], tools: ['Agent'], outputStyle: null, traits })

  for (const prompt of briefs) {
    await ($ as never as { agent: { spawn(input: object): Promise<unknown> } }).agent.spawn({
      tool_use_id: 't1',
      prompt,
      description: 'Summarise files',
      subagentType: 'general-purpose',
    })
  }

  return reached
}

describe('the progress tool tells a subagent to use it', () => {
  test('its description is an order to report from the start, not a hint', async ($, on) => {
    const tool = (await registeredTools($, on)).find(one => one.name === 'progress')

    expect(tool).toBeDefined()
    expect(tool?.isDeferred).toBe(false)
    // Subagents read this and nothing else about the tool: it must say when to call it, first.
    expect(tool?.description).toMatch(/Call this FIRST/)
    expect(tool?.description).toMatch(/done=true/)
    expect(tool?.description).toMatch(/never in a loop or to poll/i)
  })
})

describe("a subagent's brief carries the instruction to report", () => {
  test('a brief that does not mention the tool gets one line saying how to use it', async ($, on) => {
    const [reached] = await promptsReaching($, on, [BRIEF])

    expect(reached.startsWith(BRIEF)).toBe(true)
    expect(reached).toContain(PROGRESS)
    expect(reached).toMatch(/start of each step/)
    expect(reached).toMatch(/done=true/)
  })

  test('a brief that already names the tool is left as it is', async ($, on) => {
    const brief = `${BRIEF} Call ${PROGRESS} at the start of each step.`

    expect(await promptsReaching($, on, [brief])).toEqual([brief])
  })

  test('agents=false adds nothing: no subagent is followed', { options: { agents: false } }, async ($, on) => {
    expect(await promptsReaching($, on, [BRIEF])).toEqual([BRIEF])
  })

  test('--bare adds nothing: the bare prompt has no plugin text in it', async ($, on) => {
    expect(await promptsReaching($, on, [BRIEF], ['bare'])).toEqual([BRIEF])
  })
})
