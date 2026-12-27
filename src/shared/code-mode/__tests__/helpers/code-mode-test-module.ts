import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { QuickJSAsyncWASMModule } from 'quickjs-emscripten-core';
import { createCodeModeModule } from '../../quickjs-module';

let modulePromise: Promise<QuickJSAsyncWASMModule> | undefined;

function readWasmBinary(): ArrayBuffer {
  const require = createRequire(import.meta.url);
  const pkgPath = require.resolve('@jitl/quickjs-wasmfile-release-asyncify/package.json');
  const wasmPath = path.join(path.dirname(pkgPath), 'dist', 'emscripten-module.wasm');
  const buffer = readFileSync(wasmPath);
  return buffer.buffer.slice(
    buffer.byteOffset,
    buffer.byteOffset + buffer.byteLength,
  ) as ArrayBuffer;
}

/** 在 vitest/jsdom 中直接加载真实 QuickJS asyncify WASM 模块（从磁盘读取 wasm，不走网络）。 */
export function loadCodeModeTestModule(): Promise<QuickJSAsyncWASMModule> {
  if (!modulePromise) {
    modulePromise = createCodeModeModule({
      wasmBinary: () => Promise.resolve(readWasmBinary()),
    });
  }
  return modulePromise;
}
