import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import { createQuickJsModule } from '../../quickjs-module';

let modulePromise: Promise<QuickJSWASMModule> | undefined;

function readWasmBinary(): ArrayBuffer {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('@jitl/quickjs-wasmfile-release-sync/package.json');
  const wasmPath = path.join(path.dirname(pkgPath), 'dist', 'emscripten-module.wasm');
  const buffer = readFileSync(wasmPath);
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

/** 在 vitest/jsdom 中直接加载真实 QuickJS WASM 模块（从磁盘读取 wasm，不走网络）。 */
export function loadTestQuickJsModule(): Promise<QuickJSWASMModule> {
  if (!modulePromise) {
    modulePromise = createQuickJsModule({ wasmBinary: () => Promise.resolve(readWasmBinary()) });
  }
  return modulePromise;
}
