// 测试辅助代码在 Node 环境下读取 wasm 文件；项目未引入 @types/node，
// 这里只声明测试用到的最小 API，避免为单测增加全局类型依赖。
declare module 'node:fs' {
  export function readFileSync(path: string): Uint8Array;
}

declare module 'node:module' {
  export function createRequire(url: string): { resolve(id: string): string };
}

declare module 'node:path' {
  const path: {
    join(...parts: string[]): string;
    dirname(p: string): string;
  };
  export default path;
}
