import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const bridge = fs.readFileSync(path.join(root, 'src', 'bridge.js'), 'utf8');
const route = fs.readFileSync(path.join(root, 'core', 'memory-route.js'), 'utf8');

test('memory-route wiring: import 与只读（routeDecision 进 bridge）', () => {
  assert.match(bridge, /import \{ routeDecision \} from '\.\/memory-route\.js(\?rev=[^']*)?';/);
  // 路由模块是纯函数，不碰 fs / 网络
  assert.doesNotMatch(route, /from 'node:fs'/);
  assert.doesNotMatch(route, /fetch\(|http\.request/);
});

test('memory-route wiring: 决策入口与 suppressMemory 控制注入', () => {
  assert.match(bridge, /const routeOut = routeDecision\(lastMsgRouteText, \{ enabled: readUnifiedMemorySettings\(\)\.memoryCard\?\.memoryRoute\?\.enabled === true \}\);/);
  assert.match(bridge, /const memoryCardText = routeOut\.suppressMemory\s*\n\s*\? ''/);
});

test('memory-route wiring: guard 插在人物卡之后、记忆卡之前', () => {
  assert.match(bridge, /personLine \+ routeGuardLine \+ memoryCardLine/);
});

test('memory-route wiring: meta 记录路由层', () => {
  assert.match(bridge, /route: routeOut\.layer,/);
  assert.match(bridge, /routeSuppress: routeOut\.suppressMemory \? 1 : 0,/);
});

test('memory-route wiring: 六层齐全', () => {
  for (const layer of ['time_window', 'recent_context', 'current_correction', 'current_state', 'low_information', 'memory_retrieval']) {
    assert.ok(route.includes(`layer: '${layer}'`), `缺路由层 ${layer}`);
  }
});

console.log('memory-route wiring: all assertions passed');
