import assert from "node:assert/strict";
import { test } from "node:test";
import { describeError, log, logError, logInfo, logWarn, requestIdOf } from "./log.js";

function captureConsole(methods = ["log", "warn", "error"]) {
  const lines = { log: [], warn: [], error: [] };
  const originals = {};
  for (const method of methods) {
    originals[method] = console[method];
    console[method] = (...args) => lines[method].push(args.map(String).join(" "));
  }
  return {
    lines,
    restore() {
      for (const method of methods) console[method] = originals[method];
    },
    recordFor(method = "log") {
      assert.equal(lines[method].length, 1, `expected exactly one ${method} line, got ${lines[method].length}`);
      return JSON.parse(lines[method][0]);
    },
  };
}

test("log writes one JSON line with level, event, ISO ts and fields (D1)", () => {
  const capture = captureConsole(["log"]);
  try {
    log("info", "upload_ok", { imageId: "img-1", bytes: 1024, ok: true });
  } finally {
    capture.restore();
  }

  const raw = capture.lines.log[0];
  assert.equal(typeof raw, "string");
  assert.equal(raw.includes("\n"), false, "log output must stay a single line for `tail | grep`");
  const record = capture.recordFor("log");
  assert.equal(record.level, "info");
  assert.equal(record.event, "upload_ok");
  assert.equal(record.imageId, "img-1");
  assert.equal(record.bytes, 1024);
  assert.equal(record.ok, true);
  assert.equal(typeof record.ts, "string");
  assert.equal(Number.isNaN(Date.parse(record.ts)), false, "ts must be an ISO timestamp");
});

test("logInfo/logWarn/logError use the matching console method (D1)", () => {
  const capture = captureConsole();
  try {
    logInfo("a", {});
    logWarn("b", {});
    logError("c", {});
  } finally {
    capture.restore();
  }

  assert.deepEqual(capture.lines.log.map((line) => JSON.parse(line).event), ["a"]);
  assert.deepEqual(capture.lines.warn.map((line) => JSON.parse(line).event), ["b"]);
  assert.deepEqual(capture.lines.error.map((line) => JSON.parse(line).event), ["c"]);
});

test("fields cannot spoof the core keys (D1)", () => {
  const capture = captureConsole(["log"]);
  let record;
  try {
    record = log("info", "real_event", { level: "error", event: "spoofed", ts: "not-a-date" });
  } finally {
    capture.restore();
  }

  assert.equal(record.level, "info");
  assert.equal(record.event, "real_event");
  assert.equal(Number.isNaN(Date.parse(record.ts)), false, "the real ISO timestamp must win over a spoofed field");
  assert.equal(JSON.parse(capture.lines.log[0]).event, "real_event");
});

test("long strings are truncated and Errors become { name, message } (D1)", () => {
  const long = "x".repeat(1000);
  const capture = captureConsole(["warn"]);
  let record;
  try {
    record = log("warn", "tag_raw_response", {
      preview: long.slice(0, 200),
      length: long.length,
      error: new Error("boom"),
    });
  } finally {
    capture.restore();
  }

  assert.equal(record.preview.length, 200);
  assert.equal(record.length, 1000);
  assert.deepEqual(record.error, { name: "Error", message: "boom" });

  const captureAgain = captureConsole(["warn"]);
  try {
    log("warn", "huge", { note: long });
  } finally {
    captureAgain.restore();
  }
  const truncated = JSON.parse(captureAgain.lines.warn[0]).note;
  assert.equal(truncated, `${"x".repeat(300)}…`);
});

test("circular references and hostile getters never throw (D1)", () => {
  const circular = { name: "loop" };
  circular.self = circular;
  const hostile = {
    get boom() {
      throw new Error("getter exploded");
    },
  };

  const capture = captureConsole(["log"]);
  let record;
  try {
    record = logInfo("circular_event", { circular, nested: { parent: circular } });
    assert.doesNotThrow(() => log("info", "hostile_event", hostile));
  } finally {
    capture.restore();
  }

  assert.equal(record.circular.self, "[circular]");
  assert.equal(record.nested.parent.name, "loop");
});

test("sensitive field names are redacted before they reach the log (D1 / D2)", () => {
  const capture = captureConsole(["error"]);
  let record;
  try {
    record = logError("share_read", {
      imageId: "img-1",
      password: "hunter2",
      "x-admin-token": "123.deadbeef",
      shareToken: "0".repeat(64),
      shareTokenHash: "1".repeat(64),
      nested: { authorization: "Bearer secret", cookie: "lucia_admin=1" },
    });
  } finally {
    capture.restore();
  }

  assert.equal(record.imageId, "img-1");
  assert.equal(record.password, "[redacted]");
  assert.equal(record["x-admin-token"], "[redacted]");
  assert.equal(record.shareToken, "[redacted]");
  assert.equal(record.shareTokenHash, "[redacted]");
  assert.equal(record.nested.authorization, "[redacted]");
  assert.equal(record.nested.cookie, "[redacted]");
  const raw = capture.lines.error[0];
  for (const secret of ["hunter2", "deadbeef", "Bearer secret", "lucia_admin=1", "0".repeat(64)]) {
    assert.equal(raw.includes(secret), false, `the log line must not contain ${secret}`);
  }
});

test("requestIdOf prefers cf-ray and falls back to a short random id (D1)", () => {
  const rayRequest = new Request("https://example.com/api/images", { headers: { "cf-ray": "8f2c1a9b7c1d2e3f-HKG" } });
  const ray = requestIdOf(rayRequest);
  assert.equal(ray, "8f2c1a9b7c1d2e3f-HKG");

  const first = requestIdOf(new Request("https://example.com/api/images"));
  const second = requestIdOf(new Request("https://example.com/api/images"));
  assert.equal(first.length, 8);
  assert.equal(second.length, 8);
  assert.notEqual(first, second, "a missing cf-ray must still produce a per-log id, not a constant");
  assert.equal(requestIdOf(undefined).length, 8, "must not throw without a request");
  assert.equal(requestIdOf({}).length, 8);
});

test("describeError keeps only name and message (D1)", () => {
  assert.deepEqual(describeError(new TypeError("nope")), { name: "TypeError", message: "nope" });
  assert.deepEqual(describeError("plain string"), { name: "string", message: "plain string" });
  assert.equal(describeError(new Error("y".repeat(1000))).message.length, 301);
});

test("an Analytics Engine binding receives one point per event (D1)", () => {
  const points = [];
  const env = { ANALYTICS: { writeDataPoint: (point) => points.push(point) } };
  const capture = captureConsole(["error"]);
  try {
    logError("index_write_fail", { requestId: "abc12345" }, env);
  } finally {
    capture.restore();
  }

  assert.equal(points.length, 1);
  assert.deepEqual(points[0].indexes, ["index_write_fail"]);
  assert.deepEqual(points[0].blobs, ["error", "index_write_fail", "abc12345"]);
});

test("analytics failures and missing bindings never break logging (D1)", () => {
  const capture = captureConsole(["log"]);
  try {
    assert.doesNotThrow(() => log("info", "no_binding", {}));
    assert.doesNotThrow(() =>
      log("info", "broken_binding", {}, { ANALYTICS: { writeDataPoint: () => { throw new Error("ae down"); } } }));
    assert.doesNotThrow(() => log("info", "no_method", {}, { ANALYTICS: {} }));
  } finally {
    capture.restore();
  }
  assert.equal(capture.lines.log.length, 3, "every call must still emit its console line");
});
