// =============================================================================
// src/core/uninstall-core.mjs — relic 卸载核心逻辑（三级）
// =============================================================================
// uninject  (去治理)：移除部署位 AGENTS.md + .bak 备份；保留一切（秒级恢复）
// deactivate(停服务)：uninject + 停用调度器（disable 而非删除——可重新启用）
// full      (完全卸载)：deactivate + push 内容库 + 删引擎/内容库/habits/状态
//
// 安全原则（不可妥协）：
//   1. 永不删 harness 本体——只删 relic 写的 AGENTS.md，不删 ~/.dsh/ 等目录
//   2. full 前自动 push 内容库（防丢用户数据）
//   3. uninject 保留最后一份副本到 STATE_DIR/uninject-backup/（一键恢复）
// =============================================================================

import { existsSync, readFileSync, writeFileSync, rmSync, readdirSync, mkdirSync, copyFileSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { spawn } from 'child_process';
import { tmpdir } from 'os';
import { fileURLToPath } from 'url';
import { run, userHome } from './exec.mjs';
import { platformPaths } from './paths.mjs';
import { shortcutFiles } from './console-service.mjs';
import { createScheduler } from './scheduler.mjs';
import { relicRoot, contentRepoDefault, habitsDir, stateDir, legacyLayout } from './relic-root.mjs';

const HOME = userHome();
const STATE_DIR = stateDir();
const UNINJECT_BACKUP_DIR = join(STATE_DIR, 'uninject-backup');
const DEFAULT_CONTENT = contentRepoDefault();

// ─── 工具 ─────────────────────────────────────────────────────────────

function log(msg) {
  console.log(`[uninstall] ${msg}`);
}

/** 各平台的候选部署目录（探测与清理共用一份，避免两处漂移）。 */
function platformDirs() {
  const p = platformPaths(HOME, { env: process.env });
  return { DSH: p.dsh, OpenCode: p.opencode, Codex: p.codex };
}

/** 列出 relic 已部署的平台（有 AGENTS.md 的） */
export function listDeployed() {
  const dirsByPlatform = platformDirs();
  const deployed = [];
  for (const [name, dirs] of Object.entries(dirsByPlatform)) {
    for (const dir of dirs) {
      const filePath = join(dir, 'AGENTS.md');
      if (existsSync(filePath)) {
        deployed.push({ name, dir, filePath });
        break;
      }
    }
  }
  return deployed;
}

// ─── Level 1: 去治理（uninject） ────────────────────────────────────────

/**
 * 移除所有部署位的 AGENTS.md + .bak 备份。保留最后副本用于恢复。
 * @param {object} [opts]
 * @returns {Promise<{ok: boolean, removed: string[], saved: string[], errors: string[]}>}
 */
export async function uninject(opts = {}) {
  const removed = [];
  const saved = [];
  const errors = [];
  const dirsByPlatform = platformDirs();
  const selected = (opts.targets && opts.targets.length > 0) ? opts.targets : Object.keys(dirsByPlatform);
  let deployed = listDeployed();

  if (opts.targets && opts.targets.length > 0) {
    deployed = deployed.filter(p => opts.targets.includes(p.name));
    log('selective removal: ' + opts.targets.join(', '));
  }

  // 备份目录（有部署才需要）
  if (deployed.length > 0) {
    mkdirSync(UNINJECT_BACKUP_DIR, { recursive: true });
    writeFileSync(join(UNINJECT_BACKUP_DIR, 'timestamp'), new Date().toISOString());
  }
  const manifest = {};

  for (const p of deployed) {
    try {
      // 保存最后副本
      const backupPath = join(UNINJECT_BACKUP_DIR, `${p.name}-AGENTS.md`);
      copyFileSync(p.filePath, backupPath);
      saved.push(backupPath);
      manifest[p.name] = p.filePath;

      // 删 AGENTS.md
      rmSync(p.filePath, { force: true });
      removed.push(p.filePath);
      log(`已移除 ${p.name} 的 AGENTS.md`);
    } catch (e) {
      errors.push(`${p.name}: ${e.message}`);
    }
  }

  // 备份清理：只匹配 relic 自己的 `AGENTS.md.bak.<ts>`；
  // 即使 AGENTS.md 已被手动删除，孤儿备份也要一并清掉（完全卸载不留残骸）。
  let bakCount = 0;
  for (const name of selected) {
    for (const dir of dirsByPlatform[name] || []) {
      if (!existsSync(dir)) continue;
      let entries = [];
      try { entries = readdirSync(dir).filter((f) => f.startsWith('AGENTS.md.bak.')); } catch { continue; }
      for (const bak of entries) {
        try {
          rmSync(join(dir, bak), { force: true });
          removed.push(join(dir, bak));
          bakCount += 1;
        } catch (e) {
          errors.push(`${name} 备份 ${bak}: ${e.message}`);
        }
      }
    }
  }
  if (deployed.length === 0) log('未检测到已部署平台（无 AGENTS.md 需要移除）');
  if (bakCount > 0) log(`已清理 ${bakCount} 个 AGENTS.md 备份`);

  if (deployed.length > 0) {
    writeFileSync(join(UNINJECT_BACKUP_DIR, 'backup-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  return { ok: errors.length === 0, removed, saved, errors };
}

/** 恢复去治理（从 UNINJECT_BACKUP_DIR 恢复 AGENTS.md） */
export async function reinject(opts = {}) {
  const restored = [];
  const errors = [];
  if (!existsSync(UNINJECT_BACKUP_DIR)) {
    return { ok: false, restored, errors: ['无备份可恢复（去治理后未执行过）'] };
  }
  let files = readdirSync(UNINJECT_BACKUP_DIR).filter((f) => f.endsWith('-AGENTS.md'));
  if (opts.targets && opts.targets.length > 0) {
    files = files.filter(f => opts.targets.some(t => f.startsWith(t + '-')));
  }
  // 备份时记录的实际路径优先（跨平台候选目录可能不同）；旧备份无清单时回退首候选。
  let manifest = {};
  try { manifest = JSON.parse(readFileSync(join(UNINJECT_BACKUP_DIR, 'backup-manifest.json'), 'utf8')); } catch { /* legacy backup */ }
  const platforms = {
    DSH: platformPaths(HOME, { env: process.env }).dsh,
    OpenCode: platformPaths(HOME, { env: process.env }).opencode,
    Codex: platformPaths(HOME, { env: process.env }).codex,
  };
  for (const f of files) {
    const name = f.replace('-AGENTS.md', '');
    const dirs = platforms[name];
    if (!dirs || dirs.length === 0) { errors.push(`${name}: 无候选目录`); continue; }
    const target = manifest[name] || join(dirs[0], 'AGENTS.md');
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(UNINJECT_BACKUP_DIR, f), target);
    restored.push(target);
    log(`已恢复 ${name} → ${target}`);
  }
  return { ok: errors.length === 0, restored, errors };
}

// ─── Level 2: 停服务（deactivate） ─────────────────────────────────────

/**
 * uninject + 停用调度器（disable 而非删除）。
 * @param {object} [opts]
 */
export async function deactivate(opts = {}) {
  const inj = await uninject(opts);
  const schedResults = [];

  // 调度器停用走统一抽象（四后端同一语义：systemd/cron/launchd/schtasks）。
  // 历史缺陷：这里只处理 systemd 与 schtasks，cron 回退路径的定时行不会停，
  // launchd 仅 unload（plist 留在 LaunchAgents，下次登录自动加载）。
  try {
    const engineRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    const scheduler = createScheduler({ repo: engineRoot, home: HOME });
    const r = scheduler.disable();
    schedResults.push({
      platform: r.status.backend,
      ok: !r.status.enabled,
      detail: r.status.enabled ? 'still enabled' : r.status.detail,
    });
    if (!r.status.enabled) log('调度器已停用；恢复：npm run schedule -- --enable（或重新部署）');
  } catch (e) {
    schedResults.push({ platform: 'unknown', ok: false, detail: e.message });
  }

  // 控制台快捷方式（按需启动产物；停服务即移除）
  const conFiles = shortcutFiles({
    home: HOME,
    repo: join(dirname(fileURLToPath(import.meta.url)), '..', '..'),
  });
  for (const f of conFiles) {
    if (!existsSync(f.path)) continue;
    try { rmSync(f.path, { force: true }); } catch { /* 忽略 */ }
  }

  return { ...inj, scheduler: schedResults };
}

// ─── Level 3: 完全卸载（full） ─────────────────────────────────────────

// 自身运行中无法在 Windows 上删除 cwd；交给 detached 子进程在父进程退出后重试。
const REMOVAL_SCRIPT = `
const fs = require('fs');
const path = require('path');
const [dir, marker, state] = process.argv.slice(1);
const deadline = Date.now() + 15000;
function attempt() {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(marker, { force: true }); } catch {}
  // state 可能已被主进程删除；逐个 rmdir，空目录才成功，非空/不存在都忽略
  for (const d of [state, path.dirname(state)]) { try { fs.rmdirSync(d); } catch {} }
  if (!fs.existsSync(dir)) process.exit(0);
  if (Date.now() > deadline) process.exit(1);
  setTimeout(attempt, 500);
}
setTimeout(attempt, 1500);
`;

/** 启动后台删除器；返回是否成功拉起（失败时保留标记，下次入口清理）。 */
export function spawnDeferredRemoval({ engineDir, marker, stateDir, node = process.execPath,
  spawnImpl = spawn, cwd = tmpdir() } = {}) {
  try {
    const child = spawnImpl(node, ['-e', REMOVAL_SCRIPT, engineDir, marker, stateDir], {
      detached: true, stdio: 'ignore', windowsHide: true, cwd,
    });
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}

/**
 * 删除 relic 安装时写入 `~/.git-credentials` 的凭据行（按远端主机匹配）。
 * 只删与内容库远端同主机的行；其它主机的凭据保持不动。文件清空则整个删除。
 * @returns {{removed: boolean, fileDeleted?: boolean, reason?: string}}
 */
export function purgeStoredCredential({ home = HOME, remoteUrl = null,
  fsx = { existsSync, readFileSync, writeFileSync, rmSync } } = {}) {
  const m = /^https:\/\/(?:[^/@]+@)?([^/]+)\//.exec(String(remoteUrl || ''));
  if (!m) return { removed: false, reason: '内容库远端不是 https 地址' };
  const host = m[1].toLowerCase();
  const file = join(home, '.git-credentials');
  if (!fsx.existsSync(file)) return { removed: false, reason: '无凭据文件' };
  const lines = fsx.readFileSync(file, 'utf8').split('\n');
  const kept = lines.filter((line) => {
    const t = line.trim();
    if (!t) return true;
    const lm = /^https:\/\/([^/@]+)@([^/]+)$/.exec(t);
    return !(lm && lm[2].toLowerCase() === host);
  });
  if (kept.length === lines.length) return { removed: false, reason: '未找到匹配凭据行' };
  const body = kept.join('\n');
  if (!body.trim()) {
    fsx.rmSync(file, { force: true });
    return { removed: true, fileDeleted: true };
  }
  fsx.writeFileSync(file, body);
  return { removed: true, fileDeleted: false };
}

/**
 * deactivate + push 内容库 + 删除所有 relic 目录。
 * @param {object} opts
 * @param {string} [opts.engineDir] 引擎目录（默认从调用方推断）
 * @param {boolean} [opts.skipPush] 跳过内容库 push（测试用）
 */
export async function fullUninstall(opts = {}) {
  const deact = await (opts.deactivateImpl || deactivate)(opts);
  const engineDir = opts.engineDir || resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const removedDirs = [];
  const errors = [...deact.errors];

  // 1. push 内容库（防丢用户数据）；旧布局内容库若仍存在也一并先推送
  const legacy = legacyLayout(HOME);
  const gitPush = opts.pushImpl || ((dir) => run('git', ['push'], { cwd: dir }));
  const pushRepo = (dir, label) => {
    if (opts.skipPush || !existsSync(join(dir, '.git'))) return true;
    log(`推送${label}到远程（保留用户数据）...`);
    if (gitPush(dir).ok) return true;
    log(`${label} push 失败（可能有未提交改动）——尝试 commit 后再推`);
    run('git', ['add', '-A'], { cwd: dir });
    run('git', ['commit', '-m', 'uninstall: auto-commit before full removal'], { cwd: dir });
    if (gitPush(dir).ok) return true;
    errors.push(`${label}推送远端失败，已保留本地目录以免丢数据：${dir}`);
    return false;
  };
  const contentPushed = pushRepo(DEFAULT_CONTENT, '内容库');
  const legacyContentPushed = pushRepo(legacy.content, '旧布局内容库');

  // 2. 移除调度器注册：deactivate 只 disable（可恢复），full 必须删除任务/单元/plist/cron 行
  let schedulerRemoval = null;
  if (!opts.skipScheduler) {
    try {
      const scheduler = (opts.schedulerImpl || createScheduler)({ repo: engineDir, home: HOME });
      const r = scheduler.remove();
      schedulerRemoval = {
        backend: r.status?.backend || scheduler.id,
        ok: Boolean(r.ok),
        detail: r.status?.detail || '',
        notes: r.notes || [],
      };
      if (r.ok) log(`调度器注册已移除（${schedulerRemoval.backend}）`);
      else errors.push(`调度器移除不完整（${schedulerRemoval.backend}）：${r.notes?.join('; ') || r.status?.detail || 'unknown'}`);
    } catch (e) {
      schedulerRemoval = { backend: 'unknown', ok: false, notes: [e.message] };
      errors.push(`移除调度器失败: ${e.message}`);
    }
  }

  // 3. 删除 relic 写入的 git 凭据行（按内容库远端主机；先取 remote 再删目录）
  const remoteUrl = (() => {
    const r = run('git', ['remote', 'get-url', 'origin'], { cwd: DEFAULT_CONTENT });
    return r.ok ? r.stdout.trim() : null;
  })();
  const credential = opts.skipCredentials ? null : purgeStoredCredential({ home: HOME, remoteUrl });

  // 4. 删除各目录（含旧布局残留）；推送失败的内容库保留
  const dirsToRemove = [
    { path: DEFAULT_CONTENT, label: '内容库（身份/规则/人设）', keep: !contentPushed },
    { path: habitsDir(), label: '学习习惯' },
    { path: STATE_DIR, label: '状态/日志' },
    { path: legacy.engine, label: '旧布局引擎' },
    { path: legacy.content, label: '旧布局内容库', keep: !legacyContentPushed },
    { path: legacy.habits, label: '旧布局学习库' },
    { path: legacy.state, label: '旧布局状态/日志' },
  ];
  if (legacy.syncLog && !dirsToRemove.some((d) => d.path === legacy.syncLog)) {
    dirsToRemove.push({ path: legacy.syncLog, label: '旧布局同步日志', file: true });
  }

  const enginePending = existsSync(engineDir) && !opts.skipEngine;
  // 引擎延迟删除依赖 state 下的标记文件：此时 state 交给后台删除器收尾
  const toDelete = enginePending ? dirsToRemove.filter((d) => d.path !== STATE_DIR) : dirsToRemove;

  for (const d of toDelete) {
    if (d.keep) {
      log(`保留 ${d.label}（远端推送未成功，避免丢数据）: ${d.path}`);
      continue;
    }
    if (existsSync(d.path)) {
      try {
        rmSync(d.path, { recursive: true, force: true });
        removedDirs.push({ path: d.path, label: d.label });
        log(`已删除 ${d.label}: ${d.path}`);
      } catch (e) {
        errors.push(`删除 ${d.label} 失败: ${e.message}`);
      }
    }
  }

  // 5. 删引擎目录（最后——因为当前脚本正在引擎里跑）
  //    根级机器登记一并删除（v1.0.0：~/.relic/relic.config.json）
  const rootCfg = join(relicRoot(), 'relic.config.json');
  if (existsSync(rootCfg)) {
    try { rmSync(rootCfg, { force: true }); } catch (e) { errors.push(`删除机器登记失败: ${e.message}`); }
  }
  if (enginePending) {
    try {
      // 写 JSON 标记（与 sweepPendingEngineRemoval 同一格式），并拉起后台删除器。
      const marker = join(STATE_DIR, 'pending-engine-removal.json');
      mkdirSync(STATE_DIR, { recursive: true });
      writeFileSync(marker, JSON.stringify({
        path: engineDir, action: 'delete', since: new Date().toISOString(),
      }, null, 2) + '\n');
      const spawnRemoval = opts.spawnRemoval || spawnDeferredRemoval;
      const spawned = spawnRemoval({ engineDir, marker, stateDir: STATE_DIR });
      removedDirs.push({ path: engineDir, label: spawned ? '引擎（后台删除）' : '引擎（下次运行清理）', deferred: true });
      log(spawned
        ? `引擎目录将在进程退出后后台删除: ${engineDir}`
        : `引擎删除已排队，下次任意入口运行时清理: ${engineDir}`);
    } catch (e) {
      errors.push(`标记引擎删除失败: ${e.message}`);
    }
  } else if (!opts.skipEngine) {
    // 引擎已不存在：顺手删除空的 ~/.relic 根目录（非空则忽略）
    try { rmSync(relicRoot(), { recursive: false, force: false }); } catch { /* 非空或无权，忽略 */ }
  }

  return { ...deact, schedulerRemoval, credential, removedDirs, errors };
}
