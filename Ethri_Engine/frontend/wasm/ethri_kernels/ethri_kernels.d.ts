/* tslint:disable */
/* eslint-disable */
/**
* @param {number} width
* @param {number} height
* @param {Uint8Array} cells
* @param {number} start
* @param {number} goal
* @param {boolean} allow_diagonal
* @returns {Uint32Array}
*/
export function grid_astar(width: number, height: number, cells: Uint8Array, start: number, goal: number, allow_diagonal: boolean): Uint32Array;
/**
* @param {number} width
* @param {number} height
* @param {Uint8Array} cells
* @param {number} a
* @param {number} b
* @returns {boolean}
*/
export function line_of_sight(width: number, height: number, cells: Uint8Array, a: number, b: number): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
  readonly memory: WebAssembly.Memory;
  readonly grid_astar: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number) => void;
  readonly line_of_sight: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
  readonly __wbindgen_add_to_stack_pointer: (a: number) => number;
  readonly __wbindgen_malloc: (a: number, b: number) => number;
  readonly __wbindgen_free: (a: number, b: number, c: number) => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;
/**
* Instantiates the given `module`, which can either be bytes or
* a precompiled `WebAssembly.Module`.
*
* @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
*
* @returns {InitOutput}
*/
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
* If `module_or_path` is {RequestInfo} or {URL}, makes a request and
* for everything else, calls `WebAssembly.instantiate` directly.
*
* @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
*
* @returns {Promise<InitOutput>}
*/
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
