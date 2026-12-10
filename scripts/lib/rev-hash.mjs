// [localpatch:rev-fingerprint-crlf] core 内容指纹的统一哈希口径（2026-12-10）
//
// 问题：Windows clone 的 worktree 是 CRLF，git 里存的是 LF。
//   指纹若直接 hash 工作区字节，基线在 LF 机器录的，Windows 上就永远红——
//   而指纹要表达的是「core 内容改没改」，不是「换行符是什么」。
//
// 所以：**归一化换行后再哈希**。两边（bump-rev 记录、rev-sync 校验）共用这一份，
// 避免两处各写一遍、日后漂移。
//
// 为什么不直接 import bump-rev.mjs 的 fileHash：那个文件是 CLI 脚本，
//   import 就会跑主逻辑（2026-12-10 实测把全仓 rev 刷空，靠 git checkout 才救回来）。
//   共享逻辑放 lib/，CLI 脚本只调用。
import fs from 'node:fs';
import crypto from 'node:crypto';

/** 归一化换行（CRLF→LF）后算 sha1，取前 16 位。 */
export function fileHash(file) {
  const raw = fs.readFileSync(file);
  const text = raw.toString('utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha1').update(Buffer.from(text, 'utf8')).digest('hex').slice(0, 16);
}
