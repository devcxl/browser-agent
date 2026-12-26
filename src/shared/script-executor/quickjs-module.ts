import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  type OrLoader,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core';
import baseVariant from '@jitl/quickjs-wasmfile-release-sync';

export interface QuickJsModuleOptions {
  /** wasm 资源 URL（浏览器/Worker 打包后用）。 */
  wasmLocation?: string;
  /** 直接提供 wasm 字节（测试或内联场景）。 */
  wasmBinary?: OrLoader<ArrayBuffer>;
}

/** 基于同步版 QuickJS 变体创建 WASM 模块。 */
export function createQuickJsModule(
  options: QuickJsModuleOptions = {},
): Promise<QuickJSWASMModule> {
  const variant = newVariant(baseVariant, {
    wasmLocation: options.wasmLocation,
    wasmBinary: options.wasmBinary,
  });
  return newQuickJSWASMModuleFromVariant(variant);
}
