/*! @su-engineering/heic 0.3.0
MIT License

Copyright (c) 2026 SU Engineering

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
// src/errors.ts
var HeicError = class extends Error {
  context;
  constructor(message, context = {}, options) {
    const detail = formatContext(context);
    super(detail ? `${message} (${detail})` : message, options);
    this.name = "HeicError";
    this.context = context;
  }
};
var HeicParseError = class extends HeicError {
  constructor(message, context = {}, options) {
    super(message, context, options);
    this.name = "HeicParseError";
  }
};
var HeicUnsupportedError = class extends HeicError {
  /** Strategies that were tried, and why each one was unavailable or failed. */
  attempts;
  constructor(message, attempts = [], context = {}, options) {
    const summary = attempts.map((a) => `${a.strategy}: ${a.reason}`).join("; ");
    super(summary ? `${message} [${summary}]` : message, context, options);
    this.name = "HeicUnsupportedError";
    this.attempts = attempts;
  }
};
var HeicDecodeError = class extends HeicError {
  constructor(message, context = {}, options) {
    super(message, context, options);
    this.name = "HeicDecodeError";
  }
};
var HeicAbortError = class extends HeicError {
  constructor(message = "Decode aborted", context = {}, options) {
    super(message, context, options);
    this.name = "HeicAbortError";
  }
};
function formatContext(context) {
  const parts = [];
  for (const [key, value] of Object.entries(context)) {
    if (value !== void 0) parts.push(`${key}=${value}`);
  }
  return parts.join(" ");
}

export { HeicAbortError, HeicDecodeError, HeicError, HeicParseError, HeicUnsupportedError };
