// =============================================================================
// src/core/git-identity.mjs — 仓库级 git 身份兜底
// =============================================================================
// 新机器常常没有全局 user.name/user.email；首次 commit 会因
// "Author identity unknown" 失败。安装链（向导 / init-sync）在首 commit 前
// 调用本模块：仅在身份确实缺失时写入 repo-local 的兜底身份，已配置则不动。
// run 可注入，便于单测（默认走平台无关 exec.run）。
// =============================================================================
import { run as runExec } from './exec.mjs';

export const FALLBACK = Object.freeze({ name: 'relic', email: 'relic@localhost' });

/**
 * 确保仓库内存在可用的 git 身份。
 * @param {{cwd: string, name?: string, email?: string, run?: Function}} opts
 * @returns {{changed: boolean, email: string}}
 */
export function ensureGitIdentity({ cwd, name = FALLBACK.name, email = FALLBACK.email, run = runExec } = {}) {
  const current = run('git', ['config', 'user.email'], { cwd });
  const existing = current.ok ? String(current.stdout ?? '').trim() : '';
  if (existing) return { changed: false, email: existing };
  run('git', ['config', 'user.name', name], { cwd });
  run('git', ['config', 'user.email', email], { cwd });
  return { changed: true, email };
}
