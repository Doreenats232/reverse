// The WASM packages ship typings in dist/index.d.ts but do not expose them via "exports".
// These declarations point TypeScript at those typings with explicit named exports.
declare module 'capstone-wasm' {
  export { Capstone, Insn, Const, loadCapstone } from '../node_modules/capstone-wasm/dist/index';
}

declare module 'keystone-wasm' {
  export { Keystone, Const, loadKeystone } from '../node_modules/keystone-wasm/dist/index';
}
