import type { On } from 'claude-code'
import { describe, expect, mock, test } from 'claude-code/testing'

const BAND = {
  plugin: 'tqdm-claude',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isCollapsed: false, isWorking: true, maxRows: 14, bodyColumns: 90, scroll: { offset: 0, bodyRows: 13 }, view: {} },
} as const

const SESSION = 'e311650e-aaaa-4bbb-8ccc-0123456789ab'
const CWD = 'C:\\work\\project'
const START = 1_000_000
const TRAIN = 'Train:  40%|████      | 40/100 [00:04<00:06]'

/**
 * A disk in memory, spelled with `/` whatever the engine passes: a folder is `null`, a file is its text.
 * Only what the plugin reads: stat, list and read.
 */
function disk(on: On, tree: Map<string, string | null>, born: Map<string, number>) {
  const norm = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
  const names = (dir: string) =>
    [...tree.keys()]
      .map(norm)
      .filter(path => path.startsWith(`${norm(dir)}/`) && !path.slice(norm(dir).length + 1).includes('/'))
      .map(path => path.slice(norm(dir).length + 1))

  on('fs.stat', ($, e) => {
    const entry = [...tree.entries()].find(([path]) => norm(path) === norm(e.path))

    if (!entry) {
      return { deny: 'ENOENT' }
    }

    return entry[1] === null
      ? { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
      : { value: { kind: 'file', size: entry[1].length, mtimeMs: born.get(norm(e.path)) ?? 0, isLink: false } }
  })
  on('fs.read', ($, e) => {
    const entry = [...tree.entries()].find(([path]) => norm(path) === norm(e.path))

    return entry && entry[1] !== null ? { value: entry[1] } : { deny: 'ENOENT' }
  })
  on('fs.list', ($, e) => {
    const found = names(e.path)

    if (found.length === 0 && ![...tree.keys()].some(path => norm(path) === norm(e.path))) {
      return { deny: 'ENOENT' }
    }

    return {
      value: found.map(name => ({
        name,
        kind: tree.get([...tree.keys()].find(path => norm(path) === `${norm(e.path)}/${name}`) ?? '') === null ? ('dir' as const) : ('file' as const),
        size: 1,
        mtimeMs: born.get(`${norm(e.path)}/${name}`) ?? 0,
        isLink: false,
      })),
    }
  })
}

/**
 * A foreground command, the first thing a session does (no background call has named the tasks folder),
 * whose output Claude Code writes live to a new file in this session's tasks folder. Returns what the band drew.
 */
async function drawnDuringForeground(
  $: Parameters<Parameters<typeof test>[1]>[0],
  on: On,
  tree: Map<string, string | null>,
  tasks: string,
  {
    created = [] as string[],
    leftovers = {} as Record<string, string>,
  } = {},
) {
  const clock = mock.clock(on, { now: START })

  mock.env(on, { TEMP: 'C:\\Temp' })
  const born = new Map<string, number>()

  disk(on, tree, born)
  on('classic.SessionStart', () => ({}) as never)
  on('tool.call', { tool: 'Bash' }, async () => {
    // Claude Code creates the call's output file as it starts (and the folder, if it is the session's first), and fills it as it runs.
    for (const path of created) {
      tree.set(path, null)
    }

    // Files of tasks that ended before this call: older than it, whoever tracks them.
    for (const [name, text] of Object.entries(leftovers)) {
      tree.set(`${tasks}/${name}`, text)
      born.set(`${tasks}/${name}`, START - 60_000)
    }

    tree.set(`${tasks}/bfgprobe1.output`, TRAIN)
    born.set(`${tasks}/bfgprobe1.output`, START)
    await clock.sleep(10_000)

    return { result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }
  })
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>other plugin band</Text>
  })

  await ($ as never as { classic: { SessionStart(input: object): Promise<unknown> } }).classic.SessionStart({
    session_id: SESSION,
    cwd: CWD,
    source: 'startup',
  })
  void $.tool.call({ tool: 'Bash', command: 'python -u train.py', description: 'Train in front' })
  await clock.advance(4000)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  const drawn = (await ui.findAll({ type: 'Text' })).map(one => one.text ?? '').join('\n')

  await ui.unmount()

  return drawn
}

describe("the session's tasks folder is found from its id", () => {
  test('under a folder named by a hash, as Claude Code 2.1.332 lays it out', async ($, on) => {
    const tasks = `C:/Temp/claude/d44026cddb55ee65/${SESSION}/tasks`
    const tree = new Map<string, string | null>([
      ['C:/Temp/claude', null],
      ['C:/Temp/claude/d44026cddb55ee65', null],
      [`C:/Temp/claude/d44026cddb55ee65/${SESSION}`, null],
      [tasks, null],
    ])

    const drawn = await drawnDuringForeground($, on, tree, tasks)

    expect(drawn).toContain('Train in front')
    expect(drawn).toContain('40/100')
  })

  test("under the working folder's slug, as earlier versions did", async ($, on) => {
    const tasks = `C:/Temp/claude/C--work-project/${SESSION}/tasks`
    const tree = new Map<string, string | null>([
      ['C:/Temp/claude', null],
      ['C:/Temp/claude/C--work-project', null],
      [`C:/Temp/claude/C--work-project/${SESSION}`, null],
      [tasks, null],
    ])

    expect(await drawnDuringForeground($, on, tree, tasks)).toContain('40/100')
  })

  test("never in another session's folder, though it holds shell output too", async ($, on) => {
    const tasks = `C:/Temp/claude/d44026cddb55ee65/${SESSION}/tasks`
    const other = 'C:/Temp/claude/0fa2f3b7e932577a/ffffffff-0000-4000-8000-000000000000/tasks'
    const tree = new Map<string, string | null>([
      ['C:/Temp/claude', null],
      ['C:/Temp/claude/0fa2f3b7e932577a', null],
      ['C:/Temp/claude/0fa2f3b7e932577a/ffffffff-0000-4000-8000-000000000000', null],
      [other, null],
      [`${other}/b0therrun1.output`, 'Other:  90%|█████████ | 90/100 [00:09<00:01]'],
      ['C:/Temp/claude/d44026cddb55ee65', null],
      [`C:/Temp/claude/d44026cddb55ee65/${SESSION}`, null],
      [tasks, null],
    ])

    const drawn = await drawnDuringForeground($, on, tree, tasks)

    expect(drawn).toContain('40/100')
    expect(drawn).not.toContain('90/100')
  })

  // Seen live on 2.1.332: the session's first shell call finds no tasks folder when it starts; Claude Code
  // creates the folder and the call's file as the call runs.
  test("a first call of the session, started before the folder exists, finds it once it does", async ($, on) => {
    const tasks = `C:/Temp/claude/d44026cddb55ee65/${SESSION}/tasks`
    const tree = new Map<string, string | null>([
      ['C:/Temp/claude', null],
      ['C:/Temp/claude/d44026cddb55ee65', null],
    ])

    const drawn = await drawnDuringForeground($, on, tree, tasks, {
      created: [`C:/Temp/claude/d44026cddb55ee65/${SESSION}`, tasks],
    })

    expect(drawn).toContain('Train in front')
    expect(drawn).toContain('40/100')
  })

  test('a file that was there before the call is never its output, found late or not', async ($, on) => {
    const tasks = `C:/Temp/claude/d44026cddb55ee65/${SESSION}/tasks`
    const tree = new Map<string, string | null>([
      ['C:/Temp/claude', null],
      ['C:/Temp/claude/d44026cddb55ee65', null],
    ])

    const drawn = await drawnDuringForeground($, on, tree, tasks, {
      created: [`C:/Temp/claude/d44026cddb55ee65/${SESSION}`, tasks],
      leftovers: { 'b0ldrun01.output': 'Old:  90%|█████████ | 90/100 [00:09<00:01]' },
    })

    expect(drawn).toContain('40/100')
    expect(drawn).not.toContain('90/100')
  })
})
