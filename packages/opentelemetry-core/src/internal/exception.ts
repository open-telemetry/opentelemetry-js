/*
 * Copyright The OpenTelemetry Authors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Maximum number of nested errors (causes and `AggregateError` children)
 * rendered into a single stacktrace. Guards against pathological error
 * graphs; cycles are detected separately.
 */
const MAX_NESTED_ERRORS = 100;

const INDENT = '    ';

const UNINSPECTABLE = '[Uninspectable]';

interface ErrorLike {
  name?: unknown;
  message?: unknown;
  stack?: unknown;
  cause?: unknown;
  errors?: unknown;
}

function isObjectLike(value: unknown): value is ErrorLike {
  return (
    (typeof value === 'object' || typeof value === 'function') && value !== null
  );
}

/**
 * Only the `errors` of `AggregateError`s (and subclasses) are rendered, other
 * errors may use an `errors` property for unrelated data. The name check
 * covers errors created in another realm (e.g. an iframe or `vm` context).
 */
function isAggregateError(error: ErrorLike): boolean {
  return (
    (typeof AggregateError === 'function' && error instanceof AggregateError) ||
    error.name === 'AggregateError'
  );
}

/**
 * Returns the `Name: message` header for a nested error, mirroring
 * `Error.prototype.toString()`.
 */
function errorHeader(error: ErrorLike): string {
  const name = typeof error.name === 'string' ? error.name : 'Error';
  const message = typeof error.message === 'string' ? error.message : '';
  if (!name) return message;
  if (!message) return name;
  return `${name}: ${message}`;
}

/**
 * Renders a nested error (a `cause` or an `AggregateError` child) as text.
 * V8 stacks already start with the `Name: message` header; other engines
 * (e.g. SpiderMonkey, JavaScriptCore) only contain frames, so the header is
 * prepended to keep the message visible.
 *
 * Objects that do not look like an error (no `name`, `message` or `stack`,
 * e.g. a `Date`) are converted with `String()`.
 */
function renderNested(value: unknown): string {
  if (!isObjectLike(value)) {
    return String(value);
  }
  const { name, message, stack } = value;
  const hasStack = typeof stack === 'string' && stack !== '';
  if (!hasStack && typeof name !== 'string' && typeof message !== 'string') {
    return String(value);
  }
  const header = errorHeader({ name, message });
  if (hasStack) {
    return stack.startsWith(header) ? stack : `${header}\n${stack}`;
  }
  return header;
}

/**
 * Like {@link renderNested}, but never throws. Reading the properties of a
 * nested value runs user code (getters, proxies, `toString()`).
 */
function safeRenderNested(value: unknown): string {
  try {
    return renderNested(value);
  } catch {
    return UNINSPECTABLE;
  }
}

function indentLines(text: string, indent: string): string {
  return indent ? text.replace(/\n/g, `\n${indent}`) : text;
}

/**
 * @internal
 *
 * Builds the value of the `exception.stacktrace` attribute for an exception.
 *
 * The stack of the exception itself is returned unchanged, followed by the
 * stacks of any nested errors, similar to how Java's
 * `Throwable.printStackTrace()` renders cause chains:
 *
 * - each error in the `errors` array of an `AggregateError` is appended on a
 *   new line, indented one level and prefixed with `[errors][<index>]: `;
 * - an error's `cause` is appended on a new line at the same indentation as
 *   the error it belongs to, prefixed with `Caused by: `.
 *
 * Cycles are rendered as `[Circular]` and at most {@link MAX_NESTED_ERRORS}
 * nested errors are rendered. A nested error that throws while it is read
 * (e.g. a throwing getter or a revoked `Proxy`) is rendered as
 * `[Uninspectable]`, the stacktrace collected up to that point is kept.
 *
 * @param exception the recorded exception
 * @returns the stacktrace, or `undefined` if the exception has no `stack`
 */
export function _buildExceptionStacktrace(exception: {
  stack?: unknown;
}): string | undefined {
  if (typeof exception.stack !== 'string' || !exception.stack) {
    return undefined;
  }

  // errors currently being rendered, used to detect cycles
  const ancestors = new Set<unknown>([exception]);
  let rendered = 0;
  let out = exception.stack;

  /**
   * Appends a nested error and everything nested below it.
   * @returns false if the limit was reached and rendering must stop
   */
  const appendChild = (
    child: unknown,
    indent: string,
    prefix: string
  ): boolean => {
    if (rendered >= MAX_NESTED_ERRORS) {
      out += `\n${indent}... (more nested errors omitted)`;
      return false;
    }
    rendered++;
    if (ancestors.has(child)) {
      out += `\n${indent}${prefix}[Circular]`;
      return true;
    }
    out += `\n${indent}${prefix}${indentLines(safeRenderNested(child), indent)}`;
    if (!isObjectLike(child)) {
      return true;
    }
    ancestors.add(child);
    const proceed = appendNested(child, indent);
    ancestors.delete(child);
    return proceed;
  };

  /**
   * Appends the `AggregateError` children and the cause of `owner`.
   * @returns false if the limit was reached and rendering must stop
   */
  const appendNested = (owner: ErrorLike, indent: string): boolean => {
    // Inspecting a nested error runs user code (getters, proxies), which may
    // throw. Recording an exception must not fail because of that, so keep
    // what was rendered so far and skip the part that cannot be read.
    try {
      if (isAggregateError(owner)) {
        const errors = owner.errors;
        if (Array.isArray(errors)) {
          // iterate by index and stop at the limit, so that a large
          // `errors` array is neither copied nor walked to its end
          for (let index = 0; index < errors.length; index++) {
            if (
              !appendChild(
                errors[index],
                indent + INDENT,
                `[errors][${index}]: `
              )
            ) {
              return false;
            }
          }
        }
      }
    } catch {
      // ignore, the cause may still be readable
    }

    try {
      const cause = owner.cause;
      if (cause !== undefined && cause !== null) {
        return appendChild(cause, indent, 'Caused by: ');
      }
    } catch {
      // ignore
    }
    return true;
  };

  appendNested(exception, '');
  return out;
}
