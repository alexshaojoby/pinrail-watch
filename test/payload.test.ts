import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { commandOf, isRecord, resultText } from "../src/payload.ts";

describe("isRecord", () => {
  it("accepts plain objects only", () => {
    assert.equal(isRecord({}), true);
    for (const value of [null, undefined, [], "text", 1]) {
      assert.equal(isRecord(value), false);
    }
  });
});

describe("commandOf", () => {
  it("reads a string command and nothing else", () => {
    assert.equal(commandOf({ command: "pinrail ls" }), "pinrail ls");
    assert.equal(commandOf({ command: 1 }), undefined);
    assert.equal(commandOf("pinrail ls"), undefined);
    assert.equal(commandOf(undefined), undefined);
  });
});

describe("resultText", () => {
  it("joins the text parts of a tool result", () => {
    assert.equal(
      resultText({
        content: [
          { type: "text", text: "one" },
          { type: "image", data: "x" },
          { type: "text", text: "two" },
        ],
      }),
      "one\ntwo"
    );
  });

  it("returns an empty string for anything else", () => {
    for (const value of [undefined, null, {}, { content: "text" }, "text"]) {
      assert.equal(resultText(value), "");
    }
  });
});
