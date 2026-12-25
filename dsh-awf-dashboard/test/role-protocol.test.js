// DEV-263：角色协议静态契约测试——Trigger 提案 / 阻塞报告 schema 与模板。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const refs = join(dirname(dirname(fileURLToPath(import.meta.url))), 'skills', 'agent-workflow-scaffold', 'references')
const readJson = (name) => JSON.parse(readFileSync(join(refs, name), 'utf8'))
const readText = (name) => readFileSync(join(refs, name), 'utf8')

// 只覆盖这两个 schema 实际用到的 JSON Schema 子集（draft 2020-12）。
function validate(value, schema, path = '$') {
  const errors = []
  if (schema.const !== undefined && value !== schema.const) {
    errors.push(`${path}: 应为 ${JSON.stringify(schema.const)}`)
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: 不在枚举 ${JSON.stringify(schema.enum)} 内`)
  }
  if (schema.type) {
    const ok = schema.type === 'array' ? Array.isArray(value)
      : schema.type === 'object' ? value !== null && typeof value === 'object' && !Array.isArray(value)
      : schema.type === 'integer' ? Number.isInteger(value)
      : typeof value === schema.type
    if (!ok) {
      errors.push(`${path}: 类型应为 ${schema.type}`)
      return errors
    }
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: 长度不足`)
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: 不匹配 ${schema.pattern}`)
    if (schema.format === 'date-time' && Number.isNaN(Date.parse(value))) errors.push(`${path}: 不是 ISO 时间`)
  }
  if (typeof value === 'number' && schema.minimum !== undefined && value < schema.minimum) {
    errors.push(`${path}: 小于 ${schema.minimum}`)
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: 至少 ${schema.minItems} 项`)
    if (schema.items) value.forEach((item, i) => errors.push(...validate(item, schema.items, `${path}[${i}]`)))
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of schema.required || []) {
      if (!(key in value)) errors.push(`${path}: 缺少必填字段 ${key}`)
    }
    for (const [key, child] of Object.entries(value)) {
      if (schema.properties && key in schema.properties) {
        errors.push(...validate(child, schema.properties[key], `${path}.${key}`))
      } else if (schema.additionalProperties === false) {
        errors.push(`${path}: 不允许的字段 ${key}`)
      }
    }
  }
  return errors
}

test('DEV-263 Trigger 提案：schema 覆盖老板要求的必填字段，示例合法', () => {
  const schema = readJson('trigger-proposal.schema.json')
  const example = readJson('trigger-proposal.example.json')
  for (const field of ['source', 'raw_content', 'occurred_at', 'trigger_id', 'dedupe_key', 'suggestion', 'expected_response_by']) {
    assert.ok(schema.required.includes(field), `schema.required 缺 ${field}`)
  }
  assert.ok(schema.required.includes('validation'))
  for (const field of ['target_project', 'acceptance_criteria', 'priority']) {
    assert.ok(schema.properties.suggestion.required.includes(field), `suggestion 缺 ${field}`)
  }
  assert.equal(schema.properties.suggestion.properties.priority.enum.join(','), 'P0,P1,P2,P3')
  assert.deepEqual(validate(example, schema), [])
  assert.equal(example.suggestion.priority, 'P1')
  assert.equal(schema.additionalProperties, false)
})

test('DEV-263 Trigger 提案：缺字段 / 非法优先级 / 非法来源 / 空校验被拒', () => {
  const schema = readJson('trigger-proposal.schema.json')
  const example = readJson('trigger-proposal.example.json')
  for (const field of schema.required) {
    const broken = structuredClone(example)
    delete broken[field]
    const errors = validate(broken, schema)
    assert.ok(errors.some((e) => e.includes(field)), `缺 ${field} 应报错：${errors.join('; ')}`)
  }
  const badPriority = structuredClone(example)
  badPriority.suggestion.priority = 'P9'
  assert.ok(validate(badPriority, schema).some((e) => e.includes('priority')))
  const badSource = structuredClone(example)
  badSource.source.type = 'irc'
  assert.ok(validate(badSource, schema).some((e) => e.includes('source.type')))
  const emptyChecks = structuredClone(example)
  emptyChecks.validation.checks = []
  assert.ok(validate(emptyChecks, schema).some((e) => e.includes('validation.checks')))
  const noSuggestion = structuredClone(example)
  delete noSuggestion.suggestion
  assert.ok(validate(noSuggestion, schema).some((e) => e.includes('suggestion')))
})

test('DEV-263 阻塞报告：schema 必填 / 模板字段一一对应', () => {
  const schema = readJson('blocked-report.schema.json')
  const template = readText('blocked-report.template.md')
  for (const heading of ['[阻塞]', '任务：', '类型：', '问题（事实）：', '已尝试：', '需谁决策：', '候选方案 / 建议：', '影响：', '回报对象：']) {
    assert.ok(template.includes(heading), `模板缺 ${heading}`)
  }
  for (const phrase of ['问题、已尝试、候选方案 / 建议、需谁决策', '升级门槛', '项目级 lead', '整合 owner']) {
    assert.ok(template.includes(phrase), `模板缺协调分级说明 ${phrase}`)
  }
  for (const field of ['kind', 'task', 'blocker_type', 'summary', 'facts', 'ask_manager', 'impact', 'reported_to']) {
    assert.ok(schema.required.includes(field), `schema.required 缺 ${field}`)
  }
  const sample = {
    kind: 'blocked',
    task: 'DEV-263',
    blocker_type: '需求不清',
    summary: '角色配置放在哪个仓库不明确',
    facts: ['ticket 要求 default-worker.json 同步标注，但 kit 仓库无此文件'],
    attempted: ['grep default-worker.json kit → 无结果'],
    ask_manager: '请确认 default-worker.json 由哪一方改',
    options: [{ option: 'Manager 改 agent-manager', tradeoff: '跨仓库' }],
    impact: '阻塞验收项 1',
    reported_to: 'dsh:session-manager',
  }
  assert.deepEqual(validate(sample, schema), [])
  const badType = { ...sample, blocker_type: '不想做' }
  assert.ok(validate(badType, schema).some((e) => e.includes('blocker_type')))
  const noFacts = { ...sample, facts: [] }
  assert.ok(validate(noFacts, schema).some((e) => e.includes('facts')))
  const noAsk = { ...sample }
  delete noAsk.ask_manager
  assert.ok(validate(noAsk, schema).some((e) => e.includes('ask_manager')))
})

test('DEV-263 角色协议：三角色职责/禁止项/默认 worker/配置示例齐全', () => {
  const doc = readText('role-protocol.md')
  for (const needle of [
    'worker_role: manager', 'worker_role: worker', 'worker_role: trigger', 'reports_to: manager',
    '未填 `worker_role` 的存量项目视作 `worker`',
    'Manager（调度方）', 'Trigger Worker', '[阻塞]', 'awf-peer send --report',
    'default-worker.json', 'agent-manager', 'trigger-proposal.schema.json', 'blocked-report.template.md',
  ]) {
  assert.ok(doc.includes(needle), `role-protocol.md 缺 ${needle}`)
  }
  const roles = readJson('trigger-proposal.schema.json').properties.source.properties.type.enum
  for (const source of ['cron', 'im', 'dingtalk', 'alert', 'webhook', 'ci', 'pr', 'file', 'patrol']) {
    assert.ok(roles.includes(source), `Trigger 来源缺 ${source}`)
  }
})

test('DEV-263 协调分级：升级门槛 / 自决范围 / 聚合与低风险路由写入协议', () => {
  const doc = readText('role-protocol.md')
  for (const needle of [
    '### 2.1 协调分级：升级门槛',
    'Manager 不是所有问题的默认协调者',
    '项目级 lead', '整合 owner', '分配器', 'merge 锁',
    '同项目内', '不默认上报 Manager',
    '普通进展 / 回执 / 日常协调不刷 Manager',
    '问题、已尝试、候选方案 / 建议、需谁决策',
    '需求不清 / 范围 / 优先级 / 验收需拍板',
    '跨项目冲突或协调', '外部资源 / 权限阻塞', '方案取舍需业务决策',
    '聚合为 digest', '按触发源 / 目标项目 / 优先级',
    'risk: low', 'auto_route', 'manager_decision',
  ]) {
    assert.ok(doc.includes(needle), `role-protocol.md 缺协调分级要点 ${needle}`)
  }
})

test('DEV-263 Trigger 聚合 / 风险分级 / 自动路由：schema 字段与示例', () => {
  const schema = readJson('trigger-proposal.schema.json')
  const example = readJson('trigger-proposal.example.json')
  assert.ok(schema.properties.aggregation, 'schema 缺 aggregation')
  assert.deepEqual(schema.properties.aggregation.required, ['group_key', 'count', 'trigger_ids'])
  assert.deepEqual(schema.properties.risk.enum, ['low', 'medium', 'high'])
  assert.deepEqual(schema.properties.auto_route.required, ['decision'])
  assert.deepEqual(schema.properties.auto_route.properties.decision.enum, ['auto_task', 'manager_decision'])
  assert.equal(schema.additionalProperties, false)
  assert.match(schema.description, /聚合为 digest/)
  assert.match(schema.properties.auto_route.description, /预配置/)
  assert.equal(example.risk, 'low')
  assert.equal(example.auto_route.decision, 'auto_task')
  assert.deepEqual(example.aggregation.trigger_ids, [example.trigger_id])
  assert.deepEqual(validate(example, schema), [])

  const badCount = structuredClone(example)
  badCount.aggregation.count = 0
  assert.ok(validate(badCount, schema).some((e) => e.includes('aggregation.count')))
  const noTriggerIds = structuredClone(example)
  delete noTriggerIds.aggregation.trigger_ids
  assert.ok(validate(noTriggerIds, schema).some((e) => e.includes('trigger_ids')))
  const badRisk = structuredClone(example)
  badRisk.risk = 'critical'
  assert.ok(validate(badRisk, schema).some((e) => e.includes('risk')))
  const badDecision = structuredClone(example)
  badDecision.auto_route.decision = 'dispatch_now'
  assert.ok(validate(badDecision, schema).some((e) => e.includes('auto_route.decision')))
})
