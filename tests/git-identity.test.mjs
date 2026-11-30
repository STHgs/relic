// =============================================================================
// tests/git-identity.test.mjs — 仓库级 git 身份兜底
// =============================================================================
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { ensureGitIdentity } from '../src/core/git-identity.mjs';

it('ensureGitIdentity: existing identity is never overwritten', () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    return { ok: true, status: 0, stdout: 'a@b.c\n', stderr: '' };
  };
  assert.deepEqual(ensureGitIdentity({ cwd: '/x', run }), { changed: false, email: 'a@b.c' });
  assert.deepEqual(calls, ['git config user.email']);
});

it('ensureGitIdentity: missing identity gets repo-local fallback', () => {
  const calls = [];
  let emailQueried = false;
  const run = (cmd, args) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (args.join(' ') === 'config user.email' && !emailQueried) {
      emailQueried = true;
      return { ok: false, status: 1, stdout: '', stderr: '' };
    }
    return { ok: true, status: 0, stdout: '', stderr: '' };
  };
  assert.deepEqual(ensureGitIdentity({ cwd: '/x', run }), { changed: true, email: 'relic@localhost' });
  assert.deepEqual(calls, [
    'git config user.email',
    'git config user.name relic',
    'git config user.email relic@localhost',
  ]);
});

it('ensureGitIdentity: real repo without global identity commits cleanly afterwards', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'relic-ident-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'repo');
  const home = join(root, 'home');
  mkdirSync(cwd); mkdirSync(home);
  const globalCfg = join(root, 'gitconfig');
  writeFileSync(globalCfg, '');
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: globalCfg };
  const spawn = (args, cwd2 = cwd) => spawnSync('git', args, { cwd: cwd2, env, encoding: 'utf8' });
  const run = (cmd, args, opts = {}) => {
    const r = spawnSync(cmd, args, { ...opts, env, encoding: 'utf8' });
    return { ok: r.status === 0, status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
  };
  assert.equal(spawn(['init', '-b', 'main']).status, 0);
  assert.equal(spawn(['config', 'user.email']).status, 1, 'fixture 必须没有身份');
  assert.deepEqual(ensureGitIdentity({ cwd, run }), { changed: true, email: 'relic@localhost' });
  assert.equal(spawn(['config', 'user.email']).stdout.trim(), 'relic@localhost');
  assert.equal(spawn(['config', 'user.name']).stdout.trim(), 'relic');
  writeFileSync(join(cwd, 'a.txt'), 'x');
  assert.equal(spawn(['add', '-A']).status, 0);
  assert.equal(spawn(['commit', '-m', 't']).status, 0, '兜底身份应能完成首 commit');
  assert.equal(ensureGitIdentity({ cwd, run }).changed, false, '二次调用不应重复写入');
});
