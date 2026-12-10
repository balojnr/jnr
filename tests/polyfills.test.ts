import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import {
  buildWorkerPolyfillBootstrap,
  installBrowserPolyfills,
  needsWorkerPolyfillShim,
  type PolyfillTarget,
} from '../src/lib/polyfills.ts';

function createUnpolyfilledTarget(): PolyfillTarget {
  const FakeObject: Record<string, unknown> = {};
  const FakeArray = function FakeArray() {} as unknown as {
    prototype: Record<string, unknown>;
  };
  FakeArray.prototype = {};

  const FakeString = function FakeString() {} as unknown as {
    prototype: Record<string, unknown>;
  };
  FakeString.prototype = {};

  const FakePromise = function FakePromise(
    executor: (resolve: (v: unknown) => void, reject: (r?: unknown) => void) => void
  ) {
    return new Promise(executor);
  } as unknown as Record<string, unknown>;

  const FakeMap = Map;
  const FakeUint8Array = function FakeUint8Array() {} as unknown as {
    prototype: Record<string, unknown>;
  };
  FakeUint8Array.prototype = {};

  return {
    Object: FakeObject,
    Array: FakeArray,
    String: FakeString,
    Promise: FakePromise,
    Map: FakeMap,
    Uint8Array: FakeUint8Array,
    crypto: {
      getRandomValues: (arr: Uint8Array) => webcrypto.getRandomValues(arr),
    },
  };
}

test('installBrowserPolyfills installs Object.hasOwn with spec behavior', () => {
  const target = createUnpolyfilledTarget();
  const { polyfilled } = installBrowserPolyfills(target);

  assert.ok(polyfilled.includes('Object.hasOwn'));
  assert.equal(needsWorkerPolyfillShim(target), true);

  const hasOwn = target.Object.hasOwn as (o: unknown, k: PropertyKey) => boolean;
  const protoObj = { inherited: 1 };
  const child = Object.create(protoObj) as Record<string, unknown>;
  child.own = 2;

  assert.equal(hasOwn(child, 'own'), true);
  assert.equal(hasOwn(child, 'inherited'), false);

  const nullProto = Object.create(null) as Record<string, unknown>;
  nullProto.x = 42;
  assert.equal(hasOwn(nullProto, 'x'), true);
  assert.equal(hasOwn(nullProto, 'missing'), false);

  assert.throws(() => hasOwn(null, 'a'), TypeError);
  assert.throws(() => hasOwn(undefined, 'a'), TypeError);
});

test('installBrowserPolyfills installs Array, String, TypedArray, and Promise helpers', async () => {
  const target = createUnpolyfilledTarget();
  installBrowserPolyfills(target);

  const arrAt = target.Array.prototype.at as (idx: number) => unknown;
  assert.equal(arrAt.call(['a', 'b', 'c'], -1), 'c');
  assert.equal(arrAt.call(['a', 'b', 'c'], 1), 'b');
  assert.equal(arrAt.call(['a', 'b', 'c'], 9), undefined);

  const strAt = target.String.prototype.at as (idx: number) => string | undefined;
  assert.equal(strAt.call('KlasVault', -1), 't');
  assert.equal(strAt.call('KlasVault', 0), 'K');
  assert.equal(strAt.call('KlasVault', 99), undefined);

  const typedAt = target.Uint8Array.prototype.at as (idx: number) => number | undefined;
  assert.equal(typedAt.call(new Uint8Array([10, 20, 30]), -1), 30);

  const findLast = target.Array.prototype.findLast as (
    fn: (v: number) => boolean
  ) => number | undefined;
  const findLastIndex = target.Array.prototype.findLastIndex as (
    fn: (v: number) => boolean
  ) => number;
  assert.equal(findLast.call([1, 4, 3, 6, 5], (n: number) => n % 2 === 0), 6);
  assert.equal(findLastIndex.call([1, 4, 3, 6, 5], (n: number) => n % 2 === 0), 3);

  const toReversed = target.Array.prototype.toReversed as () => number[];
  const toSorted = target.Array.prototype.toSorted as (
    cmp?: (a: number, b: number) => number
  ) => number[];
  const toSpliced = target.Array.prototype.toSpliced as (
    start: number,
    del: number,
    ...items: number[]
  ) => number[];
  const arrWith = target.Array.prototype.with as (idx: number, val: number) => number[];

  const src = [3, 1, 2];
  assert.deepEqual(toReversed.call(src), [2, 1, 3]);
  assert.deepEqual(toSorted.call(src), [1, 2, 3]);
  assert.deepEqual(toSpliced.call(src, 1, 1, 9), [3, 9, 2]);
  assert.deepEqual(arrWith.call(src, -1, 99), [3, 1, 99]);
  assert.deepEqual(src, [3, 1, 2]);

  const replaceAll = target.String.prototype.replaceAll as (
    search: string | RegExp,
    rep: string
  ) => string;
  assert.equal(replaceAll.call('a.b.c', '.', '-'), 'a-b-c');
  assert.equal(replaceAll.call('foo bar foo', /foo/g, 'baz'), 'baz bar baz');
  assert.throws(() => replaceAll.call('foo', /foo/, 'baz'), TypeError);

  const withResolvers = target.Promise.withResolvers as <T>() => {
    promise: Promise<T>;
    resolve: (v: T) => void;
    reject: (err: unknown) => void;
  };
  const { promise, resolve } = withResolvers<string>();
  resolve('ok');
  assert.equal(await promise, 'ok');
});

test('installBrowserPolyfills installs structuredClone, crypto.randomUUID, and worker bootstrap', () => {
  const target = createUnpolyfilledTarget();
  installBrowserPolyfills(target);

  const structuredCloneFn = target.structuredClone as <T>(value: T) => T;
  const nested: {
    date: Date;
    set: Set<string>;
    map: Map<string, number>;
    bytes: Uint8Array;
    self?: unknown;
  } = {
    date: new Date('2026-12-10T00:00:00Z'),
    set: new Set(['csc201', 'mth101']),
    map: new Map([['score', 95]]),
    bytes: new Uint8Array([1, 2, 3]),
  };
  nested.self = nested;

  const cloned = structuredCloneFn(nested);
  assert.notEqual(cloned, nested);
  assert.equal(cloned.date.toISOString(), '2026-12-10T00:00:00.000Z');
  assert.ok(cloned.set.has('csc201'));
  assert.equal(cloned.map.get('score'), 95);
  assert.deepEqual(Array.from(cloned.bytes), [1, 2, 3]);
  assert.equal(cloned.self, cloned);

  const uuid = (target.crypto.randomUUID as () => string)();
  assert.match(
    uuid,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  );

  const bootstrap = buildWorkerPolyfillBootstrap(
    'https://klasvault.vercel.app/assets/pdf.worker.min-123.mjs'
  );
  assert.ok(bootstrap.includes("Object.defineProperty(Object, 'hasOwn'"));
  assert.ok(bootstrap.includes("Object.defineProperty(Promise, 'withResolvers'"));
  assert.ok(
    bootstrap.includes('import "https://klasvault.vercel.app/assets/pdf.worker.min-123.mjs";')
  );
});
