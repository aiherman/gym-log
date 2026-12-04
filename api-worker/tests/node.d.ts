declare module "node:test" {
  interface TestFn {
    (name: string, fn: () => void | Promise<void>): void;
  }
  const test: TestFn;
  export default test;
  export { test };
}

declare module "node:assert/strict" {
  interface AssertStrict {
    ok(value: unknown, message?: string): asserts value;
    equal<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    notEqual(actual: unknown, expected: unknown, message?: string): void;
    deepEqual<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    match(value: string, regexp: RegExp, message?: string): void;
  }
  const assert: AssertStrict;
  export default assert;
}
