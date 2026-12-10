/* eslint-disable @typescript-eslint/no-explicit-any */

export const WORKER_POLYFILL_FLAG = '__kvNeedsWorkerPolyfill';

const TYPED_ARRAY_NAMES = [
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
] as const;

function defineNonEnumerable(
  target: object,
  key: string | symbol,
  value: unknown
): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: false,
    configurable: true,
  });
}

function toIntegerOrInfinity(value: unknown): number {
  const num = Number(value);
  if (Number.isNaN(num) || num === 0) return 0;
  return Math.trunc(num);
}

function escapeRegExp(source: string): string {
  return source.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fallbackRandomUuid(cryptoObj: {
  getRandomValues: (arr: Uint8Array) => Uint8Array;
}): string {
  const bytes = new Uint8Array(16);
  cryptoObj.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex: string[] = [];
  for (let i = 0; i < 16; i++) {
    hex.push(bytes[i].toString(16).padStart(2, '0'));
  }
  return (
    hex.slice(0, 4).join('') +
    '-' +
    hex.slice(4, 6).join('') +
    '-' +
    hex.slice(6, 8).join('') +
    '-' +
    hex.slice(8, 10).join('') +
    '-' +
    hex.slice(10, 16).join('')
  );
}

function cloneValue(
  value: unknown,
  seen: WeakMap<object, unknown>
): unknown {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'function' || typeof value === 'symbol') {
      throw new DOMException('Cannot clone functions or symbols.', 'DataCloneError');
    }
    return value;
  }

  if (seen.has(value)) {
    return seen.get(value);
  }

  if (value instanceof Date) {
    return new Date(value.getTime());
  }

  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);
    copy.lastIndex = value.lastIndex;
    return copy;
  }

  if (value instanceof ArrayBuffer) {
    return value.slice(0);
  }

  if (ArrayBuffer.isView(value)) {
    const sliced = value.buffer.slice(
      value.byteOffset,
      value.byteOffset + value.byteLength
    ) as ArrayBuffer;
    if (value instanceof DataView) {
      return new DataView(sliced);
    }
    const Ctor = (value as any).constructor as new (buf: ArrayBuffer) => ArrayBufferView;
    return new Ctor(sliced);
  }

  if (value instanceof Error) {
    const Ctor = (value.constructor as new (msg?: string) => Error) || Error;
    const copy = new Ctor(value.message);
    copy.name = value.name;
    if (value.stack) copy.stack = value.stack;
    return copy;
  }

  if (Array.isArray(value)) {
    const out: unknown[] = new Array(value.length);
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      if (i in value) {
        out[i] = cloneValue(value[i], seen);
      }
    }
    return out;
  }

  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    value.forEach((v, k) => {
      out.set(cloneValue(k, seen), cloneValue(v, seen));
    });
    return out;
  }

  if (value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    value.forEach((v) => {
      out.add(cloneValue(v, seen));
    });
    return out;
  }

  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const key of Object.keys(value)) {
    out[key] = cloneValue((value as Record<string, unknown>)[key], seen);
  }
  return out;
}

export interface PolyfillTarget {
  Object?: any;
  Array?: any;
  String?: any;
  Promise?: any;
  Map?: any;
  crypto?: any;
  structuredClone?: any;
  [key: string]: any;
}

export function installBrowserPolyfills(root: PolyfillTarget = globalThis): {
  polyfilled: string[];
} {
  const polyfilled: string[] = [];
  const ObjectCtor = root.Object || Object;
  const ArrayCtor = root.Array || Array;
  const StringCtor = root.String || String;
  const PromiseCtor = root.Promise || Promise;
  const MapCtor = root.Map || Map;

  if (typeof ObjectCtor.hasOwn !== 'function') {
    polyfilled.push('Object.hasOwn');
    defineNonEnumerable(
      ObjectCtor,
      'hasOwn',
      function hasOwn(target: unknown, propertyKey: PropertyKey): boolean {
        if (target === null || target === undefined) {
          throw new TypeError('Cannot convert undefined or null to object');
        }
        return Object.prototype.hasOwnProperty.call(Object(target), propertyKey);
      }
    );
  }

  if (typeof ArrayCtor.prototype.at !== 'function') {
    polyfilled.push('Array.prototype.at');
    defineNonEnumerable(ArrayCtor.prototype, 'at', function at(
      this: unknown[],
      index: unknown
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      const list = Object(this) as ArrayLike<unknown>;
      const len = list.length >>> 0;
      const relativeIndex = toIntegerOrInfinity(index);
      const k = relativeIndex >= 0 ? relativeIndex : len + relativeIndex;
      if (k < 0 || k >= len) return undefined;
      return list[k];
    });
  }

  if (typeof StringCtor.prototype.at !== 'function') {
    polyfilled.push('String.prototype.at');
    defineNonEnumerable(StringCtor.prototype, 'at', function at(
      this: string,
      index: unknown
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      const str = String(this);
      const len = str.length;
      const relativeIndex = toIntegerOrInfinity(index);
      const k = relativeIndex >= 0 ? relativeIndex : len + relativeIndex;
      if (k < 0 || k >= len) return undefined;
      return str.charAt(k);
    });
  }

  for (const typedName of TYPED_ARRAY_NAMES) {
    const TypedCtor = root[typedName];
    if (
      TypedCtor &&
      TypedCtor.prototype &&
      typeof TypedCtor.prototype.at !== 'function'
    ) {
      polyfilled.push(`${typedName}.prototype.at`);
      defineNonEnumerable(TypedCtor.prototype, 'at', function at(
        this: ArrayLike<unknown>,
        index: unknown
      ) {
        const len = this.length >>> 0;
        const relativeIndex = toIntegerOrInfinity(index);
        const k = relativeIndex >= 0 ? relativeIndex : len + relativeIndex;
        if (k < 0 || k >= len) return undefined;
        return this[k];
      });
    }
  }

  if (typeof ArrayCtor.prototype.findLast !== 'function') {
    polyfilled.push('Array.prototype.findLast');
    defineNonEnumerable(ArrayCtor.prototype, 'findLast', function findLast(
      this: unknown[],
      predicate: (value: unknown, index: number, array: unknown[]) => boolean,
      thisArg?: unknown
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      if (typeof predicate !== 'function') {
        throw new TypeError('predicate must be a function');
      }
      const list = Object(this) as unknown[];
      const len = list.length >>> 0;
      for (let k = len - 1; k >= 0; k--) {
        const value = list[k];
        if (predicate.call(thisArg, value, k, list)) {
          return value;
        }
      }
      return undefined;
    });
  }

  if (typeof ArrayCtor.prototype.findLastIndex !== 'function') {
    polyfilled.push('Array.prototype.findLastIndex');
    defineNonEnumerable(
      ArrayCtor.prototype,
      'findLastIndex',
      function findLastIndex(
        this: unknown[],
        predicate: (value: unknown, index: number, array: unknown[]) => boolean,
        thisArg?: unknown
      ) {
        if (this === null || this === undefined) {
          throw new TypeError('Cannot convert undefined or null to object');
        }
        if (typeof predicate !== 'function') {
          throw new TypeError('predicate must be a function');
        }
        const list = Object(this) as unknown[];
        const len = list.length >>> 0;
        for (let k = len - 1; k >= 0; k--) {
          if (predicate.call(thisArg, list[k], k, list)) {
            return k;
          }
        }
        return -1;
      }
    );
  }

  if (typeof ArrayCtor.prototype.toReversed !== 'function') {
    polyfilled.push('Array.prototype.toReversed');
    defineNonEnumerable(ArrayCtor.prototype, 'toReversed', function toReversed(
      this: unknown[]
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      const list = Object(this) as ArrayLike<unknown>;
      const len = list.length >>> 0;
      const out = new Array(len);
      for (let i = 0; i < len; i++) {
        out[i] = list[len - 1 - i];
      }
      return out;
    });
  }

  if (typeof ArrayCtor.prototype.toSorted !== 'function') {
    polyfilled.push('Array.prototype.toSorted');
    defineNonEnumerable(ArrayCtor.prototype, 'toSorted', function toSorted(
      this: unknown[],
      compareFn?: (a: unknown, b: unknown) => number
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      if (compareFn !== undefined && typeof compareFn !== 'function') {
        throw new TypeError('compareFn must be a function or undefined');
      }
      const list = Object(this) as ArrayLike<unknown>;
      const len = list.length >>> 0;
      const out = new Array(len);
      for (let i = 0; i < len; i++) {
        out[i] = list[i];
      }
      return out.sort(compareFn);
    });
  }

  if (typeof ArrayCtor.prototype.toSpliced !== 'function') {
    polyfilled.push('Array.prototype.toSpliced');
    defineNonEnumerable(ArrayCtor.prototype, 'toSpliced', function toSpliced(
      this: unknown[],
      start: number,
      deleteCount?: number,
      ...items: unknown[]
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      const list = Object(this) as ArrayLike<unknown>;
      const len = list.length >>> 0;
      const copy = new Array(len);
      for (let i = 0; i < len; i++) {
        copy[i] = list[i];
      }
      if (arguments.length === 0) return copy;
      if (arguments.length === 1) {
        copy.splice(start);
        return copy;
      }
      copy.splice(start, deleteCount ?? 0, ...items);
      return copy;
    });
  }

  if (typeof ArrayCtor.prototype.with !== 'function') {
    polyfilled.push('Array.prototype.with');
    defineNonEnumerable(ArrayCtor.prototype, 'with', function arrayWith(
      this: unknown[],
      index: unknown,
      value: unknown
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      const list = Object(this) as ArrayLike<unknown>;
      const len = list.length >>> 0;
      const relativeIndex = toIntegerOrInfinity(index);
      const actualIndex = relativeIndex >= 0 ? relativeIndex : len + relativeIndex;
      if (actualIndex < 0 || actualIndex >= len) {
        throw new RangeError('Invalid index for Array.prototype.with');
      }
      const copy = new Array(len);
      for (let i = 0; i < len; i++) {
        copy[i] = i === actualIndex ? value : list[i];
      }
      return copy;
    });
  }

  if (typeof StringCtor.prototype.replaceAll !== 'function') {
    polyfilled.push('String.prototype.replaceAll');
    defineNonEnumerable(StringCtor.prototype, 'replaceAll', function replaceAll(
      this: string,
      searchValue: string | RegExp,
      replaceValue: string | ((substring: string, ...args: unknown[]) => string)
    ) {
      if (this === null || this === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      const str = String(this);
      if (searchValue instanceof RegExp) {
        if (!searchValue.global) {
          throw new TypeError(
            'String.prototype.replaceAll called with a non-global RegExp argument'
          );
        }
        return str.replace(searchValue, replaceValue as any);
      }

      const search = String(searchValue);
      if (search === '') {
        if (typeof replaceValue === 'function') {
          let out = '';
          for (let i = 0; i <= str.length; i++) {
            out += replaceValue('', i, str);
            if (i < str.length) out += str[i];
          }
          return out;
        }
        return str.replace(/(?:)/g, String(replaceValue));
      }

      return str.replace(new RegExp(escapeRegExp(search), 'g'), replaceValue as any);
    });
  }

  if (typeof PromiseCtor.withResolvers !== 'function') {
    polyfilled.push('Promise.withResolvers');
    defineNonEnumerable(
      PromiseCtor,
      'withResolvers',
      function withResolvers<T = unknown>() {
        let resolve!: (value: T | PromiseLike<T>) => void;
        let reject!: (reason?: unknown) => void;
        const promise = new PromiseCtor((res: typeof resolve, rej: typeof reject) => {
          resolve = res;
          reject = rej;
        });
        return { promise, resolve, reject };
      }
    );
  }

  if (typeof ObjectCtor.groupBy !== 'function') {
    polyfilled.push('Object.groupBy');
    defineNonEnumerable(
      ObjectCtor,
      'groupBy',
      function groupBy<T>(
        items: Iterable<T>,
        callbackFn: (element: T, index: number) => PropertyKey
      ) {
        const result = Object.create(null) as Record<PropertyKey, T[]>;
        let index = 0;
        for (const item of items) {
          const key = callbackFn(item, index++);
          if (!ObjectCtor.hasOwn(result, key)) {
            result[key] = [];
          }
          result[key].push(item);
        }
        return result;
      }
    );
  }

  if (typeof MapCtor.groupBy !== 'function') {
    polyfilled.push('Map.groupBy');
    defineNonEnumerable(
      MapCtor,
      'groupBy',
      function groupBy<T, K>(
        items: Iterable<T>,
        callbackFn: (element: T, index: number) => K
      ) {
        const result = new MapCtor() as Map<K, T[]>;
        let index = 0;
        for (const item of items) {
          const key = callbackFn(item, index++);
          const bucket = result.get(key);
          if (bucket) {
            bucket.push(item);
          } else {
            result.set(key, [item]);
          }
        }
        return result;
      }
    );
  }

  if (typeof root.structuredClone !== 'function') {
    polyfilled.push('structuredClone');
    defineNonEnumerable(
      root,
      'structuredClone',
      function structuredClonePolyfill<T>(value: T): T {
        return cloneValue(value, new WeakMap()) as T;
      }
    );
  }

  if (
    root.crypto &&
    typeof root.crypto.randomUUID !== 'function' &&
    typeof root.crypto.getRandomValues === 'function'
  ) {
    polyfilled.push('crypto.randomUUID');
    defineNonEnumerable(root.crypto, 'randomUUID', () =>
      fallbackRandomUuid(root.crypto)
    );
  }

  const workerCriticalPolyfilled = polyfilled.some(
    (name) =>
      name === 'Object.hasOwn' ||
      name === 'Promise.withResolvers' ||
      name === 'Array.prototype.at' ||
      name === 'Array.prototype.findLast' ||
      name === 'String.prototype.replaceAll' ||
      name === 'structuredClone'
  );
  if (workerCriticalPolyfilled) {
    (root as Record<string, unknown>)[WORKER_POLYFILL_FLAG] = true;
  }

  return { polyfilled };
}

export function needsWorkerPolyfillShim(root: PolyfillTarget = globalThis): boolean {
  return Boolean((root as Record<string, unknown>)[WORKER_POLYFILL_FLAG]);
}

export function buildWorkerPolyfillBootstrap(workerScriptUrl: string): string {
  return `
if (typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    value: function hasOwn(target, key) {
      if (target === null || target === undefined) {
        throw new TypeError('Cannot convert undefined or null to object');
      }
      return Object.prototype.hasOwnProperty.call(Object(target), key);
    },
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
if (typeof Promise.withResolvers !== 'function') {
  Object.defineProperty(Promise, 'withResolvers', {
    value: function withResolvers() {
      var resolve, reject;
      var promise = new Promise(function (res, rej) {
        resolve = res;
        reject = rej;
      });
      return { promise: promise, resolve: resolve, reject: reject };
    },
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
if (typeof Array.prototype.at !== 'function') {
  Object.defineProperty(Array.prototype, 'at', {
    value: function at(index) {
      var len = this.length >>> 0;
      var n = Number(index);
      var i = n !== n || n === 0 ? 0 : Math.trunc(n);
      var k = i >= 0 ? i : len + i;
      return k < 0 || k >= len ? undefined : this[k];
    },
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
if (typeof String.prototype.replaceAll !== 'function') {
  Object.defineProperty(String.prototype, 'replaceAll', {
    value: function replaceAll(search, replaceValue) {
      var str = String(this);
      if (search instanceof RegExp) {
        if (!search.global) {
          throw new TypeError('String.prototype.replaceAll called with a non-global RegExp argument');
        }
        return str.replace(search, replaceValue);
      }
      var needle = String(search);
      if (needle === '') return str.replace(/(?:)/g, String(replaceValue));
      return str.replace(new RegExp(needle.replace(/[.*+?^$()|[\\]\\\\{}]/g, '\\\\$&'), 'g'), replaceValue);
    },
    writable: true,
    enumerable: false,
    configurable: true,
  });
}
import ${JSON.stringify(workerScriptUrl)};
`.trim();
}

installBrowserPolyfills(globalThis);
