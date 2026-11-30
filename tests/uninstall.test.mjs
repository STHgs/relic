// =============================================================================
// tests/uninstall.test.mjs — 卸载核心逻辑测试
// =============================================================================
// U1: listDeployed 列出有 AGENTS.md 的平台
// U2: uninject 移除 AGENTS.md + .bak，保存备份
// U3: reinject 从备份恢复
// U4: deactivate 包含 uninject + 调度器停用结果
// U5: fullUninstall 删目录（skipPush + skipEngine 测试模式）
// =============================================================================

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { posix, join as fsJoin } from 'path';
import { tmpdir } from 'os';

// 测试用：mock HOME 隔离真实环境
const FAKE_HOME = mkdtempSync(fsJoin(tmpdir(), 'relic-uninstall-test-'));

// mock platformPaths 的 HOME（Windows 的 userHome() 优先 USERPROFILE）
const originalHome = process.env.HOME;
process.env.HOME = FAKE_HOME;
process.env.USERPROFILE = FAKE_HOME;
process.env.RELIC_CONTENT_REPO = '/nonexistent-repo';
process.env.DSH_HOME = '';
process.env.XDG_CONFIG_HOME = '';
process.env.OPENCODE_CONFIG = '';

const { listDeployed, uninject, reinject, fullUninstall, spawnDeferredRemoval, purgeStoredCredential } = await import('../src/core/uninstall-core.mjs');

const pjoin = posix.join;

beforeEach(() => {
  // 每个测试前重建 fake 部署
  mkdirSync(pjoin(FAKE_HOME, '.dsh'), { recursive: true });
  writeFileSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md'), '# governance test');
  mkdirSync(pjoin(FAKE_HOME, '.config', 'opencode'), { recursive: true });
  writeFileSync(pjoin(FAKE_HOME, '.config', 'opencode', 'AGENTS.md'), '# governance test');
  // .bak 备份
  writeFileSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md.bak.2026-09-30'), '# old');
});

afterEach(() => {
  // 清理
  rmSync(pjoin(FAKE_HOME, '.dsh'), { recursive: true, force: true });
  rmSync(pjoin(FAKE_HOME, '.config'), { recursive: true, force: true });
  rmSync(pjoin(FAKE_HOME, '.local'), { recursive: true, force: true });
  rmSync(pjoin(FAKE_HOME, '.relic'), { recursive: true, force: true });
});

describe('U1: listDeployed', () => {
  it('lists platforms with AGENTS.md present', () => {
    const deployed = listDeployed();
    const names = deployed.map(p => p.name);
    assert.ok(names.includes('DSH'), 'DSH should be detected');
    assert.ok(names.includes('OpenCode'), 'OpenCode should be detected');
  });
  it('returns empty when no AGENTS.md', () => {
    rmSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md'), { force: true });
    rmSync(pjoin(FAKE_HOME, '.config', 'opencode', 'AGENTS.md'), { force: true });
    const deployed = listDeployed();
    assert.equal(deployed.length, 0);
  });
});

describe('U2: uninject removes AGENTS.md + .bak, saves backup', () => {
  it('removes AGENTS.md and .bak files', async () => {
    const r = await uninject();
    assert.equal(r.ok, true);
    assert.ok(r.removed.some(f => f.includes('.dsh') && f.includes('AGENTS.md')));
    assert.ok(!existsSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md')), 'AGENTS.md should be removed');
    assert.ok(!existsSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md.bak.2026-09-30')), '.bak should be removed');
  });
  it('saves backup copy', async () => {
    await uninject();
    const backupDir = pjoin(FAKE_HOME, '.relic', 'state', 'uninject-backup');
    assert.ok(existsSync(pjoin(backupDir, 'DSH-AGENTS.md')), 'DSH backup should exist');
    const content = readFileSync(pjoin(backupDir, 'DSH-AGENTS.md'), 'utf8');
    assert.match(content, /governance test/);
  });

  it('AGENTS.md 被手动删除后，孤儿 .bak 备份仍被清理（完全卸载不留残骸）', async () => {
    rmSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md'), { force: true });
    const orphan = pjoin(FAKE_HOME, '.dsh', 'AGENTS.md.bak.2026-10-01');
    writeFileSync(orphan, '# stale backup');
    const r = await uninject({ targets: ['DSH'] });
    assert.equal(r.ok, true);
    assert.equal(existsSync(orphan), false, '孤儿备份必须删除');
    assert.ok(r.removed.some((f) => f.endsWith('AGENTS.md.bak.2026-10-01')));
  });

  it('不误删用户自己的 .bak 文件（只匹配 AGENTS.md.bak.*）', async () => {
    const userBak = pjoin(FAKE_HOME, '.dsh', 'notes.txt.bak.2026-10-01');
    writeFileSync(userBak, 'user data');
    await uninject({ targets: ['DSH'] });
    assert.ok(existsSync(userBak), '非 relic 备份不得删除');
  });
});

describe('U3: reinject restores from backup', () => {
  it('restores AGENTS.md after uninject', async () => {
    await uninject();
    assert.ok(!existsSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md')));
    const r = await reinject();
    assert.equal(r.ok, true);
    assert.ok(existsSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md')), 'AGENTS.md should be restored');
    const content = readFileSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md'), 'utf8');
    assert.match(content, /governance test/);
  });
});

describe('U4: selective uninject by harness targets', () => {
  it('removes only DSH when targets=["DSH"]', async () => {
    const r = await uninject({ targets: ['DSH'] });
    assert.equal(r.ok, true);
    assert.ok(!existsSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md')), 'DSH AGENTS.md should be removed');
    assert.ok(existsSync(pjoin(FAKE_HOME, '.config', 'opencode', 'AGENTS.md')), 'OpenCode AGENTS.md should remain');
  });
  it('removes only OpenCode when targets=["OpenCode"]', async () => {
    const r = await uninject({ targets: ['OpenCode'] });
    assert.equal(r.ok, true);
    assert.ok(existsSync(pjoin(FAKE_HOME, '.dsh', 'AGENTS.md')), 'DSH should remain');
    assert.ok(!existsSync(pjoin(FAKE_HOME, '.config', 'opencode', 'AGENTS.md')), 'OpenCode should be removed');
  });
});

describe('U5: fullUninstall', () => {
  it('writes delete marker and hands engine removal to background helper', async () => {
    const engine = pjoin(FAKE_HOME, 'fake-engine');
    mkdirSync(engine, { recursive: true });
    writeFileSync(pjoin(engine, 'package.json'), '{}');
    let called = null;
    const r = await fullUninstall({
      engineDir: engine, skipPush: true, skipCredentials: true,
      deactivateImpl: async () => ({ removed: [], saved: [], errors: [], scheduler: [] }),
      schedulerImpl: () => ({
        id: 'stub', remove: () => ({ ok: true, status: { backend: 'stub', detail: '' }, notes: [] }),
      }),
      spawnRemoval: (args) => { called = args; return true; },
    });
    assert.ok(called, '应调用后台删除器');
    assert.equal(called.engineDir, engine);
    const marker = pjoin(FAKE_HOME, '.relic', 'state', 'pending-engine-removal.json');
    assert.ok(existsSync(marker), '应写 JSON 标记');
    const data = JSON.parse(readFileSync(marker, 'utf8'));
    assert.equal(data.action, 'delete');
    assert.equal(data.path, engine);
    assert.ok(existsSync(engine), '注入的 helper 不实际删除');
    assert.ok(r.removedDirs.some((d) => d.path === engine));
  });

  it('full 卸载必须移除调度器注册（disable 只停用，不够）', async () => {
    let removed = 0;
    const r = await fullUninstall({
      engineDir: pjoin(FAKE_HOME, 'no-engine'), skipPush: true, skipEngine: true, skipCredentials: true,
      deactivateImpl: async () => ({ removed: [], saved: [], errors: [], scheduler: [] }),
      schedulerImpl: () => ({
        id: 'stub',
        remove: () => { removed += 1; return { ok: true, status: { backend: 'stub', detail: 'gone' }, notes: [] }; },
      }),
    });
    assert.equal(removed, 1, '必须调用 remove()');
    assert.equal(r.schedulerRemoval.ok, true);
    assert.equal(r.schedulerRemoval.backend, 'stub');
  });

  it('调度器移除失败要如实报告，不能假装干净', async () => {
    const r = await fullUninstall({
      engineDir: pjoin(FAKE_HOME, 'no-engine'), skipPush: true, skipEngine: true, skipCredentials: true,
      deactivateImpl: async () => ({ removed: [], saved: [], errors: [], scheduler: [] }),
      schedulerImpl: () => ({
        id: 'schtasks',
        remove: () => ({ ok: false, status: { backend: 'schtasks', detail: 'access denied' }, notes: ['access denied'] }),
      }),
    });
    assert.equal(r.schedulerRemoval.ok, false);
    assert.ok(r.errors.some((e) => e.includes('调度器移除不完整')));
  });

  it('旧布局目录一并清除（迁移遗留不留残骸）', async () => {
    const legacyContent = pjoin(FAKE_HOME, '.config', 'relic-sync');
    const legacyHabits = pjoin(FAKE_HOME, '.config', 'relic-habits');
    mkdirSync(legacyContent, { recursive: true });
    mkdirSync(legacyHabits, { recursive: true });
    writeFileSync(pjoin(legacyContent, 'policies.yaml'), 'meta: {version: 2}\n');
    await fullUninstall({
      engineDir: pjoin(FAKE_HOME, 'no-engine'), skipPush: true, skipEngine: true, skipCredentials: true,
      deactivateImpl: async () => ({ removed: [], saved: [], errors: [], scheduler: [] }),
      schedulerImpl: () => ({ id: 'stub', remove: () => ({ ok: true, status: { backend: 'stub', detail: '' }, notes: [] }) }),
    });
    assert.equal(existsSync(legacyContent), false, '旧内容库必须删除');
    assert.equal(existsSync(legacyHabits), false, '旧学习库必须删除');
  });

  it('内容库推送失败时保留本地目录并报错（绝不静默丢数据）', async () => {
    const legacyContent = pjoin(FAKE_HOME, '.config', 'relic-sync');
    mkdirSync(legacyContent, { recursive: true });
    writeFileSync(pjoin(legacyContent, 'policies.yaml'), 'meta: {version: 2}\n');
    const gitInit = spawnSync('git', ['init', '-q'], { cwd: legacyContent, encoding: 'utf8' });
    assert.equal(gitInit.status, 0, 'fixture 需要 git');
    spawnSync('git', ['config', 'user.email', 't@e.invalid'], { cwd: legacyContent });
    spawnSync('git', ['config', 'user.name', 't'], { cwd: legacyContent });
    const r = await fullUninstall({
      engineDir: pjoin(FAKE_HOME, 'no-engine'), skipEngine: true, skipCredentials: true,
      deactivateImpl: async () => ({ removed: [], saved: [], errors: [], scheduler: [] }),
      schedulerImpl: () => ({ id: 'stub', remove: () => ({ ok: true, status: { backend: 'stub', detail: '' }, notes: [] }) }),
      pushImpl: () => ({ ok: false, stdout: '', stderr: 'no upstream' }),
    });
    assert.ok(existsSync(legacyContent), '推送失败必须保留本地内容库');
    assert.ok(r.errors.some((e) => e.includes('保留本地目录')), r.errors.join('; '));
  });
});

describe('U7: purgeStoredCredential', () => {
  it('只删与内容库远端同主机的凭据行，其他主机保留', () => {
    const home = pjoin(FAKE_HOME, 'cred-home');
    mkdirSync(home, { recursive: true });
    const file = pjoin(home, '.git-credentials');
    writeFileSync(file, [
      'https://sthgs:TOKEN@gitee.com',
      'https://sthgs:TOKEN2@github.com',
      '',
    ].join('\n'));
    const r = purgeStoredCredential({ home, remoteUrl: 'https://gitee.com/sthgs/relic-sync.git' });
    assert.equal(r.removed, true);
    const left = readFileSync(file, 'utf8');
    assert.ok(!left.includes('gitee.com'), '同主机行必须删除');
    assert.ok(left.includes('github.com'), '其他主机凭据必须保留');
    assert.equal(purgeStoredCredential({ home, remoteUrl: null }).removed, false);
  });

  it('文件只剩空行时删除整个凭据文件', () => {
    const home = pjoin(FAKE_HOME, 'cred-home2');
    mkdirSync(home, { recursive: true });
    const file = pjoin(home, '.git-credentials');
    writeFileSync(file, 'https://u:t@gitee.com\n');
    const r = purgeStoredCredential({ home, remoteUrl: 'https://gitee.com/u/repo.git' });
    assert.deepEqual(r, { removed: true, fileDeleted: true });
    assert.equal(existsSync(file), false);
  });
});

describe('U6: spawnDeferredRemoval', () => {
  it('passes engine/marker/state to a detached node helper', () => {
    let captured = null;
    const ok = spawnDeferredRemoval({
      engineDir: '/engine', marker: '/state/m.json', stateDir: '/state', node: '/node',
      spawnImpl: (...args) => { captured = args; return { unref() {} }; },
    });
    assert.equal(ok, true);
    assert.equal(captured[0], '/node');
    assert.equal(captured[1][0], '-e');
    assert.deepEqual(captured[1].slice(2), ['/engine', '/state/m.json', '/state']);
    assert.equal(captured[2].detached, true);
  });
});

// 清理测试环境
process.env.HOME = originalHome;
