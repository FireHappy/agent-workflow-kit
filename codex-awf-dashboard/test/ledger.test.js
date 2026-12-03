import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { ledgerOf, startTask } from '../server/ledger.js'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'codex-awf-dashboard-'))
  await mkdir(join(root, 'agent-workflow/tasks/dev/todo'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/dev/current'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/dev/done'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/debug/todo'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/debug/current'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/debug/done'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/docs/todo'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/docs/current'), { recursive: true })
  await mkdir(join(root, 'agent-workflow/tasks/docs/done'), { recursive: true })
  await writeFile(join(root, 'agent-workflow/project.yaml'), 'id: fixture\nname: Fixture\n')
  await writeFile(join(root, 'agent-workflow/tasks/status.md'), '# status\n')
  await writeFile(join(root, 'agent-workflow/tasks/dev/todo/DEV-001.md'), [
    '## [DEV-001] Dashboard task', '', '| 字段 | 内容 |', '|------|------|',
    '| 优先级 | P1 |', '| 状态 | todo |', '| 登记日期 | 2026-12-03 |', '',
  ].join('\n'))
  return root
}

test('reads directory ledgers and starts a todo task', async () => {
  const root = await fixture()
  const before = await ledgerOf(root)
  assert.equal(before.todoRows.find((row) => row.type === 'dev').rows[0].id, 'DEV-001')
  assert.equal(before.current.length, 0)

  const started = await startTask({ projectPath: root, type: 'dev', id: 'DEV-001', date: '2026-12-03' })
  assert.equal(started.ok, true)
  assert.equal(started.task.status, 'active')
  assert.equal((await ledgerOf(root)).current[0].id, 'DEV-001')
  assert.match(await readFile(join(root, 'agent-workflow/tasks/dev/current/DEV-001.md'), 'utf8'), /\| 状态 \| active \|/)
})
