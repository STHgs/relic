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
import { relicRoot, contentRepoDefault, habitsDir, stateDir } from './relic-root.mjs';

const HOME = userHome();
const STATE_DIR = stateDir();
const UNINJECT_BACKUP_DIR = join(STATE_DIR, 'uninject-backup');
const DEFAULT_CONTENT = contentRepoDefault();

// ─── 工具 ─────────────────────────────────────────────────────────────

function log(msg) {
  console.log(`[uninstall] ${msg}`);
}

/** 列出 relic 已部署的平台（有 AGENTS.md 的） */
export function listDeployed() {
  const platforms = [
    { name: 'DSH', dirs: platformPaths(HOME, { env: process.env }).dsh, file: 'AGENTS.md' },
    { name: 'OpenCode', dirs: platformPaths(HOME, { env: process.env }).opencode, file: 'AGENTS.md' },
    { name: 'Codex', dirs: platformPaths(HOME, { env: process.env }).codex, file: 'AGENTS.md' },
  ];
  const deployed = [];
  for (const p of platforms) {
    for (const dir of p.dirs) {
      const filePath = join(dir, p.file);
      if (existsSync(filePath)) {
        deployed.push({ name: p.name, dir, filePath });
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
  let deployed = listDeployed();

  if (opts.targets && opts.targets.length > 0) {
    deployed = deployed.filter(p => opts.targets.includes(p.name));
    log('selective removal: ' + opts.targets.join(', '));
  }

  if (deployed.length === 0) {
    log('未检测到已部署平台（无 AGENTS.md 需要移除）');
    return { ok: true, removed, saved, errors };
  }

  // 备份目录
  mkdirSync(UNINJECT_BACKUP_DIR, { recursive: true });
  writeFileSync(join(UNINJECT_BACKUP_DIR, 'timestamp'), new Date().toISOString());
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

      // 删该目录下的 .bak.* 备份（relic backup() 产物）
      const bakFiles = readdirSync(p.dir).filter((f) => f.includes('.bak.'));
      for (const bak of bakFiles) {
        rmSync(join(p.dir, bak), { force: true });
        removed.push(join(p.dir, bak));
      }
      log(`已移除 ${p.name} 的 AGENTS.md + ${bakFiles.length} 个备份`);
    } catch (e) {
      errors.push(`${p.name}: ${e.message}`);
    }
  }

  writeFileSync(join(UNINJECT_BACKUP_DIR, 'backup-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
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
  try { fs.rmSync(marker, { force: true }); fs.rmdirSync(state); fs.rmdirSync(path.dirname(state)); } catch {}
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

  // 1. push 内容库（防丢用户数据）
  if (!opts.skipPush && existsSync(join(DEFAULT_CONTENT, '.git'))) {
    log('推送内容库到远程（保留用户数据）...');
    const pushR = run('git', ['push'], { cwd: DEFAULT_CONTENT });
    if (!pushR.ok) {
      log('内容库 push 失败（可能有未提交改动）——尝试 commit 后再推');
      run('git', ['add', '-A'], { cwd: DEFAULT_CONTENT });
      run('git', ['commit', '-m', 'uninstall: auto-commit before full removal'], { cwd: DEFAULT_CONTENT });
      run('git', ['push'], { cwd: DEFAULT_CONTENT });
    }
  }

  // 2. 删除各目录
  const dirsToRemove = [
    { path: DEFAULT_CONTENT, label: '内容库（身份/规则/人设）' },
    { path: habitsDir(), label: '学习习惯' },
    { path: STATE_DIR, label: '状态/日志' },
  ];

  for (const d of dirsToRemove) {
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

  // 3. 删引擎目录（最后——因为当前脚本正在引擎里跑）
  //    根级机器登记一并删除（v1.0.0：~/.relic/relic.config.json）
  const rootCfg = join(relicRoot(), 'relic.config.json');
  if (existsSync(rootCfg)) {
    try { rmSync(rootCfg, { force: true }); } catch (e) { errors.push(`删除机器登记失败: ${e.message}`); }
  }
  if (existsSync(engineDir) && !opts.skipEngine) {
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
  }

  return { ...deact, removedDirs, errors };
}
