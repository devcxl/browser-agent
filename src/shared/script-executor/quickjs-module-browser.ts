import type { QuickJSWASMModule } from 'quickjs-emscripten-core';
import wasmUrl from '@jitl/quickjs-wasmfile-release-sync/wasm?url&no-inline';
import { createQuickJsModule } from './quickjs-module';

let modulePromise: Promise<QuickJSWASMModule> | undefined;

/** 生产路径：使用打包后的 wasm 资源 URL 加载 QuickJS（每个 Worker 复用一份）。 */
export function loadQuickJsModule(): Promise<QuickJSWASMModule> {
  if (!modulePromise) {
    modulePromise = createQuickJsModule({ wasmLocation: wasmUrl }).catch((error) => {
      modulePromise = undefined;
      throw error;
    });
  }
  return modulePromise;
}
