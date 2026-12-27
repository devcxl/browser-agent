import type { QuickJSAsyncWASMModule } from 'quickjs-emscripten-core';
import wasmUrl from '@jitl/quickjs-wasmfile-release-asyncify/wasm?url&no-inline';
import { createCodeModeModule } from './quickjs-module';

let modulePromise: Promise<QuickJSAsyncWASMModule> | undefined;

/** 生产路径：使用打包后的 asyncify wasm 资源 URL 加载 QuickJS（每个 Worker 复用一份）。 */
export function loadCodeModeModule(): Promise<QuickJSAsyncWASMModule> {
  if (!modulePromise) {
    modulePromise = createCodeModeModule({ wasmLocation: wasmUrl }).catch((error) => {
      modulePromise = undefined;
      throw error;
    });
  }
  return modulePromise;
}
